import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount, ensureScopedOwnership } from "../ownership/account-scope.js";
import { createDurableWorkItem } from "./durable-work-item.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";

export const publicationTransitions: Record<string, readonly string[]> = {
  planned: ["ready_to_publish"],
  ready_to_publish: ["awaiting_human_action", "publishing"],
  awaiting_human_action: ["ready_to_publish"],
  publishing: ["published", "awaiting_human_action", "failed_retryable", "failed_terminal", "outcome_unknown"],
  failed_retryable: ["ready_to_publish"],
  published: ["tracking", "removed_or_unavailable"],
  outcome_unknown: ["published", "awaiting_human_action", "failed_terminal", "removed_or_unavailable"],
  tracking: [],
  failed_terminal: [],
  removed_or_unavailable: []
};

export interface CreatePublicationInput {
  accountId: string;
  contentVersionId: string;
  context: CommandContext;
  mode: "human" | "assisted" | "automated";
  platform: string;
  publicationId: string;
  publishInstanceKey: string;
  state: string;
}

export interface TransitionPublicationInput {
  context: CommandContext;
  contextSnapshotReference: string;
  expectedState: string;
  expectedVersion: number;
  publicationId: string;
  reasonCode?: string;
  targetState: string;
}

function assertContextAccount(context: CommandContext, accountId: string): void {
  if (context.accountId !== accountId) {
    throw applicationError("ownership_error", "The command account does not match the publication account.");
  }
}

export async function createPublication(database: ApplicationDatabase, input: CreatePublicationInput) {
  assertContextAccount(input.context, input.accountId);
  if (publicationTransitions[input.state] === undefined) {
    throw applicationError("validation_error", "The publication state is not supported.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.publicationId,
    aggregateType: "publication",
    context: input.context,
    operationName: "publication.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO publication (" +
          "publication_id, account_id, content_version_id, platform, publish_instance_key, mode, state" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [
          input.publicationId,
          input.accountId,
          input.contentVersionId,
          input.platform,
          input.publishInstanceKey,
          input.mode,
          input.state
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "publication.created",
        aggregateId: input.publicationId,
        aggregateType: "publication",
        inputReference: { content_version_id: input.contentVersionId, platform: input.platform },
        stateTo: input.state
      });
    }
  });
}

async function transitionPublication(
  transaction: ApplicationTransaction,
  input: TransitionPublicationInput
): Promise<void> {
  const current = await ensureScopedOwnership(
    transaction,
    "publication",
    input.publicationId,
    input.context.accountId
  );
  const allowed = publicationTransitions[current.state] ?? [];

  if (current.state !== input.expectedState) {
    throw applicationError("state_conflict", "The publication is not in the expected state.");
  }

  if (current.stateVersion !== input.expectedVersion) {
    throw applicationError(
      "concurrency_conflict",
      "The publication version does not match the expected version."
    );
  }

  if (!allowed.includes(input.targetState)) {
    if (current.state === "outcome_unknown" && input.targetState === "publishing") {
      throw applicationError(
        "reconcile_required",
        "An unknown publication outcome must be reconciled before retry."
      );
    }
    throw applicationError("state_conflict", "The publication transition is not allowed.");
  }

  const update = await transaction.query(
    "UPDATE publication SET state = $1, state_version = state_version + 1, " +
      "updated_at = CURRENT_TIMESTAMP WHERE publication_id = $2 AND account_id = $3 " +
      "AND state = $4 AND state_version = $5 RETURNING state_version::text AS state_version",
    [
      input.targetState,
      input.publicationId,
      input.context.accountId,
      input.expectedState,
      input.expectedVersion
    ]
  );

  if (update.rows.length === 0) {
    throw applicationError(
      "concurrency_conflict",
      "The publication changed before the transition could be applied."
    );
  }

  await recordActivity(transaction, input.context, {
    activityType: "publication.transition",
    aggregateId: input.publicationId,
    aggregateType: "publication",
    inputReference: { expected_state: input.expectedState, expected_version: input.expectedVersion },
    outputReference: { state: input.targetState },
    reasonCode: input.reasonCode,
    stateFrom: input.expectedState,
    stateTo: input.targetState
  });

  if (input.targetState === "published") {
    await createWorkflowHandoff(transaction, {
      aggregateId: input.publicationId,
      aggregateType: "publication",
      context: input.context,
      contextSnapshotReference: input.contextSnapshotReference,
      eventType: "PostPublished",
      idempotencyKey: input.context.idempotencyKey + ":handoff"
    });
  }

  if (input.targetState === "outcome_unknown") {
    await createDurableWorkItem(transaction, {
      accountId: input.context.accountId,
      aggregateId: input.publicationId,
      aggregateType: "publication",
      causationId: input.context.causationId,
      consumerOrOperation: "workflow.reconciliation",
      correlationId: input.context.correlationId,
      idempotencyKey: input.context.idempotencyKey + ":reconciliation",
      itemType: "reconciliation",
      payload: { publication_id: input.publicationId, state: "outcome_unknown" },
      policyVersion: input.context.policyVersion
    });
  }
}

export async function transitionPublicationCommand(
  database: ApplicationDatabase,
  input: TransitionPublicationInput
) {
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw applicationError("validation_error", "The expected publication version is invalid.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.publicationId,
    aggregateType: "publication",
    context: input.context,
    operationName: "publication.transition",
    payload: input,
    operation: (transaction) => transitionPublication(transaction, input)
  });
}
