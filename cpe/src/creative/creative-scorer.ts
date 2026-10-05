import type { CreativeHypothesis, CreativeScore, EnrichedProductTruth } from "../types.js";
import { calculateTextSimilarity } from "./multi-angle-engine.js";

export class CreativeScorer {
  /**
   * Scores a single creative hypothesis across 8 marketing & production dimensions.
   */
  public score(
    hypothesis: CreativeHypothesis,
    allHypotheses: CreativeHypothesis[],
    truth: EnrichedProductTruth
  ): CreativeScore {
    // 1. Audience relevance (0 - 10): specific persona gets higher score
    const aud = hypothesis.target_audience.toLowerCase();
    let audience_relevance = 7.0;
    if (aud.includes("solo") || aud.includes("vlogger") || aud.includes("creator") || aud.includes("affiliate") || aud.includes("traveler") || aud.includes("reviewer")) {
      audience_relevance = 9.0;
    }
    if (aud.length > 20) audience_relevance += 0.5;

    // 2. Hook strength (0 - 10): curiosity, contrast, problem agitation
    const hook = hypothesis.creative_idea.toLowerCase();
    let hook_strength = 7.5;
    if (hook.includes("?") || hook.includes("jangan") || hook.includes("berhenti") || hook.includes("rahasia") || hook.includes("vs") || hook.includes("drama")) {
      hook_strength = 9.0;
    }

    // 3. Visualizability (0 - 10): concrete actions/cues
    const vis = hypothesis.product_presentation.toLowerCase();
    let visualizability = 7.0;
    if (vis.includes("tarik") || vis.includes("kunci") || vis.includes("close-up") || vis.includes("transisi") || vis.includes("putar") || vis.includes("demo")) {
      visualizability = 9.2;
    }

    // 4. Originality (0 - 10): similarity to peer candidates
    let maxSim = 0;
    for (const peer of allHypotheses) {
      if (peer.hypothesis_id === hypothesis.hypothesis_id) continue;
      const sim = calculateTextSimilarity(hypothesis.creative_idea, peer.creative_idea);
      if (sim > maxSim) maxSim = sim;
    }
    const originality = Math.max(5.0, Math.min(10.0, Math.round((1 - maxSim) * 10 * 10) / 10));

    // 5. Product fit (0 - 10): grounded in verified attributes
    const product_fit = hypothesis.grounding_facts.length >= 2 ? 9.5 : hypothesis.grounding_facts.length === 1 ? 8.5 : 6.0;

    // 6. CTA potential (0 - 10): actionable CTA
    const cta = hypothesis.recommended_cta.toLowerCase();
    let cta_potential = 7.0;
    if (cta.includes("keranjang") || cta.includes("cek") || cta.includes("link") || cta.includes("sekarang") || cta.includes("promo")) {
      cta_potential = 9.0;
    }

    // 7. Production feasibility (0 - 10)
    const production_feasibility =
      hypothesis.production_feasibility === "high" ? 9.5 : hypothesis.production_feasibility === "medium" ? 8.0 : 6.0;

    // 8. Claim safety (0 - 10)
    let claim_safety = 10.0;
    const fullText = `${hypothesis.creative_idea} ${hypothesis.why_compelling}`.toLowerCase();
    if (fullText.includes("terbaik di dunia") || fullText.includes("nomor satu")) {
      claim_safety -= 4.0;
    }

    // Composite score weighted sum
    const composite_score =
      audience_relevance * 0.2 +
      hook_strength * 0.15 +
      visualizability * 0.15 +
      originality * 0.15 +
      product_fit * 0.1 +
      cta_potential * 0.1 +
      production_feasibility * 0.1 +
      claim_safety * 0.05;

    return {
      audience_relevance: Math.round(audience_relevance * 10) / 10,
      hook_strength: Math.round(hook_strength * 10) / 10,
      visualizability: Math.round(visualizability * 10) / 10,
      originality: Math.round(originality * 10) / 10,
      product_fit: Math.round(product_fit * 10) / 10,
      cta_potential: Math.round(cta_potential * 10) / 10,
      production_feasibility: Math.round(production_feasibility * 10) / 10,
      claim_safety: Math.round(claim_safety * 10) / 10,
      composite_score: Math.round(composite_score * 100) / 100
    };
  }

  /**
   * Filters duplicates, applies category diversity, scores, and ranks to select Top N candidates.
   */
  public rankAndFilter(
    hypotheses: CreativeHypothesis[],
    truth: EnrichedProductTruth,
    targetCount = 10
  ): CreativeHypothesis[] {
    // 1. Score all hypotheses
    const scoredHypotheses = hypotheses.map((h) => {
      const scoreBreakdown = this.score(h, hypotheses, truth);
      return {
        ...h,
        score_breakdown: scoreBreakdown
      };
    });

    // 2. Sort descending by composite score
    scoredHypotheses.sort(
      (a, b) => (b.score_breakdown?.composite_score || 0) - (a.score_breakdown?.composite_score || 0)
    );

    // 3. Deduplicate by text similarity & enforce diversity (max 2 per category)
    const selected: CreativeHypothesis[] = [];
    const categoryCounts = new Map<string, number>();

    for (const cand of scoredHypotheses) {
      const cat = cand.taxonomy_category.toLowerCase();
      const currentCatCount = categoryCounts.get(cat) || 0;

      // Category diversity cap: max 2 per taxonomy category unless we need more to reach targetCount
      if (currentCatCount >= 2 && selected.length + (scoredHypotheses.length - selected.length) > targetCount) {
        continue;
      }

      // Similarity check against already selected
      let isDuplicate = false;
      for (const accepted of selected) {
        const sim = calculateTextSimilarity(cand.creative_idea, accepted.creative_idea);
        if (sim >= 0.6) {
          isDuplicate = true;
          break;
        }
      }

      if (!isDuplicate) {
        selected.push(cand);
        categoryCounts.set(cat, currentCatCount + 1);
        if (selected.length >= targetCount) {
          break;
        }
      }
    }

    // If still under target count, fill from remaining scored candidates
    if (selected.length < targetCount) {
      for (const cand of scoredHypotheses) {
        if (!selected.some((s) => s.hypothesis_id === cand.hypothesis_id)) {
          selected.push(cand);
          if (selected.length >= targetCount) break;
        }
      }
    }

    return selected.slice(0, targetCount);
  }
}
