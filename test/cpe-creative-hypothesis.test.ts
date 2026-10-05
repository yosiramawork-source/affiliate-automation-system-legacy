import { describe, it, expect } from "vitest";
import { CreativeHypothesisGenerator } from "../cpe/src/creative/creative-hypothesis-generator.js";
import { CreativeScorer } from "../cpe/src/creative/creative-scorer.js";
import { FactDerivationEngine } from "../cpe/src/creative/fact-derivation-engine.js";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";
import type { EnrichedProductTruth } from "../cpe/src/types.js";

describe("CPE Phase 5: Creative Hypothesis Generator & Scorer", () => {
  it("generates 15 internal hypotheses, scores them, and filters to Top 10", () => {
    const assembler = new ProductTruthAssembler();
    const baseTruth = assembler.assemble({
      productName: "ULANZI MT-44",
      priceAmount: 249000,
      rating: 4.9,
      reviewCount: 1500
    });

    const enrichedTruth: EnrichedProductTruth = {
      ...baseTruth,
      enrichment_sources: [],
      enriched_attributes: [],
      attribute_conflicts: [],
      discovered_asset_urls: [],
      fact_derivations: []
    };

    const derivationEngine = new FactDerivationEngine();
    const derivations = derivationEngine.derive(enrichedTruth);

    const generator = new CreativeHypothesisGenerator({ targetOutputCount: 10 });
    const top10 = generator.generate(enrichedTruth, derivations);

    expect(top10.length).toBe(10);

    // Verify all have rich creative details
    for (const h of top10) {
      expect(h.angle_name.length).toBeGreaterThan(5);
      expect(h.target_audience.length).toBeGreaterThan(10);
      expect(h.core_problem.length).toBeGreaterThan(10);
      expect(h.creative_idea.length).toBeGreaterThan(15);
      expect(h.why_compelling.length).toBeGreaterThan(10);
      expect(h.product_presentation.length).toBeGreaterThan(10);
      expect(h.recommended_cta.length).toBeGreaterThan(5);
      expect(h.grounding_facts.length).toBeGreaterThanOrEqual(1);
      expect(h.score_breakdown).toBeDefined();
      expect(h.score_breakdown?.composite_score).toBeGreaterThan(5.0);
    }

    // Verify diversity (no category appears > 2 times)
    const categoryCounts: Record<string, number> = {};
    for (const h of top10) {
      categoryCounts[h.taxonomy_category] = (categoryCounts[h.taxonomy_category] || 0) + 1;
      expect(categoryCounts[h.taxonomy_category]).toBeLessThanOrEqual(2);
    }
  });

  it("converts CreativeHypothesis to legacy ScriptCandidate", () => {
    const generator = new CreativeHypothesisGenerator();
    const dummyHypo: any = {
      hypothesis_id: "test-1",
      taxonomy_category: "problem_solution",
      angle_name: "Solusi Solo Creator",
      target_audience: "Solo Vlogger",
      core_problem: "Ribet ganti setup",
      creative_idea: "Transisi 3 detik dari handheld ke standing",
      why_compelling: "Menghilangkan friksi",
      product_presentation: "Shot close-up",
      recommended_cta: "Beli sekarang",
      grounding_facts: ["Tinggi 146.5cm"],
      score_breakdown: { hook_strength: 9.0, product_fit: 9.0, claim_safety: 10.0 }
    };

    const cand = generator.toScriptCandidate(dummyHypo, 0);

    expect(cand.candidate_id).toBe("cand-1-problem_solution");
    expect(cand.hook_line).toBe("Solusi Solo Creator");
    expect(cand.creative_details?.angle_name).toBe("Solusi Solo Creator");
    expect(cand.quality_signals.disclosure_compliance).toBe(true);
    expect(cand.quality_signals.no_false_claims).toBe(true);
  });
});
