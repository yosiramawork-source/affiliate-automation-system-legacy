import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureScopedOwnership } from "../ownership/account-scope.js";
import { createDurableWorkItem } from "./durable-work-item.js";

export interface WorkItemRetryPolicy {
  maxAttempts: number;
  retryBaseDelaySeconds: number;
  retryMaxDelaySeconds: number;
}

export const defaultWorkItemRetryPolicy: WorkItemRetryPolicy = {
  maxAttempts: 5,
  retryBaseDelaySeconds: 30,
  retryMaxDelaySeconds: 3600
};

export type FailureClass =
  | "retryable"
  | "reconcile_first"
  | "terminal"
  | "business_blocked"
  | "partial"
  | "outcome_unknown";

export interface WorkItemTransitionInput {
  context: CommandContext;
  expectedState: string;
  expectedVersion: number;
  reasonCode?: string;
  workItemId: string;
}

export interface FailWorkItemInput extends WorkItemTransitionInput {
  failureClass: FailureClass;
  nextActionAt?: string;
}

export function nextRetryActionAt(
  attempts: number,
  policy: WorkItemRetryPolicy,
  now: Date = new Date(),
  random: () => number = Math.random
): string {
  const exponentialSeconds = Math.min(
    policy.retryMaxDelaySeconds,
    policy.retryBaseDelaySeconds * 2 ** Math.max(0, attempts - 1)
  );
  const jitteredSeconds = exponentialSeconds * (0.75 + random() * 0.5);

  return new Date(now.getTime() + Math.round(jitteredSeconds * 1000)).toISOString();
}

function targetStateForFailure(failureClass: FailureClass): string {
  switch (failureClass) {
    case "retryable":
    case "partial":
      return "retry_scheduled";
    case "business_blocked":
    case "reconcile_first":
    case "outcome_unknown":
      return "awaiting_human";
    case "terminal":
      return "exception";
  }
}

async function transitionWorkItem(
  transaction: ApplicationTransaction,
  input: WorkItemTransitionInput,
  targetState: string,
  extra: { lastErrorClass?: FailureClass; nextActionAt?: string } = {}
): Promise<void> {
  const current = await ensureScopedOwnership(
    transaction,
    "work_item",
    input.workItemId,
    input.context.accountId
  );

  if (current.state !== input.expectedState) {
    throw applicationError("state_conflict", "The work item is not in the expected state.");
  }

  if (current.stateVersion !== input.expectedVersion) {
    throw applicationError(
      "concurrency_conflict",
      "The work item version does not match the expected version."
    );
  }

  const update = await transaction.query(
    "UPDATE work_item SET state = $1, state_version = state_version + 1, " +
      "next_action_at = COALESCE($2::timestamptz, next_action_at), " +
      "lease_expires_at = CASE WHEN $1 = 'leased' THEN CURRENT_TIMESTAMP + INTERVAL '5 minutes' ELSE NULL END, " +
      "last_error_class = $3, updated_at = CURRENT_TIMESTAMP " +
      "WHERE work_item_id = $4 AND account_id = $5 AND state = $6 AND state_version = $7 " +
      "RETURNING state_version::text AS state_version",
    [
      targetState,
      extra.nextActionAt ?? null,
      extra.lastErrorClass ?? null,
      input.workItemId,
      input.context.accountId,
      input.expectedState,
      input.expectedVersion
    ]
  );

  if (update.rows.length === 0) {
    throw applicationError(
      "concurrency_conflict",
      "The work item changed before the transition could be applied."
    );
  }

  await recordActivity(transaction, input.context, {
    activityType: "work_item.transition",
    aggregateId: input.workItemId,
    aggregateType: "work_item",
    inputReference: { expected_state: input.expectedState, expected_version: input.expectedVersion },
    outputReference: { state: targetState },
    reasonCode: input.reasonCode,
    stateFrom: input.expectedState,
    stateTo: targetState
  });
}

export async function leaseWorkItem(
  database: ApplicationDatabase,
  input: WorkItemTransitionInput
) {
  if (input.expectedState !== "pending" && input.expectedState !== "retry_scheduled") {
    throw applicationError("validation_error", "Only pending work can be leased.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.workItemId,
    aggregateType: "work_item",
    context: input.context,
    operationName: "work_item.lease",
    payload: input,
    operation: async (transaction) => {
      await transitionWorkItem(transaction, input, "leased");
      await transaction.query(
        "UPDATE work_item SET attempts = attempts + 1 WHERE work_item_id = $1",
        [input.workItemId]
      );
    }
  });
}

export async function completeWorkItem(
  database: ApplicationDatabase,
  input: WorkItemTransitionInput
) {
  return executeIdempotentCommand(database, {
    aggregateId: input.workItemId,
    aggregateType: "work_item",
    context: input.context,
    operationName: "work_item.complete",
    payload: input,
    operation: (transaction) => transitionWorkItem(transaction, input, "completed")
  });
}

export async function failWorkItem(
  database: ApplicationDatabase,
  input: FailWorkItemInput,
  retryPolicy: WorkItemRetryPolicy = defaultWorkItemRetryPolicy
) {
  if (input.expectedState !== "leased") {
    throw applicationError("validation_error", "Only leased work can be failed.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.workItemId,
    aggregateType: "work_item",
    context: input.context,
    operationName: "work_item.fail",
    payload: input,
    operation: async (transaction) => {
      const attemptResult = await transaction.query(
        "SELECT attempts FROM work_item WHERE work_item_id = $1 AND account_id = $2",
        [input.workItemId, input.context.accountId]
      );
      const attempts = attemptResult.rows[0]?.attempts;
      const attemptCount =
        typeof attempts === "number" ? attempts : typeof attempts === "string" ? Number(attempts) : NaN;

      if (!Number.isInteger(attemptCount) || attemptCount < 0) {
        throw applicationError("not_found", "The requested work item was not found.");
      }

      const isRetryable = input.failureClass === "retryable" || input.failureClass === "partial";
      const retryCapped = isRetryable && attemptCount >= retryPolicy.maxAttempts;
      const targetState = retryCapped ? "exception" : targetStateForFailure(input.failureClass);
      const nextActionAt =
        isRetryable && !retryCapped
          ? input.nextActionAt ?? nextRetryActionAt(attemptCount, retryPolicy)
          : undefined;

      await transitionWorkItem(transaction, input, targetState, {
        lastErrorClass: retryCapped ? "terminal" : input.failureClass,
        nextActionAt
      });

      if (
        input.failureClass === "reconcile_first" ||
        input.failureClass === "outcome_unknown"
      ) {
        await createDurableWorkItem(transaction, {
          accountId: input.context.accountId,
          aggregateId: input.workItemId,
          aggregateType: "work_item",
          causationId: input.context.causationId,
          consumerOrOperation: "workflow.reconciliation",
          correlationId: input.context.correlationId,
          idempotencyKey: input.context.idempotencyKey + ":reconciliation",
          itemType: "reconciliation",
          payload: {
            failure_class: input.failureClass,
            work_item_id: input.workItemId
          },
          policyVersion: input.context.policyVersion
        });
      }
    }
  });
}
