import * as crypto from "node:crypto";
import type { SourceEvidence, SourceTier } from "../types.js";
import type { WebResearchProvider, WebExtractResult } from "./web-research-provider.js";
import { HttpWebResearchProvider } from "./web-research-provider.js";

export interface SourceCollectorOptions {
  webProvider?: WebResearchProvider;
  fetchFn?: typeof fetch;
  maxSources?: number;
}

export interface CollectedSourceResult {
  evidence: SourceEvidence;
  extracted: WebExtractResult;
}

export class SourceCollector {
  private webProvider: WebResearchProvider;
  private maxSources: number;

  constructor(options: SourceCollectorOptions = {}) {
    this.webProvider =
      options.webProvider ||
      new HttpWebResearchProvider({ fetchFn: options.fetchFn });
    this.maxSources = options.maxSources ?? 5;
  }

  /**
   * Discovers, ranks by tier, and extracts content from relevant product sources.
   */
  async collectSources(
    productName: string,
    merchantUrl?: string,
    additionalUrls: string[] = []
  ): Promise<CollectedSourceResult[]> {
    const urlsToProcess: Array<{ url: string; tierOverride?: SourceTier }> = [];

    if (merchantUrl) {
      urlsToProcess.push({ url: merchantUrl });
    }

    for (const u of additionalUrls) {
      if (u && !urlsToProcess.some((item) => item.url === u)) {
        urlsToProcess.push({ url: u });
      }
    }

    // Try search if available and we don't have enough URLs
    if (urlsToProcess.length < 2 && this.webProvider.search) {
      try {
        const searchResults = await this.webProvider.search(`${productName} specifications official`, 5);
        for (const res of searchResults) {
          if (res.url && !urlsToProcess.some((item) => item.url === res.url)) {
            urlsToProcess.push({ url: res.url });
          }
        }
      } catch (err) {
        console.warn(`[SourceCollector] Search query failed: ${err}`);
      }
    }

    // Classify and sort candidate URLs by tier
    const classifiedCandidates = urlsToProcess.map((item) => {
      const tier = item.tierOverride ?? this.classifyUrlTier(item.url, productName);
      return { url: item.url, tier };
    });

    // Sort ascending by tier (Tier 1 > Tier 2 > Tier 3 > ...)
    classifiedCandidates.sort((a, b) => a.tier - b.tier);

    const results: CollectedSourceResult[] = [];
    const targetCandidates = classifiedCandidates.slice(0, this.maxSources);

    for (const cand of targetCandidates) {
      try {
        const extracted = await this.webProvider.extract(cand.url);
        const domain = extracted.domain || this.extractDomain(cand.url);
        const sourceName = this.formatSourceName(domain, cand.tier, extracted.title);

        const sourceId = crypto
          .createHash("sha256")
          .update(`${cand.tier}:${domain}:${cand.url}`)
          .digest("hex")
          .slice(0, 16);

        const evidence: SourceEvidence = {
          source_id: sourceId,
          tier: cand.tier,
          source_name: sourceName,
          source_url: cand.url,
          source_domain: domain,
          retrieved_at: new Date().toISOString(),
          extraction_method: "web_extract",
          raw_content_snippet: extracted.description || extracted.html_body_text.slice(0, 200)
        };

        results.push({ evidence, extracted });
      } catch (err) {
        console.warn(`[SourceCollector] Skipping unreachable source ${cand.url}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
    }

    return results;
  }

  /**
   * Classifies a URL into SourceTier 1 to 6 based on domain and context.
   */
  public classifyUrlTier(urlStr: string, productName: string): SourceTier {
    const domain = this.extractDomain(urlStr);
    const normalizedProduct = productName.toLowerCase();
    const brandMatch = normalizedProduct.split(/\s+/)[0]; // e.g. "ulanzi"

    // Tier 1: Official product brand domain (e.g. ulanzi.com, sony.co.id, apple.com)
    if (brandMatch && domain.includes(brandMatch)) {
      if (urlStr.toLowerCase().includes("/manual") || urlStr.toLowerCase().includes(".pdf")) {
        return 2; // Tier 2: Official manual/spec sheet
      }
      return 1; // Tier 1: Official product page
    }

    // Tier 2: Official documentation/support
    if (domain.includes("manual") || domain.includes("support.") || urlStr.endsWith(".pdf")) {
      return 2;
    }

    // Tier 3: Official brand store on e-commerce (e.g. shopee.co.id/ulanzi-official, tokopedia.com/ulanzi)
    if (
      urlStr.toLowerCase().includes("official") ||
      (brandMatch && urlStr.toLowerCase().includes(`${brandMatch}-official`)) ||
      urlStr.toLowerCase().includes("lazmall") ||
      urlStr.toLowerCase().includes("shopeemall")
    ) {
      return 3;
    }

    // Tier 4: Standard marketplace product listing
    if (
      domain.includes("tokopedia.com") ||
      domain.includes("shopee.co.id") ||
      domain.includes("lazada.co.id") ||
      domain.includes("blibli.com") ||
      domain.includes("bukalapak.com") ||
      domain.includes("tiktok.com")
    ) {
      return 4;
    }

    // Tier 5: Trusted retailer / distributor (e.g. bhphotovideo.com, amazon.com, bestbuy.com, erafone.com)
    if (
      domain.includes("bhphotovideo.com") ||
      domain.includes("amazon.") ||
      domain.includes("bestbuy.com") ||
      domain.includes("doss.co.id") ||
      domain.includes("focusnusantara.com")
    ) {
      return 5;
    }

    // Tier 6: Supporting sources / blogs / reviews
    return 6;
  }

  private extractDomain(urlStr: string): string {
    try {
      const parsed = new URL(urlStr);
      return parsed.hostname.replace(/^www\./, "").toLowerCase();
    } catch {
      return "unknown";
    }
  }

  private formatSourceName(domain: string, tier: SourceTier, title?: string): string {
    const tierLabels: Record<SourceTier, string> = {
      1: "Official Website",
      2: "Official Manual / Spec Sheet",
      3: "Official Merchant Store",
      4: "Marketplace Listing",
      5: "Authorized Retailer",
      6: "Supporting Review"
    };

    const cleanTitle = title ? ` (${title.slice(0, 30)}...)` : "";
    return `${domain} [Tier ${tier}: ${tierLabels[tier]}]${cleanTitle}`;
  }
}
