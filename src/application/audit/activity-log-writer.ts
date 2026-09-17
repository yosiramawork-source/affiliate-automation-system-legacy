import { randomUUID } from "node:crypto";

import type { ApplicationTransaction } from "../database/application-transaction.js";
import type { CommandContext } from "../commands/command-context.js";

export interface ActivityLogInput {
  activityType: string;
  aggregateId: string;
  aggregateType: string;
  confidence?: number;
  inputReference?: Record<string, unknown>;
  outputReference?: Record<string, unknown>;
  reasonCode?: string;
  stateFrom?: string;
  stateTo?: string;
}

export async function recordActivity(
  transaction: ApplicationTransaction,
  context: CommandContext,
  input: ActivityLogInput
): Promise<void> {
  await transaction.query(
    "INSERT INTO activity_log (" +
      "activity_id, account_id, aggregate_type, aggregate_id, activity_type, actor_type, " +
      "actor_reference, state_from, state_to, reason_code, policy_version, confidence, " +
      "input_reference, output_reference, correlation_id, causation_id" +
      ") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16)",
    [
      randomUUID(),
      context.accountId,
      input.aggregateType,
      input.aggregateId,
      input.activityType,
      context.actorType,
      context.actorReference ?? null,
      input.stateFrom ?? null,
      input.stateTo ?? null,
      input.reasonCode ?? null,
      context.policyVersion,
      input.confidence ?? null,
      JSON.stringify(input.inputReference ?? {}),
      JSON.stringify(input.outputReference ?? {}),
      context.correlationId,
      context.causationId ?? null
    ]
  );
}
