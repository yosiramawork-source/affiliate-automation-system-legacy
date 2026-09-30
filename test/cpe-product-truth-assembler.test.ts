import { describe, it, expect } from "vitest";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";
import { ClaimValidator } from "../cpe/src/truth/claim-validator.js";
import type { ScriptCandidate } from "../cpe/src/types.js";

describe("Phase 2B: Product Truth Assembler & Claim Validator", () => {
  const assembler = new ProductTruthAssembler();
  const validator = new ClaimValidator();

  const sampleTruth = assembler.assemble({
    productName: "ULANZI MT-44 Extendable Tripod",
    category: "Photography & Vlogging",
    priceAmount: 349000,
    rating: 4.9,
    reviewCount: 1540,
    salesSignal: "10k+ terjual",
    sellerName: "ULANZI Official Store",
    specs: {
      max_height: "149cm",
      min_height: "32cm",
      material: "ABS + Aluminum",
      weight: "397g",
      phone_mount_integrated: true
    }
  });

  describe("ProductTruthAssembler", () => {
    it("assembles complete verified facts and sets official seller status", () => {
      expect(sampleTruth.product_name).toBe("ULANZI MT-44 Extendable Tripod");
      expect(sampleTruth.brand).toBe("ULANZI");
      expect(sampleTruth.pricing.amount).toBe(349000);
      expect(sampleTruth.pricing.formatted).toBe("Rp349.000");
      expect(sampleTruth.rating.score).toBe(4.9);
      expect(sampleTruth.seller.is_official).toBe(true);
      expect(sampleTruth.verified_attributes.max_height).toBe("149cm");
      expect(sampleTruth.permissible_angles.length).toBeGreaterThanOrEqual(5);
      expect(sampleTruth.forbidden_claim_rules.length).toBeGreaterThanOrEqual(4);
    });

    it("generates structured raw_factual_summary containing specs and price", () => {
      const summary = sampleTruth.raw_factual_summary;
      expect(summary).toContain("PRODUK: ULANZI MT-44 Extendable Tripod");
      expect(summary).toContain("HARGA TERVERIFIKASI: Rp349.000");
      expect(summary).toContain("RATING KONSUMEN: 4.9/5.0");
      expect(summary).toContain("max_height: 149cm");
    });

    it("throws when product name is empty or missing", () => {
      expect(() => assembler.assemble({ productName: "" })).toThrow(
        "ProductTruthAssembler requires a non-empty productName"
      );
    });
  });

  describe("ClaimValidator", () => {
    it("passes compliant, factual script with top validation score", () => {
      const compliantScript: ScriptCandidate = {
        candidate_id: "cand-1",
        hook_line: "Cari tripod multifungsi untuk live streaming?",
        script_text: "ULANZI MT-44 hadir dengan tinggi hingga 149cm dan rating 4.9 dari pembeli. Cocok untuk kreator konten harian.",
        cta_text: "Cek keranjang sekarang!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        quality_signals: {
          hook_strength: 9,
          information_density: 9,
          disclosure_compliance: true,
          no_false_claims: true
        }
      };

      const result = validator.validate(compliantScript, sampleTruth);
      expect(result.passed).toBe(true);
      expect(result.score).toBe(10);
      expect(result.forbidden_claims_detected).toHaveLength(0);
      expect(result.unsupported_facts_detected).toHaveLength(0);
      expect(result.evaluations.some((e) => e.claim_type === "verified_factual" && e.passed)).toBe(true);
    });

    it("detects and rejects false first-person ownership claim", () => {
      const falseOwnershipScript: ScriptCandidate = {
        candidate_id: "cand-bad-1",
        hook_line: "Tripod ini sudah saya pakai 2 tahun buat ngonten!",
        script_text: "Ini koleksi pribadi saya yang baru saya beli kemarin di toko.",
        cta_text: "Beli sekarang!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        quality_signals: {
          hook_strength: 8,
          information_density: 7,
          disclosure_compliance: true,
          no_false_claims: false
        }
      };

      const result = validator.validate(falseOwnershipScript, sampleTruth);
      expect(result.passed).toBe(false);
      expect(result.score).toBeLessThan(5);
      expect(result.forbidden_claims_detected.length).toBeGreaterThanOrEqual(1);
      expect(result.forbidden_claims_detected[0]).toContain("False ownership claim detected");
    });

    it("detects unverified superlatives and extreme structural guarantees", () => {
      const superlativeScript: ScriptCandidate = {
        candidate_id: "cand-bad-2",
        hook_line: "Tripod nomor satu di dunia tanpa tandingan!",
        script_text: "ULANZI MT-44 dijamin anti patah selamanya dan paling sempurna sejagad.",
        cta_text: "Klik tautan ini!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        quality_signals: {
          hook_strength: 8,
          information_density: 7,
          disclosure_compliance: true,
          no_false_claims: false
        }
      };

      const result = validator.validate(superlativeScript, sampleTruth);
      expect(result.passed).toBe(false);
      expect(result.forbidden_claims_detected.some((c) => c.includes("Unverified superlative"))).toBe(true);
    });

    it("detects false manufacturer or counterfeit claims", () => {
      const manufacturerScript: ScriptCandidate = {
        candidate_id: "cand-bad-3",
        hook_line: "Beli langsung dari pabrik saya sekarang!",
        script_text: "Ini produk buatan saya sendiri, kualitas terjamin.",
        cta_text: "Checkout ya!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        quality_signals: {
          hook_strength: 8,
          information_density: 7,
          disclosure_compliance: true,
          no_false_claims: false
        }
      };

      const result = validator.validate(manufacturerScript, sampleTruth);
      expect(result.passed).toBe(false);
      expect(result.forbidden_claims_detected.some((c) => c.includes("Brand misrepresentation"))).toBe(true);
    });

    it("flags significant price contradiction against verified truth", () => {
      const priceMismatchScript: ScriptCandidate = {
        candidate_id: "cand-bad-4",
        hook_line: "Tripod ULANZI MT-44 murah banget!",
        script_text: "Dapatkan sekarang cuma seharga Rp50.000 saja langsung di toko.",
        cta_text: "Cek link sekarang!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        quality_signals: {
          hook_strength: 8,
          information_density: 7,
          disclosure_compliance: true,
          no_false_claims: false
        }
      };

      const result = validator.validate(priceMismatchScript, sampleTruth);
      expect(result.passed).toBe(false);
      expect(result.unsupported_facts_detected.length).toBeGreaterThanOrEqual(1);
      expect(result.unsupported_facts_detected[0]).toContain("Price in script (Rp50000) differs significantly");
    });

    it("verifies permissible angles in ProductTruth match the 10 creative angles", () => {
      expect(sampleTruth.permissible_angles).toHaveLength(10);
      expect(sampleTruth.permissible_angles).toContain("social_proof_curation");
      expect(sampleTruth.permissible_angles).toContain("problem_solution");
      expect(sampleTruth.permissible_angles).toContain("feature_deepdive");
      expect(sampleTruth.permissible_angles).toContain("curiosity_hook");
    });

    it("catches sejagad superlative regex explicitly", () => {
      const scriptWithSejagad: ScriptCandidate = {
        candidate_id: "cand-sejagad",
        hook_line: "Paling hebat sejagad raya!",
        script_text: "Produk ini paling sempurna sejagad tanpa kompromi.",
        cta_text: "Beli sekarang!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        quality_signals: {
          hook_strength: 8,
          information_density: 7,
          disclosure_compliance: true,
          no_false_claims: false
        }
      };
      const result = validator.validate(scriptWithSejagad, sampleTruth);
      expect(result.passed).toBe(false);
      expect(result.forbidden_claims_detected.some((c) => c.includes("Unverified superlative"))).toBe(true);
    });
  });
});
