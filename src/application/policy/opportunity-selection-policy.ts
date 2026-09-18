import { applicationError } from "../errors/application-errors.js";

export const opportunitySelectionPolicyVersion = "opportunity-v1";

export type EligibilityStatus = "eligible" | "ineligible" | "unknown";
export type RiskLevel = "low" | "medium" | "high" | "blocked" | "unknown";

export interface OpportunityEvidence {
  contentabilityScore?: number;
  demandScore?: number;
  economicsScore?: number;
  eligibility: EligibilityStatus;
  evidenceReferences: Record<string, unknown>[];
  momentumScore?: number;
  observedAt: string;
  persistenceScore?: number;
  rating?: number;
  reviewCount?: number;
  riskLevel: RiskLevel;
  saturationScore?: number;
  trendScore?: number;
}

interface SelectionPolicy {
  freshness: {
    freshWithinHours: number;
    minimumFactor: number;
    staleAfterHours: number;
  };
  quality: {
    ratingScaleMaximum: number;
    reviewCountForFullStrength: number;
    reviewCountMinimumStrength: number;
  };
  version: string;
  weights: {
    competition: number;
    contentability: number;
    demand: number;
    economics: number;
    momentum: number;
    quality: number;
    trendPersistence: number;
  };
}

export const opportunitySelectionPolicyV1: Readonly<SelectionPolicy> = Object.freeze({
  freshness: {
    freshWithinHours: 24,
    minimumFactor: 0.5,
    staleAfterHours: 168
  },
  quality: {
    ratingScaleMaximum: 5,
    reviewCountForFullStrength: 100,
    reviewCountMinimumStrength: 0.2
  },
  version: opportunitySelectionPolicyVersion,
  weights: {
    competition: 0.1,
    contentability: 0.05,
    demand: 0.25,
    economics: 0.08,
    momentum: 0.25,
    quality: 0.12,
    trendPersistence: 0.15
  }
});

export interface SelectionFactor {
  contribution?: number;
  dimension:
    | "competition"
    | "contentability"
    | "demand"
    | "economics"
    | "momentum"
    | "quality"
    | "trend_persistence";
  label: string;
  score?: number;
  status: "observed" | "unavailable";
  weight: number;
}

export interface OpportunitySelectionEvaluation {
  evidenceConfidence?: number;
  factors: SelectionFactor[];
  freshness: {
    ageHours: number;
    factor: number;
    status: "fresh" | "aging" | "stale";
  };
  negativeFactors: string[];
  outcome: "blocked" | "review_required";
  policySnapshot: SelectionPolicy;
  positiveFactors: SelectionFactor[];
  rationale: string[];
  riskAndEligibility: {
    eligibility: EligibilityStatus;
    riskLevel: RiskLevel;
  };
  rubricVersion: string;
  selectionScore?: number;
}

export interface RankableOpportunity {
  evidenceConfidence?: number;
  selectionId: string;
  selectionScore?: number;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function requireScore(value: number | undefined, field: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw applicationError("validation_error", field + " must be between 0 and 100.");
  }

  return value;
}

function requireRating(value: number | undefined, policy: SelectionPolicy): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Number.isFinite(value) || value < 0 || value > policy.quality.ratingScaleMaximum) {
    throw applicationError(
      "validation_error",
      "rating must be within the configured rating scale."
    );
  }

  return value;
}

function requireReviewCount(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!Number.isInteger(value) || value < 0) {
    throw applicationError("validation_error", "reviewCount must be a non-negative integer.");
  }

  return value;
}

function trendPersistenceScore(trend: number | undefined, persistence: number | undefined): number | undefined {
  const values = [trend, persistence].filter((value): value is number => value !== undefined);
  return values.length === 0 ? undefined : values.reduce((total, value) => total + value, 0) / values.length;
}

function qualityScore(
  rating: number | undefined,
  reviewCount: number | undefined,
  policy: SelectionPolicy
): number | undefined {
  if (rating === undefined || reviewCount === undefined) {
    return undefined;
  }

  const reviewStrength = Math.min(
    1,
    Math.log10(reviewCount + 1) / Math.log10(policy.quality.reviewCountForFullStrength + 1)
  );
  const volumeAdjustedStrength =
    policy.quality.reviewCountMinimumStrength +
    (1 - policy.quality.reviewCountMinimumStrength) * reviewStrength;

  return (rating / policy.quality.ratingScaleMaximum) * 100 * volumeAdjustedStrength;
}

function freshness(observedAt: string, now: Date, policy: SelectionPolicy) {
  const observedAtMs = Date.parse(observedAt);
  if (Number.isNaN(observedAtMs)) {
    throw applicationError("validation_error", "observedAt must be an ISO timestamp.");
  }

  const ageHours = Math.max(0, (now.getTime() - observedAtMs) / 3_600_000);
  if (ageHours <= policy.freshness.freshWithinHours) {
    return { ageHours: round(ageHours), factor: 1, status: "fresh" as const };
  }

  if (ageHours >= policy.freshness.staleAfterHours) {
    return {
      ageHours: round(ageHours),
      factor: policy.freshness.minimumFactor,
      status: "stale" as const
    };
  }

  const ratio =
    (ageHours - policy.freshness.freshWithinHours) /
    (policy.freshness.staleAfterHours - policy.freshness.freshWithinHours);
  return {
    ageHours: round(ageHours),
    factor: round(1 - ratio * (1 - policy.freshness.minimumFactor)),
    status: "aging" as const
  };
}

function factor(
  dimension: SelectionFactor["dimension"],
  label: string,
  score: number | undefined,
  weight: number
): SelectionFactor {
  return score === undefined
    ? { dimension, label, status: "unavailable", weight }
    : { contribution: round(score * weight), dimension, label, score: round(score), status: "observed", weight };
}

