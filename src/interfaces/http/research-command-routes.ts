import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import {
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import type { AccessConfig } from "../../config/runtime.js";
import { applicationError } from "../../application/errors/application-errors.js";
import { requireInternalAccess } from "./internal-access.js";

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw applicationError("validation_error", field + " must be a finite number.");
  }

  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : requireNonEmptyString(value, field);
}

export function registerResearchCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post("/v1/commands/research-observations", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const context = validateCommandContext({
      ...requireObject(body.context, "body.context"),
      requestId: request.id
    });
    const accountId = requireUuid(body.accountId, "body.accountId");

    if (context.accountId !== accountId) {
      throw applicationError("ownership_error", "The route account does not match the command account.");
    }

    const result = await commands.research.recordObservation({
      accountId,
      commissionAmount: optionalNumber(body.commissionAmount, "body.commissionAmount"),
      context,
      externalReference: requireNonEmptyString(body.externalReference, "body.externalReference"),
      mappingConfidence: optionalNumber(body.mappingConfidence, "body.mappingConfidence"),
      observationId: requireUuid(body.observationId, "body.observationId"),
      observedAt: requireNonEmptyString(body.observedAt, "body.observedAt"),
      offerId: body.offerId === undefined ? undefined : requireUuid(body.offerId, "body.offerId"),
      priceAmount: optionalNumber(body.priceAmount, "body.priceAmount"),
      productId: body.productId === undefined ? undefined : requireUuid(body.productId, "body.productId"),
      rawReference: requireObject(body.rawReference, "body.rawReference"),
      sourceType: requireNonEmptyString(body.sourceType, "body.sourceType"),
      stockStatus: optionalString(body.stockStatus, "body.stockStatus")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
