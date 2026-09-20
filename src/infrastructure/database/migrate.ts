import { loadApplicationConfig } from "../../config/runtime.js";
import { safeErrorMetadata } from "../../observability/safe-error.js";
import { resolveMigrationDirectory } from "./migration-path.js";
import { loadMigrations, runMigrations } from "./migration-runner.js";
import { createPostgresDatabase } from "./postgres-database.js";

async function main(): Promise<void> {
  const config = loadApplicationConfig();
  const database = createPostgresDatabase(config.database, console);

  try {
    await database.verify();
    const migrations = await loadMigrations(resolveMigrationDirectory());
    const result = await runMigrations(database.migrations, migrations);

    console.info(
      JSON.stringify({
        applied: result.applied,
        skipped: result.skipped,
        message: "Database migrations completed."
      })
    );
  } finally {
    await database.close();
  }
}

void main().catch((error: unknown) => {
  const metadata = safeErrorMetadata(error);
  if (error instanceof Error) {
    metadata.error_message = error.message;
    if (error.cause instanceof Error) {
      metadata.cause_message = error.cause.message;
    }
  }
  console.error(
    JSON.stringify({
      ...metadata,
      level: "error",
      message: "Database migration command failed."
    })
  );
  process.exitCode = 1;
});
