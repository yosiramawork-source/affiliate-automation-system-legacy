import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerPublishingCommandRoutes } from "../src/interfaces/http/publishing-command-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const contentVersionId = "00000000-0000-4000-8000-000000000002";
const publicationId = "00000000-0000-4000-8000-000000000003";
const correlationId = "00000000-0000-4000-8000-000000000004";
const access = { internalApiToken: "test-internal-token" };

function commandContext() {
  return {
    accountId,
    actorReference: "telegram:operator-1",
    actorType: "human",
    correlationId,
    idempotencyKey: "f13-route-command",
    policyVersion: "operator-policy-v1"
  };
}

describe("publishing command routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("protects and validates a human publishing policy review", async () => {
    const reviewForPublishing = vi.fn(async () => ({
      aggregateId: contentVersionId,
      aggregateType: "content_version",
      replayed: false
    }));
    const commands = { content: { reviewForPublishing } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerPublishingCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/content-versions/" + contentVersionId + "/publish-policy-reviews",
      payload: {
        accountId,
        context: commandContext(),
        contextSnapshotReference: "snapshot://f13/policy",
        decision: "approved",
        expectedVersion: 0,
        reviewEvidence: { completed_by: "human" },
        reviewerReference: "telegram:operator-1"
      }
    });

    expect(response.statusCode).toBe(202);
    expect(reviewForPublishing).toHaveBeenCalledWith(
      expect.objectContaining({
        contentVersionId,
        decision: "approved",
        expectedStatus: "awaiting_publish_policy_review"
      })
    );
  });

  it("rejects automatic confirmation before it reaches the command boundary", async () => {
    const confirmAssisted = vi.fn();
    const commands = { publication: { confirmAssisted } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerPublishingCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/assisted-publications/" + publicationId + "/confirmations",
      payload: {
        accountId,
        confirmationEvidence: { claimed: true },
        context: { ...commandContext(), actorType: "automation" },
        contextSnapshotReference: "snapshot://f13/confirmation",
        expectedState: "automatic",
        expectedVersion: 0,
        publicationUrl: "https://example.test/post/1",
        publishedAt: "2026-09-18T12:00:00.000Z",
        reviewerReference: "telegram:operator-1"
      }
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("business_blocked");
    expect(confirmAssisted).not.toHaveBeenCalled();
  });

  it("does not let an automation actor submit a human policy review", async () => {
    const reviewForPublishing = vi.fn();
    const commands = { content: { reviewForPublishing } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerPublishingCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/content-versions/" + contentVersionId + "/publish-policy-reviews",
      payload: {
        accountId,
        context: { ...commandContext(), actorType: "automation" },
        contextSnapshotReference: "snapshot://f13/policy",
        decision: "approved",
        expectedVersion: 0,
        reviewEvidence: { completed_by: "automation" },
        reviewerReference: "telegram:operator-1"
      }
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("business_blocked");
    expect(reviewForPublishing).not.toHaveBeenCalled();
  });
});
