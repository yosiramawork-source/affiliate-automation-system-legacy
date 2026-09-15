import { describe, expect, it } from "vitest";

import { loadApplicationConfig, loadDatabaseConfig } from "../src/config/runtime.js";

const validDatabaseUrl = "postgresql://affiliate:local-password@localhost:5432/affiliate";

describe("runtime configuration", () => {
  it("loads a complete development configuration", () => {
    expect(
      loadApplicationConfig({
        DATABASE_CONNECT_TIMEOUT_MS: "3000",
        DATABASE_POOL_MAX: "5",
        DATABASE_SSL: "false",
        DATABASE_URL: validDatabaseUrl,
        HOST: "127.0.0.1",
        LOG_LEVEL: "debug",
        NODE_ENV: "development",
        PORT: "3000"
      })
    ).toEqual({
      database: {
        connectionTimeoutMs: 3000,
        maxConnections: 5,
        ssl: false,
        url: validDatabaseUrl
      },
      runtime: {
        environment: "development",
        host: "127.0.0.1",
        logLevel: "debug",
        port: 3000
      }
    });
  });

  it("rejects missing and invalid database configuration without echoing values", () => {
    expect(() => loadApplicationConfig({})).toThrow("DATABASE_URL is required.");
    expect(() => loadDatabaseConfig({ DATABASE_URL: "mysql://user:secret@host/database" })).toThrow(
      "DATABASE_URL must be a valid PostgreSQL connection URL."
    );
  });

  it("requires SSL for production database connections", () => {
    expect(() =>
      loadApplicationConfig({
        DATABASE_URL: validDatabaseUrl,
        NODE_ENV: "production"
      })
    ).toThrow("DATABASE_SSL must be true when NODE_ENV is production.");
  });

  it("rejects invalid log and pool configuration", () => {
    expect(() => loadApplicationConfig({ DATABASE_URL: validDatabaseUrl, LOG_LEVEL: "verbose" })).toThrow(
      "LOG_LEVEL must be one of"
    );
    expect(() => loadApplicationConfig({ DATABASE_POOL_MAX: "0", DATABASE_URL: validDatabaseUrl })).toThrow(
      "DATABASE_POOL_MAX must be a positive integer."
    );
  });
});
