import type { RuntimeConfig } from "../config/runtime.js";
import type { DatabaseConnection } from "../infrastructure/database/postgres-database.js";

export interface RuntimeApplication {
  close(): Promise<void>;
  listen(options: { host: string; port: number }): Promise<unknown>;
}

export interface ApplicationLifecycle {
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Coordinates startup and shutdown without exposing runtime concerns to domain code.
 */
export function createApplicationLifecycle(
  application: RuntimeApplication,
  database: DatabaseConnection,
  config: RuntimeConfig
): ApplicationLifecycle {
  let started = false;
  let stopped = false;

  return {
    async start(): Promise<void> {
      if (started) {
        return;
      }

      try {
        await database.verify();
        await application.listen({ host: config.host, port: config.port });
        started = true;
      } catch (error) {
        await Promise.allSettled([application.close(), database.close()]);
        throw error;
      }
    },

    async stop(): Promise<void> {
      if (stopped) {
        return;
      }

      stopped = true;
      const results = await Promise.allSettled([application.close(), database.close()]);
      const failed = results.find(
        (result): result is PromiseRejectedResult => result.status === "rejected"
      );

      if (failed !== undefined) {
        throw failed.reason;
      }
    }
  };
}
