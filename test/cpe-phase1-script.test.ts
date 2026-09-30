import { describe, it, expect } from "vitest";
import { GeminiScriptAdapter } from "../cpe/src/adapters/script/gemini-script-adapter.js";
import { ContentStrategist } from "../cpe/src/strategy/content-strategist.js";
import type { StrategyInput, ScriptProvider } from "../cpe/src/types.js";

const ulanziPilotInput: StrategyInput = {
  product_name: "ULANZI MT-44 Extendable Phone Tripod",
  seller_name: "ULANZI Official Shop",
  platform: "Shopee Indonesia",
  price_amount: 349000,
  rating: 4.9,
  sales_signal: "1000+",
  research_signals: {
    risk: "no_obvious_product_risk_observed",
    demand: "positive",
    momentum: "unknown",
    competition: "high",
    persistence: "positive",
    contentability: "positive",
    affiliate_eligibility: "unknown"
  },
  brief_description: "ULANZI MT-44 review and extendable features",
  audience: {
    target: "Vloggers",
    locale: "id-ID"
  },
  angle: "Productivity and stable vlogging",
  intended_format: "Short form video",
  required_disclosures: ["Affiliate Link"],
  content_constraints: {
    has_physical_product: false, // Pilot product: no physical access
    max_duration_sec: 35,
    aspect_ratio: "9:16"
  }
};

describe("CPE Phase 1: Script Generation Adapter (Gemini)", () => {
  it("reports unavailable if API key is not configured in environment", async () => {
    const adapter = new GeminiScriptAdapter({ apiKey: "" });
    const avail = await adapter.checkAvailability();
    expect(avail.state).toBe("unavailable");
  });

  it("generates strategy with informed_curator voice when has_physical_product=false", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(ulanziPilotInput);

    expect(strategy.content_type).toBe("informational_curation");
    expect(strategy.narrative_voice).toBe("informed_curator");
    expect(strategy.constraint_notes).toContain("Zero first-person ownership claims");
  });

  it("generates exactly 3 candidates with quality signals", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(ulanziPilotInput);
    const candidates = await adapter.generateCandidates(strategy, ulanziPilotInput, 3);

    expect(candidates).toHaveLength(3);
    for (const cand of candidates) {
      expect(cand.candidate_id).toBeDefined();
      expect(cand.script_text.length).toBeGreaterThan(20);
      expect(cand.hook_line.length).toBeGreaterThan(5);
      expect(cand.cta_text.length).toBeGreaterThan(5);
      expect(cand.quality_signals.disclosure_compliance).toBe(true);
      expect(cand.quality_signals.no_false_claims).toBe(true);
    }
  });

  it("ranks and selects 1 champion script deterministically", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(ulanziPilotInput);
    const candidates = await adapter.generateCandidates(strategy, ulanziPilotInput, 3);
    const champion = await adapter.rankAndSelect(candidates);

    expect(champion.candidate_id).toBeDefined();
    expect(champion.script_text).toBeDefined();
    expect(champion.selection_rationale).toContain("champion");
  });

  it("generates generic product-agnostic candidates without hardcoded tripod terms", async () => {
    const adapter = new GeminiScriptAdapter();
    const genericInput: StrategyInput = {
      ...ulanziPilotInput,
      product_name: "Ergonomic Mechanical Keyboard",
      seller_name: "TechGear Official Store",
      price_amount: 850000,
      rating: 4.8,
      sales_signal: "5000+"
    };
    const strategy = await adapter.generateStrategy(genericInput);
    const candidates = await adapter.generateCandidates(strategy, genericInput, 20);

    expect(candidates).toHaveLength(20);
    for (const cand of candidates) {
      expect(cand.script_text).toContain("Ergonomic Mechanical Keyboard");
      expect(cand.script_text.toLowerCase()).not.toContain("tripod");
      expect(cand.script_text.toLowerCase()).not.toContain("teleskopik");
      expect(cand.script_text.toLowerCase()).not.toContain("holder hp");
      expect(cand.script_text.toLowerCase()).not.toContain("tongsis");
    }
  });
});

