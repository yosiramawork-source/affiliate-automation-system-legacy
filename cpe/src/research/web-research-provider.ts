/**
 * Web Research Provider Interface and Native HTTP Implementation.
 * Uses dependency-injected fetchFn (default globalThis.fetch).
 * No fake search/extract mocks in production - real HTML parsing and structured metadata extraction.
 */

export interface WebSearchResult {
  title: string;
  url: string;
  snippet?: string;
  domain?: string;
}

export interface ExtractedImageCandidate {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
  source_type: "og_image" | "json_ld" | "img_tag" | "meta";
}

export interface WebExtractResult {
  url: string;
  title: string;
  description: string;
  domain: string;
  html_body_text: string;
  structured_data?: Record<string, any>;
  spec_tables: Record<string, string>;
  image_candidates: ExtractedImageCandidate[];
  http_status: number;
}

export interface WebResearchProvider {
  search?(query: string, limit?: number): Promise<WebSearchResult[]>;
  extract(url: string): Promise<WebExtractResult>;
}

export interface HttpWebResearchProviderOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  userAgent?: string;
}

export class HttpWebResearchProvider implements WebResearchProvider {
  private fetchFn: typeof fetch;
  private timeoutMs: number;
  private userAgent: string;

  constructor(options: HttpWebResearchProviderOptions = {}) {
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.userAgent =
      options.userAgent ||
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
  }

  async extract(url: string): Promise<WebExtractResult> {
    const domain = this.extractDomain(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchFn(url, {
        method: "GET",
        headers: {
          "User-Agent": this.userAgent,
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9,id;q=0.8"
        },
        signal: controller.signal
      });

      clearTimeout(timer);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${url}`);
      }

      const html = await response.text();
      return this.parseHtml(html, url, domain, response.status);
    } catch (err: unknown) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Extraction failed for ${url}: ${msg}`);
    }
  }

  async search(query: string, limit = 5): Promise<WebSearchResult[]> {
    // If external search endpoint is configured in env (e.g. SERPER_API_KEY or custom search bridge),
    // query it. Otherwise, return empty array to trigger fallback gracefully.
    const serperKey = process.env.SERPER_API_KEY;
    if (serperKey) {
      try {
        const res = await this.fetchFn("https://google.serper.dev/search", {
          method: "POST",
          headers: {
            "X-API-KEY": serperKey,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ q: query, num: limit })
        });
        if (res.ok) {
          const data: any = await res.json();
          const results: WebSearchResult[] = (data.organic || []).slice(0, limit).map((item: any) => ({
            title: item.title || "",
            url: item.link || "",
            snippet: item.snippet || "",
            domain: this.extractDomain(item.link || "")
          }));
          return results;
        }
      } catch (err) {
        console.warn(`[HttpWebResearchProvider] Serper search error: ${err}`);
      }
    }

    return [];
  }

  private extractDomain(urlStr: string): string {
    try {
      const parsed = new URL(urlStr);
      return parsed.hostname.replace(/^www\./, "").toLowerCase();
    } catch {
      return "unknown";
    }
  }

  public parseHtml(html: string, url: string, domain: string, httpStatus: number): WebExtractResult {
    // 1. Title
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch ? titleMatch[1].trim() : "";

    // 2. Meta description & og:description
    const descMatch =
      html.match(/<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name=["']description["']|property=["']og:description["'])/i);
    const description = descMatch ? descMatch[1].trim() : "";

    // 3. JSON-LD structured data
    let structuredData: Record<string, any> | undefined;
    const jsonLdMatches = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const match of jsonLdMatches) {
      try {
        const parsed = JSON.parse(match[1]);
        if (parsed["@type"] === "Product" || parsed["@type"]?.includes?.("Product")) {
          structuredData = parsed;
          break;
        } else if (Array.isArray(parsed["@graph"])) {
          const prod = parsed["@graph"].find((g: any) => g["@type"] === "Product" || g["@type"]?.includes?.("Product"));
          if (prod) {
            structuredData = prod;
            break;
          }
        }
      } catch {
        // ignore invalid json
      }
    }

    // 4. Spec tables / definition lists
    const specTables: Record<string, string> = {};
    const trMatches = html.matchAll(/<tr[^>]*>[\s\S]*?<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>[\s\S]*?<(?:td)[^>]*>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/gi);
    for (const match of trMatches) {
      const k = this.cleanHtmlText(match[1]);
      const v = this.cleanHtmlText(match[2]);
      if (k && v && k.length < 50 && v.length < 250) {
        specTables[k] = v;
      }
    }

    // Also match <li><strong>Key:</strong> Value</li> or <li>Key: Value</li>
    const liMatches = html.matchAll(/<li[^>]*>(?:<strong[^>]*>)?([^<:]+)(?:<\/strong>)?:?\s*([^<]+)<\/li>/gi);
    for (const match of liMatches) {
      const k = this.cleanHtmlText(match[1]);
      const v = this.cleanHtmlText(match[2]);
      if (k && v && k.length < 40 && v.length < 150 && !specTables[k]) {
        specTables[k] = v;
      }
    }

    // 5. Image Candidates
    const imageCandidates: ExtractedImageCandidate[] = [];

    // Meta og:image
    const ogImageMatches = html.matchAll(/<meta[^>]+(?:property=["']og:image["']|name=["']twitter:image["'])[^>]+content=["']([^"']+)["']/gi);
    for (const match of ogImageMatches) {
      const imgUrl = this.resolveUrl(match[1], url);
      if (imgUrl) {
        imageCandidates.push({
          url: imgUrl,
          source_type: "og_image"
        });
      }
    }

    // JSON-LD images
    if (structuredData?.image) {
      const imgVal = structuredData.image;
      const urls: string[] = Array.isArray(imgVal) ? imgVal : typeof imgVal === "string" ? [imgVal] : imgVal.url ? [imgVal.url] : [];
      for (const u of urls) {
        const resolved = this.resolveUrl(u, url);
        if (resolved) {
          imageCandidates.push({
            url: resolved,
            source_type: "json_ld"
          });
        }
      }
    }

    // HTML <img> tags
    const imgMatches = html.matchAll(/<img[^>]+src=["']([^"']+)["'][^>]*>/gi);
    for (const match of imgMatches) {
      const tag = match[0];
      const src = match[1];
      const altMatch = tag.match(/alt=["']([^"']*)["']/i);
      const alt = altMatch ? altMatch[1] : undefined;
      const resolved = this.resolveUrl(src, url);
      if (resolved) {
        imageCandidates.push({
          url: resolved,
          alt,
          source_type: "img_tag"
        });
      }
    }

    // Clean body text (strip tags, scripts, styles)
    const cleanedText = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<svg[\s\S]*?<\/svg>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();

    return {
      url,
      title,
      description,
      domain,
      html_body_text: cleanedText.slice(0, 15000), // First 15k chars of readable text
      structured_data: structuredData,
      spec_tables: specTables,
      image_candidates: imageCandidates,
      http_status: httpStatus
    };
  }

  private cleanHtmlText(raw: string): string {
    return raw
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .trim();
  }

  private resolveUrl(relOrAbs: string, baseUrl: string): string | null {
    if (!relOrAbs || relOrAbs.startsWith("data:") || relOrAbs.startsWith("blob:")) {
      return null;
    }
    try {
      return new URL(relOrAbs, baseUrl).toString();
    } catch {
      return null;
    }
  }
}
