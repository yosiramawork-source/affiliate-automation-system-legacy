import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import {
  requireInteger,
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import { applicationError } from "../../application/errors/application-errors.js";
import type { AccessConfig } from "../../config/runtime.js";
import { requireInternalAccess } from "./internal-access.js";

function routeContext(body: Record<string, unknown>, requestId: string, accountId: string) {
  const context = validateCommandContext({ ...requireObject(body.context, "body.context"), requestId });
  if (context.accountId !== accountId) {
    throw applicationError("ownership_error", "The route account does not match the command account.");
  }

  return context;
}

function routeHumanContext(
  body: Record<string, unknown>,
  requestId: string,
  accountId: string,
  reviewerReference: string
) {
  const context = routeContext(body, requestId, accountId);
  if (context.actorType !== "human" || context.actorReference !== reviewerReference) {
    throw applicationError("business_blocked", "The named reviewer must be the human command actor.");
  }

  return context;
}

function requireReviewDecision(value: unknown): "approved" | "rejected" {
  if (value !== "approved" && value !== "rejected") {
    throw applicationError("validation_error", "body.decision is not supported.");
  }

  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : requireNonEmptyString(value, field);
}

function requireConfirmationState(value: unknown): "awaiting_human_action" | "publishing" {
  if (value !== "awaiting_human_action" && value !== "publishing") {
    throw applicationError("validation_error", "body.expectedState is not supported.");
  }

  return value;
}

function requireReconciliationTarget(value: unknown): "published" | "failed_terminal" | "removed_or_unavailable" {
  if (value !== "published" && value !== "failed_terminal" && value !== "removed_or_unavailable") {
    throw applicationError("validation_error", "body.targetState is not supported.");
  }

  return value;
}

export function registerPublishingCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post("/v1/commands/content-versions/:contentVersionId/publish-policy-reviews", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(body.accountId, "body.accountId");
    const reviewerReference = requireNonEmptyString(body.reviewerReference, "body.reviewerReference");
    const result = await commands.content.reviewForPublishing({
      accountId,
      context: routeHumanContext(body, request.id, accountId, reviewerReference),
      contentVersionId: requireUuid(params.contentVersionId, "params.contentVersionId"),
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      decision: requireReviewDecision(body.decision),
      expectedStatus: "awaiting_publish_policy_review",
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      reviewEvidence: requireObject(body.reviewEvidence, "body.reviewEvidence"),
      reviewerReference
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/commands/assisted-publications", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const accountId = requireUuid(body.accountId, "body.accountId");
    const result = await commands.publication.createAssisted({
      accountId,
      contentVersionId: requireUuid(body.contentVersionId, "body.contentVersionId"),
      context: routeContext(body, request.id, accountId),
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      platform: requireNonEmptyString(body.platform, "body.platform"),
      publicationId: requireUuid(body.publicationId, "body.publicationId"),
      publishInstanceKey: requireNonEmptyString(body.publishInstanceKey, "body.publishInstanceKey")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/commands/assisted-publications/:publicationId/confirmations", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(body.accountId, "body.accountId");
    const reviewerReference = requireNonEmptyString(body.reviewerReference, "body.reviewerReference");
    const result = await commands.publication.confirmAssisted({
      accountId,
      confirmationEvidence: requireObject(body.confirmationEvidence, "body.confirmationEvidence"),
      context: routeHumanContext(body, request.id, accountId, reviewerReference),
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      expectedState: requireConfirmationState(body.expectedState),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      externalPostId: optionalString(body.externalPostId, "body.externalPostId"),
      outcomeReason: optionalString(body.outcomeReason, "body.outcomeReason"),
      publicationId: requireUuid(params.publicationId, "params.publicationId"),
      publicationUrl: optionalString(body.publicationUrl, "body.publicationUrl"),
      publishedAt: requireNonEmptyString(body.publishedAt, "body.publishedAt"),
      reviewerReference
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/commands/assisted-publications/:publicationId/reconciliations", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(body.accountId, "body.accountId");
    const reviewerReference = requireNonEmptyString(body.reviewerReference, "body.reviewerReference");
    const result = await commands.publication.reconcileAssisted({
      accountId,
      context: routeHumanContext(body, request.id, accountId, reviewerReference),
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      expectedState: "outcome_unknown",
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      externalPostId: optionalString(body.externalPostId, "body.externalPostId"),
      outcomeReason: optionalString(body.outcomeReason, "body.outcomeReason"),
      publicationId: requireUuid(params.publicationId, "params.publicationId"),
      publicationUrl: optionalString(body.publicationUrl, "body.publicationUrl"),
      reconciliationEvidence: requireObject(body.reconciliationEvidence, "body.reconciliationEvidence"),
      reviewerReference,
      targetState: requireReconciliationTarget(body.targetState),
      verifiedAt: requireNonEmptyString(body.verifiedAt, "body.verifiedAt")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
