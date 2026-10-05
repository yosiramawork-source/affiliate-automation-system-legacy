import type { SourceEvidence } from "../types.js";
import type { CollectedSourceResult } from "./source-collector.js";

export interface RawExtractedFact {
  attribute_name: string;
  value: string | number | boolean;
  raw_text: string;
  source: SourceEvidence;
  confidence: number;
}

export class FactExtractor {
  /**
   * Extracts structured facts from multiple collected sources.
   */
  public extractAll(collectedSources: CollectedSourceResult[], productName: string): RawExtractedFact[] {
    const facts: RawExtractedFact[] = [];

    for (const source of collectedSources) {
      const pageFacts = this.extractFromSingleSource(source, productName);
      facts.push(...pageFacts);
    }

    return facts;
  }

  private extractFromSingleSource(source: CollectedSourceResult, productName: string): RawExtractedFact[] {
    const facts: RawExtractedFact[] = [];
    const { evidence, extracted } = source;

    // 1. Extract from JSON-LD if present (Tier 1/3/4 standard schema)
    if (extracted.structured_data) {
      const ld = extracted.structured_data;

      if (ld.name && typeof ld.name === "string") {
        facts.push({
          attribute_name: "Nama Produk Terdaftar",
          value: ld.name.trim(),
          raw_text: `schema.name: ${ld.name}`,
          source: evidence,
          confidence: 0.95
        });
      }

      if (ld.brand) {
        const brandName = typeof ld.brand === "string" ? ld.brand : ld.brand.name;
        if (brandName) {
          facts.push({
            attribute_name: "Brand",
            value: String(brandName).trim(),
            raw_text: `schema.brand: ${brandName}`,
            source: evidence,
            confidence: 0.95
          });
        }
      }

      if (ld.model || ld.sku) {
        const modelVal = ld.model || ld.sku;
        facts.push({
          attribute_name: "Model / SKU",
          value: String(modelVal).trim(),
          raw_text: `schema.model_or_sku: ${modelVal}`,
          source: evidence,
          confidence: 0.95
        });
      }

      if (ld.offers) {
        const offer = Array.isArray(ld.offers) ? ld.offers[0] : ld.offers;
        if (offer && offer.price) {
          const priceNum = parseFloat(String(offer.price).replace(/[^0-9.]/g, ""));
          if (!isNaN(priceNum)) {
            facts.push({
              attribute_name: "Harga Pasar",
              value: priceNum,
              raw_text: `schema.offers.price: ${offer.price} ${offer.priceCurrency || "IDR"}`,
              source: evidence,
              confidence: 0.9
            });
          }
        }
      }

      if (ld.aggregateRating) {
        const r = ld.aggregateRating;
        if (r.ratingValue) {
          const score = parseFloat(String(r.ratingValue));
          if (!isNaN(score)) {
            facts.push({
              attribute_name: "Rating Konsumen",
              value: score,
              raw_text: `schema.aggregateRating.ratingValue: ${score} (${r.reviewCount || r.ratingCount || ""} ulasan)`,
              source: evidence,
              confidence: 0.9
            });
          }
        }
      }
    }

    // 2. Extract from Spec Tables
    for (const [key, val] of Object.entries(extracted.spec_tables)) {
      const normalizedAttr = this.normalizeAttributeName(key);
      if (normalizedAttr) {
        facts.push({
          attribute_name: normalizedAttr,
          value: val.trim(),
          raw_text: `${key}: ${val}`,
          source: evidence,
          confidence: 0.85
        });
      }
    }

    // 3. Regex Pattern Matching across HTML body text and description
    const textPool = `${extracted.title} \n ${extracted.description} \n ${extracted.html_body_text}`;
    const patternFacts = this.extractRegexPatterns(textPool, evidence);
    facts.push(...patternFacts);

    return facts;
  }

