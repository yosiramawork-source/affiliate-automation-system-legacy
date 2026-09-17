import { randomUUID } from "node:crypto";

import type { ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { requestFingerprint } from "../commands/command-context.js";

export interface DurableWorkItemInput {
  accountId?: string;
  aggregateId: string;
  aggregateType: string;
  causationId?: string;
  consumerOrOperation: string;
  correlationId: string;
  idempotencyKey: string;
  idempotencyPayload?: Record<string, unknown>;
  itemType: string;
  payload: Record<string, unknown>;
  policyVersion?: string;
  workItemId?: string;
}

export interface DurableWorkItemResult {
  payload: Record<string, unknown>;
  replayed: boolean;
  workItemId: string;
}

function readStoredPayload(payload: unknown): Record<string, unknown> | undefined {
  try {
    const value =
      typeof payload === "string" ? (JSON.parse(payload) as Record<string, unknown>) : payload;

    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function getStoredFingerprint(payload: unknown): string | undefined {
  const fingerprint = readStoredPayload(payload)?.request_fingerprint;
  return typeof fingerprint === "string" ? fingerprint : undefined;
}

function getStoredBody(payload: unknown): Record<string, unknown> | undefined {
  const body = readStoredPayload(payload)?.body;
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : undefined;
}

export async function createDurableWorkItem(
  transaction: ApplicationTransaction,
  input: DurableWorkItemInput
): Promise<DurableWorkItemResult> {
  const workItemId = input.workItemId ?? randomUUID();
  const fingerprint = requestFingerprint(input.idempotencyPayload ?? input.payload);
  const result = await transaction.query(
    "INSERT INTO work_item (" +
      "work_item_id, account_id, item_type, aggregate_type, aggregate_id, " +
      "consumer_or_operation, idempotency_key, state, next_action_at, payload, " +
      "payload_schema_version, policy_version, correlation_id, causation_id" +
      ") VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', CURRENT_TIMESTAMP, " +
      "$8::jsonb, 1, $9, $10, $11) " +
      "ON CONFLICT (consumer_or_operation, idempotency_key) DO NOTHING " +
      "RETURNING work_item_id::text AS work_item_id",
    [
      workItemId,
      input.accountId ?? null,
      input.itemType,
      input.aggregateType,
      input.aggregateId,
      input.consumerOrOperation,
      input.idempotencyKey,
      JSON.stringify({ request_fingerprint: fingerprint, body: input.payload }),
      input.policyVersion ?? null,
      input.correlationId,
      input.causationId ?? null
    ]
  );

  if (result.rows.length > 0) {
    return { workItemId, replayed: false, payload: input.payload };
  }

  const existing = await transaction.query(
    "SELECT work_item_id::text AS work_item_id, payload FROM work_item " +
      "WHERE consumer_or_operation = $1 AND idempotency_key = $2 FOR UPDATE",
    [input.consumerOrOperation, input.idempotencyKey]
  );
  const row = existing.rows[0];
  const existingId = typeof row?.work_item_id === "string" ? row.work_item_id : undefined;

  const storedBody = getStoredBody(row?.payload);
  if (
    existingId === undefined ||
    getStoredFingerprint(row?.payload) !== fingerprint ||
    storedBody === undefined
  ) {
    throw applicationError(
      "idempotency_conflict",
      "The idempotency key was reused for a different work item."
    );
  }

  return { workItemId: existingId, replayed: true, payload: storedBody };
}
