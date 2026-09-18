import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";

type PublishingPolicyDecision = "approved" | "rejected";

export interface ReviewContentForPublishingInput {
  accountId: string;
  context: CommandContext;
  contentVersionId: string;
  contextSnapshotReference: string;
  decision: PublishingPolicyDecision;
  expectedStatus: "awaiting_publish_policy_review";
  expectedVersion: number;
  reviewEvidence: Record<string, unknown>;
  reviewerReference: string;
}

interface ContentVersionForReview {
  account_id: unknown;
  state_version: unknown;
  status: unknown;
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

function assertHumanReviewer(context: CommandContext, reviewerReference: string): void {
  if (context.actorType !== "human" || context.actorReference !== reviewerReference) {
    throw applicationError("business_blocked", "Publishing policy review requires the named human reviewer.");
  }
}

async function lockContentVersion(
  transaction: ApplicationTransaction,
  contentVersionId: string,
  accountId: string
): Promise<{ status: string; stateVersion: number }> {
  const result = await transaction.query(
    "SELECT account_id::text AS account_id, status, state_version::text AS state_version " +
      "FROM content_version WHERE content_version_id = $1 FOR UPDATE",
    [contentVersionId]
  );
  const row = result.rows[0] as unknown as ContentVersionForReview | undefined;
  const owner = typeof row?.account_id === "string" ? row.account_id : undefined;
  const status = typeof row?.status === "string" ? row.status : undefined;
  const stateVersion = readVersion(row?.state_version);

  if (owner === undefined || status === undefined || stateVersion === undefined) {
    throw applicationError("not_found", "The content version was not found.");
  }

  if (owner !== accountId) {
    throw applicationError("ownership_error", "The content version belongs to another account.");
  }

  return { status, stateVersion };
}

export async function reviewContentForPublishing(
  database: ApplicationDatabase,
  input: ReviewContentForPublishingInput
) {
  if (input.accountId !== input.context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the content account.");
  }
  if (input.decision !== "approved" && input.decision !== "rejected") {
    throw applicationError("validation_error", "The publishing policy decision is not supported.");
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw applicationError("validation_error", "The expected content version is invalid.");
  }
  requireNonEmptyString(input.reviewerReference, "reviewerReference");
  assertHumanReviewer(input.context, input.reviewerReference);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyObject(input.reviewEvidence, "reviewEvidence");

  return executeIdempotentCommand(database, {
    aggregateId: input.contentVersionId,
    aggregateType: "content_version",
    context: input.context,
    operationName: "content_publish_policy.review",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      const current = await lockContentVersion(transaction, input.contentVersionId, input.accountId);
      if (current.status !== input.expectedStatus) {
        throw applicationError("state_conflict", "The content version is not awaiting publishing policy review.");
      }
      if (current.stateVersion !== input.expectedVersion) {
        throw applicationError("concurrency_conflict", "The content version changed before review.");
      }

      const targetStatus = input.decision === "approved" ? "publishable" : "blocked";
      const updated = await transaction.query(
        "UPDATE content_version SET status = $1, state_version = state_version + 1 " +
          "WHERE content_version_id = $2 AND account_id = $3 AND status = $4 AND state_version = $5 " +
          "RETURNING state_version::text AS state_version",
        [targetStatus, input.contentVersionId, input.accountId, input.expectedStatus, input.expectedVersion]
      );
      if (updated.rows.length === 0) {
        throw applicationError("concurrency_conflict", "The content version changed before review.");
      }

      await recordActivity(transaction, input.context, {
        activityType: "content_publish_policy.reviewed",
        aggregateId: input.contentVersionId,
        aggregateType: "content_version",
        inputReference: { expected_status: input.expectedStatus, expected_version: input.expectedVersion },
        outputReference: {
          decision: input.decision,
          review_evidence: input.reviewEvidence,
          reviewer_reference: input.reviewerReference
        },
        stateFrom: input.expectedStatus,
        stateTo: targetStatus
      });

      if (targetStatus === "publishable") {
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
