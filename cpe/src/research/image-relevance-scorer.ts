import type { ExtractedImageCandidate } from "./web-research-provider.js";

export interface ScoredImageCandidate {
  url: string;
  score: number;
  source_type: string;
  alt?: string;
  rejection_reason?: string;
  is_likely_product_image: boolean;
}

export class ImageRelevanceScorer {
  // Disqualified patterns in URL or alt text
  private static readonly DISQUALIFIED_PATTERNS = [
    /\b(logo|brand-logo|site-logo|header-logo|footer-logo)\b/i,
    /\b(banner|top-banner|hero-banner|promo-banner|slider)\b/i,
    /\b(icon|app-icon|fav-icon|favicon|sprite|arrow|star|badge)\b/i,
    /\b(avatar|author|profile|user|comment)\b/i,
    /\b(payment|visa|mastercard|paypal|bca|mandiri|cod|qris)\b/i,
    /\b(rating|stars|review-stars|verified-badge)\b/i,
    /\b(placeholder|blank|spacer|transparent|1x1|pixel|tracking)\b/i,
    /\b(loading|spinner|progress|close-btn|search-btn)\b/i,
    /\.svg($|\?)/i,
    /\.gif($|\?)/i,
    /(?:width|height|size)=1x1/i
  ];

  // Patterns that strongly indicate a legitimate product photograph
  private static readonly PRODUCT_SIGNAL_PATTERNS = [
    /\b(product|products|item|gallery|main|primary|hero)\b/i,
    /\b(cdn\.shopify\.com\/s\/files\/.*\/products\/)/i,
    /\b(images\.tokopedia\.net\/img\/cache\/.*\/product)/i,
    /\b(down-id\.img\.susercontent\.com\/file\/)/i,
    /\b(\d{3,4}x\d{3,4}|large|original|master)\b/i
  ];

  /**
   * Scores and filters image candidates from web pages to select only legitimate product photographs.
   */
  public scoreCandidates(
    candidates: ExtractedImageCandidate[],
    productName: string
  ): ScoredImageCandidate[] {
    const scored: ScoredImageCandidate[] = [];
    const seenUrls = new Set<string>();

    const normalizedProductName = productName.toLowerCase();
    const productWords = normalizedProductName
      .replace(/[^\w\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2);

    for (const cand of candidates) {
      const url = cand.url.trim();
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);

      const alt = cand.alt || "";
      const textToTest = `${url} ${alt}`.toLowerCase();

      // 1. Check for disqualification patterns
      let disqualified = false;
      let rejectionReason: string | undefined;

      for (const pattern of ImageRelevanceScorer.DISQUALIFIED_PATTERNS) {
        if (pattern.test(textToTest)) {
          disqualified = true;
          rejectionReason = `Matched disqualified pattern: ${pattern.toString()}`;
          break;
        }
      }

      if (disqualified) {
        scored.push({
          url,
          score: 0,
          source_type: cand.source_type,
          alt,
          rejection_reason: rejectionReason,
          is_likely_product_image: false
        });
        continue;
      }

      // 2. Score positive signals
      let score = 10; // Baseline

      // Source type weighting
      if (cand.source_type === "og_image") {
        score += 50; // Site owners specifically set og:image as the primary hero representation
      } else if (cand.source_type === "json_ld") {
        score += 45; // Schema.org Product image is highly authoritative
      } else if (cand.source_type === "img_tag") {
        score += 10;
      }

      // URL path positive signals
      for (const pattern of ImageRelevanceScorer.PRODUCT_SIGNAL_PATTERNS) {
        if (pattern.test(url)) {
          score += 20;
          break;
        }
      }

      // Product keyword / model match in URL or Alt text
      let matchedKeywords = 0;
      for (const word of productWords) {
        if (textToTest.includes(word)) {
          matchedKeywords++;
        }
      }
      if (matchedKeywords > 0) {
        score += Math.min(30, matchedKeywords * 15);
      }

      // Explicit alt tag presence
      if (alt && alt.length > 5) {
        score += 10;
      }

      const isLikely = score >= 35;

      scored.push({
        url,
        score,
        source_type: cand.source_type,
        alt,
        is_likely_product_image: isLikely
      });
    }

    // Sort descending by score
    scored.sort((a, b) => b.score - a.score);

    return scored;
  }

  /**
   * Returns top N verified product image URLs that passed relevance threshold.
   */
  public getTopProductImageUrls(
    candidates: ExtractedImageCandidate[],
    productName: string,
    limit = 5
  ): string[] {
    const scored = this.scoreCandidates(candidates, productName);
    return scored
      .filter((s) => s.is_likely_product_image && s.score > 0)
      .slice(0, limit)
      .map((s) => s.url);
  }
}
