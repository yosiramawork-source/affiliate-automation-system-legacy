import type { ProductTruth } from "../types.js";

export interface ProductTruthAssemblerInput {
  productId?: string;
  productName: string;
  brand?: string;
  category?: string;
  priceAmount?: number | null;
  rating?: number | null;
  reviewCount?: number;
  salesSignal?: string | null;
  sellerName?: string;
  specs?: Record<string, string | number | boolean>;
  rawFactualAttributes?: Record<string, any>;
}

export class ProductTruthAssembler {
  /**
   * Assembles a structured, verified ProductTruth object from input signals or DB entities.
   */
  public assemble(input: ProductTruthAssemblerInput): ProductTruth {
    const productName = (input.productName || "").trim();
    if (!productName) {
      throw new Error("ProductTruthAssembler requires a non-empty productName");
    }

    const brand = input.brand || this.inferBrand(productName);
    const category = input.category || "Consumer Electronics";

    // Combine explicit specs and raw factual attributes
    const verifiedAttributes: Record<string, string | number | boolean> = {};
    if (input.specs) {
      for (const [k, v] of Object.entries(input.specs)) {
        if (v !== undefined && v !== null) {
          verifiedAttributes[k] = v;
        }
      }
    }
    if (input.rawFactualAttributes) {
      for (const [k, v] of Object.entries(input.rawFactualAttributes)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          verifiedAttributes[k] = v;
        }
      }
    }

    const priceAmount = typeof input.priceAmount === "number" ? input.priceAmount : null;
    const formattedPrice = priceAmount !== null ? `Rp${priceAmount.toLocaleString("id-ID")}` : undefined;

    const ratingScore = typeof input.rating === "number" ? input.rating : null;
    const reviewCount = typeof input.reviewCount === "number" ? input.reviewCount : undefined;
    const formattedRating = ratingScore !== null ? `${ratingScore.toFixed(1)}/5.0` : undefined;

    const salesSignal = input.salesSignal || null;
    const sellerName = (input.sellerName || "Official Store").trim();
    const isOfficial = sellerName.toLowerCase().includes("official");

    const permissibleAngles = [
      "social_proof_curation",
      "problem_solution",
      "feature_deepdive",
      "comparison_alternative",
      "beginner_guide",
      "expert_workflow",
      "portability_lifestyle",
      "value_roi",
      "objection_handling",
      "curiosity_hook"
    ];

    const forbiddenClaimRules = [
      "NO_FIRST_PERSON_OWNERSHIP: Kurator dilarang mengaku memiliki, membeli sendiri, atau mengklaim penggunaan pribadi produk (misal: 'punya saya', 'saya pakai 2 tahun', 'baru saya beli').",
      "NO_UNVERIFIED_SUPERLATIVES: Dilarang membuat klaim absolut yang tidak didukung data riil (misal: 'nomor satu di dunia', 'paling sempurna sejagad raya').",
      "NO_UNREALISTIC_STRUCTURAL_GUARANTEES: Dilarang menjamin keawetan mustahil (misal: 'anti patah selamanya', 'tahan gempa bumi').",
      "NO_BRAND_COUNTERFEIT_CLAIMS: Dilarang menyatakan diri sebagai produsen/pabrik produk.",
      "FACTUAL_GROUNDING: Angka harga, rating, dan spesifikasi wajib sesuai dengan verified_attributes."
    ];

    // Build raw factual summary for LLM context injection
    const summaryLines: string[] = [
      `PRODUK: ${productName}`,
      brand ? `BRAND: ${brand}` : "",
      `KATEGORI: ${category}`,
      formattedPrice ? `HARGA TERVERIFIKASI: ${formattedPrice}` : "",
      formattedRating ? `RATING KONSUMEN: ${formattedRating}` : "",
      salesSignal ? `VOLUME PENJUALAN: ${salesSignal}` : "",
      `PENJUAL: ${sellerName} (${isOfficial ? "Official Store" : "Authorized Seller"})`,
      "SPESIFIKASI TERVERIFIKASI:"
    ].filter(Boolean);

    for (const [k, v] of Object.entries(verifiedAttributes)) {
      summaryLines.push(`- ${k}: ${v}`);
    }

    return {
      product_id: input.productId,
      product_name: productName,
      brand,
      category,
      verified_attributes: verifiedAttributes,
      pricing: {
        amount: priceAmount,
        currency: "IDR",
        formatted: formattedPrice
      },
      rating: {
        score: ratingScore,
        review_count: reviewCount,
        formatted: formattedRating
      },
      sales_signal: salesSignal,
      seller: {
        name: sellerName,
        is_official: isOfficial
      },
      permissible_angles: permissibleAngles,
      forbidden_claim_rules: forbiddenClaimRules,
      raw_factual_summary: summaryLines.join("\n")
    };
  }

  private inferBrand(productName: string): string | undefined {
    const firstWord = productName.split(/\s+/)[0];
    if (firstWord && firstWord.length > 1 && firstWord === firstWord.toUpperCase()) {
      return firstWord;
    }
    return undefined;
  }
}
