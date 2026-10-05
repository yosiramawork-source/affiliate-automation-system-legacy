import { describe, it, expect } from "vitest";
import { FactDerivationEngine } from "../cpe/src/creative/fact-derivation-engine.js";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";
import { ClaimValidator } from "../cpe/src/truth/claim-validator.js";
import type { EnrichedProductTruth } from "../cpe/src/types.js";

describe("CPE Phase 4: Fact Derivation Engine", () => {
  it("derives rich persuasive chains (FACT -> BENEFIT -> PROBLEM -> STORY) from product truth", () => {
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

    const engine = new FactDerivationEngine();
    const derivations = engine.derive(enrichedTruth);

    expect(derivations.length).toBeGreaterThanOrEqual(7);

    // Verify dual-use mounting chain
    const mountingChain = derivations.find((d) => d.fact.includes("1/4") || d.fact.toLowerCase().includes("phone clip"));
    expect(mountingChain).toBeDefined();
    expect(mountingChain?.benefit).toContain("2-in-1");
    expect(mountingChain?.customer_problem).toContain("adapter");
    expect(mountingChain?.persuasive_story).toContain("ketinggalan");

    // Verify height chain
    const heightChain = derivations.find((d) => d.fact.toLowerCase().includes("tinggi") || d.fact.toLowerCase().includes("ketinggian"));
    expect(heightChain).toBeDefined();
    expect(heightChain?.customer_problem).toContain("dagu");

    // Verify no forbidden first-person ownership in stories
    const validator = new ClaimValidator();
    for (const d of derivations) {
      const mockScript: any = {
        candidate_id: "test",
        hook_line: d.persuasive_story.slice(0, 50),
        script_text: d.persuasive_story,
        cta_text: "Klik keranjang kuning sekarang.",
        estimated_duration_sec: 25,
        disclosure_text: "#afiliasi"
      };
      const validation = validator.validate(mockScript, baseTruth);
      expect(validation.forbidden_claims_detected).toEqual([]);
    }
  });
});
