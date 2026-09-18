import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerPerformanceCommandRoutes } from "../src/interfaces/http/performance-command-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const publicationId = "00000000-0000-4000-8000-000000000002";
const observationId = "00000000-0000-4000-8000-000000000003";
const correlationId = "00000000-0000-4000-8000-000000000004";
const access = { internalApiToken: "test-internal-token" };

describe("performance command routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("accepts a protected structured manual import", async () => {
    const importManual = vi.fn(async () => ({
      aggregateId: observationId,
      aggregateType: "performance_observation",
      replayed: false
    }));
    const commands = { performance: { importManual } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerPerformanceCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/performance/manual-imports",
      payload: {
        accountId,
        attributionQuality: "medium",
        availability: "observed",
        context: {
          accountId,
          actorType: "human",
          correlationId,
          idempotencyKey: "f14-manual-import",
          policyVersion: "performance-v1"
        },
        contextSnapshotReference: "snapshot://f14/performance",
        metricName: "views",
        metricObservationId: observationId,
        metricUnit: "count",
        metricValue: 100,
        observedAt: "2026-09-18T12:10:00.000Z",
        publicationId,
        rawReference: { imported_by: "operator" },
        revision: 1,
        windowEndedAt: "2026-09-18T12:00:00.000Z",
        windowStartedAt: "2026-09-18T11:00:00.000Z"
      }
    });

    expect(response.statusCode).toBe(202);
    expect(importManual).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      availability: "observed",
      publicationId
    }));
  });

  it("rejects invalid availability before it reaches the command boundary", async () => {
    const importManual = vi.fn();
    const commands = { performance: { importManual } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerPerformanceCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/performance/manual-imports",
      payload: { availability: "zero" }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("validation_error");
    expect(importManual).not.toHaveBeenCalled();
  });
});
