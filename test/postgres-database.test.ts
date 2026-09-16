import { describe, expect, it, vi } from "vitest";

import type { DatabaseConfig } from "../src/config/runtime.js";
import {
  createPostgresDatabase,
  type DatabasePoolFactory,
  type RuntimeLogger
} from "../src/infrastructure/database/postgres-database.js";

const databaseConfig: DatabaseConfig = {
  connectionTimeoutMs: 5000,
  maxConnections: 10,
  ssl: false,
  url: "postgresql://affiliate:local-password@localhost:5432/affiliate"
};

describe("PostgreSQL connection boundary", () => {
  it("verifies connectivity and releases the acquired client", async () => {
    const query = vi.fn(async () => undefined);
    const release = vi.fn();
    const connect = vi.fn(async () => ({ query, release }));
    const end = vi.fn(async () => undefined);
    const on = vi.fn();
    const createPool: DatabasePoolFactory = () => ({
      connect,
      end,
      on,
      query: vi.fn(async () => ({ rows: [] }))
    });
    const logger: RuntimeLogger = { error: vi.fn() };
    const database = createPostgresDatabase(databaseConfig, logger, createPool);

    await database.verify();
    await database.close();
    await database.close();

    expect(query).toHaveBeenCalledWith("SELECT 1");
    expect(release).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
  });

  it("does not allow verification after shutdown", async () => {
    const createPool: DatabasePoolFactory = () => ({
      connect: vi.fn(),
      end: vi.fn(async () => undefined),
      on: vi.fn(),
      query: vi.fn(async () => ({ rows: [] }))
    });
    const database = createPostgresDatabase(databaseConfig, { error: vi.fn() }, createPool);

    await database.close();

    await expect(database.verify()).rejects.toThrow("Cannot use a closed database connection.");
  });

  it("commits successful migration work and releases the transaction client", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const release = vi.fn();
    const createPool: DatabasePoolFactory = () => ({
      connect: vi.fn(async () => ({ query, release })),
      end: vi.fn(async () => undefined),
      on: vi.fn(),
      query: vi.fn(async () => ({ rows: [] }))
    });
    const database = createPostgresDatabase(databaseConfig, { error: vi.fn() }, createPool);

    await database.migrations.withTransaction(async (transaction) => {
      await transaction.query("SELECT 1");
    });

    expect(query.mock.calls.map(([statement]) => statement)).toEqual(["BEGIN", "SELECT 1", "COMMIT"]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("rolls back failed migration work and releases the transaction client", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement === "BROKEN SQL") {
        throw new Error("statement failed");
      }
      return { rows: [] };
    });
    const release = vi.fn();
    const createPool: DatabasePoolFactory = () => ({
      connect: vi.fn(async () => ({ query, release })),
      end: vi.fn(async () => undefined),
      on: vi.fn(),
      query: vi.fn(async () => ({ rows: [] }))
    });
    const database = createPostgresDatabase(databaseConfig, { error: vi.fn() }, createPool);

    await expect(
      database.migrations.withTransaction(async (transaction) => transaction.query("BROKEN SQL"))
    ).rejects.toThrow("statement failed");

    expect(query.mock.calls.map(([statement]) => statement)).toEqual(["BEGIN", "BROKEN SQL", "ROLLBACK"]);
    expect(release).toHaveBeenCalledOnce();
  });
});
