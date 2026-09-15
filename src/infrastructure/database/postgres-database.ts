import { Pool, type PoolConfig } from "pg";

import type { DatabaseConfig } from "../../config/runtime.js";
import { safeErrorMetadata } from "../../observability/safe-error.js";

export interface DatabaseConnection {
  close(): Promise<void>;
  verify(): Promise<void>;
}

interface DatabaseClient {
  query(statement: string): Promise<unknown>;
  release(): void;
}

interface DatabasePool {
  connect(): Promise<DatabaseClient>;
  end(): Promise<void>;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface RuntimeLogger {
  error(metadata: Record<string, string>, message: string): void;
}

export type DatabasePoolFactory = (config: PoolConfig) => DatabasePool;

/**
 * Owns the PostgreSQL pool lifecycle. It intentionally exposes no business queries.
 */
export function createPostgresDatabase(
  config: DatabaseConfig,
  logger: RuntimeLogger,
  createPool: DatabasePoolFactory = (poolConfig) => new Pool(poolConfig)
): DatabaseConnection {
  const pool = createPool({
    connectionString: config.url,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    max: config.maxConnections,
    ssl: config.ssl ? { rejectUnauthorized: true } : false
  });
  let closed = false;

  pool.on("error", (error) => {
    logger.error(safeErrorMetadata(error), "PostgreSQL pool emitted an unexpected error.");
  });

  return {
    async verify(): Promise<void> {
      if (closed) {
        throw new Error("Cannot verify a closed database connection.");
      }

      const client = await pool.connect();
      try {
        await client.query("SELECT 1");
      } finally {
        client.release();
      }
    },

    async close(): Promise<void> {
      if (closed) {
        return;
      }

      closed = true;
      await pool.end();
    }
  };
}
