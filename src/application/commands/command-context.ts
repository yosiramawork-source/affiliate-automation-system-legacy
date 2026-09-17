import { createHash } from "node:crypto";

import { applicationError } from "../errors/application-errors.js";

export interface CommandContext {
  accountId: string;
  actorReference?: string;
  actorType: string;
  causationId?: string;
  correlationId: string;
  idempotencyKey: string;
  policyVersion: string;
  requestId: string;
}

export interface IdempotentCommandResult {
  aggregateId: string;
  aggregateType: string;
  replayed: boolean;
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw applicationError("validation_error", field + " must be a UUID.");
  }

  return value;
}

export function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw applicationError("validation_error", field + " is required.");
  }

  return value;
}

export function requireInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw applicationError("validation_error", field + " must be an integer.");
  }

  return value;
}

export function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw applicationError("validation_error", field + " must be an object.");
  }

  return value as Record<string, unknown>;
}

export function validateCommandContext(value: unknown): CommandContext {
  const input = requireObject(value, "context");

  return {
    accountId: requireUuid(input.accountId, "context.accountId"),
    actorReference:
      input.actorReference === undefined
        ? undefined
        : requireNonEmptyString(input.actorReference, "context.actorReference"),
    actorType: requireNonEmptyString(input.actorType, "context.actorType"),
    causationId:
      input.causationId === undefined
        ? undefined
        : requireUuid(input.causationId, "context.causationId"),
    correlationId: requireUuid(input.correlationId, "context.correlationId"),
    idempotencyKey: requireNonEmptyString(input.idempotencyKey, "context.idempotencyKey"),
    policyVersion: requireNonEmptyString(input.policyVersion, "context.policyVersion"),
    requestId: requireNonEmptyString(input.requestId, "context.requestId")
  };
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return "[" + value.map(canonicalize).join(",") + "]";
  }

  const object = value as Record<string, unknown>;
  return (
    "{" +
    Object.keys(object)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonicalize(object[key]))
      .join(",") +
    "}"
  );
}

export function requestFingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalize(value), "utf8").digest("hex");
}
