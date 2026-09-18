import type { FastifyInstance } from "fastify";

import type { ApplicationCommands } from "../../application/application-commands.js";
import {
  requireNonEmptyString,
  requireObject,
  requireUuid,
  validateCommandContext
} from "../../application/commands/command-context.js";
import { applicationError } from "../../application/errors/application-errors.js";
import type { AccessConfig } from "../../config/runtime.js";
import { requireInternalAccess } from "./internal-access.js";

function requireProductionMode(value: unknown, field: string): "assisted" | "human" {
  if (value !== "assisted" && value !== "human") {
    throw applicationError("validation_error", field + " supports only assisted or human production.");
  }

  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw applicationError("validation_error", field + " must be an array.");
  }

  return value.map((entry, index) => requireNonEmptyString(entry, field + "[" + index + "]"));
}

function requireVersionNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw applicationError("validation_error", field + " must be a positive integer.");
  }

  return value;
}

function routeContext(body: Record<string, unknown>, requestId: string) {
  return validateCommandContext({ ...requireObject(body.context, "body.context"), requestId });
}

function requireMatchingAccount(accountId: string, contextAccountId: string): void {
  if (accountId !== contextAccountId) {
    throw applicationError("ownership_error", "The route account does not match the command account.");
  }
}

export function registerContentPackageCommandRoutes(
  app: FastifyInstance,
  commands: ApplicationCommands,
  access: AccessConfig
): void {
  app.post("/v1/commands/content-packages", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const context = routeContext(body, request.id);
    const accountId = requireUuid(body.accountId, "body.accountId");
    requireMatchingAccount(accountId, context.accountId);
    const contentFeatures =
      body.contentFeatures === undefined ? undefined : requireObject(body.contentFeatures, "body.contentFeatures");
    const result = await commands.content.createPackage({
      accountId,
      approvalResult: requireNonEmptyString(body.approvalResult, "body.approvalResult"),
      audienceSnapshot: requireObject(body.audienceSnapshot, "body.audienceSnapshot"),
      brief: requireObject(body.brief, "body.brief"),
      contentFeatures: contentFeatures === undefined ? undefined : {
        angle: contentFeatures.angle === undefined ? undefined : requireNonEmptyString(contentFeatures.angle, "body.contentFeatures.angle"),
        awarenessState: contentFeatures.awarenessState === undefined ? undefined : requireNonEmptyString(contentFeatures.awarenessState, "body.contentFeatures.awarenessState"),
        desire: contentFeatures.desire === undefined ? undefined : requireNonEmptyString(contentFeatures.desire, "body.contentFeatures.desire"),
        intendedFormat: contentFeatures.intendedFormat === undefined ? undefined : requireNonEmptyString(contentFeatures.intendedFormat, "body.contentFeatures.intendedFormat"),
        need: contentFeatures.need === undefined ? undefined : requireNonEmptyString(contentFeatures.need, "body.contentFeatures.need"),
        painPoint: contentFeatures.painPoint === undefined ? undefined : requireNonEmptyString(contentFeatures.painPoint, "body.contentFeatures.painPoint")
      },
      contentId: requireUuid(body.contentId, "body.contentId"),
      contentVersionId: requireUuid(body.contentVersionId, "body.contentVersionId"),
      context,
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      offerId: requireUuid(body.offerId, "body.offerId"),
      policySnapshot: requireObject(body.policySnapshot, "body.policySnapshot"),
      productionMode: requireProductionMode(body.productionMode, "body.productionMode"),
      requiredDisclosures: requireStringArray(body.requiredDisclosures, "body.requiredDisclosures"),
      scriptData: requireObject(body.scriptData, "body.scriptData"),
      selectionId: requireUuid(body.selectionId, "body.selectionId"),
      templateReference:
        body.templateReference === undefined
          ? undefined
          : requireNonEmptyString(body.templateReference, "body.templateReference"),
      variantKey: requireNonEmptyString(body.variantKey, "body.variantKey"),
      versionNumber: requireVersionNumber(body.versionNumber, "body.versionNumber")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });

  app.post("/v1/commands/content-versions/:contentVersionId/production-results", {
    preHandler: async (request) => {
      requireInternalAccess(request, access);
    }
  }, async (request, reply) => {
    const body = requireObject(request.body, "body");
    const params = requireObject(request.params, "params");
    const context = routeContext(body, request.id);
    const accountId = requireUuid(body.accountId, "body.accountId");
    requireMatchingAccount(accountId, context.accountId);
    const result = await commands.content.recordProduction({
      accountId,
      approvalResult: requireNonEmptyString(body.approvalResult, "body.approvalResult"),
      assetManifest: body.assetManifest,
      contentId: requireUuid(body.contentId, "body.contentId"),
      contentVersionId: requireUuid(params.contentVersionId, "params.contentVersionId"),
      context,
      contextSnapshotReference: requireNonEmptyString(body.contextSnapshotReference, "body.contextSnapshotReference"),
      productionMode: requireProductionMode(body.productionMode, "body.productionMode"),
      productionValidation: requireObject(body.productionValidation, "body.productionValidation"),
      sourceContentVersionId: requireUuid(body.sourceContentVersionId, "body.sourceContentVersionId"),
      versionNumber: requireVersionNumber(body.versionNumber, "body.versionNumber")
    });

    return reply.status(result.replayed ? 200 : 202).send(result);
  });
}
