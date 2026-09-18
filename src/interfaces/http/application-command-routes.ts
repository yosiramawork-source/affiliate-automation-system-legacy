import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import type { AccessConfig } from "../../config/runtime.js";
import {
  requireInteger,
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import { requireInternalAccess } from "./internal-access.js";

function routeContext(body: Record<string, unknown>, requestId: string) {
  const provided = requireObject(body.context, "body.context");
  return validateCommandContext({ ...provided, requestId });
}

export function registerApplicationCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post("/v1/commands/publications/:publicationId/transitions", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const publicationId = requireUuid(params.publicationId, "params.publicationId");
    const result = await commands.publication.transition({
      context: routeContext(body, request.id),
      contextSnapshotReference: requireNonEmptyString(
        body.contextSnapshotReference,
        "body.contextSnapshotReference"
      ),
      expectedState: requireNonEmptyString(body.expectedState, "body.expectedState"),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      publicationId,
      reasonCode:
        body.reasonCode === undefined
          ? undefined
          : requireNonEmptyString(body.reasonCode, "body.reasonCode"),
      targetState: requireNonEmptyString(body.targetState, "body.targetState")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/workflow/handoffs/:workItemId/acknowledgements", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const workItemId = requireUuid(params.workItemId, "params.workItemId");
    const result = await commands.workItem.complete({
      context: routeContext(body, request.id),
      expectedState: requireNonEmptyString(body.expectedState, "body.expectedState"),
      expectedVersion: requireInteger(body.expectedVersion, "body.expectedVersion"),
      reasonCode:
        body.reasonCode === undefined
          ? undefined
          : requireNonEmptyString(body.reasonCode, "body.reasonCode"),
      workItemId
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
