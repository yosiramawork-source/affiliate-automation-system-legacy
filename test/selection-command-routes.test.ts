import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerSelectionCommandRoutes } from "../src/interfaces/http/selection-command-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const selectionId = "00000000-0000-4000-8000-000000000002";
const correlationId = "00000000-0000-4000-8000-000000000003";
const access = { internalApiToken: "test-internal-token" };

describe("selection command routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("accepts structured evidence only through the protected evaluation boundary", async () => {
    const evaluateCandidate = vi.fn(async () => ({
      aggregateId: selectionId,
      aggregateType: "selection_decision",
      replayed: false
    }));
    const commands = { selection: { evaluateCandidate, transition: vi.fn() } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerSelectionCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/selections/evaluations",
      payload: {
        context: {
          accountId,
          actorType: "automation",
          correlationId,
          idempotencyKey: "selection-evaluation-1",
          policyVersion: "policy-v1"
        },
        contextSnapshotReference: "snapshot://research/1",
        evidence: {
          demandScore: 90,
          eligibility: "eligible",
          evidenceReferences: [{ observationId: "00000000-0000-4000-8000-000000000004" }],
          momentumScore: 80,
          observedAt: "2026-09-18T00:00:00.000Z",
          riskLevel: "low"
        },
        offerId: selectionId,
        selectionCycleKey: "cycle-1",
        selectionId
      }
    });

    expect(response.statusCode).toBe(202);
    expect(evaluateCandidate).toHaveBeenCalledWith(
      expect.objectContaining({
        offerId: selectionId,
        selectionId,
        evidence: expect.objectContaining({ demandScore: 90, momentumScore: 80 })
      })
    );
  });

  it("protects an approval transition and forwards the command context", async () => {
    const transition = vi.fn(async () => ({
      aggregateId: selectionId,
      aggregateType: "selection_decision",
      replayed: false
    }));
    const commands = { selection: { transition } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerSelectionCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/selections/" + selectionId + "/transitions",
      payload: {
        context: {
          accountId,
          actorReference: "telegram:operator-1",
          actorType: "human",
          correlationId,
          idempotencyKey: "selection-approve-1",
          policyVersion: "policy-v1"
        },
        contextSnapshotReference: "snapshot://selection/2",
        expectedState: "evaluated",
        expectedVersion: 0,
        reviewerReference: "telegram:operator-1",
        targetState: "selected"
      }
    });

    expect(response.statusCode).toBe(202);
    expect(transition).toHaveBeenCalledWith(
      expect.objectContaining({
        selectionId,
        context: expect.objectContaining({ accountId })
      })
    );
  });

  it("rejects an unauthenticated transition before it reaches the command boundary", async () => {
    const transition = vi.fn();
    const commands = { selection: { transition } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerSelectionCommandRoutes(app, commands, access);

    const response = await app.inject({
      method: "POST",
      url: "/v1/commands/selections/" + selectionId + "/transitions",
      payload: {}
    });

    expect(response.statusCode).toBe(401);
    expect(transition).not.toHaveBeenCalled();
  });
});
