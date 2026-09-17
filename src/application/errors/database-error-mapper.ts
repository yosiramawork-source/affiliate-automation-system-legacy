import { applicationError, isApplicationError } from "./application-errors.js";

interface PostgresError {
  code?: string;
}

function isPostgresError(error: unknown): error is PostgresError {
  return typeof error === "object" && error !== null && "code" in error;
}

export function mapDatabaseError(error: unknown) {
  if (isApplicationError(error)) {
    return error;
  }

  if (!isPostgresError(error)) {
    return applicationError("internal_error", "The command could not be completed.");
  }

  switch (error.code) {
    case "23505":
      return applicationError("idempotency_conflict", "The command conflicts with an existing record.");
    case "23503":
      return applicationError("ownership_error", "The referenced record is not available in this account.");
    case "23514":
    case "22P02":
      return applicationError("validation_error", "The command contains an invalid value.");
    case "40001":
    case "40P01":
      return applicationError("retryable", "The command can be retried safely.");
    default:
      return applicationError("internal_error", "The command could not be completed.");
  }
}
