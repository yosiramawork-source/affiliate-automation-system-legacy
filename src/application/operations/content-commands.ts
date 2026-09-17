import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";

export interface CreateContentUnitInput {
  accountId: string;
  audienceSnapshot?: Record<string, unknown>;
  brief?: Record<string, unknown>;
  context: CommandContext;
  contentId: string;
  lifecycleState: string;
  offerId: string;
  selectionId: string;
  variantKey: string;
}

export interface CreateContentVersionInput {
  accountId: string;
  approvalResult?: string;
  assetManifest?: Record<string, unknown>[];
  contentId: string;
  contentVersionId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  productionMode: "human" | "assisted" | "automated";
  scriptData?: Record<string, unknown>;
  stage: string;
  status: string;
  versionNumber: number;
}

function assertContextAccount(context: CommandContext, accountId: string): void {
  if (context.accountId !== accountId) {
    throw applicationError("ownership_error", "The command account does not match the aggregate account.");
  }
}

export async function createContentUnit(database: ApplicationDatabase, input: CreateContentUnitInput) {
  assertContextAccount(input.context, input.accountId);

  return executeIdempotentCommand(database, {
    aggregateId: input.contentId,
    aggregateType: "content_unit",
    context: input.context,
    operationName: "content_unit.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO content_unit (" +
          "content_id, selection_id, account_id, offer_id, variant_key, brief, audience_snapshot, lifecycle_state" +
          ") VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)",
        [
          input.contentId,
          input.selectionId,
          input.accountId,
          input.offerId,
          input.variantKey,
          JSON.stringify(input.brief ?? {}),
          JSON.stringify(input.audienceSnapshot ?? {}),
          input.lifecycleState
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "content_unit.created",
        aggregateId: input.contentId,
        aggregateType: "content_unit",
        inputReference: { selection_id: input.selectionId, offer_id: input.offerId },
        stateTo: input.lifecycleState
      });
    }
  });
}

export async function createContentVersion(
  database: ApplicationDatabase,
  input: CreateContentVersionInput
) {
  assertContextAccount(input.context, input.accountId);

  if (!Number.isInteger(input.versionNumber) || input.versionNumber < 1) {
    throw applicationError("validation_error", "The content version number must be positive.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.contentVersionId,
    aggregateType: "content_version",
    context: input.context,
    operationName: "content_version.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO content_version (" +
          "content_version_id, content_id, account_id, version_number, stage, status, script_data, " +
          "asset_manifest, production_mode, approval_result" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)",
        [
          input.contentVersionId,
          input.contentId,
          input.accountId,
          input.versionNumber,
          input.stage,
          input.status,
          JSON.stringify(input.scriptData ?? {}),
          JSON.stringify(input.assetManifest ?? []),
          input.productionMode,
          input.approvalResult ?? null
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "content_version.created",
        aggregateId: input.contentVersionId,
        aggregateType: "content_version",
        inputReference: { content_id: input.contentId, version_number: input.versionNumber },
        stateTo: input.status
      });

      if (input.status === "publishable") {
        await createWorkflowHandoff(transaction, {
          aggregateId: input.contentVersionId,
          aggregateType: "content_version",
          context: input.context,
          contextSnapshotReference: input.contextSnapshotReference,
          eventType: "ContentPublishable",
          idempotencyKey: input.context.idempotencyKey + ":handoff"
        });
      }
    }
  });
}
