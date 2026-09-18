import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount, ensureScopedOwnership } from "../ownership/account-scope.js";
import { validateAssetManifest, type AssetManifestEntry } from "../production/asset-manifest.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";
import { createDurableWorkItem } from "./durable-work-item.js";

type SupportedProductionMode = "assisted" | "human";

export interface CreateContentPackageInput {
  accountId: string;
  approvalResult: string;
  audienceSnapshot: Record<string, unknown>;
  brief: Record<string, unknown>;
  contentFeatures?: {
    angle?: string;
    awarenessState?: string;
    desire?: string;
    intendedFormat?: string;
    need?: string;
    painPoint?: string;
  };
  contentId: string;
  contentVersionId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  offerId: string;
  policySnapshot: Record<string, unknown>;
  productionMode: SupportedProductionMode;
  requiredDisclosures: string[];
  scriptData: Record<string, unknown>;
  selectionId: string;
  templateReference?: string;
  variantKey: string;
  versionNumber: number;
}

export interface RecordProducedContentInput {
  accountId: string;
  approvalResult: string;
  assetManifest: unknown;
  contentId: string;
  contentVersionId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  productionMode: SupportedProductionMode;
  productionValidation: Record<string, unknown>;
  sourceContentVersionId: string;
  versionNumber: number;
}

interface ContentVersionReference {
  content_id: unknown;
  status: unknown;
}

function requireNonEmptyObject(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).length === 0) {
    throw applicationError("validation_error", field + " must not be empty.");
  }
}

function requireNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw applicationError("validation_error", field + " is required.");
  }
}

function assertCommandAccount(accountId: string, context: CommandContext): void {
  if (accountId !== context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the content account.");
  }
}

function assertProductionMode(value: unknown): asserts value is SupportedProductionMode {
  if (value !== "human" && value !== "assisted") {
    throw applicationError("validation_error", "Automated production is not enabled for this MVP.");
  }
}

function assertPositiveVersion(versionNumber: unknown): asserts versionNumber is number {
  if (typeof versionNumber !== "number" || !Number.isInteger(versionNumber) || versionNumber < 1) {
    throw applicationError("validation_error", "The content version number must be positive.");
  }
}

function assertDisclosureList(values: unknown): asserts values is string[] {
  if (!Array.isArray(values) || values.some((value) => typeof value !== "string" || value.trim() === "")) {
    throw applicationError("validation_error", "requiredDisclosures must be an array of non-empty strings.");
  }
}

async function ensureSelectedSelection(
  transaction: ApplicationTransaction,
  input: Pick<CreateContentPackageInput, "accountId" | "selectionId">
): Promise<void> {
  const selection = await ensureScopedOwnership(
    transaction,
    "selection_decision",
    input.selectionId,
    input.accountId
  );
  if (selection.state !== "selected") {
    throw applicationError("business_blocked", "Content can be created only from a human-approved selection.");
  }
}

async function ensureContentVersionOwner(
  transaction: ApplicationTransaction,
  contentVersionId: string,
  accountId: string,
  contentId: string
): Promise<void> {
  const result = await transaction.query(
    "SELECT content_id::text AS content_id, status FROM content_version " +
      "WHERE content_version_id = $1 AND account_id = $2",
    [contentVersionId, accountId]
  );
  const storedContentId = result.rows[0] as unknown as ContentVersionReference | undefined;
  if (storedContentId?.content_id !== contentId) {
    throw applicationError("ownership_error", "The source content version is not available in this account.");
  }

  if (storedContentId.status !== "ready_for_production") {
    throw applicationError("state_conflict", "The source content version is not ready for production.");
  }
}

