import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";
import { createDurableWorkItem } from "./durable-work-item.js";

export interface CreateAssistedPublicationInput {
  accountId: string;
  contentVersionId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  platform: string;
  publicationId: string;
  publishInstanceKey: string;
}

interface ConfirmAssistedPublicationInputBase {
  accountId: string;
  confirmationEvidence: Record<string, unknown>;
  context: CommandContext;
  contextSnapshotReference: string;
  expectedState: "awaiting_human_action" | "publishing";
  expectedVersion: number;
  externalPostId?: string;
  outcomeReason?: string;
  publicationId: string;
  publicationUrl?: string;
  publishedAt: string;
  reviewerReference: string;
}

export interface ConfirmAssistedPublicationInput extends ConfirmAssistedPublicationInputBase {}

export interface ReconcileAssistedPublicationInput {
  accountId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  expectedState: "outcome_unknown";
  expectedVersion: number;
  externalPostId?: string;
  outcomeReason?: string;
  publicationId: string;
  publicationUrl?: string;
  reconciliationEvidence: Record<string, unknown>;
  reviewerReference: string;
  targetState: "published" | "failed_terminal" | "removed_or_unavailable";
  verifiedAt: string;
}

interface ContentForPublication {
  account_id: unknown;
  asset_manifest: unknown;
  platform: unknown;
  status: unknown;
}

interface PublicationForConfirmation {
  account_id: unknown;
  mode: unknown;
  state: unknown;
  state_version: unknown;
}

function readVersion(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === "string" && /^\d+$/.test(value)) {
    return Number(value);
  }

  return undefined;
}

function readJsonArray(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function requireNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw applicationError("validation_error", field + " is required.");
  }
}

function requireNonEmptyObject(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).length === 0) {
    throw applicationError("validation_error", field + " must not be empty.");
  }
}

function requireIsoTimestamp(value: unknown, field: string): asserts value is string {
  requireNonEmptyString(value, field);
  if (Number.isNaN(Date.parse(value))) {
    throw applicationError("validation_error", field + " must be an ISO timestamp.");
  }
}

function assertExpectedVersion(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw applicationError("validation_error", "The expected publication version is invalid.");
  }
}

function assertExternalReference(externalPostId: string | undefined, publicationUrl: string | undefined): void {
  if (externalPostId === undefined && publicationUrl === undefined) {
    throw applicationError("validation_error", "An external post ID or publication URL is required.");
  }
}

function assertHumanReviewer(context: CommandContext, reviewerReference: string): void {
  if (context.actorType !== "human" || context.actorReference !== reviewerReference) {
    throw applicationError("business_blocked", "Publication confirmation requires the named human reviewer.");
  }
}

async function lockPublishableContent(
  transaction: ApplicationTransaction,
  input: CreateAssistedPublicationInput
): Promise<void> {
  const result = await transaction.query(
    "SELECT cv.account_id::text AS account_id, cv.status, cv.asset_manifest, a.platform " +
      "FROM content_version cv JOIN account a ON a.account_id = cv.account_id " +
      "WHERE cv.content_version_id = $1 FOR UPDATE",
    [input.contentVersionId]
  );
  const content = result.rows[0] as unknown as ContentForPublication | undefined;
  if (typeof content?.account_id !== "string" || typeof content.status !== "string") {
    throw applicationError("not_found", "The content version was not found.");
  }
  if (content.account_id !== input.accountId) {
    throw applicationError("ownership_error", "The content version belongs to another account.");
  }
  if (content.status !== "publishable") {
    throw applicationError("business_blocked", "The content version is not approved for publishing.");
  }
  if (content.platform !== input.platform) {
    throw applicationError("business_blocked", "The publication platform does not match the account platform.");
  }
  if ((readJsonArray(content.asset_manifest) ?? []).length === 0) {
    throw applicationError("business_blocked", "The content version has no publishable asset manifest.");
  }
}

async function lockPublication(
  transaction: ApplicationTransaction,
  publicationId: string,
  accountId: string
): Promise<{ mode: string; state: string; stateVersion: number }> {
  const result = await transaction.query(
    "SELECT account_id::text AS account_id, mode, state, state_version::text AS state_version " +
      "FROM publication WHERE publication_id = $1 FOR UPDATE",
    [publicationId]
  );
  const publication = result.rows[0] as unknown as PublicationForConfirmation | undefined;
  const owner = typeof publication?.account_id === "string" ? publication.account_id : undefined;
  const mode = typeof publication?.mode === "string" ? publication.mode : undefined;
  const state = typeof publication?.state === "string" ? publication.state : undefined;
  const stateVersion = readVersion(publication?.state_version);
  if (owner === undefined || mode === undefined || state === undefined || stateVersion === undefined) {
    throw applicationError("not_found", "The publication was not found.");
  }
  if (owner !== accountId) {
    throw applicationError("ownership_error", "The publication belongs to another account.");
  }
  if (mode !== "assisted") {
    throw applicationError("business_blocked", "Only assisted publications are supported by this MVP.");
  }

  return { mode, state, stateVersion };
}

