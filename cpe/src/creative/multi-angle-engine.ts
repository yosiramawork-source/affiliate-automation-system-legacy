import type {
  ScriptCandidate,
  ProductTruth,
  StrategyInput,
  ChampionScript
} from "../types.js";
import { ClaimValidator } from "../truth/claim-validator.js";

export type AngleTaxonomy =
  | "problem_solution"
  | "feature_deepdive"
  | "comparison_alternative"
  | "beginner_guide"
  | "expert_workflow"
  | "portability_lifestyle"
  | "value_roi"
  | "objection_handling"
  | "social_proof_curation"
  | "curiosity_hook";

export const CREATIVE_ANGLES: readonly AngleTaxonomy[] = [
  "social_proof_curation",
  "problem_solution",
  "feature_deepdive",
  "comparison_alternative",
  "beginner_guide",
  "expert_workflow",
  "portability_lifestyle",
  "value_roi",
  "objection_handling",
  "curiosity_hook"
] as const;

export interface MultiAngleEngineOptions {
  similarityThreshold?: number; // default 0.65
  maxPerAngle?: number; // default 2
  minUniqueOutput?: number; // default 10
  claimValidator?: ClaimValidator;
}

export interface MultiAngleResult {
  champion: ChampionScript;
  ranked_candidates: ScriptCandidate[];
  backup_candidates: ScriptCandidate[];
  all_evaluated_candidates: ScriptCandidate[];
  total_generated: number;
  total_compliant: number;
  total_deduplicated: number;
  angles_represented: AngleTaxonomy[];
}

/**
 * Computes Jaccard word similarity between two texts.
 */
export function calculateTextSimilarity(a: string, b: string): number {
  const tokenize = (text: string): Set<string> =>
    new Set(
      text
        .toLowerCase()
        .replace(/[^\w\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 2)
    );

  const setA = tokenize(a);
  const setB = tokenize(b);

  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection++;
    }
  }

  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : intersection / union;
}

export class MultiAngleEngine {
  private similarityThreshold: number;
  private maxPerAngle: number;
  private minUniqueOutput: number;
  private claimValidator: ClaimValidator;

  constructor(options: MultiAngleEngineOptions = {}) {
    this.similarityThreshold = options.similarityThreshold ?? 0.65;
    this.maxPerAngle = options.maxPerAngle ?? 2;
    this.minUniqueOutput = options.minUniqueOutput ?? 10;
    this.claimValidator = options.claimValidator ?? new ClaimValidator();
  }

  /**
   * Evaluates, validates, deduplicates, and ranks raw script candidates.
   */
  public processCandidates(
    rawCandidates: ScriptCandidate[],
    truth: ProductTruth,
    input: StrategyInput
  ): MultiAngleResult {
    // 1. Validate compliance and claims for all raw candidates
    const allEvaluated: ScriptCandidate[] = [];
    const validated: ScriptCandidate[] = [];

    for (const cand of rawCandidates) {
      const claimResult = this.claimValidator.validate(cand, truth);
      const hasDisclosure =
        cand.disclosure_text &&
        input.required_disclosures.some(
          (req) =>
            cand.disclosure_text.toLowerCase().includes(req.toLowerCase()) ||
            cand.script_text.toLowerCase().includes(req.toLowerCase())
        );

      const isDurationValid =
        cand.estimated_duration_sec >= 12 && cand.estimated_duration_sec <= 65;

      const noFalseClaims = claimResult.passed;
      const passedCompliance =
        noFalseClaims && Boolean(hasDisclosure) && isDurationValid;

      const evaluatedCand: ScriptCandidate = {
        ...cand,
        quality_signals: {
          ...cand.quality_signals,
          disclosure_compliance: Boolean(hasDisclosure),
          no_false_claims: noFalseClaims,
          claim_validation_score: claimResult.score,
          claim_validation: claimResult
        }
      };

      allEvaluated.push(evaluatedCand);

      if (passedCompliance) {
        validated.push(evaluatedCand);
      }
    }

    if (validated.length === 0) {
      throw new Error(
        `All ${rawCandidates.length} generated script candidates failed compliance gates (disclosure, duration, or claim rules).`
      );
    }

    // 2. Deduplication & Diversity Filtering
    let filteredValidated = validated;
    if (truth.permissible_angles && truth.permissible_angles.length > 0) {
      const allowed = new Set(truth.permissible_angles.map((a) => a.toLowerCase()));
      const matched = validated.filter((cand) => {
        const angle = (cand.quality_signals.angle_category || "").toLowerCase();
        return allowed.has(angle);
      });
      // Fall back to full set if filtering eliminates all candidates
      if (matched.length > 0) {
        filteredValidated = matched;
      }
    }

    const deduplicated: ScriptCandidate[] = [];
    const angleCounts = new Map<string, number>();

    for (const cand of filteredValidated) {
      const angle = (cand.quality_signals.angle_category || "general").toLowerCase();

      // Check per-angle diversity cap if angle is specified
      const currentCount = angleCounts.get(angle) || 0;
      const effectiveMin = Math.min(this.minUniqueOutput, filteredValidated.length);
      if (currentCount >= this.maxPerAngle && deduplicated.length >= effectiveMin) {
        continue;
      }

      // Check text similarity against already-accepted candidates
      let isDuplicate = false;
      for (const accepted of deduplicated) {
        const similarity = calculateTextSimilarity(cand.script_text, accepted.script_text);
        if (similarity >= this.similarityThreshold) {
          isDuplicate = true;
          break;
        }
      }

      if (!isDuplicate) {
        deduplicated.push(cand);
        angleCounts.set(angle, currentCount + 1);
      }
    }

    // 3. Multi-Factor Scoring & Ranking
    const scoredCandidates = deduplicated.map((c) => {
      const hookScore = (c.quality_signals.hook_strength || 80) / 100 * 10;
      const infoScore = (c.quality_signals.information_density || 80) / 100 * 10;
      const claimScore = c.quality_signals.claim_validation_score ?? 10;

      // Composite score: 35% hook, 25% info density, 40% claim accuracy
      const compositeScore = hookScore * 0.35 + infoScore * 0.25 + claimScore * 0.4;

      return {
        candidate: c,
        compositeScore: Math.round(compositeScore * 100) / 100
      };
    });

    scoredCandidates.sort((a, b) => b.compositeScore - a.compositeScore);

    const rankedCandidates = scoredCandidates.map((sc) => sc.candidate);
    const championCand = rankedCandidates[0];

    const champion: ChampionScript = {
      candidate_id: championCand.candidate_id,
      script_text: championCand.script_text,
      hook_line: championCand.hook_line,
      cta_text: championCand.cta_text,
      estimated_duration_sec: championCand.estimated_duration_sec,
      disclosure_text: championCand.disclosure_text,
      selection_rationale: `Selected based on multi-factor creative engine scoring (score: ${scoredCandidates[0].compositeScore}/10). Passed all claim and diversity gates.`
    };

    const anglesRepresented = Array.from(angleCounts.keys()) as AngleTaxonomy[];

    return {
      champion,
      ranked_candidates: rankedCandidates,
      backup_candidates: rankedCandidates.slice(1),
      all_evaluated_candidates: allEvaluated,
      total_generated: rawCandidates.length,
      total_compliant: validated.length,
      total_deduplicated: deduplicated.length,
      angles_represented: anglesRepresented
    };
  }
}
