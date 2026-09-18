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

function requireAttributionQuality(value: unknown): "unknown" | "low" | "medium" | "high" {
  if (value !== "unknown" && value !== "low" && value !== "medium" && value !== "high") {
    throw applicationError("validation_error", "body.attributionQuality is not supported.");
  }
  return value;
}

function requireAvailability(value: unknown): "observed" | "unavailable" {
  if (value !== "observed" && value !== "unavailable") {
    throw applicationError("validation_error", "body.availability is not supported.");
  }
  return value;
}

function optionalFiniteNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw applicationError("validation_error", field + " must be a finite number.");
  }
  return value;
}

export function registerPerformanceCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post("/v1/commands/performance/manual-imports", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const context = validateCommandContext({ ...requireObject(body.context, "body.context"), requestId: request.id });
    const accountId = requireUuid(body.accountId, "body.accountId");
    if (context.accountId !== accountId) {
      throw applicationError("ownership_error", "The route account does not match the command account.");
    }
    const result = await commands.performance.importManual({
      accountId,
      attributionEvidence:
        body.attributionEvidence === undefined
          ? undefined
          : requireObject(body.attributionEvidence, "body.attributionEvidence"),
      attributionQuality: requireAttributionQuality(body.attributionQuality),
      availability: requireAvailability(body.availability),
      context,
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      metricName: requireNonEmptyString(body.metricName, "body.metricName"),
      metricObservationId: requireUuid(body.metricObservationId, "body.metricObservationId"),
      metricUnit: requireNonEmptyString(body.metricUnit, "body.metricUnit"),
      metricValue: optionalFiniteNumber(body.metricValue, "body.metricValue"),
      observedAt: requireNonEmptyString(body.observedAt, "body.observedAt"),
      publicationId: requireUuid(body.publicationId, "body.publicationId"),
      rawReference: requireObject(body.rawReference, "body.rawReference"),
      revision: requireInteger(body.revision, "body.revision"),
      windowEndedAt: requireNonEmptyString(body.windowEndedAt, "body.windowEndedAt"),
      windowStartedAt: requireNonEmptyString(body.windowStartedAt, "body.windowStartedAt")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
