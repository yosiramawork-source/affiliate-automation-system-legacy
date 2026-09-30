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
    } catch (err) {
      console.warn(
        `[CPE][GeminiScriptAdapter] Strategy JSON parse failed, falling back to offline strategy: ${err instanceof Error ? err.message : String(err)}`
      );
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
    } catch (err) {
      console.warn(
        `[CPE][GeminiScriptAdapter] Candidates JSON parse failed, falling back to offline candidates: ${err instanceof Error ? err.message : String(err)}`
      );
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
        `${input.product_name} desain fungsional dan praktis untuk kebutuhan harian`,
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
    const seller = input.seller_name || "Official Store";
    const ratingStr = input.rating !== null && input.rating !== undefined ? `${input.rating}` : "tinggi";
    const salesStr = input.sales_signal || "banyak";

    const baseList: Array<{
      id: string;
      angle: string;
      hook: string;
      body: string;
      cta: string;
      dur: number;
      hookStr: number;
      infoDen: number;
    }> = [
      {
        id: "cand-1-social-proof",
        angle: "social_proof_curation",
        hook: `Banyak yang cari produk berkualitas untuk kebutuhan harian? Ini data kepuasan pembeli ${input.product_name}.`,
        body: `Bagi yang butuh solusi andal dan praktis, ${input.product_name} ini sudah dinilai ${ratingStr} oleh lebih dari ${salesStr} pembeli di ${seller}. Ulasan pembeli mencatat kepuasan tinggi terhadap fungsi dan kualitasnya. Informasi penawaran dan spesifikasi lengkap tersedia di tautan keranjang.`,
        cta: `Cek detail spesifikasi dan promo di tautan keranjang.`,
        dur: 25,
        hookStr: 88,
        infoDen: 85
      },
      {
        id: "cand-2-problem-solution",
        angle: "problem_solution",
        hook: `Sering kesulitan menemukan produk yang pas untuk rutinitas harian? Simak solusi dari ${input.product_name}.`,
        body: `Menjalankan aktivitas harian sering terkendala peralatan yang kurang optimal. Data ulasan menunjukkan ${input.product_name} menawarkan kepraktisan dan kinerja yang terbukti membantu penggunanya. Cek tautan tertera untuk ketersediaan stok resmi.`,
        cta: `Lihat ketersediaan produk resmi di link deskripsi.`,
        dur: 24,
        hookStr: 85,
        infoDen: 82
      },
      {
        id: "cand-3-feature-deepdive",
        angle: "feature_deepdive",
        hook: `Produk dengan rating tinggi dan ulasan positif: bedah keunggulan ${input.product_name}.`,
        body: `Dengan rating ${ratingStr} dari seller ${seller}, ${input.product_name} menjadi pilihan populer bagi banyak konsumen. Desain fungsional dan material berkualitas menjadikannya andalan. Tautan produk afiliasi tersedia untuk cek harga terkini.`,
        cta: `Kunjungi tautan toko resmi untuk cek harga terkini.`,
        dur: 23,
        hookStr: 84,
        infoDen: 88
      },
      {
        id: "cand-4-comparison-alternative",
        angle: "comparison_alternative",
        hook: `Kenapa pembeli lebih memilih ${input.product_name} dibanding opsi konvensional lainnya?`,
        body: `Banyak produk sejenis kurang memperhatikan kemudahan penggunaan. ${input.product_name} hadir dengan desain cerdas yang efisien dan praktis digunakan setiap saat.`,
        cta: `Pelajari perbandingannya langsung di etalase resmi.`,
        dur: 22,
        hookStr: 83,
        infoDen: 84
      },
      {
        id: "cand-5-beginner-guide",
        angle: "beginner_guide",
        hook: `Baru pertama kali mau mencoba? Ini rekomendasi terbaik untuk memulai dengan ${input.product_name}.`,
        body: `Untuk pemula, pengoperasian ${input.product_name} sangat ramah dan mudah dipahami. Penggunaan langsung tanpa konfigurasi rumit membuat aktivitas harian jadi lebih lancar.`,
        cta: `Cek penawaran pemula di link keranjang berikut.`,
        dur: 21,
        hookStr: 86,
        infoDen: 80
      },
      {
        id: "cand-6-expert-workflow",
        angle: "expert_workflow",
        hook: `Tingkatkan efisiensi aktivitas Anda ke level berikutnya bersama ${input.product_name}.`,
        body: `Pengguna berpengalaman membutuhkan keandalan tinggi. ${input.product_name} mendukung produktivitas secara konsisten dan tangguh digunakan dalam jangka panjang.`,
        cta: `Dapatkan produk original lewat tautan terverifikasi.`,
        dur: 26,
        hookStr: 87,
        infoDen: 86
      },
      {
        id: "cand-7-portability-lifestyle",
        angle: "portability_lifestyle",
        hook: `Desain ringkas dan praktis yang siap menemani gaya hidup aktif Anda!`,
        body: `Ukuran ${input.product_name} dirancang ergonomis sehingga mudah dibawa atau ditempatkan di mana saja tanpa menyita ruang. Sahabat sempurna untuk aktivitas harian dan mobilitas tinggi.`,
        cta: `Cek promo ongkir hemat di tautan berikut.`,
        dur: 20,
        hookStr: 89,
        infoDen: 79
      },
      {
        id: "cand-8-value-roi",
        angle: "value_roi",
        hook: `Cari produk berkualitas dengan nilai investasi terbaik untuk kantong Anda? Ini pilihannya.`,
        body: `Memberikan kualitas maksimal di kelasnya, ${input.product_name} menawarkan rasio harga dan manfaat yang seimbang. Rating ${ratingStr} membuktikan kepuasan nyata para pembeli.`,
        cta: `Cek voucher diskon toko di keranjang sekarang.`,
        dur: 22,
        hookStr: 82,
        infoDen: 83
      },
      {
        id: "cand-9-objection-handling",
        angle: "objection_handling",
        hook: `Ragu apakah produk ini benar-benar sesuai ekspektasi? Simak faktanya di sini.`,
        body: `Banyak yang menanyakan keandalan jangka panjang. Pengujian dan testimoni pembeli membuktikan daya tahan ${input.product_name} yang konsisten untuk pemakaian rutin.`,
        cta: `Buktikan ulasan pembeli lainnya di link produk.`,
        dur: 24,
        hookStr: 90,
        infoDen: 85
      },
      {
        id: "cand-10-curiosity-hook",
        angle: "curiosity_hook",
        hook: `Ada alasan kuat mengapa ${input.product_name} selalu ramai dibicarakan dan dicari pembeli!`,
        body: `Keunggulan detail pada ${input.product_name} ini menjadikannya solusi multifungsi yang jarang ditemukan pada produk sejenis. Satu produk untuk berbagai kemudahan.`,
        cta: `Lihat detail fitur unik ini di keranjang belanja.`,
        dur: 23,
        hookStr: 92,
        infoDen: 87
      },
      {
        id: "cand-11-social-proof-2",
        angle: "social_proof_curation",
        hook: `Mengapa ${input.product_name} berhasil meraih ribuan ulasan positif dari pembeli?`,
        body: `Konsistensi rating ${ratingStr} untuk ${input.product_name} bukan kebetulan. Ribuan ulasan pembeli memuji kepraktisan dan daya tahannya yang awet digunakan harian.`,
        cta: `Cek testimoni pembeli selengkapnya di tautan toko.`,
        dur: 24,
        hookStr: 86,
        infoDen: 84
      },
      {
        id: "cand-12-problem-solution-2",
        angle: "problem_solution",
        hook: `Sering merasa tidak puas dengan pilihan sebelumnya? Coba beralih ke ${input.product_name}.`,
        body: `Gunakan ${input.product_name} untuk mengatasi kendala yang sering Anda temui. Solusi praktis yang langsung terasa manfaatnya sejak hari pertama.`,
        cta: `Pesan sekarang lewat tautan afiliasi resmi.`,
        dur: 21,
        hookStr: 83,
        infoDen: 81
      },
      {
        id: "cand-13-feature-deepdive-2",
        angle: "feature_deepdive",
        hook: `Detail material dan kualitas pembuatan yang ada pada ${input.product_name}.`,
        body: `Dibuat dengan standar bahan teruji dan presisi, ${input.product_name} dirancang tahan aus dan kokoh untuk mendukung kebutuhan harian Anda secara optimal.`,
        cta: `Simak spesifikasi bahan lengkap di link etalase.`,
        dur: 22,
        hookStr: 81,
        infoDen: 89
      },
      {
        id: "cand-14-comparison-alternative-2",
        angle: "comparison_alternative",
        hook: `Bingung memilih produk yang tepat? Ketahui nilai tambah dari ${input.product_name}.`,
        body: `${input.product_name} menggabungkan fungsionalitas esensial dengan kemudahan pemakaian harian. Lebih hemat waktu dan memberikan hasil memuaskan.`,
        cta: `Dapatkan produk original lewat link di bawah.`,
        dur: 23,
        hookStr: 85,
        infoDen: 83
      },
      {
        id: "cand-15-beginner-guide-2",
        angle: "beginner_guide",
        hook: `Langkah simpel untuk mendapatkan hasil terbaik sejak penggunaan pertama.`,
        body: `Kunci kenyamanan adalah desain yang intuitif. Dengan ${input.product_name}, Anda dapat langsung merasakan manfaat optimal tanpa proses belajar yang rumit.`,
        cta: `Cek penawaran terbaik hari ini di keranjang.`,
        dur: 22,
        hookStr: 84,
        infoDen: 80
      },
      {
        id: "cand-16-expert-workflow-2",
        angle: "expert_workflow",
        hook: `Optimalkan hasil kerja Anda dengan perlengkapan yang teruji andal.`,
        body: `Dukungan performa yang stabil membuat ${input.product_name} cocok untuk Anda yang menginginkan standar kualitas tinggi dalam setiap aktivitas.`,
        cta: `Kunjungi tautan toko resmi untuk cek ketersediaan.`,
        dur: 25,
        hookStr: 88,
        infoDen: 86
      },
      {
        id: "cand-17-portability-lifestyle-2",
        angle: "portability_lifestyle",
        hook: `Perlengkapan esensial buat Anda yang aktif dan dinamis setiap hari!`,
        body: `Bobot yang pas dan bentuk yang ringkas membuat ${input.product_name} mudah dibawa bepergian ke mana saja sesuai kebutuhan aktivitas Anda.`,
        cta: `Lihat opsi dan varian di link deskripsi.`,
        dur: 23,
        hookStr: 87,
        infoDen: 82
      },
      {
        id: "cand-18-value-roi-2",
        angle: "value_roi",
        hook: `Alasan mengapa ${input.product_name} ini layak masuk keranjang belanja Anda hari ini.`,
        body: `Dengan penawaran harga yang sebanding dengan manfaatnya, fungsionalitas yang ditawarkan ${input.product_name} memberikan kepuasan investasi yang nyata.`,
        cta: `Cek harga diskon terbarunya di tautan keranjang.`,
        dur: 24,
        hookStr: 85,
        infoDen: 85
      },
      {
        id: "cand-19-objection-handling-2",
        angle: "objection_handling",
        hook: `Apakah ${input.product_name} benar-benar awet dan cocok untuk pemakaian jangka panjang?`,
        body: `Material berkualitas dan finishing rapi pada ${input.product_name} memberikan perlindungan dan ketahanan optimal dalam berbagai kondisi pemakaian.`,
        cta: `Buktikan kecocokan produk ini di etalase resmi.`,
        dur: 23,
        hookStr: 89,
        infoDen: 84
      },
      {
        id: "cand-20-curiosity-hook-2",
        angle: "curiosity_hook",
        hook: `Apa rahasia di balik popularitas ${input.product_name} di kalangan pengguna?`,
        body: `Kombinasi desain elegan ${input.product_name}, efisiensi tinggi, dan kepraktisan penggunaan adalah alasan produk ini terus menjadi pilihan utama.`,
        cta: `Cek ulasan lengkap dan order di tautan resmi.`,
        dur: 24,
        hookStr: 91,
        infoDen: 86
      }
    ];

    const candidates: ScriptCandidate[] = baseList.slice(0, count).map((item) => ({
      candidate_id: item.id,
      hook_line: item.hook,
      script_text: item.body,
      cta_text: item.cta,
      estimated_duration_sec: item.dur,
      disclosure_text: disclosure,
      quality_signals: {
        hook_strength: item.hookStr,
        information_density: item.infoDen,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: item.angle
      }
    }));

    return candidates;
  }
}