export async function createContentPackage(
  database: ApplicationDatabase,
  input: CreateContentPackageInput
) {
  assertCommandAccount(input.accountId, input.context);
  assertProductionMode(input.productionMode);
  assertPositiveVersion(input.versionNumber);
  requireNonEmptyString(input.approvalResult, "approvalResult");
  requireNonEmptyString(input.variantKey, "variantKey");
  requireNonEmptyObject(input.brief, "brief");
  requireNonEmptyObject(input.audienceSnapshot, "audienceSnapshot");
  requireNonEmptyObject(input.policySnapshot, "policySnapshot");
  requireNonEmptyObject(input.scriptData, "scriptData");
  assertDisclosureList(input.requiredDisclosures);

  return executeIdempotentCommand(database, {
    aggregateId: input.contentVersionId,
    aggregateType: "content_version",
    context: input.context,
    operationName: "content_package.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await ensureSelectedSelection(transaction, input);
      await transaction.query(
        "INSERT INTO content_unit (" +
          "content_id, selection_id, account_id, offer_id, variant_key, brief, audience_snapshot, " +
          "need, pain_point, desire, awareness_state, angle, intended_format, lifecycle_state" +
          ") VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, 'script_ready')",
        [
          input.contentId,
          input.selectionId,
          input.accountId,
          input.offerId,
          input.variantKey,
          JSON.stringify({ ...input.brief, policy_snapshot: input.policySnapshot }),
          JSON.stringify(input.audienceSnapshot),
          input.contentFeatures?.need ?? null,
          input.contentFeatures?.painPoint ?? null,
          input.contentFeatures?.desire ?? null,
          input.contentFeatures?.awarenessState ?? null,
          input.contentFeatures?.angle ?? null,
          input.contentFeatures?.intendedFormat ?? null
        ]
      );
      await transaction.query(
        "INSERT INTO content_version (" +
          "content_version_id, content_id, account_id, version_number, stage, status, script_data, " +
          "hook, cta, structure, visual_characteristics, asset_manifest, production_mode, approval_result" +
          ") VALUES ($1, $2, $3, $4, 'script', 'ready_for_production', $5::jsonb, $6, $7, $8::jsonb, " +
          "$9::jsonb, '[]'::jsonb, $10, $11)",
        [
          input.contentVersionId,
          input.contentId,
          input.accountId,
          input.versionNumber,
          JSON.stringify({
            ...input.scriptData,
            required_disclosures: input.requiredDisclosures,
            template_reference: input.templateReference ?? null
          }),
          input.contentFeatures?.angle ?? null,
          null,
          JSON.stringify({}),
          JSON.stringify({}),
          input.productionMode,
          input.approvalResult
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "content_package.created",
        aggregateId: input.contentVersionId,
        aggregateType: "content_version",
        inputReference: {
          content_id: input.contentId,
          policy_snapshot: input.policySnapshot,
          selection_id: input.selectionId,
          template_reference: input.templateReference ?? null
        },
        outputReference: { production_mode: input.productionMode, required_disclosures: input.requiredDisclosures },
        stateTo: "ready_for_production"
      });
      await createWorkflowHandoff(transaction, {
        aggregateId: input.contentVersionId,
        aggregateType: "content_version",
        context: input.context,
        contextSnapshotReference: input.contextSnapshotReference,
        eventType: "ContentReadyForProduction",
        idempotencyKey: input.context.idempotencyKey + ":handoff"
      });
      await createDurableWorkItem(transaction, {
        accountId: input.accountId,
        aggregateId: input.contentVersionId,
        aggregateType: "content_version",
        causationId: input.context.causationId,
        consumerOrOperation: "workflow.production.ContentProduction",
        correlationId: input.context.correlationId,
        idempotencyKey: input.context.idempotencyKey + ":production",
        itemType: "production",
        payload: {
          content_version_id: input.contentVersionId,
          production_mode: input.productionMode,
          required_disclosures: input.requiredDisclosures,
          template_reference: input.templateReference ?? null
        },
        policyVersion: input.context.policyVersion
      });
    }
  });
}

export async function recordProducedContent(
  database: ApplicationDatabase,
  input: RecordProducedContentInput
) {
  assertCommandAccount(input.accountId, input.context);
  assertProductionMode(input.productionMode);
  assertPositiveVersion(input.versionNumber);
  requireNonEmptyString(input.approvalResult, "approvalResult");
  requireNonEmptyObject(input.productionValidation, "productionValidation");
  if (input.contentVersionId === input.sourceContentVersionId) {
    throw applicationError("validation_error", "Produced content must use a new immutable content version ID.");
  }
  const manifest = validateAssetManifest(input.assetManifest);

  return executeIdempotentCommand(database, {
    aggregateId: input.contentVersionId,
    aggregateType: "content_version",
    context: input.context,
    operationName: "content_production.record",
    payload: { ...input, assetManifest: manifest },
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await ensureContentVersionOwner(
        transaction,
        input.sourceContentVersionId,
        input.accountId,
        input.contentId
      );
      await transaction.query(
        "INSERT INTO content_version (" +
          "content_version_id, content_id, account_id, version_number, stage, status, script_data, " +
          "structure, visual_characteristics, asset_manifest, production_mode, approval_result" +
          ") VALUES ($1, $2, $3, $4, 'production', 'awaiting_publish_policy_review', $5::jsonb, " +
          "'{}'::jsonb, $6::jsonb, $7::jsonb, $8, $9)",
        [
          input.contentVersionId,
          input.contentId,
          input.accountId,
          input.versionNumber,
          JSON.stringify({
            production_validation: input.productionValidation,
            source_content_version_id: input.sourceContentVersionId
          }),
          JSON.stringify({ asset_count: manifest.length }),
          JSON.stringify(manifest),
          input.productionMode,
          input.approvalResult
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "content_production.recorded",
        aggregateId: input.contentVersionId,
        aggregateType: "content_version",
        inputReference: {
          source_content_version_id: input.sourceContentVersionId,
          storage_keys: manifest.map((asset) => asset.storageKey)
        },
        outputReference: { asset_count: manifest.length, validation: input.productionValidation },
        stateTo: "awaiting_publish_policy_review"
      });
    }
  });
}
