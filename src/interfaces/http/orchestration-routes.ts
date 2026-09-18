import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import type { ApplicationDatabase } from "../../application/database/application-transaction.js";
import {
  requireInteger,
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import { applicationError } from "../../application/errors/application-errors.js";
import { listDispatchableAccounts } from "../../application/workflow/work-item-dispatch.js";
import type { AccessConfig } from "../../config/runtime.js";
import { requireInternalAccess } from "./internal-access.js";

const failureClasses = new Set([
  "retryable",
  "reconcile_first",
  "terminal",
  "business_blocked",
  "partial",
  "outcome_unknown"
]);

function routeContext(body: Record<string, unknown>, requestId: string, accountId: string) {
  const context = validateCommandContext({
    ...requireObject(body.context, "body.context"),
    requestId
  });

  if (context.accountId !== accountId) {
    throw applicationError("ownership_error", "The route account does not match the command account.");
  }

  return context;
}

function readLimit(query: Record<string, unknown>): number {
  if (query.limit === undefined) {
    return 20;
  }

  const parsed = requireInteger(
    typeof query.limit === "string" ? Number(query.limit) : query.limit,
    "query.limit"
  );

  if (parsed < 1 || parsed > 100) {
    throw applicationError("validation_error", "query.limit must be between 1 and 100.");
  }

  return parsed;
}

function readFailureClass(value: unknown): Parameters<ApplicationCommands["workItem"]["fail"]>[0]["failureClass"] {
  const failureClass = requireNonEmptyString(value, "body.failureClass");

  if (!failureClasses.has(failureClass)) {
    throw applicationError("validation_error", "body.failureClass is not supported.");
  }

  return failureClass as Parameters<ApplicationCommands["workItem"]["fail"]>[0]["failureClass"];
}

export function registerOrchestrationRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  database: ApplicationDatabase,
  access: AccessConfig
): void {
  app.get("/v1/orchestration/dispatchable-accounts", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request) => {
    const query = requireObject(request.query, "query");
    return { accounts: await listDispatchableAccounts(database, readLimit(query)) };
  });

  app.post("/v1/orchestration/accounts/:accountId/work-items/claims", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(params.accountId, "params.accountId");
    const workItem = await commands.workItem.claimNext(routeContext(body, request.id, accountId));

    return { workItem: workItem ?? null };
  });

  app.post("/v1/orchestration/accounts/:accountId/expired-lease-reclaims", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const accountId = requireUuid(params.accountId, "params.accountId");
    return commands.workItem.reclaimExpired(routeContext(body, request.id, accountId));
  });

  app.post("/v1/orchestration/work-items/:workItemId/failures", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const workItemId = requireUuid(params.workItemId, "params.workItemId");
    const context = routeContext(body, request.id, requireUuid(
      requireObject(body.context, "body.context").accountId,
      "body.context.accountId"
    ));
    const result = await commands.workItem.fail({
      context,
      expectedState: requireNonEmptyString(body.expectedState, "body.expectedState"),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      failureClass: readFailureClass(body.failureClass),
      nextActionAt:
        body.nextActionAt === undefined
          ? undefined
          : requireNonEmptyString(body.nextActionAt, "body.nextActionAt"),
      reasonCode:
        body.reasonCode === undefined
          ? undefined
          : requireNonEmptyString(body.reasonCode, "body.reasonCode"),
      workItemId
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
