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

export interface AccessConfig {
  internalApiToken: string;
}

export interface WorkItemConfig {
  leaseDurationSeconds: number;
  maxAttempts: number;
  reclaimBatchSize: number;
  retryBaseDelaySeconds: number;
  retryMaxDelaySeconds: number;
}

export interface TikTokConfig {
  apiBaseUrl?: string;
  authBaseUrl?: string;
  clientKey: string;
  clientSecret: string;
  redirectUri: string;
}

export interface ApplicationConfig {
  access: AccessConfig;
  database: DatabaseConfig;
  runtime: RuntimeConfig;
  workItems: WorkItemConfig;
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

function readInternalApiToken(value: string | undefined): string {
  if (value === undefined || value.trim() === "") {
    throw new Error("INTERNAL_API_TOKEN is required.");
  }

  if (value.includes("replace-with-")) {
    throw new Error("INTERNAL_API_TOKEN must not contain a placeholder value.");
  }

  return value;
}

export function loadAccessConfig(env: NodeJS.ProcessEnv = process.env): AccessConfig {
  return { internalApiToken: readInternalApiToken(env.INTERNAL_API_TOKEN) };
}

export function loadWorkItemConfig(env: NodeJS.ProcessEnv = process.env): WorkItemConfig {
  const retryBaseDelaySeconds = readPositiveInteger(
    "WORK_ITEM_RETRY_BASE_DELAY_SECONDS",
    env.WORK_ITEM_RETRY_BASE_DELAY_SECONDS,
    30
  );
  const retryMaxDelaySeconds = readPositiveInteger(
    "WORK_ITEM_RETRY_MAX_DELAY_SECONDS",
    env.WORK_ITEM_RETRY_MAX_DELAY_SECONDS,
    3600
  );

  if (retryMaxDelaySeconds < retryBaseDelaySeconds) {
    throw new Error(
      "WORK_ITEM_RETRY_MAX_DELAY_SECONDS must be greater than or equal to WORK_ITEM_RETRY_BASE_DELAY_SECONDS."
    );
  }

  return {
    leaseDurationSeconds: readPositiveInteger(
      "WORK_ITEM_LEASE_DURATION_SECONDS",
      env.WORK_ITEM_LEASE_DURATION_SECONDS,
      300
    ),
    maxAttempts: readPositiveInteger("WORK_ITEM_MAX_ATTEMPTS", env.WORK_ITEM_MAX_ATTEMPTS, 5),
    reclaimBatchSize: readPositiveInteger(
      "WORK_ITEM_RECLAIM_BATCH_SIZE",
      env.WORK_ITEM_RECLAIM_BATCH_SIZE,
      25
    ),
    retryBaseDelaySeconds,
    retryMaxDelaySeconds
  };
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
    access: loadAccessConfig(env),
    runtime,
    database: loadDatabaseConfig(env, runtime.environment),
    workItems: loadWorkItemConfig(env)
  };
}

export function loadTikTokConfig(env: NodeJS.ProcessEnv = process.env): TikTokConfig | undefined {
  const clientKey = env.TIKTOK_CLIENT_KEY;
  const clientSecret = env.TIKTOK_CLIENT_SECRET;
  const redirectUri = env.TIKTOK_REDIRECT_URI ?? "https://resent-mahogany-colony.ngrok-free.dev/v1/auth/tiktok/callback";

  if (!clientKey || !clientSecret) {
    return undefined;
  }

  return {
    apiBaseUrl: env.TIKTOK_API_BASE_URL ?? "https://open.tiktokapis.com",
    authBaseUrl: env.TIKTOK_AUTH_BASE_URL ?? "https://www.tiktok.com/v2/auth/authorize/",
    clientKey,
    clientSecret,
    redirectUri
  };
}
