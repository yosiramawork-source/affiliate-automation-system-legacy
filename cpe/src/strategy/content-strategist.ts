import type {
  StrategyInput,
  ContentStrategy,
  ScriptCandidate,
  ChampionScript
} from "../types.js";
import type { ScriptProvider } from "../adapters/script/script-provider.js";
import { ProductTruthAssembler } from "../truth/product-truth-assembler.js";
import { ClaimValidator } from "../truth/claim-validator.js";

export interface StrategistResult {
  strategy: ContentStrategy;
  candidates: ScriptCandidate[];
  champion: ChampionScript;
  token_cost_estimate: number;
}

const FORBIDDEN_OWNERSHIP_PATTERNS = [
  /saya\s+(sudah\s+)?(coba|pakai|gunakan|beli|miliki|tes)/i,
  /setelah\s+(saya\s+)?(pakai|coba|menggunakan)/i,
  /pengalaman\s+saya/i,
  /milik\s+saya/i,
  /di\s+tangan\s+saya/i,
  /i\s+(have\s+)?(tested|tried|bought|owned|used)/i,
  /in\s+my\s+experience/i,
  /my\s+hands-on/i,
  /after\s+testing/i
];

export class ContentStrategist {
  private scriptProvider: ScriptProvider;
  private truthAssembler: ProductTruthAssembler;
  private claimValidator: ClaimValidator;

  constructor(
    scriptProvider: ScriptProvider,
    options?: { truthAssembler?: ProductTruthAssembler; claimValidator?: ClaimValidator }
  ) {
    this.scriptProvider = scriptProvider;
    this.truthAssembler = options?.truthAssembler || new ProductTruthAssembler();
    this.claimValidator = options?.claimValidator || new ClaimValidator();
  }

  async run(input: StrategyInput): Promise<StrategistResult> {
    // 0. Ensure ProductTruth is assembled
    const productTruth =
      input.product_truth ||
      this.truthAssembler.assemble({
        productName: input.product_name,
        sellerName: input.seller_name,
        priceAmount: input.price_amount,
        rating: input.rating,
        salesSignal: input.sales_signal,
        specs: input.research_signals
      });

    // 1. Generate creative strategy
    const strategy = await this.scriptProvider.generateStrategy({
      ...input,
      product_truth: productTruth
    });

    // 2. Generate 3 internal candidates
    const rawCandidates = await this.scriptProvider.generateCandidates(strategy, input, 3);

    // 3. Automated Guardrail Inspection on Candidates
    const validatedCandidates: ScriptCandidate[] = rawCandidates.map((cand) => {
      const claimResult = this.claimValidator.validate(cand, productTruth);
      let noFalseClaims = claimResult.passed;

      // If no physical product, check forbidden phrases
      if (!input.content_constraints.has_physical_product) {
        const fullText = `${cand.hook_line} ${cand.script_text} ${cand.cta_text}`;
        for (const pattern of FORBIDDEN_OWNERSHIP_PATTERNS) {
          if (pattern.test(fullText)) {
            noFalseClaims = false;
            break;
          }
        }
      }

      // Check disclosure compliance
      const hasDisclosure =
        cand.disclosure_text &&
        input.required_disclosures.some(
          (req) =>
            cand.disclosure_text.toLowerCase().includes(req.toLowerCase()) ||
            cand.script_text.toLowerCase().includes(req.toLowerCase())
        );

      // Recalculate duration if needed (~2.5 words per second in Indonesian)
      const wordCount = cand.script_text.trim().split(/\s+/).length;
      const calculatedDuration = Math.round(wordCount / 2.5);

      return {
        ...cand,
        estimated_duration_sec: calculatedDuration > 0 ? calculatedDuration : cand.estimated_duration_sec,
        quality_signals: {
          ...cand.quality_signals,
          disclosure_compliance: Boolean(hasDisclosure),
          no_false_claims: noFalseClaims,
          claim_validation_score: claimResult.score,
          claim_validation: claimResult
        }
      };
    });

    // 4. Select champion from compliant candidates
    // Filter candidates that passed compliance gates
    const compliantCandidates = validatedCandidates.filter(
      (c) => c.quality_signals.no_false_claims && c.quality_signals.disclosure_compliance
    );

    if (compliantCandidates.length === 0) {
      throw new Error(
        `All ${validatedCandidates.length} generated script candidates failed compliance gates (ownership/disclosure). None are eligible for champion selection.`
      );
    }

    const champion = await this.scriptProvider.rankAndSelect(compliantCandidates);

    // Ensure disclosure is firmly set in champion
    if (!champion.disclosure_text) {
      champion.disclosure_text = input.required_disclosures[0] || "Tautan Afiliasi";
    }

    // Token estimate (approximate prompt + output tokens)
    const tokenCostEstimate = Math.round(
      (JSON.stringify(input).length + JSON.stringify(validatedCandidates).length) / 4
    );

    return {
      strategy,
      candidates: validatedCandidates,
      champion,
      token_cost_estimate: tokenCostEstimate
    };
  }
}
