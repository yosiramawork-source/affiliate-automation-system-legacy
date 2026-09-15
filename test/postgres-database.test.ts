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
    const createPool: DatabasePoolFactory = () => ({ connect, end, on });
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
      on: vi.fn()
    });
    const database = createPostgresDatabase(databaseConfig, { error: vi.fn() }, createPool);

    await database.close();

    await expect(database.verify()).rejects.toThrow("Cannot verify a closed database connection.");
  });
});