describe("CPE Phase 1: Content Strategist & Guardrails", () => {
  it("filters out false ownership claims when has_physical_product=false", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategist = new ContentStrategist(adapter);

    const result = await strategist.run(ulanziPilotInput);

    // Verify candidates have been inspected and generated across diverse angles
    expect(result.candidates.length).toBeGreaterThanOrEqual(10);
    expect(result.champion).toBeDefined();

    // Verify champion contains ZERO false ownership claims
    const forbidden = ["saya sudah coba", "pengalaman saya", "setelah saya pakai", "saya beli"];
    for (const phrase of forbidden) {
      expect(result.champion.script_text.toLowerCase()).not.toContain(phrase);
    }

    // Verify disclosure is attached
    expect(result.champion.disclosure_text).toBe("Affiliate Link");
    expect(result.token_cost_estimate).toBeGreaterThan(0);
  });

  it("disqualifies a candidate that introduces false ownership claims", async () => {
    // Custom mock script provider that returns one bad candidate with fake ownership claim
    const mockProvider: ScriptProvider = {
      capability: "script",
      providerId: "mock-llm",
      async checkAvailability() {
        return { state: "available", quota_remaining: null, detail: null };
      },
      async generateStrategy(input) {
        return {
          content_type: "informational_curation",
          hook_approach: "test",
          narrative_voice: "curator",
          key_selling_points: ["point"],
          disclosure_placement: "cta",
          constraint_notes: []
        };
      },
      async generateCandidates() {
        return [
          {
            candidate_id: "cand-fake-claims",
            hook_line: "Beli tripod ini!",
            script_text: "Pengalaman saya memakai tripod ini sangat mantap setelah saya pakai seminggu.",
            cta_text: "Cek link.",
            estimated_duration_sec: 20,
            disclosure_text: "Affiliate Link",
            quality_signals: {
              hook_strength: 99,
              information_density: 90,
              disclosure_compliance: true,
              no_false_claims: true // Initially falsely claimed by LLM
            }
          },
          {
            candidate_id: "cand-clean-curator",
            hook_line: "Data Shopee menunjukkan tripod ini favorit.",
            script_text: "Berdasarkan ulasan 1000+ pembeli, ULANZI MT-44 dinilai 4.9 untuk stabilitas vlogging.",
            cta_text: "Lihat promo resmi di keranjang.",
            estimated_duration_sec: 22,
            disclosure_text: "Affiliate Link",
            quality_signals: {
              hook_strength: 85,
              information_density: 85,
              disclosure_compliance: true,
              no_false_claims: true
            }
          }
        ];
      },
      async rankAndSelect(candidates) {
        // Return first passed candidate
        return {
          candidate_id: candidates[0].candidate_id,
          script_text: candidates[0].script_text,
          hook_line: candidates[0].hook_line,
          cta_text: candidates[0].cta_text,
          estimated_duration_sec: candidates[0].estimated_duration_sec,
          disclosure_text: candidates[0].disclosure_text,
          selection_rationale: "Selected compliant champion"
        };
      }
    };

    const strategist = new ContentStrategist(mockProvider);
    const result = await strategist.run(ulanziPilotInput);

    // The first candidate with "Pengalaman saya... setelah saya pakai" MUST be flagged no_false_claims: false
    const badCand = result.candidates.find((c) => c.candidate_id === "cand-fake-claims");
    expect(badCand?.quality_signals.no_false_claims).toBe(false);

    // The selected champion MUST be the compliant candidate
    expect(result.champion.candidate_id).toBe("cand-clean-curator");
  });

  it("refuses to select champion and throws if all candidates fail compliance gates", async () => {
    const allViolatingProvider: ScriptProvider = {
      capability: "script",
      providerId: "mock-violating-provider",
      async checkAvailability() {
        return { state: "available", quota_remaining: null, detail: "mock" };
      },
      async generateStrategy() {
        return {
          content_version_id: "ver-violating",
          hook_angle: "curiosity",
          pacing: "fast",
          visual_style: "ugc",
          target_audience: "Shoppers",
          tone: "direct",
          creative_rationale: "mock"
        };
      },
      async generateCandidates() {
        return [
          {
            candidate_id: "violator-1",
            angle: "problem_solution",
            script_text: "Setelah saya pakai produk ini selama sebulan, ini pengalaman saya pribadi.",
            hook_line: "Pengalaman saya sendiri",
            cta_text: "Beli sekarang",
            estimated_duration_sec: 15,
            quality_signals: { hook_strength: 80, information_density: 80, disclosure_compliance: true, no_false_claims: false }
          }
        ];
      },
      async rankAndSelect(candidates) {
        return candidates[0] as any;
      }
    };

    const strategist = new ContentStrategist(allViolatingProvider);
    await expect(strategist.run(ulanziPilotInput)).rejects.toThrow(
      /failed compliance gates/
    );
  });
});
