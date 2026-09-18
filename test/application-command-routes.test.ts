import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerApplicationCommandRoutes } from "../src/interfaces/http/application-command-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const publicationId = "00000000-0000-4000-8000-000000000002";
const correlationId = "00000000-0000-4000-8000-000000000003";
const access = { internalApiToken: "test-internal-token" };

describe("application command routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("validates a transition request before delegating it to the command boundary", async () => {
    const transition = vi.fn(async () => ({
      aggregateId: publicationId,
      aggregateType: "publication",
      replayed: false
    }));
    const commands = {
      publication: { transition },
      workItem: { complete: vi.fn() }
    } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerApplicationCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: {
        authorization: "Bearer test-internal-token",
        "x-request-id": "request_1234"
      },
      method: "POST",
      url: "/v1/commands/publications/" + publicationId + "/transitions",
      payload: {
        context: {
          accountId,
          actorType: "human",
          correlationId,
          idempotencyKey: "publication-transition-1",
          policyVersion: "policy-v1"
        },
        contextSnapshotReference: "snapshot://publication/1",
        expectedState: "planned",
        expectedVersion: 0,
        targetState: "ready_to_publish"
      }
    });

    expect(response.statusCode).toBe(202);
    expect(transition).toHaveBeenCalledWith(
      expect.objectContaining({
        publicationId,
        context: expect.objectContaining({ accountId, requestId: "request_1234" })
      })
    );
  });

  it("returns a safe validation error without calling the command boundary", async () => {
    const transition = vi.fn();
    const commands = {
      publication: { transition },
      workItem: { complete: vi.fn() }
    } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerApplicationCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/publications/not-a-uuid/transitions",
      payload: {}
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
    expect(transition).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated request before reaching the command boundary", async () => {
    const transition = vi.fn();
    const commands = {
      publication: { transition },
      workItem: { complete: vi.fn() }
    } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerApplicationCommandRoutes(app, commands, access);

    const response = await app.inject({
      method: "POST",
      url: "/v1/commands/publications/" + publicationId + "/transitions",
      payload: {}
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe("unauthorized");
    expect(transition).not.toHaveBeenCalled();
  });
});
