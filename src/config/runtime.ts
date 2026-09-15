export const logLevels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export const nodeEnvironments = ["development", "test", "production"] as const;

export type LogLevel = (typeof logLevels)[number];
export type NodeEnvironment = (typeof nodeEnvironments)[number];

export interface RuntimeConfig {
  environment: NodeEnvironment;
  host: string;
  logLevel: LogLevel;
  port: number;
}

export interface DatabaseConfig {
  connectionTimeoutMs: number;
  maxConnections: number;
  ssl: boolean;
  url: string;
}

export interface ApplicationConfig {
  database: DatabaseConfig;
  runtime: RuntimeConfig;
}

function readPort(value: string | undefined): number {
  if (value === undefined || value === "") {
    return 3000;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  return port;
}

function readLogLevel(value: string | undefined): LogLevel {
  if (value === undefined || value === "") {
    return "info";
  }

  if (!logLevels.includes(value as LogLevel)) {
    throw new Error(`LOG_LEVEL must be one of: ${logLevels.join(", ")}.`);
  }

  return value as LogLevel;
}

function readNodeEnvironment(value: string | undefined): NodeEnvironment {
  if (value === undefined || value === "") {
    return "development";
  }

  if (!nodeEnvironments.includes(value as NodeEnvironment)) {
    throw new Error(`NODE_ENV must be one of: ${nodeEnvironments.join(", ")}.`);
  }

  return value as NodeEnvironment;
}

function readPositiveInteger(name: string, value: string | undefined, defaultValue: number): number {
  if (value === undefined || value === "") {
    return defaultValue;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }

  return parsed;
}

function readBoolean(name: string, value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value === "") {
    return defaultValue;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  throw new Error(`${name} must be either true or false.`);
}

function readDatabaseUrl(value: string | undefined): string {
  if (value === undefined || value === "") {
    throw new Error("DATABASE_URL is required.");
  }

  if (value.includes("replace-with-")) {
    throw new Error("DATABASE_URL must not contain a placeholder value.");
  }

  try {
    const url = new URL(value);
    if ((url.protocol !== "postgres:" && url.protocol !== "postgresql:") || !url.hostname) {
      throw new Error();
    }
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }

  return value;
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  return {
    environment: readNodeEnvironment(env.NODE_ENV),
    host: env.HOST ?? "127.0.0.1",
    port: readPort(env.PORT),
    logLevel: readLogLevel(env.LOG_LEVEL)
  };
}

export function loadDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
  environment: NodeEnvironment = readNodeEnvironment(env.NODE_ENV)
): DatabaseConfig {
  const ssl = readBoolean("DATABASE_SSL", env.DATABASE_SSL, false);

  if (environment === "production" && !ssl) {
    throw new Error("DATABASE_SSL must be true when NODE_ENV is production.");
  }

  return {
    url: readDatabaseUrl(env.DATABASE_URL),
    ssl,
    maxConnections: readPositiveInteger("DATABASE_POOL_MAX", env.DATABASE_POOL_MAX, 10),
    connectionTimeoutMs: readPositiveInteger(
      "DATABASE_CONNECT_TIMEOUT_MS",
      env.DATABASE_CONNECT_TIMEOUT_MS,
      5000
    )
  };
}

export function loadApplicationConfig(env: NodeJS.ProcessEnv = process.env): ApplicationConfig {
  const runtime = loadRuntimeConfig(env);

  return {
    runtime,
    database: loadDatabaseConfig(env, runtime.environment)
  };
}
