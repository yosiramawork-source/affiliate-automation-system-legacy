import { describe, expect, it } from "vitest";

import {
  evaluateOpportunitySelection,
  opportunitySelectionPolicyVersion,
  rankOpportunityCandidates,
  type OpportunityEvidence
} from "../src/application/policy/opportunity-selection-policy.js";

const now = new Date("2026-09-18T00:00:00.000Z");

function evidence(overrides: Partial<OpportunityEvidence> = {}): OpportunityEvidence {
  return {
    contentabilityScore: 80,
    demandScore: 90,
    economicsScore: 70,
    eligibility: "eligible",
    evidenceReferences: [{ observationId: "manual-observation-1", source_type: "manual_import" }],
    momentumScore: 80,
    observedAt: "2026-09-18T00:00:00.000Z",
    persistenceScore: 90,
    rating: 4.5,
    reviewCount: 100,
    riskLevel: "low",
    saturationScore: 20,
    trendScore: 70,
    ...overrides
  };
}

describe("opportunity selection policy v1", () => {
  it("uses demand and momentum as the main evidence signals in the golden score", () => {
    const result = evaluateOpportunitySelection(evidence(), now);

    expect(result).toMatchObject({
      evidenceConfidence: 1,
      outcome: "review_required",
      rubricVersion: opportunitySelectionPolicyVersion,
      selectionScore: 82.9
    });
    expect(result.positiveFactors.map((entry) => entry.dimension)).toEqual([
      "demand",
      "momentum",
      "trend_persistence"
    ]);
    expect(result.rationale).toContain(
      "Human review is required for every eligible candidate in this MVP policy."
    );
  });

  it("ranks current momentum above larger historical demand when the combined opportunity is higher", () => {
    const decliningLargeSeller = evaluateOpportunitySelection(
      evidence({ demandScore: 100, momentumScore: 15, trendScore: 20, persistenceScore: 30 }),
      now
    );
    const growingCandidate = evaluateOpportunitySelection(
      evidence({ demandScore: 72, momentumScore: 98, trendScore: 90, persistenceScore: 85 }),
      now
    );

    const ranked = rankOpportunityCandidates([
      {
        evidenceConfidence: decliningLargeSeller.evidenceConfidence,
        selectionId: "declining-large-seller",
        selectionScore: decliningLargeSeller.selectionScore
      },
      {
        evidenceConfidence: growingCandidate.evidenceConfidence,
        selectionId: "growing-candidate",
        selectionScore: growingCandidate.selectionScore
      }
    ]);

    expect(ranked.map((candidate) => candidate.selectionId)).toEqual([
      "growing-candidate",
      "declining-large-seller"
    ]);
  });

  it("penalizes stale evidence without treating it as equally fresh", () => {
    const fresh = evaluateOpportunitySelection(evidence(), now);
    const stale = evaluateOpportunitySelection(
      evidence({ observedAt: "2026-09-08T00:00:00.000Z" }),
      now
    );

    expect(stale.freshness).toMatchObject({ factor: 0.5, status: "stale" });
    expect(stale.selectionScore).toBe(41.45);
    expect(stale.selectionScore).toBeLessThan(fresh.selectionScore ?? 0);
  });

  it("does not convert unavailable optional evidence into a zero score", () => {
    const unavailableEconomics = evaluateOpportunitySelection(
      evidence({ economicsScore: undefined }),
      now
    );
    const zeroEconomics = evaluateOpportunitySelection(evidence({ economicsScore: 0 }), now);

    expect(unavailableEconomics.selectionScore).toBe(84.02);
    expect(zeroEconomics.selectionScore).toBe(77.3);
    expect(unavailableEconomics.factors).toContainEqual(
      expect.objectContaining({ dimension: "economics", status: "unavailable" })
    );
  });

  it("discounts rating evidence with no review volume", () => {
    const noReviewVolume = evaluateOpportunitySelection(evidence({ reviewCount: 0 }), now);
    const strongReviewVolume = evaluateOpportunitySelection(evidence({ reviewCount: 100 }), now);
    const noVolumeQuality = noReviewVolume.factors.find((entry) => entry.dimension === "quality");
    const strongVolumeQuality = strongReviewVolume.factors.find((entry) => entry.dimension === "quality");

    expect(noVolumeQuality?.score).toBe(18);
    expect(strongVolumeQuality?.score).toBe(90);
  });

  it("blocks ineligible, unknown, or critical-unavailable evidence without fabricating a score", () => {
    const ineligible = evaluateOpportunitySelection(evidence({ eligibility: "ineligible" }), now);
    const unknownRisk = evaluateOpportunitySelection(evidence({ riskLevel: "unknown" }), now);
    const missingDemand = evaluateOpportunitySelection(evidence({ demandScore: undefined }), now);

    for (const result of [ineligible, unknownRisk, missingDemand]) {
      expect(result.outcome).toBe("blocked");
      expect(result.evidenceConfidence).toBeUndefined();
      expect(result.selectionScore).toBeUndefined();
    }
  });

  it("keeps high-risk candidates reviewable while surfacing the risk to the reviewer", () => {
    const result = evaluateOpportunitySelection(evidence({ riskLevel: "high" }), now);

    expect(result.outcome).toBe("review_required");
    expect(result.negativeFactors).toContain("High risk requires explicit reviewer attention.");
  });
});
