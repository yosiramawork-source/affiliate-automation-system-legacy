import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type {
  ApplicationDatabase,
  ApplicationTransaction
} from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";

const accountStatusTransitions: Record<string, readonly string[]> = {
  onboarding: ["active", "paused", "retired", "restricted", "degraded"],
  active: ["paused", "retired", "restricted", "degraded"],
  paused: ["active", "retired", "restricted", "degraded"],
  restricted: ["active", "paused", "retired", "degraded"],
  degraded: ["active", "paused", "retired", "restricted"],
  retired: []
};

export interface CreateAccountInput {
  automationMode: "human" | "assisted" | "automated";
  context: CommandContext;
  externalAccountReference: string;
  maturity: "new" | "learning" | "trusted" | "restricted" | "paused";
  platform: string;
  policyVersion: string;
  status: "onboarding" | "active" | "paused" | "retired" | "restricted" | "degraded";
}

export interface UpdateAccountConfigurationInput {
  accountId: string;
  audienceProfile: Record<string, unknown>;
  automationMode: "human" | "assisted" | "automated";
  context: CommandContext;
  credentialReference?: string;
  expectedVersion: number;
  locale?: string;
  maturity: "new" | "learning" | "trusted" | "restricted" | "paused";
  niche?: string;
  policyProfile: Record<string, unknown>;
  policyVersion: string;
  timezone?: string;
}

export interface TransitionAccountStatusInput {
  accountId: string;
  context: CommandContext;
  expectedState: string;
  expectedVersion: number;
  reasonCode?: string;
  targetState: string;
}

interface AccountForUpdate {
  audience_profile: unknown;
  automation_mode: unknown;
  maturity: unknown;
  niche: unknown;
  policy_profile: unknown;
  policy_version: unknown;
  state_version: unknown;
  status: unknown;
}

function readAccountVersion(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === "string" && /^\d+$/.test(value)) {
    return Number(value);
  }

  return undefined;
}

function assertAccountContext(accountId: string, context: CommandContext): void {
  if (accountId !== context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the account record.");
  }
}

function assertExpectedVersion(expectedVersion: number): void {
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    throw applicationError("validation_error", "The expected account version is invalid.");
  }
}

async function lockAccount(
  transaction: ApplicationTransaction,
  accountId: string
): Promise<AccountForUpdate> {
  const result = await transaction.query(
    "SELECT status, state_version::text AS state_version, niche, audience_profile, policy_profile, " +
      "policy_version, automation_mode, maturity FROM account WHERE account_id = $1 FOR UPDATE",
    [accountId]
  );
  const account = result.rows[0] as unknown as AccountForUpdate | undefined;

  if (account === undefined || typeof account.status !== "string") {
    throw applicationError("not_found", "The account was not found.");
  }

  return account;
}

export async function createAccount(database: ApplicationDatabase, input: CreateAccountInput) {
  if (input.context.accountId === "") {
    throw applicationError("validation_error", "The account identifier is required.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.context.accountId,
    aggregateType: "account",
    context: input.context,
    operationName: "account.create",
    payload: input,
    receiptAccountId: null,
    operation: async (transaction) => {
      await transaction.query(
        "INSERT INTO account (" +
          "account_id, platform, external_account_reference, policy_version, automation_mode, maturity, status" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [
          input.context.accountId,
          input.platform,
          input.externalAccountReference,
          input.policyVersion,
          input.automationMode,
          input.maturity,
          input.status
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "account.created",
        aggregateId: input.context.accountId,
        aggregateType: "account",
        inputReference: { platform: input.platform },
        stateTo: input.status
      });
    }
  });
}

export async function updateAccountConfiguration(
  database: ApplicationDatabase,
  input: UpdateAccountConfigurationInput
) {
  assertAccountContext(input.accountId, input.context);
  assertExpectedVersion(input.expectedVersion);

  return executeIdempotentCommand(database, {
    aggregateId: input.accountId,
    aggregateType: "account",
    context: input.context,
    operationName: "account.configuration.update",
    payload: input,
    operation: async (transaction) => {
      const current = await lockAccount(transaction, input.accountId);
      const currentVersion = readAccountVersion(current.state_version);

      if (currentVersion !== input.expectedVersion) {
        throw applicationError(
          "concurrency_conflict",
          "The account version does not match the expected version."
        );
      }

      const updated = await transaction.query(
        "UPDATE account SET niche = $1, audience_profile = $2::jsonb, locale = $3, timezone = $4, " +
          "policy_profile = $5::jsonb, policy_version = $6, automation_mode = $7, maturity = $8, " +
          "credential_reference = $9, state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE account_id = $10 AND state_version = $11 RETURNING state_version::text AS state_version",
        [
          input.niche ?? null,
          JSON.stringify(input.audienceProfile),
          input.locale ?? null,
          input.timezone ?? null,
          JSON.stringify(input.policyProfile),
          input.policyVersion,
          input.automationMode,
          input.maturity,
          input.credentialReference ?? null,
          input.accountId,
          input.expectedVersion
        ]
      );

      if (updated.rows.length === 0) {
        throw applicationError(
          "concurrency_conflict",
          "The account changed before it could be updated."
        );
      }

      await recordActivity(transaction, input.context, {
        activityType: "account.configuration.updated",
        aggregateId: input.accountId,
        aggregateType: "account",
        inputReference: {
          audience_profile: current.audience_profile,
          automation_mode: current.automation_mode,
          maturity: current.maturity,
          niche: current.niche,
          policy_profile: current.policy_profile,
          policy_version: current.policy_version
        },
        outputReference: {
          audience_profile: input.audienceProfile,
          automation_mode: input.automationMode,
          maturity: input.maturity,
          niche: input.niche ?? null,
          policy_profile: input.policyProfile,
          policy_version: input.policyVersion
        }
      });
    }
  });
}

export async function transitionAccountStatus(
  database: ApplicationDatabase,
  input: TransitionAccountStatusInput
) {
  assertAccountContext(input.accountId, input.context);
  assertExpectedVersion(input.expectedVersion);

  return executeIdempotentCommand(database, {
    aggregateId: input.accountId,
    aggregateType: "account",
    context: input.context,
    operationName: "account.status.transition",
    payload: input,
    operation: async (transaction) => {
      const current = await lockAccount(transaction, input.accountId);
      const currentStatus = typeof current.status === "string" ? current.status : undefined;
      const currentVersion = readAccountVersion(current.state_version);

      if (currentStatus !== input.expectedState) {
        throw applicationError("state_conflict", "The account is not in the expected state.");
      }

      if (currentVersion !== input.expectedVersion) {
        throw applicationError(
          "concurrency_conflict",
          "The account version does not match the expected version."
        );
      }

      if (!(accountStatusTransitions[currentStatus] ?? []).includes(input.targetState)) {
        throw applicationError("state_conflict", "The account transition is not allowed.");
      }

      const updated = await transaction.query(
        "UPDATE account SET status = $1, state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE account_id = $2 AND status = $3 AND state_version = $4 RETURNING state_version::text AS state_version",
        [input.targetState, input.accountId, input.expectedState, input.expectedVersion]
      );

      if (updated.rows.length === 0) {
        throw applicationError(
          "concurrency_conflict",
          "The account changed before it could transition."
        );
      }

      await recordActivity(transaction, input.context, {
        activityType: "account.status.transitioned",
        aggregateId: input.accountId,
        aggregateType: "account",
        reasonCode: input.reasonCode,
        stateFrom: input.expectedState,
        stateTo: input.targetState
      });
    }
  });
}
