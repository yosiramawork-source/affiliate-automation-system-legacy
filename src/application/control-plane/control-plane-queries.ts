import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";

export interface AccountControlPlaneSnapshot {
  account: {
    accountId: string;
    automationMode: string;
    audienceProfile: Record<string, unknown>;
    maturity: string;
    niche: string | null;
    platform: string;
    policyProfile: Record<string, unknown>;
    policyVersion: string;
    stateVersion: number;
    status: string;
  };
  activity: Array<{
    activityId: string;
    activityType: string;
    occurredAt: string;
    reasonCode: string | null;
    stateFrom: string | null;
    stateTo: string | null;
  }>;
  workItems: Array<{
    attempts: number;
    consumerOrOperation: string;
    itemType: string;
    lastErrorClass: string | null;
    nextActionAt: string;
    state: string;
    stateVersion: number;
    workItemId: string;
  }>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && /^\d+$/.test(value)) {
    return Number(value);
  }

  throw applicationError("internal_error", "A control-plane record has an invalid shape.");
}

function asString(value: unknown): string {
  if (typeof value !== "string") {
    throw applicationError("internal_error", "A control-plane record has an invalid shape.");
  }

  return value;
}

export async function readAccountControlPlane(
  database: ApplicationDatabase,
  accountId: string,
  limit: number
): Promise<AccountControlPlaneSnapshot> {
  const accountResult = await database.query(
    "SELECT account_id::text AS account_id, platform, niche, audience_profile, policy_profile, " +
      "policy_version, automation_mode, maturity, status, state_version::text AS state_version " +
      "FROM account WHERE account_id = $1",
    [accountId]
  );
  const account = accountResult.rows[0];

  if (account === undefined) {
    throw applicationError("not_found", "The account was not found.");
  }

  const [workItemResult, activityResult] = await Promise.all([
    database.query(
      "SELECT work_item_id::text AS work_item_id, item_type, consumer_or_operation, state, " +
        "state_version::text AS state_version, attempts, next_action_at::text AS next_action_at, " +
        "last_error_class FROM work_item WHERE account_id = $1 " +
        "ORDER BY next_action_at ASC, created_at ASC LIMIT $2",
      [accountId, limit]
    ),
    database.query(
      "SELECT activity_id::text AS activity_id, activity_type, state_from, state_to, reason_code, " +
        "occurred_at::text AS occurred_at FROM activity_log WHERE account_id = $1 " +
        "ORDER BY occurred_at DESC LIMIT $2",
      [accountId, limit]
    )
  ]);

  return {
    account: {
      accountId: asString(account.account_id),
      platform: asString(account.platform),
      niche: asNullableString(account.niche),
      audienceProfile: asRecord(account.audience_profile),
      policyProfile: asRecord(account.policy_profile),
      policyVersion: asString(account.policy_version),
      automationMode: asString(account.automation_mode),
      maturity: asString(account.maturity),
      status: asString(account.status),
      stateVersion: asNumber(account.state_version)
    },
    workItems: workItemResult.rows.map((workItem) => ({
      workItemId: asString(workItem.work_item_id),
      itemType: asString(workItem.item_type),
      consumerOrOperation: asString(workItem.consumer_or_operation),
      state: asString(workItem.state),
      stateVersion: asNumber(workItem.state_version),
      attempts: asNumber(workItem.attempts),
      nextActionAt: asString(workItem.next_action_at),
      lastErrorClass: asNullableString(workItem.last_error_class)
    })),
    activity: activityResult.rows.map((activity) => ({
      activityId: asString(activity.activity_id),
      activityType: asString(activity.activity_type),
      stateFrom: asNullableString(activity.state_from),
      stateTo: asNullableString(activity.state_to),
      reasonCode: asNullableString(activity.reason_code),
      occurredAt: asString(activity.occurred_at)
    }))
  };
}
