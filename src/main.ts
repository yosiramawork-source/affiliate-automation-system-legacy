import { buildApp } from "./app.js";
import { loadRuntimeConfig } from "./config/runtime.js";

const config = loadRuntimeConfig();
const app = buildApp(config);

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, "Shutting down application.");
  await app.close();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({
  host: config.host,
  port: config.port
});

app.log.info({ host: config.host, port: config.port }, "Application baseline is running.");
