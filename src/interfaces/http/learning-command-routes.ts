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

function requireUuidArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw applicationError("validation_error", field + " must contain at least one UUID.");
  }
  return value.map((entry, index) => requireUuid(entry, field + "[" + index + "]"));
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

function requireHumanContext(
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

export function registerLearningCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post(
    "/v1/commands/learning/derived-ratios",
    { preHandler: async (request) => requireInternalAccess(request, access) },
    async (request, reply) => {
      const body = requireObject(request.body, "body");
      const accountId = requireUuid(body.accountId, "body.accountId");
      const result = await commands.learning.createDerivedRatio({
        accountId,
        context: routeContext(body, request.id, accountId),
        contextSnapshotReference: requireNonEmptyString(
          body.contextSnapshotReference,
          "body.contextSnapshotReference"
        ),
        denominatorObservationId: requireUuid(body.denominatorObservationId, "body.denominatorObservationId"),
        derivedMetricId: requireUuid(body.derivedMetricId, "body.derivedMetricId"),
        formulaVersion: requireNonEmptyString(body.formulaVersion, "body.formulaVersion"),
        metricName: requireNonEmptyString(body.metricName, "body.metricName"),
        metricUnit: requireNonEmptyString(body.metricUnit, "body.metricUnit"),
        numeratorObservationId: requireUuid(body.numeratorObservationId, "body.numeratorObservationId"),
        ownerReference: requireNonEmptyString(body.ownerReference, "body.ownerReference")
      });
      return reply.status(result.replayed ? 200 : 202).send(result);
    }
  );

  app.post(
    "/v1/commands/learning/descriptive-patterns",
    { preHandler: async (request) => requireInternalAccess(request, access) },
    async (request, reply) => {
      const body = requireObject(request.body, "body");
      const accountId = requireUuid(body.accountId, "body.accountId");
      const result = await commands.learning.createPattern({
        accountId,
        context: routeContext(body, request.id, accountId),
        contextSnapshotReference: requireNonEmptyString(
          body.contextSnapshotReference,
          "body.contextSnapshotReference"
        ),
        derivedMetricIds: requireUuidArray(body.derivedMetricIds, "body.derivedMetricIds"),
        ownerReference: requireNonEmptyString(body.ownerReference, "body.ownerReference"),
        pattern: requireObject(body.pattern, "body.pattern"),
        patternId: requireUuid(body.patternId, "body.patternId"),
        patternVersion: requireNonEmptyString(body.patternVersion, "body.patternVersion")
      });
      return reply.status(result.replayed ? 200 : 202).send(result);
    }
  );

  app.post(
    "/v1/commands/learning/hypotheses",
    { preHandler: async (request) => requireInternalAccess(request, access) },
    async (request, reply) => {
      const body = requireObject(request.body, "body");
      const accountId = requireUuid(body.accountId, "body.accountId");
      const result = await commands.learning.createHypothesis({
        accountId,
        context: routeContext(body, request.id, accountId),
        contextSnapshotReference: requireNonEmptyString(
          body.contextSnapshotReference,
          "body.contextSnapshotReference"
        ),
        hypothesis: requireObject(body.hypothesis, "body.hypothesis"),
        hypothesisId: requireUuid(body.hypothesisId, "body.hypothesisId"),
        hypothesisVersion: requireNonEmptyString(body.hypothesisVersion, "body.hypothesisVersion"),
        ownerReference: requireNonEmptyString(body.ownerReference, "body.ownerReference"),
        patternIds: requireUuidArray(body.patternIds, "body.patternIds")
      });
      return reply.status(result.replayed ? 200 : 202).send(result);
    }
  );

  app.post(
    "/v1/commands/learning/descriptive-recommendations",
    { preHandler: async (request) => requireInternalAccess(request, access) },
    async (request, reply) => {
      const body = requireObject(request.body, "body");
      const accountId = requireUuid(body.accountId, "body.accountId");
      const result = await commands.learning.createRecommendation({
        accountId,
        context: routeContext(body, request.id, accountId),
        contextSnapshotReference: requireNonEmptyString(
          body.contextSnapshotReference,
          "body.contextSnapshotReference"
        ),
        hypothesisIds: requireUuidArray(body.hypothesisIds, "body.hypothesisIds"),
        ownerReference: requireNonEmptyString(body.ownerReference, "body.ownerReference"),
        recommendation: requireObject(body.recommendation, "body.recommendation"),
        recommendationId: requireUuid(body.recommendationId, "body.recommendationId"),
        ruleVersion: requireNonEmptyString(body.ruleVersion, "body.ruleVersion")
      });
      return reply.status(result.replayed ? 200 : 202).send(result);
    }
  );

  app.post(
    "/v1/commands/learning/:learningId/reviews",
    { preHandler: async (request) => requireInternalAccess(request, access) },
    async (request, reply) => {
      const body = requireObject(request.body, "body");
      const params = requireObject(request.params, "params");
      const accountId = requireUuid(body.accountId, "body.accountId");
      const reviewerReference = requireNonEmptyString(body.reviewerReference, "body.reviewerReference");
      const result = await commands.learning.reviewRecommendation({
        accountId,
        context: requireHumanContext(body, request.id, accountId, reviewerReference),
        contextSnapshotReference: requireNonEmptyString(
          body.contextSnapshotReference,
          "body.contextSnapshotReference"
        ),
        decision: requireReviewDecision(body.decision),
        expectedStatus: "awaiting_human_review",
        expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
        expiresAt: optionalString(body.expiresAt, "body.expiresAt"),
        learningId: requireUuid(params.learningId, "params.learningId"),
        reviewEvidence: requireObject(body.reviewEvidence, "body.reviewEvidence"),
        reviewerReference
      });
      return reply.status(result.replayed ? 200 : 202).send(result);
    }
  );
}
