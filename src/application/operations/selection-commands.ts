import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";

const selectionStates = new Set([
  "candidate",
  "evaluated",
  "selected",
  "consumed",
  "rejected",
  "expired",
  "blocked"
]);

export interface CreateSelectionDecisionInput {
  confidence: number;
  context: CommandContext;
  contextSnapshotReference: string;
  evidenceSnapshot?: Record<string, unknown>[];
  offerId: string;
  reviewerReference?: string;
  rubricVersion: string;
  score: number;
  selectionCycleKey: string;
  selectionId: string;
  state: string;
}

export async function createSelectionDecision(
  database: ApplicationDatabase,
  input: CreateSelectionDecisionInput
) {
  if (
    !Number.isFinite(input.score) ||
    !Number.isFinite(input.confidence) ||
    input.confidence < 0 ||
    input.confidence > 1 ||
    !selectionStates.has(input.state)
  ) {
    throw applicationError("validation_error", "The selection command contains an invalid value.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.selectionId,
    aggregateType: "selection_decision",
    context: input.context,
    operationName: "selection.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO selection_decision (" +
          "selection_id, account_id, offer_id, selection_cycle_key, score, rubric_version, " +
          "evidence_snapshot, confidence, state, reviewer_reference" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)",
        [
          input.selectionId,
          input.context.accountId,
          input.offerId,
          input.selectionCycleKey,
          input.score,
          input.rubricVersion,
          JSON.stringify(input.evidenceSnapshot ?? []),
          input.confidence,
          input.state,
          input.reviewerReference ?? null
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "selection.created",
        aggregateId: input.selectionId,
        aggregateType: "selection_decision",
        confidence: input.confidence,
        inputReference: { offer_id: input.offerId, rubric_version: input.rubricVersion },
        stateTo: input.state
      });

      if (input.state === "selected") {
        await createWorkflowHandoff(transaction, {
          aggregateId: input.selectionId,
          aggregateType: "selection_decision",
          context: input.context,
          contextSnapshotReference: input.contextSnapshotReference,
          eventType: "SelectionAccepted",
          idempotencyKey: input.context.idempotencyKey + ":handoff"
        });
      }
    }
  });
}
