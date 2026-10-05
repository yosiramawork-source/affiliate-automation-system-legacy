import { describe, it, expect } from "vitest";
import { ClaimValidator } from "../cpe/src/truth/claim-validator.js";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";

describe("CPE Phase 7: Enhanced ClaimValidator Rules", () => {
  const assembler = new ProductTruthAssembler();
  const truth = assembler.assemble({
    productName: "ULANZI MT-44",
    priceAmount: 249000,
    salesSignal: null // No sales signal provided
  });

  const validator = new ClaimValidator();

  it("detects unsourced popularity claims when sales signal is missing", () => {
    const res = validator.validateHypothesis(
      {
        angle_name: "Tripod Terlaris",
        creative_idea: "Tripod paling laris di Indonesia yang wajib kamu miliki."
      },
      truth
    );

    expect(res.passed).toBe(false);
    expect(res.forbidden_claims_detected.some((c) => c.includes("popularity"))).toBe(true);
  });

  it("detects ungrounded comparison claims", () => {
    const res = validator.validateHypothesis(
      {
        angle_name: "Paling Kuat",
        creative_idea: "Tripod paling kuat di dunia tanpa tandingan."
      },
      truth
    );

    expect(res.passed).toBe(false);
    expect(res.forbidden_claims_detected.some((c) => c.includes("superlative") || c.includes("comparison"))).toBe(true);
  });

  it("detects fabricated statistics", () => {
    const res = validator.validateHypothesis(
      {
        angle_name: "Klaim Pembeli",
        creative_idea: "99% orang membuktikan tripod ini sangat awet."
      },
      truth
    );

    expect(res.passed).toBe(false);
    expect(res.forbidden_claims_detected.some((c) => c.includes("statistic"))).toBe(true);
  });

  it("passes authentic persuasive marketing copy without false claims", () => {
    const res = validator.validateHypothesis(
      {
        angle_name: "Solusi Solo Creator",
        creative_idea: "Transisi 3 detik dari tongsis handheld 32.5cm ke tripod lantai 146.5cm.",
        why_compelling: "Menyelesaikan friksi solo creator yang harus membawa banyak perlengkapan.",
        recommended_cta: "Cek ketersediaan produk di keranjang belanja sekarang."
      },
      truth
    );

    expect(res.passed).toBe(true);
    expect(res.score).toBeGreaterThanOrEqual(9.0);
  });
});
