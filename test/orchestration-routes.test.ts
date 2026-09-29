import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import type { ApplicationDatabase } from "../src/application/database/application-transaction.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerOrchestrationRoutes } from "../src/interfaces/http/orchestration-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const correlationId = "00000000-0000-4000-8000-000000000002";
const access = { internalApiToken: "test-internal-token" };

describe("orchestration routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("claims work only for the account carried by the authenticated command context", async () => {
    const claimNext = vi.fn(async () => undefined);
    const commands = {
      workItem: {
        claimNext,
        fail: vi.fn(),
        reclaimExpired: vi.fn()
      }
    } as unknown as ApplicationCommands;
    const database = { query: vi.fn() } as unknown as ApplicationDatabase;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerOrchestrationRoutes(app, commands, database, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/orchestration/accounts/" + accountId + "/work-items/claims",
      payload: {
        context: {
          accountId,
          actorReference: "n8n",
          actorType: "automation",
          correlationId,
          idempotencyKey: "claim-poll-1",
          policyVersion: "policy-v1"
        }
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ workItem: null });
    expect(claimNext).toHaveBeenCalledWith(expect.objectContaining({ accountId }));
  });

  it("rejects an account mismatch before it reaches the dispatcher", async () => {
    const claimNext = vi.fn();
    const commands = {
      workItem: {
        claimNext,
        fail: vi.fn(),
        reclaimExpired: vi.fn()
      }
    } as unknown as ApplicationCommands;
    const database = { query: vi.fn() } as unknown as ApplicationDatabase;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerOrchestrationRoutes(app, commands, database, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/orchestration/accounts/" + accountId + "/work-items/claims",
      payload: {
        context: {
          accountId: "00000000-0000-4000-8000-000000000003",
          actorType: "automation",
          correlationId,
          idempotencyKey: "claim-poll-2",
          policyVersion: "policy-v1"
        }
      }
    });

    expect(response.statusCode).toBe(403);
    expect(claimNext).not.toHaveBeenCalled();
  });

  it("forwards an explicit consumer filter to the claim boundary", async () => {
    const claimNext = vi.fn(async () => undefined);
    const commands = {
      workItem: {
        claimNext,
        fail: vi.fn(),
        reclaimExpired: vi.fn()
      }
    } as unknown as ApplicationCommands;
    const database = { query: vi.fn() } as unknown as ApplicationDatabase;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerOrchestrationRoutes(app, commands, database, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/orchestration/accounts/" + accountId + "/work-items/claims",
      payload: {
        consumerOrOperation: "workflow.approval.SelectionReview",
        context: {
          accountId,
          actorType: "automation",
          correlationId,
          idempotencyKey: "claim-selection-review-1",
          policyVersion: "policy-v1"
        }
      }
    });

    expect(response.statusCode).toBe(200);
    expect(claimNext).toHaveBeenCalledWith(
      expect.objectContaining({ accountId }),
      "workflow.approval.SelectionReview"
    );
  });

  it("reads a work item only through the explicit account boundary", async () => {
    const workItemId = "00000000-0000-4000-8000-000000000004";
    const database = {
      query: vi.fn(async () => ({
        rows: [{
          aggregate_id: "00000000-0000-4000-8000-000000000005",
          aggregate_type: "selection_decision",
          attempts: "1",
          consumer_or_operation: "workflow.approval.SelectionReview",
          item_type: "approval",
          payload: { approval: { selection_id: "00000000-0000-4000-8000-000000000005" } },
          state: "leased",
          state_version: "1",
          correlation_id: correlationId,
          causation_id: null,
          work_item_id: workItemId
        }]
      }))
    } as unknown as ApplicationDatabase;
    const commands = {
      workItem: {
        claimNext: vi.fn(),
        fail: vi.fn(),
        reclaimExpired: vi.fn()
      }
    } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerOrchestrationRoutes(app, commands, database, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "GET",
      url: "/v1/orchestration/accounts/" + accountId + "/work-items/" + workItemId
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      workItem: {
        state: "leased",
        stateVersion: 1,
        workItemId
      }
    });
    expect(database.query).toHaveBeenCalledWith(expect.stringContaining("account_id = $1"), [
      accountId,
      workItemId
    ]);
  });
});
