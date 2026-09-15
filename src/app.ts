import Fastify, { type FastifyInstance } from "fastify";

import type { RuntimeConfig } from "./config/runtime.js";

/**
 * Creates the infrastructure-level HTTP application.
 * Domain routes and database access deliberately start in later Foundation stages.
 */
export function buildApp(config: RuntimeConfig): FastifyInstance {
  return Fastify({
    logger: {
      level: config.logLevel
    }
  });
}
