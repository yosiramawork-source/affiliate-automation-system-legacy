import { buildApp } from "./app.js";
import { createApplicationCommands } from "./application/application-commands.js";
import { loadApplicationConfig } from "./config/runtime.js";
import { createPostgresDatabase } from "./infrastructure/database/postgres-database.js";
import { registerApplicationCommandRoutes } from "./interfaces/http/application-command-routes.js";
import { safeErrorMetadata } from "./observability/safe-error.js";
import { createApplicationLifecycle } from "./runtime/application-lifecycle.js";

async function main(): Promise<void> {
  const config = loadApplicationConfig();
  const app = buildApp(config.runtime);
  const database = createPostgresDatabase(config.database, app.log);
  const commands = createApplicationCommands(database.commands);
  registerApplicationCommandRoutes(app, commands);
  const lifecycle = createApplicationLifecycle(app, database, config.runtime);
  let shutdownInProgress = false;

  async function shutdown(signal: string): Promise<void> {
    if (shutdownInProgress) {
      return;
    }

    shutdownInProgress = true;
    app.log.info({ signal }, "Shutting down application.");

    try {
      await lifecycle.stop();
      process.exitCode = 0;
    } catch (error) {
      app.log.error(safeErrorMetadata(error), "Application shutdown failed.");
      process.exitCode = 1;
    }
  }

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await lifecycle.start();
  app.log.info(
    { environment: config.runtime.environment, host: config.runtime.host, port: config.runtime.port },
    "Application runtime is running."
  );
}

void main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      ...safeErrorMetadata(error),
      level: "error",
      message: "Application startup failed."
    })
  );
  process.exitCode = 1;
});
