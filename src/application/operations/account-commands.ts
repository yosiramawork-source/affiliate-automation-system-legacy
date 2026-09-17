import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";

export interface CreateAccountInput {
  automationMode: "human" | "assisted" | "automated";
  context: CommandContext;
  externalAccountReference: string;
  maturity: "new" | "learning" | "trusted" | "restricted" | "paused";
  platform: string;
  policyVersion: string;
  status: "onboarding" | "active" | "paused" | "retired" | "restricted" | "degraded";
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
