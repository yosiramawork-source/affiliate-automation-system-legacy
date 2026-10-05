import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type {
  EnrichedProductTruth,
  EnrichedFact,
  SourceEvidence,
  SpecConflict,
  ProductTruth
} from "../types.js";
import type { WebResearchProvider } from "./web-research-provider.js";
import { HttpWebResearchProvider } from "./web-research-provider.js";
import { SourceCollector } from "./source-collector.js";
import { FactExtractor } from "./fact-extractor.js";
import { ConflictDetector } from "./conflict-detector.js";
import { FactClassifier } from "./fact-classifier.js";
import { ImageRelevanceScorer } from "./image-relevance-scorer.js";
import { ProductTruthAssembler } from "../truth/product-truth-assembler.js";

export interface ProductEnrichmentServiceOptions {
  webProvider?: WebResearchProvider;
  fetchFn?: typeof fetch;
  cacheDir?: string;
  timeoutMs?: number;
  maxSources?: number;
  enableCache?: boolean;
}

export interface ProductEnrichmentInput {
  productName: string;
  merchantUrl?: string;
  additionalUrls?: string[];
  existingSpecs?: Record<string, any>;
  priceAmount?: number | null;
  rating?: number | null;
  salesSignal?: string | null;
  sellerName?: string;
  category?: string;
  brand?: string;
}

export class ProductEnrichmentService {
  private webProvider: WebResearchProvider;
  private sourceCollector: SourceCollector;
  private factExtractor: FactExtractor;
  private conflictDetector: ConflictDetector;
  private factClassifier: FactClassifier;
  private imageScorer: ImageRelevanceScorer;
  private cacheDir: string;
  private enableCache: boolean;
  private timeoutMs: number;

  constructor(options: ProductEnrichmentServiceOptions = {}) {
    this.webProvider =
      options.webProvider ||
      new HttpWebResearchProvider({
        fetchFn: options.fetchFn,
        timeoutMs: options.timeoutMs ?? 15000
      });
    this.sourceCollector = new SourceCollector({
      webProvider: this.webProvider,
      fetchFn: options.fetchFn,
      maxSources: options.maxSources ?? 5
    });
    this.factExtractor = new FactExtractor();
    this.conflictDetector = new ConflictDetector();
    this.factClassifier = new FactClassifier();
    this.imageScorer = new ImageRelevanceScorer();
    this.cacheDir =
      options.cacheDir ||
      path.resolve(process.cwd(), "cpe/output/enrichment-cache");
    this.enableCache = options.enableCache !== false;
    this.timeoutMs = options.timeoutMs ?? 30000;
  }

  /**
   * Orchestrates the complete product enrichment flow.
   * Gracefully degrades to existing catalog and specs if external sources fail.
   */
  async enrich(input: ProductEnrichmentInput): Promise<EnrichedProductTruth> {
    const startTime = Date.now();
    const productName = input.productName.trim();
    if (!productName) {
      throw new Error("ProductEnrichmentService requires a valid productName");
    }

    const cacheKey = crypto
      .createHash("sha256")
      .update(`${productName}:${input.merchantUrl || ""}`)
      .digest("hex")
      .slice(0, 16);

    // 1. Check cache
    if (this.enableCache) {
      const cached = this.loadFromCache(cacheKey);
      if (cached) {
        return cached;
      }
    }

    // 2. Base assembly from existing catalog & CLI specs
    const baseAssembler = new ProductTruthAssembler();
    const baseTruth: ProductTruth = baseAssembler.assemble({
      productName,
      brand: input.brand,
      category: input.category,
      priceAmount: input.priceAmount,
      rating: input.rating,
      salesSignal: input.salesSignal,
      sellerName: input.sellerName,
      specs: input.existingSpecs
    });

    let enrichmentMode: "live" | "cached" | "fallback" = "live";
    const enrichmentSources: SourceEvidence[] = [];
    const discoveredAssetUrls: string[] = [];
    const enrichedAttributes: EnrichedFact[] = [];
    let conflicts: SpecConflict[] = [];

    try {
      // 3. Source Collection with timeout
      const collectionPromise = this.sourceCollector.collectSources(
        productName,
        input.merchantUrl,
        input.additionalUrls
      );

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Enrichment timeout")), this.timeoutMs)
      );

      const collectedSources = await Promise.race([collectionPromise, timeoutPromise]);

      // 4. Extract facts & images
      if (collectedSources.length > 0) {
        for (const s of collectedSources) {
          enrichmentSources.push(s.evidence);

          // Extract candidate images and rank by relevance (no logos, icons, or banners!)
          const topImages = this.imageScorer.getTopProductImageUrls(
            s.extracted.image_candidates,
            productName,
            5
          );
          for (const imgUrl of topImages) {
            if (!discoveredAssetUrls.includes(imgUrl)) {
              discoveredAssetUrls.push(imgUrl);
            }
          }
        }

        const rawFacts = this.factExtractor.extractAll(collectedSources, productName);
        const conflictRes = this.conflictDetector.detectAndResolve(rawFacts);
        conflicts = conflictRes.conflicts;

        for (const [attrName, res] of conflictRes.resolvedFacts.entries()) {
          const hasMaterialConflict = conflicts.some(
            (c) => c.attribute_name === attrName && c.is_material
          );
          const classification = this.factClassifier.classify(
            res.sources,
            hasMaterialConflict,
            0.85
          );

          enrichedAttributes.push({
            attribute_name: attrName,
            value: res.value,
            classification,
            confidence: hasMaterialConflict ? 0.4 : 0.9,
            sources: res.sources,
            conflict_note: res.note
          });
        }
      } else {
        enrichmentMode = "fallback";
      }
    } catch (err) {
      console.warn(`[ProductEnrichmentService] Live enrichment failed or timed out: ${err instanceof Error ? err.message : String(err)}. Falling back to base specs.`);
      enrichmentMode = "fallback";
    }

