import { Pool, type PoolConfig } from "pg";

import type { DatabaseConfig } from "../../config/runtime.js";
import { safeErrorMetadata } from "../../observability/safe-error.js";

export interface DatabaseConnection {
  close(): Promise<void>;
  commands: CommandDatabase;
  migrations: MigrationDatabase;
  verify(): Promise<void>;
}

export interface MigrationQueryResult {
  rows: Array<Record<string, unknown>>;
}

export interface MigrationQueryExecutor {
  query(statement: string, values?: unknown[]): Promise<MigrationQueryResult>;
}

export interface MigrationDatabase extends MigrationQueryExecutor {
  withTransaction<T>(operation: (executor: MigrationQueryExecutor) => Promise<T>): Promise<T>;
}

export interface CommandDatabase extends MigrationDatabase {}

interface DatabaseClient {
  query(statement: string, values?: unknown[]): Promise<MigrationQueryResult>;
  release(): void;
}

interface DatabasePool {
  connect(): Promise<DatabaseClient>;
  end(): Promise<void>;
  on(event: "error", listener: (error: Error) => void): unknown;
  query(statement: string, values?: unknown[]): Promise<MigrationQueryResult>;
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

  function assertOpen(): void {
    if (closed) {
      throw new Error("Cannot use a closed database connection.");
    }
  }

  pool.on("error", (error) => {
    logger.error(safeErrorMetadata(error), "PostgreSQL pool emitted an unexpected error.");
  });

  const transactionDatabase: MigrationDatabase = {
    async query(statement: string, values?: unknown[]): Promise<MigrationQueryResult> {
      assertOpen();
      return pool.query(statement, values);
    },

    async withTransaction<T>(
      operation: (executor: MigrationQueryExecutor) => Promise<T>
    ): Promise<T> {
      assertOpen();
      const client = await pool.connect();

      try {
        await client.query("BEGIN");
        const result = await operation({
          query: (statement, values) => client.query(statement, values)
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          logger.error(
            safeErrorMetadata(rollbackError),
            "PostgreSQL transaction rollback failed."
          );
        }
        throw error;
      } finally {
        client.release();
      }
    }
  };

  return {
    commands: transactionDatabase,
    migrations: transactionDatabase,

    async verify(): Promise<void> {
      assertOpen();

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
