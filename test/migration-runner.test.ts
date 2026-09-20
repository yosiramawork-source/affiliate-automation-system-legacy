import { describe, expect, it, vi } from "vitest";
import path from "node:path";

import { resolveMigrationDirectory } from "../src/infrastructure/database/migration-path.js";
import {
  checksumMigration,
  loadMigrations,
  MigrationError,
  runMigrations,
  sortAndValidateMigrations,
  type Migration
} from "../src/infrastructure/database/migration-runner.js";
import type {
  MigrationDatabase,
  MigrationQueryExecutor
} from "../src/infrastructure/database/postgres-database.js";

function createMigration(version: string, sql = `CREATE TABLE fixture_${version} ()`): Migration {
  return {
    version,
    name: `fixture_${version}`,
    sql,
    checksum: checksumMigration(sql)
  };
}

function createMigrationDatabase(initialHistory: readonly Migration[] = []) {
  const history = new Map(initialHistory.map((migration) => [migration.version, migration.checksum]));
  const transactionStatements: string[] = [];

  const database: MigrationDatabase = {
    query: vi.fn(async (statement: string) => {
      if (statement.startsWith("SELECT version")) {
        return {
          rows: [...history].map(([version, checksum]) => ({ version, checksum }))
        };
      }
      return { rows: [] };
    }),

    withTransaction: vi.fn(async (operation) => {
      const pendingHistory = new Map<string, string>();
      const transaction: MigrationQueryExecutor = {
        query: vi.fn(async (statement: string, values?: unknown[]) => {
          transactionStatements.push(statement);
          if (statement === "BROKEN SQL") {
            throw new Error("fixture migration failed");
          }
          if (statement.startsWith("INSERT INTO schema_migrations")) {
            pendingHistory.set(String(values?.[0]), String(values?.[2]));
          }
          return { rows: [] };
        })
      };

      const result = await operation(transaction);
      for (const [version, checksum] of pendingHistory) {
        history.set(version, checksum);
      }
      return result;
    })
  };

  return { database, history, transactionStatements };
}

describe("migration runner", () => {
  it("resolves migrations from the application location instead of process.cwd", async () => {
    const directory = resolveMigrationDirectory();
    const migrations = await loadMigrations(directory);

    expect(directory).toContain(path.join("database", "migrations"));
    expect(migrations[0]?.version).toBe("0001");
  });

  it("applies migrations in deterministic version order and tracks them", async () => {
    const first = createMigration("0001");
    const second = createMigration("0002");
    const { database, history, transactionStatements } = createMigrationDatabase();

    const result = await runMigrations(database, [second, first]);

    expect(result).toEqual({ applied: ["0001", "0002"], skipped: [] });
    expect(transactionStatements).toEqual([
      first.sql,
      "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
      second.sql,
      "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)"
    ]);
    expect(history.get("0001")).toBe(first.checksum);
    expect(history.get("0002")).toBe(second.checksum);
  });

  it("does not execute already-recorded migrations again", async () => {
    const migration = createMigration("0001");
    const { database, transactionStatements } = createMigrationDatabase([migration]);

    const result = await runMigrations(database, [migration]);

    expect(result).toEqual({ applied: [], skipped: ["0001"] });
    expect(transactionStatements).toEqual([]);
  });

  it("rejects changed migration content after it has been recorded", async () => {
    const recorded = createMigration("0001", "CREATE TABLE stable_fixture ()");
    const changed = createMigration("0001", "CREATE TABLE changed_fixture ()");
    const { database } = createMigrationDatabase([recorded]);

    await expect(runMigrations(database, [changed])).rejects.toThrow(
      "Migration integrity check failed for version \"0001\"."
    );
  });

  it("reports a failed migration without recording it", async () => {
    const broken = createMigration("0001", "BROKEN SQL");
    const { database, history } = createMigrationDatabase();

    const error = await runMigrations(database, [broken]).catch((caught) => caught);

    expect(error).toMatchObject({
      cause: expect.objectContaining({ message: "fixture migration failed" }),
      message: 'Migration "0001" failed; its transaction was rolled back: fixture migration failed.'
    });

    expect(history.has("0001")).toBe(false);
  });

  it("includes the filesystem cause when a migration directory cannot be read", async () => {
    await expect(loadMigrations("missing-migration-directory")).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "ENOENT" }),
      message: expect.stringContaining("Could not read migration directory")
    });
  });

  it("rejects invalid and duplicate migration versions before execution", () => {
    expect(() => sortAndValidateMigrations([createMigration("broken")])).toThrow(MigrationError);
    expect(() =>
      sortAndValidateMigrations([createMigration("0001"), createMigration("0001")])
    ).toThrow('Duplicate migration version "0001".');
  });
});