    // 5. Merge verified specs with base truth
    const finalVerifiedAttributes: Record<string, string | number | boolean> = {
      ...baseTruth.verified_attributes
    };

    for (const ea of enrichedAttributes) {
      if (ea.classification === "known" || ea.classification === "likely") {
        if (!finalVerifiedAttributes[ea.attribute_name]) {
          finalVerifiedAttributes[ea.attribute_name] = ea.value;
        }
      }
    }

    // Build raw factual summary
    const summaryLines: string[] = [
      `PRODUK: ${baseTruth.product_name}`,
      baseTruth.brand ? `BRAND: ${baseTruth.brand}` : "",
      `KATEGORI: ${baseTruth.category}`,
      baseTruth.pricing.formatted ? `HARGA: ${baseTruth.pricing.formatted}` : "",
      baseTruth.rating.formatted ? `RATING: ${baseTruth.rating.formatted}` : "",
      baseTruth.sales_signal ? `PENJUALAN: ${baseTruth.sales_signal}` : "",
      `PENJUAL: ${baseTruth.seller.name}`,
      "SPESIFIKASI PRODUK TERVERIFIKASI & DIPERKAYA:"
    ].filter(Boolean);

    for (const [k, v] of Object.entries(finalVerifiedAttributes)) {
      summaryLines.push(`- ${k}: ${v}`);
    }

    // Identify variant/model
    const modelAttr =
      finalVerifiedAttributes["Model"] ||
      finalVerifiedAttributes["Model / SKU"] ||
      finalVerifiedAttributes["Tipe Produk"] ||
      "Standard Edition";

    const enrichedTruth: EnrichedProductTruth = {
      ...baseTruth,
      verified_attributes: finalVerifiedAttributes,
      raw_factual_summary: summaryLines.join("\n"),
      identified_variant: {
        model_name: String(modelAttr),
        sku_or_mpn: typeof modelAttr === "string" ? modelAttr : undefined,
        included_accessories: ["Tripod/Monopod Unit"]
      },
      enrichment_sources: enrichmentSources,
      enriched_attributes: enrichedAttributes,
      attribute_conflicts: conflicts,
      discovered_asset_urls: discoveredAssetUrls,
      fact_derivations: [], // Populated in Phase 4
      enrichment_metadata: {
        enriched_at: new Date().toISOString(),
        sources_checked: enrichmentSources.length,
        duration_ms: Date.now() - startTime,
        enrichment_mode: enrichmentMode
      }
    };

    // Save to cache
    if (this.enableCache) {
      this.saveToCache(cacheKey, enrichedTruth);
    }

    return enrichedTruth;
  }

  private loadFromCache(cacheKey: string): EnrichedProductTruth | null {
    try {
      const filePath = path.join(this.cacheDir, `${cacheKey}.json`);
      if (!fs.existsSync(filePath)) return null;

      const raw = fs.readFileSync(filePath, "utf-8");
      const data: EnrichedProductTruth = JSON.parse(raw);

      // Check TTL (24 hours)
      const enrichedAt = data.enrichment_metadata?.enriched_at;
      if (enrichedAt) {
        const ageMs = Date.now() - new Date(enrichedAt).getTime();
        if (ageMs < 24 * 3600 * 1000) {
          if (data.enrichment_metadata) {
            data.enrichment_metadata.enrichment_mode = "cached";
          }
          return data;
        }
      }
    } catch {
      // ignore corrupted cache
    }
    return null;
  }

  private saveToCache(cacheKey: string, truth: EnrichedProductTruth): void {
    try {
      if (!fs.existsSync(this.cacheDir)) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
      }
      const filePath = path.join(this.cacheDir, `${cacheKey}.json`);
      fs.writeFileSync(filePath, JSON.stringify(truth, null, 2), "utf-8");
    } catch (err) {
      console.warn(`[ProductEnrichmentService] Failed saving cache: ${err}`);
    }
  }
}
