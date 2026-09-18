import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import {
  readAccountControlPlane,
  type AccountControlPlaneSnapshot
} from "../../application/control-plane/control-plane-queries.js";
import type { ApplicationDatabase } from "../../application/database/application-transaction.js";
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

function routeContext(body: Record<string, unknown>, requestId: string) {
  const provided = requireObject(body.context, "body.context");
  return validateCommandContext({ ...provided, requestId });
}

function optionalString(value: unknown, field: string): string | undefined {
  return value === undefined ? undefined : requireNonEmptyString(value, field);
}

function readLimit(query: Record<string, unknown>): number {
  if (query.limit === undefined) {
    return 50;
  }

  const limit = typeof query.limit === "string" ? Number(query.limit) : query.limit;
  const parsed = requireInteger(limit, "query.limit");

  if (parsed < 1 || parsed > 100) {
    throw applicationError("validation_error", "query.limit must be between 1 and 100.");
  }

  return parsed;
}

export function registerControlPlaneRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  database: ApplicationDatabase,
  access: AccessConfig
): void {
  app.post("/v1/control-plane/accounts/:accountId/configuration", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(params.accountId, "params.accountId");
    const result = await commands.account.updateConfiguration({
      accountId,
      audienceProfile: requireObject(body.audienceProfile, "body.audienceProfile"),
      automationMode: requireNonEmptyString(body.automationMode, "body.automationMode") as
        | "human"
        | "assisted"
        | "automated",
      context: routeContext(body, request.id),
      credentialReference: optionalString(body.credentialReference, "body.credentialReference"),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      locale: optionalString(body.locale, "body.locale"),
      maturity: requireNonEmptyString(body.maturity, "body.maturity") as
        | "new"
        | "learning"
        | "trusted"
        | "restricted"
        | "paused",
      niche: optionalString(body.niche, "body.niche"),
      policyProfile: requireObject(body.policyProfile, "body.policyProfile"),
      policyVersion: requireNonEmptyString(body.policyVersion, "body.policyVersion"),
      timezone: optionalString(body.timezone, "body.timezone")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/control-plane/accounts/:accountId/status-transitions", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(params.accountId, "params.accountId");
    const result = await commands.account.transitionStatus({
      accountId,
      context: routeContext(body, request.id),
      expectedState: requireNonEmptyString(body.expectedState, "body.expectedState"),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      reasonCode: optionalString(body.reasonCode, "body.reasonCode"),
      targetState: requireNonEmptyString(body.targetState, "body.targetState")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.get("/v1/control-plane/accounts/:accountId/snapshot", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request): Promise<AccountControlPlaneSnapshot> => {
    const params = requireObject(request.params, "params");
    const query = requireObject(request.query, "query");
    const accountId = requireUuid(params.accountId, "params.accountId");

    return readAccountControlPlane(database, accountId, readLimit(query));
  });
}