  private normalizeAttributeName(key: string): string | null {
    const k = key.toLowerCase();

    if (k.includes("tinggi") || k.includes("panjang") || k.includes("height") || k.includes("length") || k.includes("dimension")) {
      if (k.includes("lipat") || k.includes("folded") || k.includes("storage")) {
        return "Panjang Terlipat";
      }
      if (k.includes("maks") || k.includes("max") || k.includes("extend")) {
        return "Tinggi Maksimal";
      }
      return "Dimensi";
    }

    if (k.includes("berat") || k.includes("weight") || k.includes("bobot")) {
      return "Bobot Produk";
    }

    if (k.includes("material") || k.includes("bahan") || k.includes("material")) {
      return "Material Konstruksi";
    }

    if (k.includes("mount") || k.includes("screw") || k.includes("sekrup") || k.includes("clamp") || k.includes("holder")) {
      return "Sistem Mounting";
    }

    if (k.includes("cold shoe") || k.includes("shoe mount")) {
      return "Fitur Cold Shoe";
    }

    if (k.includes("ball head") || k.includes("rotasi") || k.includes("sudut") || k.includes("rotation") || k.includes("360")) {
      return "Mekanisme Ball Head";
    }

    if (k.includes("kompatib") || k.includes("kesesuaian") || k.includes("support") || k.includes("cocok")) {
      return "Kompatibilitas Perangkat";
    }

    if (k.includes("model") || k.includes("tipe") || k.includes("type") || k.includes("sku")) {
      return "Model / SKU";
    }

    if (k.length > 2 && k.length < 35) {
      return key.trim();
    }

    return null;
  }

  private extractRegexPatterns(text: string, source: SourceEvidence): RawExtractedFact[] {
    const facts: RawExtractedFact[] = [];

    // Max Height Pattern (e.g. 146.5 cm, 146cm, 149cm, 57.6 inch)
    const maxHeightMatch = text.match(/(?:max(?:imum)?\s*(?:height|length|panjang|tinggi)|tinggi\s*maksimal)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(cm|mm|m|inch|in)/i);
    if (maxHeightMatch) {
      facts.push({
        attribute_name: "Tinggi Maksimal",
        value: `${maxHeightMatch[1]} ${maxHeightMatch[2]}`,
        raw_text: maxHeightMatch[0],
        source,
        confidence: 0.8
      });
    }

    // Folded Height Pattern (e.g. 32.5 cm, 32cm, 12.8 inch)
    const foldedMatch = text.match(/(?:folded|storage|lipat(?:an)?)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(cm|mm|m|inch|in)/i);
    if (foldedMatch) {
      facts.push({
        attribute_name: "Panjang Terlipat",
        value: `${foldedMatch[1]} ${foldedMatch[2]}`,
        raw_text: foldedMatch[0],
        source,
        confidence: 0.8
      });
    }

    // Weight Pattern (e.g. 397g, 400 gram, 0.4kg)
    const weightMatch = text.match(/(?:weight|berat|bobot)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(g|gram|kg|lbs|oz)/i);
    if (weightMatch) {
      facts.push({
        attribute_name: "Bobot Produk",
        value: `${weightMatch[1]} ${weightMatch[2]}`,
        raw_text: weightMatch[0],
        source,
        confidence: 0.8
      });
    }

    // 2-in-1 Phone clip & 1/4" mount
    if (/(?:2-in-1|dual-use|dua\s*fungsi|integrated\s*phone\s*clip|foldable\s*clamp)/i.test(text) && /(?:1\/4|tripod|screw)/i.test(text)) {
      facts.push({
        attribute_name: "Sistem Mounting",
        value: "Integrated 2-in-1 Phone Clip & 1/4\" Standard Screw",
        raw_text: "2-in-1 integrated smartphone clamp + 1/4\" mount",
        source,
        confidence: 0.85
      });
    }

    // Cold shoe mount
    if (/cold\s*shoe/i.test(text)) {
      facts.push({
        attribute_name: "Fitur Cold Shoe",
        value: "Cold Shoe Mount Terintegrasi untuk Mic / Lampu LED",
        raw_text: "Integrated cold shoe mount for microphone/light",
        source,
        confidence: 0.85
      });
    }

    // 360 Ball Head rotation
    if (/360\s*(?:°|derajat|degree)?/i.test(text) && /(?:ball\s*head|rotat|panoramic)/i.test(text)) {
      facts.push({
        attribute_name: "Mekanisme Ball Head",
        value: "Ball Head 360° Rotation (Vertical 9:16 & Horizontal)",
        raw_text: "360 degree panoramic ball head rotation",
        source,
        confidence: 0.85
      });
    }

    return facts;
  }
}
