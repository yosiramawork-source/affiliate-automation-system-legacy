import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import type { ApplicationDatabase } from "../src/application/database/application-transaction.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerControlPlaneRoutes } from "../src/interfaces/http/control-plane-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const correlationId = "00000000-0000-4000-8000-000000000003";
const access = { internalApiToken: "test-internal-token" };

describe("control-plane routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("protects account configuration changes and preserves command context", async () => {
    const updateConfiguration = vi.fn(async () => ({
      aggregateId: accountId,
      aggregateType: "account",
      replayed: false
    }));
    const commands = {
      account: { updateConfiguration, transitionStatus: vi.fn() }
    } as unknown as ApplicationCommands;
    const database = { query: vi.fn() } as unknown as ApplicationDatabase;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerControlPlaneRoutes(app, commands, database, access);

    const response = await app.inject({
      headers: {
        authorization: "Bearer test-internal-token",
        "x-request-id": "control_plane_request"
      },
      method: "POST",
      url: "/v1/control-plane/accounts/" + accountId + "/configuration",
      payload: {
        audienceProfile: { language: "id" },
        automationMode: "assisted",
        context: {
          accountId,
          actorType: "human",
          correlationId,
          idempotencyKey: "account-config-1",
          policyVersion: "policy-v1"
        },
        expectedVersion: 0,
        maturity: "new",
        niche: "example-niche",
        policyProfile: { publishing: "assisted" },
        policyVersion: "policy-v1"
      }
    });

    expect(response.statusCode).toBe(202);
    expect(updateConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId,
        expectedVersion: 0,
        context: expect.objectContaining({ requestId: "control_plane_request" })
      })
    );
  });

  it("rejects unauthenticated snapshots before querying PostgreSQL", async () => {
    const database = { query: vi.fn() } as unknown as ApplicationDatabase;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerControlPlaneRoutes(app, {} as ApplicationCommands, database, access);

    const response = await app.inject({
      method: "GET",
      url: "/v1/control-plane/accounts/" + accountId + "/snapshot"
    });

    expect(response.statusCode).toBe(401);
    expect(database.query).not.toHaveBeenCalled();
  });
});
