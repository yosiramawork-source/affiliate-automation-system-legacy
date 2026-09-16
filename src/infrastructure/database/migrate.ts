import { resolve } from "node:path";

import { loadApplicationConfig } from "../../config/runtime.js";
import { safeErrorMetadata } from "../../observability/safe-error.js";
import { loadMigrations, runMigrations } from "./migration-runner.js";
import { createPostgresDatabase } from "./postgres-database.js";

async function main(): Promise<void> {
  const config = loadApplicationConfig();
  const database = createPostgresDatabase(config.database, console);

  try {
    await database.verify();
    const migrations = await loadMigrations(resolve(process.cwd(), "database", "migrations"));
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
  console.error(
    JSON.stringify({
      ...safeErrorMetadata(error),
      level: "error",
      message: "Database migration command failed."
    })
  );
  process.exitCode = 1;
});
