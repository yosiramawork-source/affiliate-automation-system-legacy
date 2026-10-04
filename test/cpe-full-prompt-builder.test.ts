import { describe, it, expect } from "vitest";
import { FullPromptBuilder } from "../cpe/src/flow/full-prompt-builder.js";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";
import { ClaimValidator } from "../cpe/src/truth/claim-validator.js";
import type { ScriptCandidate, AssetEntry } from "../cpe/src/types.js";

describe("FullPromptBuilder", () => {
  const truthAssembler = new ProductTruthAssembler();
  const truth = truthAssembler.assemble({
    productName: "ULANZI MT-44",
    sellerName: "ULANZI Official Store",
    priceAmount: 250000,
    rating: 4.9,
    salesSignal: "10K+",
    specs: {
      material: "Aluminium & ABS",
      max_height: "149cm",
      weight: "397g"
    }
  });

  const sampleCandidate: ScriptCandidate = {
    candidate_id: "cand-1-problem-solution",
    hook_line: "Sering kesulitan menemukan tripod yang pas untuk rutinitas konten harian? Simak solusi dari ULANZI MT-44.",
    script_text: "Menjalankan aktivitas harian sering terkendala peralatan yang kurang optimal. Data ulasan menunjukkan ULANZI MT-44 menawarkan kepraktisan dan kinerja yang terbukti membantu penggunanya.",
    cta_text: "Lihat detail fitur unik ini di keranjang belanja.",
    estimated_duration_sec: 25,
    disclosure_text: "#afiliasi",
    quality_signals: {
      hook_strength: 90,
      information_density: 85,
      disclosure_compliance: true,
      no_false_claims: true,
      angle_category: "problem_solution"
    }
  };

  it("builds a substantive prompt over 500 characters with all required sections", () => {
    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: sampleCandidate,
      product_name: "ULANZI MT-44",
      product_truth: truth
    });

    expect(prompt.length).toBeGreaterThan(500);
    expect(prompt).toContain("HOOK (0-");
    expect(prompt).toContain("DEVELOPMENT / BODY (");
    expect(prompt).toContain("DEMONSTRATION / ACTION (");
    expect(prompt).toContain("CALL TO ACTION (");
    expect(prompt).toContain("STYLE & TECHNICAL DIRECTION:");
    expect(prompt).toContain("Creative Angle: Problem Solution");
    expect(prompt).toContain("#afiliasi");
  });

  it("includes per-segment camera, visual direction, and narration", () => {
    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: sampleCandidate,
      product_name: "ULANZI MT-44",
      product_truth: truth
    });

    expect(prompt).toContain("Narration: \"Sering kesulitan menemukan tripod");
    expect(prompt).toContain("Camera Movement:");
    expect(prompt).toContain("Visual Direction:");
    expect(prompt).toContain("On-Screen Overlay: #afiliasi");
  });

  it("grounds details in ProductTruth verified attributes", () => {
    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: sampleCandidate,
      product_name: "ULANZI MT-44",
      product_truth: truth
    });

    expect(prompt).toContain("Verified Specs:");
    expect(prompt).toContain("material: Aluminium & ABS");
  });

  it("mentions real reference assets when present and ignores placeholders", () => {
    const assets: AssetEntry[] = [
      {
        asset_ref: "C:/path/real_photo.jpg",
        source_type: "platform_provided",
        source_reference: "https://example.com/real.jpg",
        rights_status: "requires_review",
        sha256: "abc",
        byte_size: 20000,
        content_type: "image/jpeg"
      },
      {
        asset_ref: "C:/path/placeholder.jpg",
        source_type: "platform_provided",
        source_reference: "placeholder://no-product-image",
        rights_status: "requires_review",
        sha256: "def",
        byte_size: 7000,
        content_type: "image/jpeg"
      }
    ];

    const promptWithAssets = FullPromptBuilder.buildFullPrompt({
      candidate: sampleCandidate,
      product_name: "ULANZI MT-44",
      product_truth: truth,
      assets
    });

    expect(promptWithAssets).toContain("Reference Assets: 1 verified product photo(s) available");
  });

  it("builds structured scene plan matching prompt shots", () => {
    const scenePlan = FullPromptBuilder.buildScenePlan({
      candidate: sampleCandidate,
      product_name: "ULANZI MT-44",
      product_truth: truth
    });

    expect(scenePlan).toHaveLength(4);
    expect(scenePlan[0].segment_title).toBe("Hook");
    expect(scenePlan[0].narration_text).toBe(sampleCandidate.hook_line);
    expect(scenePlan[1].segment_title).toBe("Development & Context");
    expect(scenePlan[2].segment_title).toBe("Demonstration & Action");
    expect(scenePlan[3].segment_title).toBe("Call to Action (CTA)");
    expect(scenePlan[3].narration_text).toBe(sampleCandidate.cta_text);

    const totalPlanDur = scenePlan.reduce((acc, shot) => acc + shot.duration_sec, 0);
    expect(totalPlanDur).toBe(sampleCandidate.estimated_duration_sec);
  });

  it("supports different creative angles with specialized profiles", () => {
    const lifestyleCand: ScriptCandidate = {
      ...sampleCandidate,
      candidate_id: "cand-7-portability",
      quality_signals: {
        ...sampleCandidate.quality_signals,
        angle_category: "portability_lifestyle"
      }
    };

    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: lifestyleCand,
      product_name: "ULANZI MT-44",
      product_truth: truth
    });

    expect(prompt).toContain("Creative Angle: Portability & Lifestyle");
    expect(prompt).toContain("backpack");
  });

  it("ensures no forbidden claims in the generated prompt", () => {
    const validator = new ClaimValidator();
    const validation = validator.validate(sampleCandidate, truth);

    expect(validation.passed).toBe(true);
    expect(validation.forbidden_claims_detected).toHaveLength(0);

    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: sampleCandidate,
      product_name: "ULANZI MT-44",
      product_truth: truth
    });

    expect(prompt).not.toMatch(/\b(saya|aku)\s+(beli|pakai|punya)\b/i);
    expect(prompt).not.toMatch(/\bterbaik\s+di\s+dunia\b/i);
  });
});
