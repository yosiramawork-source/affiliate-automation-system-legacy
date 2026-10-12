import { buildApp } from "./app.js";
import { createApplicationCommands } from "./application/application-commands.js";
import { loadApplicationConfig, loadTikTokConfig } from "./config/runtime.js";
import { createPostgresDatabase } from "./infrastructure/database/postgres-database.js";
import { registerApplicationCommandRoutes } from "./interfaces/http/application-command-routes.js";
import { registerContentPackageCommandRoutes } from "./interfaces/http/content-package-command-routes.js";
import { registerControlPlaneRoutes } from "./interfaces/http/control-plane-routes.js";
import { registerOrchestrationRoutes } from "./interfaces/http/orchestration-routes.js";
import { registerPerformanceCommandRoutes } from "./interfaces/http/performance-command-routes.js";
import { registerLearningCommandRoutes } from "./interfaces/http/learning-command-routes.js";
import { registerPublishingCommandRoutes } from "./interfaces/http/publishing-command-routes.js";
import { registerResearchCommandRoutes } from "./interfaces/http/research-command-routes.js";
import { registerSelectionCommandRoutes } from "./interfaces/http/selection-command-routes.js";
import { registerTikTokAuthRoutes } from "./interfaces/http/tiktok-auth-routes.js";
import { OAuthStateStore } from "./infrastructure/security/oauth-state-store.js";
import { TokenVault } from "./infrastructure/security/token-vault.js";
import { TikTokOAuthService } from "./infrastructure/tiktok/tiktok-oauth-service.js";
import { TikTokContentPostingService } from "./infrastructure/tiktok/tiktok-content-posting-service.js";
import { TikTokDraftUploadHandler } from "./application/workflow/tiktok-draft-upload-handler.js";
import { safeErrorMetadata } from "./observability/safe-error.js";
import { createApplicationLifecycle } from "./runtime/application-lifecycle.js";

async function main(): Promise<void> {
  const config = loadApplicationConfig();
  const app = buildApp(config.runtime);
  const database = createPostgresDatabase(config.database, app.log);
  const commands = createApplicationCommands(database.commands, { workItems: config.workItems });
  registerApplicationCommandRoutes(app, commands, config.access);
  registerContentPackageCommandRoutes(app, commands, config.access);
  registerControlPlaneRoutes(app, commands, database.commands, config.access);
  registerOrchestrationRoutes(app, commands, database.commands, config.access);
  registerPerformanceCommandRoutes(app, commands, config.access);
  registerLearningCommandRoutes(app, commands, config.access);
  registerPublishingCommandRoutes(app, commands, config.access);
  registerResearchCommandRoutes(app, commands, config.access);
  registerSelectionCommandRoutes(app, commands, config.access);
  const tiktokConfig = loadTikTokConfig();
  if (tiktokConfig) {
    const oauthService = new TikTokOAuthService(tiktokConfig);
    const stateStore = new OAuthStateStore();
    const vault = new TokenVault();
    const postingService = new TikTokContentPostingService(tiktokConfig.apiBaseUrl);
    const uploadHandler = new TikTokDraftUploadHandler(
      database.commands,
      vault,
      oauthService,
      postingService
    );
    registerTikTokAuthRoutes(app, {
      access: config.access,
      database: database.commands,
      oauthService,
      stateStore,
      uploadHandler,
      vault
    });
  }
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
