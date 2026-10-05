import type { FactClassification, SourceEvidence } from "../types.js";

export class FactClassifier {
  /**
   * Classifies a fact into:
   * - "known": high confidence, verified across tier 1-3 or multiple sources
   * - "likely": good supporting evidence from marketplace / retailer (tier 4-5)
   * - "conflicted": material discrepancy across sources
   * - "unknown": insufficient or absent data
   */
  public classify(
    sources: SourceEvidence[],
    hasMaterialConflict = false,
    confidence = 0.8
  ): FactClassification {
    if (hasMaterialConflict) {
      return "conflicted";
    }

    if (!sources || sources.length === 0) {
      return "unknown";
    }

    const hasAuthoritativeTier = sources.some((s) => s.tier <= 3);
    const hasMultipleSources = sources.length >= 2;

    if (hasAuthoritativeTier || (hasMultipleSources && confidence >= 0.75)) {
      return "known";
    }

    if (sources.some((s) => s.tier <= 5) || confidence >= 0.6) {
      return "likely";
    }

    return "unknown";
  }
}
