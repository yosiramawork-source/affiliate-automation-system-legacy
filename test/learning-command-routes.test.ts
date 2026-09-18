import { afterEach, describe, expect, it, vi } from "vitest";

import type { ApplicationCommands } from "../src/application/application-commands.js";
import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { registerLearningCommandRoutes } from "../src/interfaces/http/learning-command-routes.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const numeratorId = "00000000-0000-4000-8000-000000000002";
const denominatorId = "00000000-0000-4000-8000-000000000003";
const derivedMetricId = "00000000-0000-4000-8000-000000000004";
const learningId = "00000000-0000-4000-8000-000000000005";
const correlationId = "00000000-0000-4000-8000-000000000006";
const access = { internalApiToken: "test-internal-token" };

function commandContext() {
  return {
    accountId,
    actorReference: "telegram:operator-1",
    actorType: "human",
    correlationId,
    idempotencyKey: "f15-route-command",
    policyVersion: "learning-v1"
  };
}

describe("learning command routes", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map((app) => app.close()));
    applications.length = 0;
  });

  it("accepts a protected request for a reproducible derived ratio", async () => {
    const createDerivedRatio = vi.fn(async () => ({
      aggregateId: derivedMetricId,
      aggregateType: "learning_record",
      replayed: false
    }));
    const commands = { learning: { createDerivedRatio } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerLearningCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/learning/derived-ratios",
      payload: {
        accountId,
        context: commandContext(),
        contextSnapshotReference: "snapshot://f15/derived",
        denominatorObservationId: denominatorId,
        derivedMetricId,
        formulaVersion: "ratio-v1",
        metricName: "click_through_rate",
        metricUnit: "ratio",
        numeratorObservationId: numeratorId,
        ownerReference: "operator-1"
      }
    });

    expect(response.statusCode).toBe(202);
    expect(createDerivedRatio).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, numeratorObservationId: numeratorId })
    );
  });

  it("rejects a non-human learning approval before the command boundary", async () => {
    const reviewRecommendation = vi.fn();
    const commands = { learning: { reviewRecommendation } } as unknown as ApplicationCommands;
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    registerLearningCommandRoutes(app, commands, access);

    const response = await app.inject({
      headers: { authorization: "Bearer test-internal-token" },
      method: "POST",
      url: "/v1/commands/learning/" + learningId + "/reviews",
      payload: {
        accountId,
        context: { ...commandContext(), actorType: "automation" },
        contextSnapshotReference: "snapshot://f15/review",
        decision: "approved",
        expectedVersion: 0,
        expiresAt: "2027-01-01T00:00:00.000Z",
        reviewEvidence: { checklist: "claimed" },
        reviewerReference: "telegram:operator-1"
      }
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe("business_blocked");
    expect(reviewRecommendation).not.toHaveBeenCalled();
  });
});
