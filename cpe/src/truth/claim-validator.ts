import type {
  ProductTruth,
  ScriptCandidate,
  ClaimValidationResult,
  ClaimEvaluation,
  ClaimType
} from "../types.js";

export class ClaimValidator {
  private static readonly FORBIDDEN_OWNERSHIP_PATTERNS: RegExp[] = [
    /\b(saya|aku)\s+(pakai|gunakan|miliki|beli|koleksi|punya)\b/i,
    /\bpunya\s+(saya|aku|pribadi)\b/i,
    /\bmilik\s+(saya|aku)\b/i,
    /\bsaya\s+sudah\s+(pakai|coba|tes|beli)\b/i,
    /\b(saya|aku)\s+baru\s+(aja\s+)?beli\b/i,
    /\bkoleksi\s+pribadi\s+saya\b/i
  ];

  private static readonly FORBIDDEN_SUPERLATIVE_PATTERNS: RegExp[] = [
    /\b(nomor\s+satu|terbaik)\s+di\s+(dunia|jagad|bumi)\b/i,
    /\banti\s+(rusak|patah|hancur)\s+(selamanya|seumur\s+hidup)\b/i,
    /\bpaling\s+(hebat|bagus|sempurna)\s+(sejagad|sejapad)\b/i,
    /\btanpa\s+tandingan\s+di\s+dunia\b/i
  ];

  private static readonly FORBIDDEN_IDENTITY_PATTERNS: RegExp[] = [
    /\b(pabrik|produsen|buatan)\s+(saya|kami)\b/i,
    /\bresmi\s+dari\s+tangan\s+saya\b/i
  ];

  /**
   * Validates a script candidate against the assembled ProductTruth.
   */
  public validate(script: ScriptCandidate, truth: ProductTruth): ClaimValidationResult {
    const text = `${script.hook_line} ${script.script_text} ${script.cta_text}`.toLowerCase();
    const forbiddenClaimsDetected: string[] = [];
    const unsupportedFactsDetected: string[] = [];
    const evaluations: ClaimEvaluation[] = [];

    // 1. Check prohibited first-person ownership
    for (const pattern of ClaimValidator.FORBIDDEN_OWNERSHIP_PATTERNS) {
      const match = text.match(pattern);
      if (match) {
        const claim = match[0];
        forbiddenClaimsDetected.push(`False ownership claim detected: "${claim}"`);
        evaluations.push({
          claim_text: claim,
          claim_type: "forbidden_claim",
          passed: false,
          reason: "Violates zero-ownership rule for affiliate curators"
        });
      }
    }

    // 2. Check unverified superlatives and structural guarantees
    for (const pattern of ClaimValidator.FORBIDDEN_SUPERLATIVE_PATTERNS) {
      const match = text.match(pattern);
      if (match) {
        const claim = match[0];
        forbiddenClaimsDetected.push(`Unverified superlative detected: "${claim}"`);
        evaluations.push({
          claim_text: claim,
          claim_type: "forbidden_claim",
          passed: false,
          reason: "Absolute superlative without factual proof"
        });
      }
    }

    // 3. Check counterfeit / brand misrepresentation
    for (const pattern of ClaimValidator.FORBIDDEN_IDENTITY_PATTERNS) {
      const match = text.match(pattern);
      if (match) {
        const claim = match[0];
        forbiddenClaimsDetected.push(`Brand misrepresentation detected: "${claim}"`);
        evaluations.push({
          claim_text: claim,
          claim_type: "forbidden_claim",
          passed: false,
          reason: "Affiliate must not pose as product manufacturer"
        });
      }
    }

    // 4. Grounding verification: check if price numbers contradict truth
    if (truth.pricing.amount !== null) {
      const priceDigits = text.match(/rp\s*(\d[\d\.\,]*)/i);
      if (priceDigits) {
        const rawNumStr = priceDigits[1].replace(/[\.\,]/g, "");
        const parsedPrice = parseInt(rawNumStr, 10);
        if (!isNaN(parsedPrice) && Math.abs(parsedPrice - truth.pricing.amount) / truth.pricing.amount > 0.3) {
          unsupportedFactsDetected.push(
            `Price in script (Rp${parsedPrice}) differs significantly from verified price (Rp${truth.pricing.amount})`
          );
          evaluations.push({
            claim_text: priceDigits[0],
            claim_type: "verified_factual",
            passed: false,
            reason: `Price mismatch: script=${parsedPrice} vs verified=${truth.pricing.amount}`
          });
        }
      }
    }

    // 5. Positive evaluations for verified facts mentioned
    if (truth.brand && text.includes(truth.brand.toLowerCase())) {
      evaluations.push({
        claim_text: truth.brand,
        claim_type: "verified_factual",
        passed: true,
        reason: "Matches verified brand"
      });
    }

    if (truth.rating.score && text.includes(truth.rating.score.toFixed(1))) {
      evaluations.push({
        claim_text: `rating ${truth.rating.score}`,
        claim_type: "verified_factual",
        passed: true,
        reason: "Matches verified consumer rating"
      });
    }

    // 6. Score calculation
    let score = 10.0;
    score -= forbiddenClaimsDetected.length * 4.0;
    score -= unsupportedFactsDetected.length * 2.0;

    // Quality deductions for missing hook or CTA
    if (!script.hook_line || script.hook_line.length < 5) score -= 1.0;
    if (!script.cta_text || script.cta_text.length < 3) score -= 1.0;

    const clampedScore = Math.max(0, Math.min(10, Math.round(score * 10) / 10));
    const passed = forbiddenClaimsDetected.length === 0 && unsupportedFactsDetected.length === 0;

    return {
      passed,
      score: clampedScore,
      evaluations,
      forbidden_claims_detected: forbiddenClaimsDetected,
      unsupported_facts_detected: unsupportedFactsDetected
    };
  }
}
