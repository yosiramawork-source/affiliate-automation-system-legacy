import { randomUUID } from "node:crypto";

import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { mapDatabaseError } from "../errors/database-error-mapper.js";
import { applicationError } from "../errors/application-errors.js";
import type { CommandContext, IdempotentCommandResult } from "./command-context.js";
import { requestFingerprint } from "./command-context.js";

export interface IdempotentCommandInput<T> {
  aggregateId: string;
  aggregateType: string;
  context: CommandContext;
  operation: (transaction: ApplicationTransaction) => Promise<void>;
  operationName: string;
  payload: T;
  receiptAccountId?: string | null;
}

interface ReceiptRow {
  aggregate_id: unknown;
  aggregate_type: unknown;
  payload: unknown;
}

function readFingerprint(value: unknown): string | undefined {
  const payload =
    typeof value === "string" ? (JSON.parse(value) as Record<string, unknown>) : value;

  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }

  const fingerprint = (payload as Record<string, unknown>).request_fingerprint;
  return typeof fingerprint === "string" ? fingerprint : undefined;
}

function commandFingerprint(payload: unknown): string {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return requestFingerprint(payload);
  }

  const command = payload as Record<string, unknown>;
  const context =
    typeof command.context === "object" && command.context !== null && !Array.isArray(command.context)
      ? (command.context as Record<string, unknown>)
      : undefined;

  if (context === undefined) {
    return requestFingerprint(payload);
  }

  const { requestId: _requestId, ...stableContext } = context;
  return requestFingerprint({ ...command, context: stableContext });
}

export async function executeIdempotentCommand<T>(
  database: ApplicationDatabase,
  input: IdempotentCommandInput<T>
): Promise<IdempotentCommandResult> {
  const fingerprint = commandFingerprint(input.payload);
  const operation = "command." + input.operationName;
  const receiptAccountId =
    input.receiptAccountId === undefined ? input.context.accountId : input.receiptAccountId;

  try {
    return await database.withTransaction(async (transaction) => {
      const receiptId = randomUUID();
      const receipt = await transaction.query(
        "INSERT INTO work_item (" +
          "work_item_id, account_id, item_type, aggregate_type, aggregate_id, " +
          "consumer_or_operation, idempotency_key, state, attempts, next_action_at, " +
          "lease_expires_at, payload, payload_schema_version, policy_version, correlation_id, causation_id" +
          ") VALUES ($1, $2, 'command_receipt', $3, $4, $5, $6, 'leased', 1, CURRENT_TIMESTAMP, " +
          "CURRENT_TIMESTAMP + INTERVAL '1 minute', $7::jsonb, 1, $8, $9, $10) " +
          "ON CONFLICT (consumer_or_operation, idempotency_key) DO NOTHING " +
          "RETURNING work_item_id",
        [
          receiptId,
          receiptAccountId,
          input.aggregateType,
          input.aggregateId,
          operation,
          input.context.idempotencyKey,
          JSON.stringify({ request_fingerprint: fingerprint, request_id: input.context.requestId }),
          input.context.policyVersion,
          input.context.correlationId,
          input.context.causationId ?? null
        ]
      );

      if (receipt.rows.length === 0) {
        const existing = await transaction.query(
          "SELECT aggregate_id::text AS aggregate_id, aggregate_type, payload " +
            "FROM work_item WHERE consumer_or_operation = $1 AND idempotency_key = $2 FOR UPDATE",
          [operation, input.context.idempotencyKey]
        );
        const row = existing.rows[0] as unknown as ReceiptRow | undefined;

        if (row === undefined || readFingerprint(row.payload) !== fingerprint) {
          throw applicationError(
            "idempotency_conflict",
            "The idempotency key was reused for a different command."
          );
        }

        if (row.aggregate_id !== input.aggregateId || row.aggregate_type !== input.aggregateType) {
          throw applicationError(
            "idempotency_conflict",
            "The idempotency key was reused for a different aggregate."
          );
        }

        return {
          aggregateId: input.aggregateId,
          aggregateType: input.aggregateType,
          replayed: true
        };
      }

      await input.operation(transaction);
      await transaction.query(
        "UPDATE work_item SET state = 'completed', lease_expires_at = NULL, " +
          "state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP WHERE work_item_id = $1",
        [receiptId]
      );

      return {
        aggregateId: input.aggregateId,
        aggregateType: input.aggregateType,
        replayed: false
      };
    });
  } catch (error) {
    throw mapDatabaseError(error);
  }
}
