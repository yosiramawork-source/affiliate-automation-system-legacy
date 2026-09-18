import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerContentPackageCommandRoutes } from "../src/interfaces/http/content-package-command-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const contentId = "00000000-0000-4000-8000-000000000002";
const contentVersionId = "00000000-0000-4000-8000-000000000003";
const offerId = "00000000-0000-4000-8000-000000000004";
const selectionId = "00000000-0000-4000-8000-000000000005";
const correlationId = "00000000-0000-4000-8000-000000000006";
const access = { internalApiToken: "test-internal-token" };

describe("content package command routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("accepts an assisted content package only through the protected command boundary", async () => {
    const createPackage = vi.fn(async () => ({
      aggregateId: contentVersionId,
      aggregateType: "content_version",
      replayed: false
    }));
    const commands = { content: { createPackage } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerContentPackageCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token", "x-request-id": "content_package_1" },
      method: "POST",
      url: "/v1/commands/content-packages",
      payload: {
        accountId,
        approvalResult: "human_approved",
        audienceSnapshot: { scope: "account" },
        brief: { objective: "draft" },
        contentId,
        contentVersionId,
        context: {
          accountId,
          actorType: "human",
          correlationId,
          idempotencyKey: "content-package-1",
          policyVersion: "draft-policy-v1"
        },
        contextSnapshotReference: "snapshot://content/1",
        offerId,
        policySnapshot: { version: "draft-policy-v1" },
        productionMode: "assisted",
        requiredDisclosures: [],
        scriptData: { body: "operator draft" },
        selectionId,
        variantKey: "primary",
        versionNumber: 1
      }
    });

    expect(response.statusCode).toBe(202);
    expect(createPackage).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId,
        contentId,
        contentVersionId,
        productionMode: "assisted",
        context: expect.objectContaining({ requestId: "content_package_1" })
      })
    );
  });

  it("rejects automated production before it reaches the command boundary", async () => {
    const createPackage = vi.fn();
    const commands = { content: { createPackage } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerContentPackageCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/content-packages",
      payload: {
        accountId,
        context: {
          accountId,
          actorType: "automation",
          correlationId,
          idempotencyKey: "content-package-automated",
          policyVersion: "draft-policy-v1"
        },
        productionMode: "automated"
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
    expect(createPackage).not.toHaveBeenCalled();
  });
});
