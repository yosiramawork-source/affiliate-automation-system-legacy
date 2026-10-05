import type {
  StrategyInput,
  ContentStrategy,
  ScriptCandidate,
  ChampionScript,
  EnrichedProductTruth
} from "../types.js";
import type { ScriptProvider } from "../adapters/script/script-provider.js";
import { ProductTruthAssembler } from "../truth/product-truth-assembler.js";
import { ClaimValidator } from "../truth/claim-validator.js";
import { MultiAngleEngine } from "../creative/multi-angle-engine.js";
import { FactDerivationEngine } from "../creative/fact-derivation-engine.js";
import { CreativeHypothesisGenerator } from "../creative/creative-hypothesis-generator.js";

export interface StrategistResult {
  strategy: ContentStrategy;
  candidates: ScriptCandidate[];
  champion: ChampionScript;
  token_cost_estimate: number;
}

export class ContentStrategist {
  private scriptProvider: ScriptProvider;
  private truthAssembler: ProductTruthAssembler;
  private claimValidator: ClaimValidator;
  private multiAngleEngine: MultiAngleEngine;
  private candidateCount: number;

  constructor(
    scriptProvider: ScriptProvider,
    options?: {
      truthAssembler?: ProductTruthAssembler;
      claimValidator?: ClaimValidator;
      multiAngleEngine?: MultiAngleEngine;
      candidateCount?: number;
    }
  ) {
    this.scriptProvider = scriptProvider;
    this.truthAssembler = options?.truthAssembler || new ProductTruthAssembler();
    this.claimValidator = options?.claimValidator || new ClaimValidator();
    this.multiAngleEngine =
      options?.multiAngleEngine || new MultiAngleEngine({ claimValidator: this.claimValidator });
    this.candidateCount = options?.candidateCount ?? 15;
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

    // 2. Generate raw candidates across creative angles
    const countToGenerate = (input as any).candidateCount ?? this.candidateCount;
    let rawCandidates: ScriptCandidate[];

    const enrichedTruth =
      productTruth.enrichment ||
      ((productTruth as any).enriched_attributes ? (productTruth as EnrichedProductTruth) : undefined);

    if (enrichedTruth) {
      const derivationEngine = new FactDerivationEngine();
      const derivations = derivationEngine.derive(enrichedTruth);
      enrichedTruth.fact_derivations = derivations;

      const hypothesisGenerator = new CreativeHypothesisGenerator({
        targetOutputCount: 10
      });
      const topHypotheses = hypothesisGenerator.generate(enrichedTruth, derivations);
      rawCandidates = topHypotheses.map((h, idx) => hypothesisGenerator.toScriptCandidate(h, idx));
    } else {
      rawCandidates = await this.scriptProvider.generateCandidates(strategy, input, countToGenerate);
    }

    // 3. Process candidates through MultiAngleEngine (validation, deduplication, ranking)
    const multiAngleResult = this.multiAngleEngine.processCandidates(
      rawCandidates,
      productTruth,
      input
    );

    // Ensure disclosure is firmly set in champion
    const champion = multiAngleResult.champion;
    if (!champion.disclosure_text) {
      champion.disclosure_text = input.required_disclosures[0] || "Tautan Afiliasi";
    }

    // Token estimate (approximate prompt + output tokens)
    const tokenCostEstimate = Math.round(
      (JSON.stringify(input).length + JSON.stringify(multiAngleResult.ranked_candidates).length) / 4
    );

    return {
      strategy,
      candidates: multiAngleResult.all_evaluated_candidates,
      champion,
      token_cost_estimate: tokenCostEstimate
    };
  }
}