async function transitionWithPublishEvidence(
  transaction: ApplicationTransaction,
  input: ConfirmAssistedPublicationInputBase | ReconcileAssistedPublicationInput,
  targetState: "published" | "failed_terminal" | "removed_or_unavailable",
  evidence: Record<string, unknown>,
  timestamp: string,
  activityType: string
): Promise<void> {
  const current = await lockPublication(transaction, input.publicationId, input.accountId);
  if (current.state !== input.expectedState) {
    throw applicationError("state_conflict", "The publication is not in the expected state.");
  }
  if (current.stateVersion !== input.expectedVersion) {
    throw applicationError("concurrency_conflict", "The publication changed before confirmation.");
  }
  if (targetState === "published") {
    assertExternalReference(input.externalPostId, input.publicationUrl);
  }

  const update = await transaction.query(
    "UPDATE publication SET state = $1, external_post_id = COALESCE($2, external_post_id), " +
      "publication_url = COALESCE($3, publication_url), published_at = CASE WHEN $1 = 'published' THEN $4::timestamptz ELSE published_at END, " +
      "outcome_reason = $5, state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
      "WHERE publication_id = $6 AND account_id = $7 AND state = $8 AND state_version = $9 " +
      "RETURNING state_version::text AS state_version",
    [
      targetState,
      input.externalPostId ?? null,
      input.publicationUrl ?? null,
      timestamp,
      input.outcomeReason ?? null,
      input.publicationId,
      input.accountId,
      input.expectedState,
      input.expectedVersion
    ]
  );
  if (update.rows.length === 0) {
    throw applicationError("concurrency_conflict", "The publication changed before confirmation.");
  }

  await recordActivity(transaction, input.context, {
    activityType,
    aggregateId: input.publicationId,
    aggregateType: "publication",
    inputReference: { expected_state: input.expectedState, expected_version: input.expectedVersion },
    outputReference: {
      evidence,
      external_post_id: input.externalPostId ?? null,
      publication_url: input.publicationUrl ?? null,
      reviewer_reference: input.reviewerReference,
      target_state: targetState
    },
    reasonCode: input.outcomeReason,
    stateFrom: input.expectedState,
    stateTo: targetState
  });

  if (targetState === "published") {
    await createWorkflowHandoff(transaction, {
      aggregateId: input.publicationId,
      aggregateType: "publication",
      context: input.context,
      contextSnapshotReference: input.contextSnapshotReference,
      eventType: "PostPublished",
      idempotencyKey: input.context.idempotencyKey + ":handoff"
    });
  }
}

export async function createAssistedPublication(
  database: ApplicationDatabase,
  input: CreateAssistedPublicationInput
) {
  if (input.accountId !== input.context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the publication account.");
  }
  requireNonEmptyString(input.platform, "platform");
  requireNonEmptyString(input.publishInstanceKey, "publishInstanceKey");
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");

  return executeIdempotentCommand(database, {
    aggregateId: input.publicationId,
    aggregateType: "publication",
    context: input.context,
    operationName: "publication.assisted.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await lockPublishableContent(transaction, input);
      await transaction.query(
        "INSERT INTO publication (" +
          "publication_id, account_id, content_version_id, platform, publish_instance_key, mode, state" +
          ") VALUES ($1, $2, $3, $4, $5, 'assisted', 'planned')",
        [
          input.publicationId,
          input.accountId,
          input.contentVersionId,
          input.platform,
          input.publishInstanceKey
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "publication.assisted_intent_created",
        aggregateId: input.publicationId,
        aggregateType: "publication",
        inputReference: { content_version_id: input.contentVersionId, platform: input.platform },
        stateTo: "planned"
      });
      await createDurableWorkItem(transaction, {
        accountId: input.accountId,
        aggregateId: input.publicationId,
        aggregateType: "publication",
        causationId: input.context.causationId,
        consumerOrOperation: "workflow.publishing.AssistedManualConfirmation",
        correlationId: input.context.correlationId,
        idempotencyKey: input.context.idempotencyKey + ":manual-confirmation",
        itemType: "publication_confirmation",
        payload: {
          content_version_id: input.contentVersionId,
          publication_id: input.publicationId,
          publish_instance_key: input.publishInstanceKey
        },
        policyVersion: input.context.policyVersion
      });
    }
  });
}

export async function confirmAssistedPublication(
  database: ApplicationDatabase,
  input: ConfirmAssistedPublicationInput
) {
  if (input.accountId !== input.context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the publication account.");
  }
  assertExpectedVersion(input.expectedVersion);
  requireNonEmptyString(input.reviewerReference, "reviewerReference");
  assertHumanReviewer(input.context, input.reviewerReference);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireIsoTimestamp(input.publishedAt, "publishedAt");
  requireNonEmptyObject(input.confirmationEvidence, "confirmationEvidence");

  return executeIdempotentCommand(database, {
    aggregateId: input.publicationId,
    aggregateType: "publication",
    context: input.context,
    operationName: "publication.assisted.confirm",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await transitionWithPublishEvidence(
        transaction,
        input,
        "published",
        input.confirmationEvidence,
        input.publishedAt,
        "publication.assisted_confirmed"
      );
    }
  });
}

export async function reconcileAssistedPublication(
  database: ApplicationDatabase,
  input: ReconcileAssistedPublicationInput
) {
  if (input.accountId !== input.context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the publication account.");
  }
  assertExpectedVersion(input.expectedVersion);
  requireNonEmptyString(input.reviewerReference, "reviewerReference");
  assertHumanReviewer(input.context, input.reviewerReference);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireIsoTimestamp(input.verifiedAt, "verifiedAt");
  requireNonEmptyObject(input.reconciliationEvidence, "reconciliationEvidence");

  return executeIdempotentCommand(database, {
    aggregateId: input.publicationId,
    aggregateType: "publication",
    context: input.context,
    operationName: "publication.assisted.reconcile",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await transitionWithPublishEvidence(
        transaction,
        input,
        input.targetState,
        input.reconciliationEvidence,
        input.verifiedAt,
        "publication.assisted_reconciled"
      );
    }
  });
}
