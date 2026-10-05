import { describe, it, expect } from "vitest";
import { HttpWebResearchProvider } from "../cpe/src/research/web-research-provider.js";
import { SourceCollector } from "../cpe/src/research/source-collector.js";
import { FactExtractor } from "../cpe/src/research/fact-extractor.js";
import { ConflictDetector } from "../cpe/src/research/conflict-detector.js";
import { FactClassifier } from "../cpe/src/research/fact-classifier.js";
import { ImageRelevanceScorer } from "../cpe/src/research/image-relevance-scorer.js";
import { ProductEnrichmentService } from "../cpe/src/research/product-enrichment-service.js";
import type { WebResearchProvider, WebExtractResult } from "../cpe/src/research/web-research-provider.js";

describe("CPE Phase 2 & 3: Product Research & Enrichment Engine", () => {
  it("classifies source URLs into appropriate tiers", () => {
    const collector = new SourceCollector();

    expect(collector.classifyUrlTier("https://www.ulanzi.com/products/ulanzi-mt-44", "ULANZI MT-44")).toBe(1);
    expect(collector.classifyUrlTier("https://support.ulanzi.com/manual-mt44.pdf", "ULANZI MT-44")).toBe(2);
    expect(collector.classifyUrlTier("https://shopee.co.id/ulanzi-official-store/mt-44", "ULANZI MT-44")).toBe(3);
    expect(collector.classifyUrlTier("https://tokopedia.com/toko-kamera/ulanzi-mt-44", "ULANZI MT-44")).toBe(4);
    expect(collector.classifyUrlTier("https://www.bhphotovideo.com/c/product/ulanzi-mt44.html", "ULANZI MT-44")).toBe(5);
    expect(collector.classifyUrlTier("https://medium.com/@creator/ulanzi-mt44-review", "ULANZI MT-44")).toBe(6);
  });

  it("extracts structured metadata, specs, and JSON-LD from HTML", () => {
    const provider = new HttpWebResearchProvider();
    const sampleHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>ULANZI MT-44 Extendable Vlog Tripod Official</title>
          <meta name="description" content="Official Ulanzi MT-44 2-in-1 phone clip and 1/4 camera mount tripod. Max height 146.5cm, folded 32.5cm." />
          <meta property="og:image" content="https://cdn.shopify.com/s/files/products/ulanzi-mt44-main.jpg" />
          <script type="application/ld+json">
            {
              "@type": "Product",
              "name": "ULANZI MT-44 Extendable Tripod",
              "brand": "ULANZI",
              "model": "MT-44",
              "offers": { "price": "249000", "priceCurrency": "IDR" },
              "aggregateRating": { "ratingValue": "4.9", "reviewCount": "1200" }
            }
          </script>
        </head>
        <body>
          <h1>ULANZI MT-44</h1>
          <img src="/assets/logo.png" alt="Company Logo" />
          <img src="https://cdn.shopify.com/s/files/products/ulanzi-mt44-clamp.jpg" alt="ULANZI MT-44 Clamp Detail" />
          <table>
            <tr><th>Tinggi Maksimal</th><td>146.5 cm</td></tr>
            <tr><th>Panjang Terlipat</th><td>32.5 cm</td></tr>
            <tr><th>Bobot Produk</th><td>397 gram</td></tr>
            <tr><th>Material</th><td>ABS + Aluminium Alloy</td></tr>
          </table>
        </body>
      </html>
    `;

    const parsed = provider.parseHtml(sampleHtml, "https://ulanzi.com/products/mt-44", "ulanzi.com", 200);

    expect(parsed.title).toContain("ULANZI MT-44");
    expect(parsed.description).toContain("146.5cm");
    expect(parsed.structured_data?.name).toBe("ULANZI MT-44 Extendable Tripod");
    expect(parsed.spec_tables["Tinggi Maksimal"]).toBe("146.5 cm");
    expect(parsed.spec_tables["Bobot Produk"]).toBe("397 gram");
    expect(parsed.image_candidates.some((i) => i.url.includes("ulanzi-mt44-main.jpg"))).toBe(true);
  });

  it("filters out logos and banners and scores real product photos favorably", () => {
    const scorer = new ImageRelevanceScorer();
    const candidates = [
      { url: "https://example.com/images/site-logo.png", alt: "Brand Logo", source_type: "img_tag" as const },
      { url: "https://example.com/banners/hero-banner-promo.jpg", alt: "Promo Slider", source_type: "img_tag" as const },
      { url: "https://example.com/icons/verified-badge.svg", alt: "Badge", source_type: "img_tag" as const },
      { url: "https://example.com/cdn/products/ulanzi-mt44-main-1000x1000.jpg", alt: "ULANZI MT-44 Official Photo", source_type: "og_image" as const },
      { url: "https://example.com/cdn/products/ulanzi-mt44-clamp-closeup.jpg", alt: "Clamp detail", source_type: "json_ld" as const }
    ];

    const scored = scorer.scoreCandidates(candidates, "ULANZI MT-44");

    const logo = scored.find((s) => s.url.includes("logo"));
    expect(logo?.is_likely_product_image).toBe(false);
    expect(logo?.score).toBe(0);

    const banner = scored.find((s) => s.url.includes("banner"));
    expect(banner?.is_likely_product_image).toBe(false);

    const mainPhoto = scored.find((s) => s.url.includes("ulanzi-mt44-main"));
    expect(mainPhoto?.is_likely_product_image).toBe(true);
    expect(mainPhoto!.score).toBeGreaterThan(60);

    const topUrls = scorer.getTopProductImageUrls(candidates, "ULANZI MT-44");
    expect(topUrls.length).toBe(2);
    expect(topUrls[0]).toContain("ulanzi-mt44-main");
  });

  it("resolves non-material variations and flags fatal conflicts", () => {
    const detector = new ConflictDetector();
    const rawFacts = [
      {
        attribute_name: "Tinggi Maksimal",
        value: "146.5 cm",
        raw_text: "146.5 cm",
        source: { source_id: "s1", tier: 1, source_name: "Official", source_url: "http://a", source_domain: "a", retrieved_at: "" } as any,
        confidence: 0.95
      },
      {
        attribute_name: "Tinggi Maksimal",
        value: "146 cm",
        raw_text: "146 cm",
        source: { source_id: "s2", tier: 4, source_name: "Marketplace", source_url: "http://b", source_domain: "b", retrieved_at: "" } as any,
        confidence: 0.8
      },
      {
        attribute_name: "Fitur Bluetooth Remote",
        value: "Termasuk Bluetooth Remote",
        raw_text: "Yes",
        source: { source_id: "s1", tier: 1, source_name: "Official", source_url: "http://a", source_domain: "a", retrieved_at: "" } as any,
        confidence: 0.95
      },
      {
        attribute_name: "Fitur Bluetooth Remote",
        value: "Tanpa Remote (Dijual Terpisah)",
        raw_text: "No",
        source: { source_id: "s2", tier: 4, source_name: "Marketplace", source_url: "http://b", source_domain: "b", retrieved_at: "" } as any,
        confidence: 0.8
      }
    ];

    const result = detector.detectAndResolve(rawFacts);

    // Height difference (146.5 vs 146) is minor non-material variation (< 1%) -> resolved gracefully
    const heightConflict = result.conflicts.find((c) => c.attribute_name === "Tinggi Maksimal");
    expect(heightConflict).toBeDefined();
    expect(heightConflict?.is_material).toBe(false);
    expect(result.resolvedFacts.get("Tinggi Maksimal")?.value).toBe("146.5 cm"); // Picked Tier 1

    // Remote conflict (included vs not) is material -> flagged
    const remoteConflict = result.conflicts.find((c) => c.attribute_name === "Fitur Bluetooth Remote");
    expect(remoteConflict).toBeDefined();
    expect(remoteConflict?.is_material).toBe(true);
  });

  it("orchestrates ProductEnrichmentService with mock web provider", async () => {
    const mockWebProvider: WebResearchProvider = {
      async extract(url: string): Promise<WebExtractResult> {
        return {
          url,
          title: "ULANZI MT-44 Official Store",
          description: "Tripod tongsis 2-in-1 extendable 146.5cm.",
          domain: "ulanzi.com",
          html_body_text: "ULANZI MT-44 Extendable Tripod. Max height: 146.5 cm. Folded: 32.5 cm. Weight: 397g. ABS and Aluminium alloy.",
          structured_data: {
            name: "ULANZI MT-44",
            brand: "ULANZI",
            model: "MT-44"
          },
          spec_tables: {
            "Tinggi Maksimal": "146.5 cm",
            "Panjang Terlipat": "32.5 cm",
            "Material": "ABS + Aluminium Alloy"
          },
          image_candidates: [
            { url: "https://ulanzi.com/products/ulanzi-mt44-primary.jpg", alt: "ULANZI MT-44 Main View", source_type: "og_image" }
          ],
          http_status: 200
        };
      }
    };

    const enrichmentService = new ProductEnrichmentService({
      webProvider: mockWebProvider,
      enableCache: false
    });

    const result = await enrichmentService.enrich({
      productName: "ULANZI MT-44",
      merchantUrl: "https://ulanzi.com/products/ulanzi-mt-44"
    });

    expect(result.product_name).toBe("ULANZI MT-44");
    expect(result.enrichment_sources.length).toBeGreaterThan(0);
    expect(result.discovered_asset_urls.length).toBeGreaterThan(0);
    expect(result.discovered_asset_urls[0]).toContain("ulanzi-mt44-primary");
    expect(result.verified_attributes["Tinggi Maksimal"]).toContain("146.5 cm");
    expect(result.enrichment_metadata?.enrichment_mode).toBe("live");
  });

  it("gracefully degrades to base catalog when web extraction fails", async () => {
    const failingProvider: WebResearchProvider = {
      async extract(): Promise<WebExtractResult> {
        throw new Error("Network unreachable (ECONNREFUSED)");
      }
    };

    const enrichmentService = new ProductEnrichmentService({
      webProvider: failingProvider,
      enableCache: false
    });

    const result = await enrichmentService.enrich({
      productName: "ULANZI MT-44",
      merchantUrl: "https://invalid-nonexistent-domain.xyz/product"
    });

    expect(result.product_name).toBe("ULANZI MT-44");
    expect(result.brand).toBe("ULANZI");
    expect(result.verified_attributes["Model"]).toBe("MT-44");
    expect(result.enrichment_metadata?.enrichment_mode).toBe("fallback");
  });
});
