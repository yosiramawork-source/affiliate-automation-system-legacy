import { describe, it, expect } from "vitest";
import {
  MultiAngleEngine,
  calculateTextSimilarity
} from "../cpe/src/creative/multi-angle-engine.js";
import { GeminiScriptAdapter } from "../cpe/src/adapters/script/gemini-script-adapter.js";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";
import type { StrategyInput } from "../cpe/src/types.js";

describe("Phase 2C: Multi-Angle Creative Engine", () => {
  const truthAssembler = new ProductTruthAssembler();
  const sampleTruth = truthAssembler.assemble({
    productName: "ULANZI MT-44 Extendable Tripod",
    category: "Photography & Vlogging",
    priceAmount: 349000,
    rating: 4.9,
    salesSignal: "10k+ terjual",
    sellerName: "ULANZI Official Store",
    specs: {
      max_height: "149cm",
      min_height: "32cm",
      material: "ABS + Aluminum"
    }
  });

  const sampleInput: StrategyInput = {
    product_name: "ULANZI MT-44 Extendable Tripod",
    seller_name: "ULANZI Official Store",
    platform: "tiktok",
    price_amount: 349000,
    rating: 4.9,
    sales_signal: "10k+ terjual",
    product_truth: sampleTruth,
    research_signals: { max_height: "149cm" },
    brief_description: sampleTruth.raw_factual_summary,
    audience: { target: "Mobile Creators", locale: "id-ID" },
    angle: null,
    intended_format: "9:16",
    required_disclosures: ["#afiliasi"],
    content_constraints: {
      has_physical_product: false,
      max_duration_sec: 60,
      aspect_ratio: "9:16"
    }
  };

  it("calculates text similarity correctly using Jaccard token overlap", () => {
    const textA = "Tripod extendable untuk vlogging praktis dan stabil di perjalanan.";
    const textB = "Tripod extendable untuk vlogging praktis dan stabil saat liburan.";
    const textC = "Sepatu lari wanita nyaman dipakai jogging pagi hari.";

    const highSim = calculateTextSimilarity(textA, textB);
    const lowSim = calculateTextSimilarity(textA, textC);

    expect(highSim).toBeGreaterThan(0.6);
    expect(lowSim).toBeLessThan(0.1);
  });

  it("generates 20 candidates across 10 angles and filters to >=10 unique variations", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(sampleInput);
    const rawCandidates = await adapter.generateCandidates(strategy, sampleInput, 20);

    expect(rawCandidates).toHaveLength(20);

    const engine = new MultiAngleEngine({ minUniqueOutput: 10, similarityThreshold: 0.65 });
    const result = engine.processCandidates(rawCandidates, sampleTruth, sampleInput);

    expect(result.total_generated).toBe(20);
    expect(result.total_compliant).toBeGreaterThanOrEqual(15);
    expect(result.ranked_candidates.length).toBeGreaterThanOrEqual(10);
    expect(result.backup_candidates.length).toBeGreaterThanOrEqual(9);

    // Verify champion
    expect(result.champion).toBeDefined();
    expect(result.champion.candidate_id).toBeDefined();
    expect(result.champion.script_text.length).toBeGreaterThan(30);
    expect(result.champion.disclosure_text).toBe("#afiliasi");
    expect(result.champion.selection_rationale).toContain("multi-factor creative engine scoring");

    // Verify angles represented
    expect(result.angles_represented.length).toBeGreaterThanOrEqual(5);
  });

  it("deduplicates nearly identical candidate scripts", () => {
    const engine = new MultiAngleEngine({ similarityThreshold: 0.7 });
    const baseScript = {
      candidate_id: "cand-orig",
      hook_line: "Cari tripod multifungsi terbaik untuk rekaman video harian?",
      script_text: "ULANZI MT-44 hadir dengan ketinggian 149cm dan rating 4.9. Desain extendable sangat memudahkan pengambilan video stabil di mana saja.",
      cta_text: "Cek keranjang sekarang!",
      estimated_duration_sec: 20,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 85,
        information_density: 85,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "feature_deepdive"
      }
    };

    const duplicateScript = {
      ...baseScript,
      candidate_id: "cand-dupe",
      script_text: "ULANZI MT-44 hadir dengan tinggi 149cm dan rating 4.9. Desain extendable sangat memudahkan pengambilan video stabil di mana pun."
    };

    const differentScript = {
      candidate_id: "cand-diff",
      hook_line: "Mengapa ribuan kreator beralih ke tripod ini?",
      script_text: "Kombinasi holder HP 2-in-1 dan kaki kokoh membuat ULANZI MT-44 jadi pilihan populer di TikTok shop.",
      cta_text: "Lihat promo toko resmi!",
      estimated_duration_sec: 22,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 88,
        information_density: 86,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "social_proof_curation"
      }
    };

    const result = engine.processCandidates(
      [baseScript, duplicateScript, differentScript],
      sampleTruth,
      sampleInput
    );

    // The duplicate script should have been dropped
    expect(result.ranked_candidates.some((c) => c.candidate_id === "cand-dupe")).toBe(false);
    expect(result.ranked_candidates.some((c) => c.candidate_id === "cand-orig")).toBe(true);
    expect(result.ranked_candidates.some((c) => c.candidate_id === "cand-diff")).toBe(true);
  });

  it("filters candidates according to truth.permissible_angles", () => {
    const engine = new MultiAngleEngine({ similarityThreshold: 0.7, minUniqueOutput: 1 });
    const scriptA = {
      candidate_id: "cand-a",
      hook_line: "Hook for feature deepdive angle here",
      script_text: "Informasi detail spesifikasi produk A untuk kebutuhan harian pengguna resmi.",
      cta_text: "Cek sekarang juga!",
      estimated_duration_sec: 20,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 85,
        information_density: 85,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "feature_deepdive"
      }
    };

    const scriptB = {
      candidate_id: "cand-b",
      hook_line: "Hook for problem solution angle here",
      script_text: "Solusi praktis mengatasi permasalahan rutinitas Anda setiap harinya.",
      cta_text: "Dapatkan di keranjang!",
      estimated_duration_sec: 22,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 88,
        information_density: 86,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "problem_solution"
      }
    };

    const scriptC = {
      candidate_id: "cand-c",
      hook_line: "Hook for curiosity angle here now",
      script_text: "Rahasia unik mengapa produk ini terus dicari dan diperbincangkan banyak orang.",
      cta_text: "Buktikan sendiri yuk!",
      estimated_duration_sec: 21,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 82,
        information_density: 80,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "curiosity_hook"
      }
    };

    // 1. Truth restricts to only "feature_deepdive"
    const restrictedTruth = {
      ...sampleTruth,
      permissible_angles: ["feature_deepdive"]
    };

    const res1 = engine.processCandidates([scriptA, scriptB, scriptC], restrictedTruth, sampleInput);
    expect(res1.ranked_candidates.some((c) => c.candidate_id === "cand-a")).toBe(true);
    expect(res1.ranked_candidates.some((c) => c.candidate_id === "cand-b")).toBe(false);
    expect(res1.ranked_candidates.some((c) => c.candidate_id === "cand-c")).toBe(false);

    // 2. Truth with empty permissible_angles allows all compliant candidates
    const emptyAnglesTruth = {
      ...sampleTruth,
      permissible_angles: []
    };
    const res2 = engine.processCandidates([scriptA, scriptB, scriptC], emptyAnglesTruth, sampleInput);
    expect(res2.ranked_candidates.length).toBe(3);

    // 3. Truth with non-matching permissible_angles falls back to full set
    const nonMatchingTruth = {
      ...sampleTruth,
      permissible_angles: ["social_proof_curation"] // None of scriptA/B/C have this angle
    };
    const res3 = engine.processCandidates([scriptA, scriptB, scriptC], nonMatchingTruth, sampleInput);
    expect(res3.ranked_candidates.length).toBe(3);
  });
});
