import { randomUUID } from "node:crypto";

import Fastify, { type FastifyInstance } from "fastify";

import { ApplicationError } from "./application/errors/application-error.js";
import type { RuntimeConfig } from "./config/runtime.js";
import { safeErrorMetadata } from "./observability/safe-error.js";

const requestIdPattern = /^[a-zA-Z0-9_-]{8,128}$/;

function createRequestId(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;

  return candidate !== undefined && requestIdPattern.test(candidate) ? candidate : randomUUID();
}

/**
 * Creates the infrastructure-level HTTP application. Command routes are registered by the
 * composition root so this module remains independent of application/database concerns.
 */
export function buildApp(config: RuntimeConfig): FastifyInstance {
  const app = Fastify({
    bodyLimit: 1_048_576,
    genReqId: (request) => createRequestId(request.headers["x-request-id"]),
    logger: {
      level: config.logLevel,
      redact: {
        censor: "[REDACTED]",
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.headers.x-api-key",
          "req.body.password",
          "req.body.token",
          "req.body.access_token",
          "req.body.refresh_token",
          "req.body.database_url"
        ]
      }
    },
    trustProxy: false
  });

  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApplicationError) {
      request.log.warn(
        safeErrorMetadata(error),
        "Request failed with an expected application error."
      );
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          requestId: request.id
        }
      });
    }

    request.log.error(safeErrorMetadata(error), "Request failed with an unexpected internal error.");
    return reply.status(500).send({
      error: {
        code: "internal_error",
        message: "An internal error occurred.",
        requestId: request.id
      }
    });
  });

  return app;
}
