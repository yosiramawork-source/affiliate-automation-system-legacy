import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { MigrationDatabase } from "./postgres-database.js";

const migrationFilenamePattern = /^(\d{4,})_([a-z0-9][a-z0-9_-]*)\.sql$/;

const createMigrationHistoryTable = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`;

interface AppliedMigrationRow {
  checksum: string;
  version: string;
}

export interface Migration {
  checksum: string;
  name: string;
  sql: string;
  version: string;
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export class MigrationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MigrationError";
  }
}

export function checksumMigration(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

export function sortAndValidateMigrations(migrations: readonly Migration[]): Migration[] {
  for (const migration of migrations) {
    if (!/^\d{4,}$/.test(migration.version)) {
      throw new MigrationError(`Migration version "${migration.version}" must contain at least four digits.`);
    }
    if (migration.name.length === 0 || migration.sql.trim().length === 0) {
      throw new MigrationError(`Migration "${migration.version}" is incomplete.`);
    }
  }

  const ordered = [...migrations].sort((left, right) => {
    const leftVersion = BigInt(left.version);
    const rightVersion = BigInt(right.version);

    return leftVersion < rightVersion ? -1 : leftVersion > rightVersion ? 1 : 0;
  });

  const versions = new Set<string>();
  for (const migration of ordered) {
    if (versions.has(migration.version)) {
      throw new MigrationError(`Duplicate migration version "${migration.version}".`);
    }

    versions.add(migration.version);
  }

  return ordered;
}

export async function loadMigrations(directory: string): Promise<Migration[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    throw new MigrationError(
      `Could not read migration directory "${directory}": ${error instanceof Error ? error.message : String(error)}.`,
      { cause: error }
    );
  }

  const migrations: Migration[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    if (!entry.isFile()) {
      throw new MigrationError(`Migration directory contains unsupported entry "${entry.name}".`);
    }

    const matchedFilename = migrationFilenamePattern.exec(entry.name);
    if (matchedFilename === null) {
      throw new MigrationError(
        `Migration file "${entry.name}" must use NNNN_descriptive_name.sql naming.`
      );
    }

    const [, version, name] = matchedFilename;
    let sql: string;
    try {
      sql = await readFile(resolve(directory, entry.name), "utf8");
    } catch (error) {
      throw new MigrationError(
        `Could not read migration file "${resolve(directory, entry.name)}": ${
          error instanceof Error ? error.message : String(error)
        }.`,
        { cause: error }
      );
    }
    migrations.push({
      version,
      name,
      sql,
      checksum: checksumMigration(sql)
    });
  }

  return sortAndValidateMigrations(migrations);
}

function readAppliedMigrations(rows: Array<Record<string, unknown>>): Map<string, string> {
  const applied = new Map<string, string>();

  for (const row of rows) {
    if (typeof row.version !== "string" || typeof row.checksum !== "string") {
      throw new MigrationError("Migration history contains an invalid record.");
    }
    applied.set(row.version, row.checksum);
  }

  return applied;
}

/**
 * Applies each pending migration in its own transaction and records its immutable checksum.
 */
export async function runMigrations(
  database: MigrationDatabase,
  migrations: readonly Migration[]
): Promise<MigrationRunResult> {
  const ordered = sortAndValidateMigrations(migrations);

  await database.query(createMigrationHistoryTable);
  const appliedResult = await database.query(
    "SELECT version, checksum FROM schema_migrations ORDER BY version ASC"
  );
  const appliedChecksums = readAppliedMigrations(appliedResult.rows);
  const result: MigrationRunResult = { applied: [], skipped: [] };

  for (const migration of ordered) {
    const recordedChecksum = appliedChecksums.get(migration.version);
    if (recordedChecksum !== undefined) {
      if (recordedChecksum !== migration.checksum) {
        throw new MigrationError(
          `Migration integrity check failed for version "${migration.version}".`
        );
      }

      result.skipped.push(migration.version);
      continue;
    }

    try {
      await database.withTransaction(async (transaction) => {
        await transaction.query(migration.sql);
        await transaction.query(
          "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum]
        );
      });
    } catch (error) {
      throw new MigrationError(
        `Migration "${migration.version}" failed; its transaction was rolled back: ${
          error instanceof Error ? error.message : String(error)
        }.`,
        { cause: error }
      );
    }

    result.applied.push(migration.version);
  }

  return result;
}
