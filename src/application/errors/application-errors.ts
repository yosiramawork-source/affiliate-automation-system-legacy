import { ApplicationError } from "./application-error.js";

type ApplicationErrorCode =
  | "unauthorized"
  | "validation_error"
  | "not_found"
  | "ownership_error"
  | "state_conflict"
  | "concurrency_conflict"
  | "idempotency_conflict"
  | "business_blocked"
  | "retryable"
  | "terminal"
  | "reconcile_required"
  | "internal_error";

const statusByCode: Record<ApplicationErrorCode, number> = {
  unauthorized: 401,
  validation_error: 400,
  not_found: 404,
  ownership_error: 403,
  state_conflict: 409,
  concurrency_conflict: 409,
  idempotency_conflict: 409,
  business_blocked: 422,
  retryable: 503,
  terminal: 422,
  reconcile_required: 409,
  internal_error: 500
};

export function applicationError(code: ApplicationErrorCode, message: string): ApplicationError {
  return new ApplicationError({ code, message, statusCode: statusByCode[code] });
}

export function isApplicationError(error: unknown): error is ApplicationError {
  return error instanceof ApplicationError;
}
