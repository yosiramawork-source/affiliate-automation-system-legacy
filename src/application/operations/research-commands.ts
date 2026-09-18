import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";

export interface RecordResearchObservationInput {
  accountId: string;
  commissionAmount?: number;
  context: CommandContext;
  externalReference: string;
  mappingConfidence?: number;
  observationId: string;
  observedAt: string;
  offerId?: string;
  priceAmount?: number;
  productId?: string;
  rawReference: Record<string, unknown>;
  sourceType: string;
  stockStatus?: string;
}

function assertOptionalNonNegative(value: number | undefined, field: string): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
    throw applicationError("validation_error", field + " must be a non-negative number.");
  }
}

function assertObservedAt(value: string): void {
  if (Number.isNaN(Date.parse(value))) {
    throw applicationError("validation_error", "observedAt must be an ISO timestamp.");
  }
}

export async function recordResearchObservation(
  database: ApplicationDatabase,
  input: RecordResearchObservationInput
) {
  if (input.accountId !== input.context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the observation account.");
  }

  assertOptionalNonNegative(input.priceAmount, "priceAmount");
  assertOptionalNonNegative(input.commissionAmount, "commissionAmount");

  if (
    input.mappingConfidence !== undefined &&
    (!Number.isFinite(input.mappingConfidence) ||
      input.mappingConfidence < 0 ||
      input.mappingConfidence > 1)
  ) {
    throw applicationError("validation_error", "mappingConfidence must be between 0 and 1.");
  }

  assertObservedAt(input.observedAt);

  return executeIdempotentCommand(database, {
    aggregateId: input.observationId,
    aggregateType: "research_observation",
    context: input.context,
    operationName: "research_observation.record",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await transaction.query(
        "INSERT INTO research_observation (" +
          "observation_id, account_id, product_id, offer_id, source_type, external_reference, " +
          "price_amount, stock_status, commission_amount, raw_reference, observed_at, mapping_confidence" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::timestamptz, $12)",
        [
          input.observationId,
          input.accountId,
          input.productId ?? null,
          input.offerId ?? null,
          input.sourceType,
          input.externalReference,
          input.priceAmount ?? null,
          input.stockStatus ?? null,
          input.commissionAmount ?? null,
          JSON.stringify(input.rawReference),
          input.observedAt,
          input.mappingConfidence ?? null
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "research_observation.recorded",
        aggregateId: input.observationId,
        aggregateType: "research_observation",
        confidence: input.mappingConfidence,
        inputReference: {
          external_reference: input.externalReference,
          offer_id: input.offerId ?? null,
          product_id: input.productId ?? null,
          source_type: input.sourceType
        }
      });
    }
  });
}
