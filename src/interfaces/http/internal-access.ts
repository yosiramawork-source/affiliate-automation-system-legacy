import { timingSafeEqual } from "node:crypto";

import type { FastifyRequest } from "fastify";

import type { AccessConfig } from "../../config/runtime.js";
import { applicationError } from "../../application/errors/application-errors.js";

function readBearerToken(value: string | string[] | undefined): string | undefined {
  const authorization = Array.isArray(value) ? value[0] : value;

  if (authorization === undefined || !authorization.startsWith("Bearer ")) {
    return undefined;
  }

  const token = authorization.slice("Bearer ".length);
  return token.length > 0 ? token : undefined;
}

function tokensMatch(candidate: string, expected: string): boolean {
  const candidateBytes = Buffer.from(candidate, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");

  return (
    candidateBytes.length === expectedBytes.length &&
    timingSafeEqual(candidateBytes, expectedBytes)
  );
}

export function requireInternalAccess(request: FastifyRequest, access: AccessConfig): void {
  const token = readBearerToken(request.headers.authorization);

  if (token === undefined || !tokensMatch(token, access.internalApiToken)) {
    throw applicationError("unauthorized", "Internal application access is required.");
  }
}
