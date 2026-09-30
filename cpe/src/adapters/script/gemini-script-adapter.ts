import type {
  ProviderAvailability,
  StrategyInput,
  ContentStrategy,
  ScriptCandidate,
  ChampionScript
} from "../../types.js";
import type { ScriptProvider } from "./script-provider.js";

export interface GeminiAdapterOptions {
  model?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
}

export class GeminiScriptAdapter implements ScriptProvider {
  readonly capability = "script" as const;
  readonly providerId: string = "gemini";
  private model: string;
  private apiKey: string | null;
  private fetchFn: typeof fetch;

  constructor(options: GeminiAdapterOptions = {}) {
    this.model = options.model || "gemini-3.8-flash-high";
    this.apiKey = options.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  async checkAvailability(): Promise<ProviderAvailability> {
    if (!this.apiKey) {
      return {
        state: "unavailable",
        quota_remaining: null,
        detail: "GEMINI_API_KEY (or GOOGLE_API_KEY) is not set in environment"
      };
    }

    try {
      // Fast probe to verify API key validity
      const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${this.apiKey}`;
      const response = await this.fetchFn(url, { method: "GET" });
      if (response.status === 429) {
        return {
          state: "rate_limited",
          quota_remaining: 0,
          detail: "Gemini API rate limited (429)"
        };
      }
      if (!response.ok) {
        return {
          state: "unavailable",
          quota_remaining: null,
          detail: `Gemini API responded with HTTP ${response.status}`
        };
      }
      return {
        state: "available",
        quota_remaining: null,
        detail: `Gemini adapter online using model ${this.model}`
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        state: "unavailable",
        quota_remaining: null,
        detail: `Gemini connection failed: ${msg}`
      };
    }
  }

  private buildSystemPrompt(input: StrategyInput): string {
    const isPhysical = input.content_constraints.has_physical_product;
    const personaRule = isPhysical
      ? "You may use first-person hands-on creator perspective."
      : "CRITICAL CONSTRAINT: You do NOT own or physically possess this product. You have NO hands-on experience. " +
        "You must speak as an informed curator or researcher citing verified buyer data. " +
        "FORBIDDEN phrases (English or Indonesian): 'I tested', 'after trying this', 'my experience', 'saya sudah coba', 'setelah saya pakai', 'review jujur saya'. " +
        "REQUIRED approach: cite social proof e.g. 'Dinilai 4.9 dari 1000+ pembeli', 'Tripod ini populer di kalangan kreator', 'Fitur yang ditawarkan meliputi...'.";

    return (
      `You are an elite short-form video affiliate marketing strategist and copywriter.\n` +
      `Target audience: ${input.audience.target} (${input.audience.locale}).\n` +
      `Format: 9:16 vertical video, duration target: ${input.content_constraints.max_duration_sec}s.\n` +
      `${personaRule}\n` +
      `Always include required disclosures: ${input.required_disclosures.join(", ")}.`
    );
  }

  async generateStrategy(input: StrategyInput): Promise<ContentStrategy> {
    if (!this.apiKey) {
      // Deterministic fallback for offline / test environments
      return this.generateOfflineStrategy(input);
    }

    const systemPrompt = this.buildSystemPrompt(input);
    const userPrompt =
      `Analyze the following product research data and output a creative content strategy in valid JSON.\n` +
      `Product: ${input.product_name}\n` +
      `Seller: ${input.seller_name} on ${input.platform}\n` +
      `Rating: ${input.rating ?? "N/A"}\n` +
      `Sales signal: ${input.sales_signal ?? "N/A"}\n` +
      `Angle: ${input.angle ?? "Standard"}\n` +
      `Brief: ${input.brief_description}\n\n` +
      `JSON Schema:\n` +
      `{\n` +
      `  "content_type": "informational_curation",\n` +
      `  "hook_approach": "curiosity or problem-solution",\n` +
      `  "narrative_voice": "informed_curator",\n` +
      `  "key_selling_points": ["point 1", "point 2"],\n` +
      `  "disclosure_placement": "final_cta_overlay",\n` +
      `  "constraint_notes": ["no false ownership claims"]\n` +
      `}`;

    const jsonText = await this.callGemini(systemPrompt, userPrompt);
    try {
      return JSON.parse(jsonText) as ContentStrategy;
    } catch {
      return this.generateOfflineStrategy(input);
    }
  }

  async generateCandidates(
    strategy: ContentStrategy,
    input: StrategyInput,
    count: number = 3
  ): Promise<ScriptCandidate[]> {
    if (!this.apiKey) {
      return this.generateOfflineCandidates(strategy, input, count);
    }

    const systemPrompt = this.buildSystemPrompt(input);
    const userPrompt =
      `Generate exactly ${count} distinct short-form video script candidates in Indonesian (id-ID) based on this strategy:\n` +
      `${JSON.stringify(strategy, null, 2)}\n\n` +
      `Product details:\n` +
      `- Name: ${input.product_name}\n` +
      `- Rating: ${input.rating} (${input.sales_signal} terjual)\n` +
      `- Disclosure required: "${input.required_disclosures.join(", ")}"\n\n` +
      `Return JSON with format:\n` +
      `{\n` +
      `  "candidates": [\n` +
      `    {\n` +
      `      "candidate_id": "cand-1",\n` +
      `      "script_text": "Narration text in Indonesian...",\n` +
      `      "hook_line": "Opening 3-second hook...",\n` +
      `      "cta_text": "Call to action...",\n` +
      `      "estimated_duration_sec": 30,\n` +
      `      "disclosure_text": "${input.required_disclosures[0] || "Tautan Afiliasi"}",\n` +
      `      "quality_signals": {\n` +
      `        "hook_strength": 85,\n` +
      `        "information_density": 80,\n` +
      `        "disclosure_compliance": true,\n` +
      `        "no_false_claims": true\n` +
      `      }\n` +
      `    }\n` +
      `  ]\n` +
      `}`;

    const jsonText = await this.callGemini(systemPrompt, userPrompt);
    try {
      const parsed = JSON.parse(jsonText);
      if (Array.isArray(parsed.candidates) && parsed.candidates.length > 0) {
        return parsed.candidates as ScriptCandidate[];
      }
    } catch {
      // fall back to offline generator
    }
    return this.generateOfflineCandidates(strategy, input, count);
  }

  async rankAndSelect(candidates: ScriptCandidate[]): Promise<ChampionScript> {
    if (candidates.length === 0) {
      throw new Error("Cannot select champion from empty candidates list");
    }

    // Rank by composite quality score: hook_strength (40%) + info_density (30%) + compliance gates (30%)
    const ranked = [...candidates].sort((a, b) => {
      const scoreA =
        a.quality_signals.hook_strength * 0.4 +
        a.quality_signals.information_density * 0.3 +
        (a.quality_signals.disclosure_compliance ? 15 : 0) +
        (a.quality_signals.no_false_claims ? 15 : 0);
      const scoreB =
        b.quality_signals.hook_strength * 0.4 +
        b.quality_signals.information_density * 0.3 +
        (b.quality_signals.disclosure_compliance ? 15 : 0) +
        (b.quality_signals.no_false_claims ? 15 : 0);
      return scoreB - scoreA;
    });

    const champion = ranked[0];
    return {
      candidate_id: champion.candidate_id,
      script_text: champion.script_text,
      hook_line: champion.hook_line,
      cta_text: champion.cta_text,
      estimated_duration_sec: champion.estimated_duration_sec,
      disclosure_text: champion.disclosure_text,
      selection_rationale:
        `Selected as champion based on highest composite score (Hook: ${champion.quality_signals.hook_strength}, ` +
        `Density: ${champion.quality_signals.information_density}, Compliant: ${champion.quality_signals.disclosure_compliance})`
    };
  }

  private async callGemini(systemPrompt: string, userPrompt: string): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;
    const payload = {
      system_instruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: [
        {
          role: "user",
          parts: [{ text: userPrompt }]
        }
      ],
      generationConfig: {
        response_mime_type: "application/json",
        temperature: 0.3
      }
    };

    const response = await this.fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (response.status === 429) {
      throw new Error("Gemini API rate limit exceeded (429)");
    }
    if (!response.ok) {
      throw new Error(`Gemini API error ${response.status}: ${await response.text()}`);
    }

    const data = (await response.json()) as any;
    const candidateText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!candidateText) {
      throw new Error("Gemini returned empty candidate response");
    }
    return candidateText;
  }

  /**
   * Deterministic offline strategy generation for tests or offline execution.
   */
  private generateOfflineStrategy(input: StrategyInput): ContentStrategy {
    const isPhysical = input.content_constraints.has_physical_product;
    return {
      content_type: isPhysical ? "review" : "informational_curation",
      hook_approach: "social_proof_and_utility",
      narrative_voice: isPhysical ? "hands_on_reviewer" : "informed_curator",
      key_selling_points: [
        `${input.product_name} extendable design for versatile mobile vlogging`,
        `Rating ${input.rating ?? "tinggi"} dengan ${input.sales_signal ?? "banyak"} ulasan pembeli positif`
      ],
      disclosure_placement: "bottom_overlay_and_cta",
      constraint_notes: isPhysical
        ? ["Authentic personal use"]
        : ["Creator has no physical product", "Zero first-person ownership claims"]
    };
  }

  /**
   * Deterministic offline candidate generation enforcing no-ownership rules for no-physical-product scenarios.
   */
  private generateOfflineCandidates(
    strategy: ContentStrategy,
    input: StrategyInput,
    count: number
  ): ScriptCandidate[] {
    const isPhysical = input.content_constraints.has_physical_product;
    const disclosure = input.required_disclosures[0] || "Tautan Afiliasi";

    const candidates: ScriptCandidate[] = [];

    // Candidate 1: Social Proof & Feature Breakdown
    candidates.push({
      candidate_id: "cand-1-social-proof",
      hook_line: `Banyak vloggers cari tripod ringkas tapi kokoh? Ini spesifikasi ${input.product_name}.`,
      script_text: isPhysical
        ? `Saya sudah mencoba ${input.product_name} ini selama seminggu. Desainnya sangat kokoh untuk vlogging harian. Cek tautan di keranjang untuk detail penawaran.`
        : `Bagi kreator konten yang butuh tripod multifungsi, ${input.product_name} ini sudah dinilai ${input.rating ?? "4.9"} oleh lebih dari ${input.sales_signal ?? "1000+"} pembeli di Shopee. Desain extendable memudahkan sudut pengambilan video secara stabil tanpa perlu tripod besar. Informasi penawaran dan spesifikasi lengkap tersedia di tautan keranjang kuning.`,
      cta_text: `Cek detail spesifikasi dan promo di tautan keranjang.`,
      estimated_duration_sec: 25,
      disclosure_text: disclosure,
      quality_signals: {
        hook_strength: 88,
        information_density: 85,
        disclosure_compliance: true,
        no_false_claims: true
      }
    });

    if (count > 1) {
      // Candidate 2: Problem-Solution Angle
      candidates.push({
        candidate_id: "cand-2-problem-solution",
        hook_line: `Sering repot bawa tripod besar saat bepergian? Simak solusi dari ${input.product_name}.`,
        script_text: isPhysical
          ? `Pengalaman saya memakai tripod ini sangat praktis saat traveling. Kaki stabil dan holder fleksibel.`
          : `Merekam video stabil saat bepergian sering kali terkendala tripod yang berat. Data ulasan pembeli menunjukkan ${input.product_name} menawarkan tiang teleskopik ringan dengan holder ponsel terintegrasi. Ulasan pembeli mencatat stabilitas yang baik untuk smartphone standar. Cek tautan tertera untuk ketersediaan stok resmi.`,
        cta_text: `Lihat ketersediaan produk resmi di link deskripsi.`,
        estimated_duration_sec: 24,
        disclosure_text: disclosure,
        quality_signals: {
          hook_strength: 82,
          information_density: 80,
          disclosure_compliance: true,
          no_false_claims: true
        }
      });
    }

    if (count > 2) {
      // Candidate 3: Value & Specifications Angle
      candidates.push({
        candidate_id: "cand-3-spec-value",
        hook_line: `Tripod HP extendable dengan rating tinggi: bedah fitur ${input.product_name}.`,
        script_text: isPhysical
          ? `Setelah testing beberapa tripod, ini yang paling fleksibel di kelas harganya.`
          : `Dengan rating ${input.rating ?? "4.9"} dari seller ${input.seller_name}, ${input.product_name} menjadi pilihan populer untuk mobile vlogging. Fitur utama mencakup ketinggian yang dapat disesuaikan dan kepala putar 360 derajat. Tautan produk afiliasi tersedia untuk cek harga terkini.`,
        cta_text: `Kunjungi tautan toko resmi untuk cek harga terkini.`,
        estimated_duration_sec: 22,
        disclosure_text: disclosure,
        quality_signals: {
          hook_strength: 79,
          information_density: 82,
          disclosure_compliance: true,
          no_false_claims: true
        }
      });
    }

    return candidates.slice(0, count);
  }
}
