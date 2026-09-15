export const logLevels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;

export type LogLevel = (typeof logLevels)[number];

export interface RuntimeConfig {
  host: string;
  logLevel: LogLevel;
  port: number;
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

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  return {
    host: env.HOST ?? "127.0.0.1",
    port: readPort(env.PORT),
    logLevel: readLogLevel(env.LOG_LEVEL)
  };
}