function validateGate(evidence: OpportunityEvidence): string[] {
  const reasons: string[] = [];

  if (evidence.eligibility === "ineligible") {
    reasons.push("Offer is not eligible for selection.");
  } else if (evidence.eligibility === "unknown") {
    reasons.push("Eligibility is unavailable and cannot be inferred.");
  }

  if (evidence.riskLevel === "blocked") {
    reasons.push("Risk policy blocks this offer from selection.");
  } else if (evidence.riskLevel === "unknown") {
    reasons.push("Risk status is unavailable and cannot be inferred.");
  }

  if (evidence.demandScore === undefined) {
    reasons.push("Demand evidence is required but unavailable.");
  }

  if (evidence.momentumScore === undefined) {
    reasons.push("Momentum evidence is required but unavailable.");
  }

  return reasons;
}

export function evaluateOpportunitySelection(
  evidence: OpportunityEvidence,
  now = new Date(),
  policy: SelectionPolicy = opportunitySelectionPolicyV1
): OpportunitySelectionEvaluation {
  if (!Array.isArray(evidence.evidenceReferences) || evidence.evidenceReferences.length === 0) {
    throw applicationError("validation_error", "At least one evidence reference is required.");
  }

  if (!evidence.evidenceReferences.every((reference) => typeof reference === "object" && reference !== null)) {
    throw applicationError("validation_error", "Each evidence reference must be an object.");
  }

  const demandScore = requireScore(evidence.demandScore, "demandScore");
  const momentumScore = requireScore(evidence.momentumScore, "momentumScore");
  const trendScore = requireScore(evidence.trendScore, "trendScore");
  const persistenceScore = requireScore(evidence.persistenceScore, "persistenceScore");
  const economicsScore = requireScore(evidence.economicsScore, "economicsScore");
  const contentabilityScore = requireScore(evidence.contentabilityScore, "contentabilityScore");
  const saturationScore = requireScore(evidence.saturationScore, "saturationScore");
  const rating = requireRating(evidence.rating, policy);
  const reviewCount = requireReviewCount(evidence.reviewCount);
  const factors = [
    factor("demand", "Demand", demandScore, policy.weights.demand),
    factor("momentum", "Momentum", momentumScore, policy.weights.momentum),
    factor(
      "trend_persistence",
      "Trend and persistence",
      trendPersistenceScore(trendScore, persistenceScore),
      policy.weights.trendPersistence
    ),
    factor("quality", "Quality", qualityScore(rating, reviewCount, policy), policy.weights.quality),
    factor("economics", "Economics", economicsScore, policy.weights.economics),
    factor("contentability", "Contentability", contentabilityScore, policy.weights.contentability),
    factor(
      "competition",
      "Competition and saturation",
      saturationScore === undefined ? undefined : 100 - saturationScore,
      policy.weights.competition
    )
  ];
  const dataFreshness = freshness(evidence.observedAt, now, policy);
  const blockedReasons = validateGate({ ...evidence, demandScore, momentumScore });
  const negativeFactors = [
    ...blockedReasons,
    ...(dataFreshness.factor < 1 ? ["Research evidence is no longer fresh."] : []),
    ...(evidence.riskLevel === "high" ? ["High risk requires explicit reviewer attention."] : []),
    ...factors
      .filter((entry) => entry.status === "unavailable")
      .map((entry) => entry.label + " evidence is unavailable and was not scored.")
  ];

  if (blockedReasons.length > 0) {
    return {
      factors,
      freshness: dataFreshness,
      negativeFactors,
      outcome: "blocked",
      policySnapshot: policy,
      positiveFactors: [],
      rationale: blockedReasons,
      riskAndEligibility: { eligibility: evidence.eligibility, riskLevel: evidence.riskLevel },
      rubricVersion: policy.version
    };
  }

  const observedFactors = factors.filter(
    (entry): entry is SelectionFactor & { contribution: number; score: number } =>
      entry.status === "observed" && entry.contribution !== undefined && entry.score !== undefined
  );
  const observedWeight = observedFactors.reduce((total, entry) => total + entry.weight, 0);
  const rawScore = observedFactors.reduce((total, entry) => total + entry.contribution, 0) / observedWeight;
  const selectionScore = round(rawScore * dataFreshness.factor);
  const evidenceConfidence = round(observedWeight * dataFreshness.factor);
  const positiveFactors = [...observedFactors]
    .sort((left, right) => right.contribution - left.contribution)
    .slice(0, 3);

  return {
    evidenceConfidence,
    factors,
    freshness: dataFreshness,
    negativeFactors,
    outcome: "review_required",
    policySnapshot: policy,
    positiveFactors,
    rationale: [
      "Eligible candidate ranked by evidence-based opportunity score.",
      "Human review is required for every eligible candidate in this MVP policy."
    ],
    riskAndEligibility: { eligibility: evidence.eligibility, riskLevel: evidence.riskLevel },
    rubricVersion: policy.version,
    selectionScore
  };
}

export function rankOpportunityCandidates<T extends RankableOpportunity>(candidates: readonly T[]): T[] {
  return [...candidates].sort((left, right) => {
    const scoreDifference = (right.selectionScore ?? -1) - (left.selectionScore ?? -1);
    if (scoreDifference !== 0) {
      return scoreDifference;
    }

    const confidenceDifference = (right.evidenceConfidence ?? -1) - (left.evidenceConfidence ?? -1);
    return confidenceDifference !== 0
      ? confidenceDifference
      : left.selectionId.localeCompare(right.selectionId);
  });
}
