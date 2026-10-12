import { randomUUID } from "node:crypto";
import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";

export interface LinkTikTokAccountInput {
  accountId?: string;
  avatarUrl?: string;
  context: CommandContext;
  credentialReference: string;
  displayName?: string;
  openId: string;
}

export interface LinkTikTokAccountResult {
  accountId: string;
  created: boolean;
  credentialReference: string;
  openId: string;
}

export async function linkTikTokAccount(
  database: ApplicationDatabase,
  input: LinkTikTokAccountInput
): Promise<LinkTikTokAccountResult> {
  const targetAccountId = input.accountId || input.context.accountId || randomUUID();
  let resolvedAccountId = targetAccountId;
  let isCreated = false;

  const commandResult = await executeIdempotentCommand(database, {
    aggregateId: targetAccountId,
    aggregateType: "account",
    context: input.context,
    operationName: "account.tiktok.link",
    payload: input,
    receiptAccountId: null,
    operation: async (transaction) => {
      // Check if account already exists for this openId
      const existing = await transaction.query(
        "SELECT account_id::text AS account_id, state_version::text AS state_version FROM account " +
          "WHERE platform = $1 AND external_account_reference = $2 FOR UPDATE",
        ["tiktok", input.openId]
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0] as { account_id: string; state_version: string };
        const accId = row.account_id;
        const stateVersion = Number(row.state_version);

        // Guard against linking an already-linked TikTok account to a DIFFERENT internal account
        if (input.accountId && input.accountId !== accId) {
          throw applicationError(
            "state_conflict",
            `TikTok account ${input.openId} is already linked to account ${accId}. Cannot link to different account ${input.accountId}.`
          );
        }

        resolvedAccountId = accId;
        isCreated = false;

        await transaction.query(
          "UPDATE account SET credential_reference = $1, status = $2, " +
            "audience_profile = jsonb_set(COALESCE(audience_profile, '{}'::jsonb), '{displayName}', to_jsonb($3::text)), " +
            "state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
            "WHERE account_id = $4 AND state_version = $5",
          [input.credentialReference, "active", input.displayName ?? "", accId, stateVersion]
        );

        await recordActivity(transaction, input.context, {
          activityType: "account.tiktok.updated",
          aggregateId: accId,
          aggregateType: "account",
          inputReference: { credentialReference: input.credentialReference, openId: input.openId },
          stateTo: "active"
        });
        return;
      }

      isCreated = true;
      resolvedAccountId = targetAccountId;

      // Create new account record
      await transaction.query(
        "INSERT INTO account (" +
          "account_id, platform, external_account_reference, policy_version, automation_mode, maturity, " +
          "status, credential_reference, audience_profile, niche" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)",
        [
          targetAccountId,
          "tiktok",
          input.openId,
          "tiktok-v1",
          "assisted",
          "trusted",
          "active",
          input.credentialReference,
          JSON.stringify({ avatarUrl: input.avatarUrl ?? null, displayName: input.displayName ?? null }),
          "shopping"
        ]
      );

      await recordActivity(transaction, input.context, {
        activityType: "account.tiktok.created",
        aggregateId: targetAccountId,
        aggregateType: "account",
        inputReference: { credentialReference: input.credentialReference, openId: input.openId },
        stateTo: "active"
      });
    }
  });

  return {
    accountId: resolvedAccountId,
    created: isCreated && !commandResult.replayed,
    credentialReference: input.credentialReference,
    openId: input.openId
  };
}
