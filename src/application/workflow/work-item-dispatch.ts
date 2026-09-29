import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import type { CommandContext } from "../commands/command-context.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { recordActivity } from "../audit/activity-log-writer.js";

export interface WorkItemDispatchPolicy {
  leaseDurationSeconds: number;
  maxAttempts: number;
  reclaimBatchSize: number;
}

export interface ClaimedWorkItem {
  aggregateId: string;
  aggregateType: string;
  attempts: number;
  consumerOrOperation: string;
  itemType: string;
  payload: Record<string, unknown>;
  stateVersion: number;
  workItemId: string;
}

export interface DispatchableAccount {
  accountId: string;
}

interface ClaimableWorkItemRow {
  aggregate_id: unknown;
  aggregate_type: unknown;
  attempts: unknown;
  consumer_or_operation: unknown;
  item_type: unknown;
  payload: unknown;
  state_version: unknown;
  state: unknown;
  work_item_id: unknown;
}

function stringValue(value: unknown): string {
  if (typeof value !== "string") {
    throw applicationError("internal_error", "A work item record has an invalid shape.");
  }

  return value;
}

function integerValue(value: unknown): number {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;

  if (!Number.isInteger(numeric)) {
    throw applicationError("internal_error", "A work item record has an invalid shape.");
  }

  return numeric;
}

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  throw applicationError("internal_error", "A work item record has an invalid shape.");
}

function claimedWorkItem(row: ClaimableWorkItemRow): ClaimedWorkItem {
  return {
    workItemId: stringValue(row.work_item_id),
    aggregateId: stringValue(row.aggregate_id),
    aggregateType: stringValue(row.aggregate_type),
    itemType: stringValue(row.item_type),
    consumerOrOperation: stringValue(row.consumer_or_operation),
    payload: objectValue(row.payload),
    attempts: integerValue(row.attempts),
    stateVersion: integerValue(row.state_version)
  };
}

export async function claimNextWorkItem(
  database: ApplicationDatabase,
  context: CommandContext,
  policy: WorkItemDispatchPolicy,
  consumerOrOperation?: string
): Promise<ClaimedWorkItem | undefined> {
  return database.withTransaction(async (transaction) => {
    await ensureActiveAccount(transaction, context.accountId);
    const consumerFilter =
      consumerOrOperation === undefined ? "" : "AND consumer_or_operation = $2 ";
    const candidateResult = await transaction.query(
      "SELECT work_item_id::text AS work_item_id, aggregate_id::text AS aggregate_id, aggregate_type, " +
        "item_type, consumer_or_operation, payload, state, attempts, state_version::text AS state_version " +
        "FROM work_item WHERE account_id = $1 AND state IN ('pending', 'retry_scheduled') " +
        "AND next_action_at <= CURRENT_TIMESTAMP " + consumerFilter +
        "ORDER BY priority DESC, next_action_at ASC, created_at ASC " +
        "FOR UPDATE SKIP LOCKED LIMIT 1",
      consumerOrOperation === undefined
        ? [context.accountId]
        : [context.accountId, consumerOrOperation]
    );
    const candidate = candidateResult.rows[0] as unknown as ClaimableWorkItemRow | undefined;

    if (candidate === undefined) {
      return undefined;
    }

    const item = claimedWorkItem(candidate);
    const update = await transaction.query(
      "UPDATE work_item SET state = 'leased', state_version = state_version + 1, attempts = attempts + 1, " +
        "lease_expires_at = CURRENT_TIMESTAMP + ($1 * INTERVAL '1 second'), updated_at = CURRENT_TIMESTAMP " +
        "WHERE work_item_id = $2 AND state_version = $3 RETURNING state_version::text AS state_version, attempts",
      [policy.leaseDurationSeconds, item.workItemId, item.stateVersion]
    );

    if (update.rows.length === 0) {
      throw applicationError("concurrency_conflict", "The work item changed before it could be claimed.");
    }

    await recordActivity(transaction, context, {
      activityType: "work_item.claimed",
      aggregateId: item.workItemId,
      aggregateType: "work_item",
      inputReference: { consumer_or_operation: item.consumerOrOperation },
      outputReference: { lease_duration_seconds: policy.leaseDurationSeconds },
      stateFrom: stringValue(candidate.state),
      stateTo: "leased"
    });

    return {
      ...item,
      attempts: integerValue(update.rows[0]?.attempts),
      stateVersion: integerValue(update.rows[0]?.state_version)
    };
  });
}

export async function listDispatchableAccounts(
  database: ApplicationDatabase,
  limit: number
): Promise<DispatchableAccount[]> {
  const result = await database.query(
    "SELECT account_id::text AS account_id FROM account WHERE status = 'active' AND EXISTS (" +
      "SELECT 1 FROM work_item WHERE work_item.account_id = account.account_id " +
      "AND work_item.state IN ('pending', 'retry_scheduled') AND work_item.next_action_at <= CURRENT_TIMESTAMP" +
      ") ORDER BY account_id ASC LIMIT $1",
    [limit]
  );

  return result.rows.map((row) => ({ accountId: stringValue(row.account_id) }));
}

export async function reclaimExpiredWorkItems(
  database: ApplicationDatabase,
  context: CommandContext,
  policy: WorkItemDispatchPolicy
): Promise<{ reclaimed: number; exhausted: number }> {
  return database.withTransaction(async (transaction) => {
    const expiredResult = await transaction.query(
      "SELECT work_item_id::text AS work_item_id, attempts, state_version::text AS state_version " +
        "FROM work_item WHERE account_id = $1 AND state = 'leased' AND lease_expires_at <= CURRENT_TIMESTAMP " +
        "ORDER BY lease_expires_at ASC FOR UPDATE SKIP LOCKED LIMIT $2",
      [context.accountId, policy.reclaimBatchSize]
    );
    let reclaimed = 0;
    let exhausted = 0;

    for (const row of expiredResult.rows) {
      const workItemId = stringValue(row.work_item_id);
      const attempts = integerValue(row.attempts);
      const stateVersion = integerValue(row.state_version);
      const targetState = attempts >= policy.maxAttempts ? "exception" : "retry_scheduled";
      const result = await transaction.query(
        "UPDATE work_item SET state = $1, state_version = state_version + 1, lease_expires_at = NULL, " +
          "next_action_at = CURRENT_TIMESTAMP, last_error_class = $2, updated_at = CURRENT_TIMESTAMP " +
          "WHERE work_item_id = $3 AND account_id = $4 AND state = 'leased' AND state_version = $5 " +
          "RETURNING work_item_id",
        [
          targetState,
          targetState === "exception" ? "terminal" : "retryable",
          workItemId,
          context.accountId,
          stateVersion
        ]
      );

      if (result.rows.length === 0) {
        throw applicationError("concurrency_conflict", "An expired work item changed before reclaim.");
      }

      if (targetState === "exception") {
        exhausted += 1;
      } else {
        reclaimed += 1;
      }

      await recordActivity(transaction, context, {
        activityType: "work_item.lease_reclaimed",
        aggregateId: workItemId,
        aggregateType: "work_item",
        reasonCode: targetState === "exception" ? "lease_expired_retry_cap" : "lease_expired",
        stateFrom: "leased",
        stateTo: targetState
      });
    }

    return { reclaimed, exhausted };
  });
}
