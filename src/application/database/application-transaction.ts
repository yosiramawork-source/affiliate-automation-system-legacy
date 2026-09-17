import type {
  CommandDatabase,
  MigrationQueryExecutor
} from "../../infrastructure/database/postgres-database.js";

export type ApplicationTransaction = MigrationQueryExecutor;
export type ApplicationDatabase = CommandDatabase;
