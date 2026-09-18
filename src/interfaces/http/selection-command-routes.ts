import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import {
  requireInteger,
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import type { AccessConfig } from "../../config/runtime.js";
import { applicationError } from "../../application/errors/application-errors.js";
import { requireInternalAccess } from "./internal-access.js";

function optionalString(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : requireNonEmptyString(value, field);
}

function optionalScore(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw applicationError("validation_error", field + " must be between 0 and 100.");
  }

  return value;
}

function optionalRating(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 5) {
    throw applicationError("validation_error", field + " must be between 0 and 5.");
  }

  return value;
}

function optionalReviewCount(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw applicationError("validation_error", field + " must be a non-negative integer.");
  }

  return value;
}

function requireEnum<T extends string>(value: unknown, field: string, values: readonly T[]): T {
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw applicationError("validation_error", field + " is not supported.");
  }

  return value as T;
}

function requireObjectArray(value: unknown, field: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw applicationError("validation_error", field + " must contain at least one object.");
  }

  return value.map((entry, index) => {
    const reference = requireObject(entry, field + "[" + index + "]");
    return {
      ...reference,
      observationId: requireUuid(reference.observationId, field + "[" + index + "].observationId")
    };
  });
}

export function registerSelectionCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post("/v1/commands/selections/evaluations", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const evidence = requireObject(body.evidence, "body.evidence");
    const result = await commands.selection.evaluateCandidate({
      context: validateCommandContext({
        ...requireObject(body.context, "body.context"),
        requestId: request.id
      }),
      contextSnapshotReference: requireNonEmptyString(
        body.contextSnapshotReference,
        "body.contextSnapshotReference"
      ),
      evidence: {
        contentabilityScore: optionalScore(evidence.contentabilityScore, "body.evidence.contentabilityScore"),
        demandScore: optionalScore(evidence.demandScore, "body.evidence.demandScore"),
        economicsScore: optionalScore(evidence.economicsScore, "body.evidence.economicsScore"),
        eligibility: requireEnum(evidence.eligibility, "body.evidence.eligibility", [
          "eligible",
          "ineligible",
          "unknown"
        ]),
        evidenceReferences: requireObjectArray(evidence.evidenceReferences, "body.evidence.evidenceReferences"),
        momentumScore: optionalScore(evidence.momentumScore, "body.evidence.momentumScore"),
        observedAt: requireNonEmptyString(evidence.observedAt, "body.evidence.observedAt"),
        persistenceScore: optionalScore(evidence.persistenceScore, "body.evidence.persistenceScore"),
        rating: optionalRating(evidence.rating, "body.evidence.rating"),
        reviewCount: optionalReviewCount(evidence.reviewCount, "body.evidence.reviewCount"),
        riskLevel: requireEnum(evidence.riskLevel, "body.evidence.riskLevel", [
          "low",
          "medium",
          "high",
          "blocked",
          "unknown"
        ]),
        saturationScore: optionalScore(evidence.saturationScore, "body.evidence.saturationScore"),
        trendScore: optionalScore(evidence.trendScore, "body.evidence.trendScore")
      },
      offerId: requireUuid(body.offerId, "body.offerId"),
      selectionCycleKey: requireNonEmptyString(body.selectionCycleKey, "body.selectionCycleKey"),
      selectionId: requireUuid(body.selectionId, "body.selectionId")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/commands/selections/:selectionId/transitions", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const selectionId = requireUuid(params.selectionId, "params.selectionId");
    const result = await commands.selection.transition({
      context: validateCommandContext({
        ...requireObject(body.context, "body.context"),
        requestId: request.id
      }),
      contextSnapshotReference: requireNonEmptyString(
        body.contextSnapshotReference,
        "body.contextSnapshotReference"
      ),
      expectedState: requireNonEmptyString(body.expectedState, "body.expectedState"),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      reasonCode: optionalString(body.reasonCode, "body.reasonCode"),
      rejectionReason: optionalString(body.rejectionReason, "body.rejectionReason"),
      reviewerReference: optionalString(body.reviewerReference, "body.reviewerReference"),
      selectionId,
      targetState: requireNonEmptyString(body.targetState, "body.targetState")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
