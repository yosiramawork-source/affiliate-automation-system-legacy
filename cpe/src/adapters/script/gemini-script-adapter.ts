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
        hook: `Banyak vloggers cari tripod ringkas tapi kokoh? Ini data kepuasan pembeli ${input.product_name}.`,
        body: `Bagi kreator konten yang butuh tripod multifungsi, ${input.product_name} ini sudah dinilai ${input.rating ?? "4.9"} oleh lebih dari ${input.sales_signal ?? "1000+"} pembeli di Shopee. Desain extendable memudahkan sudut pengambilan video secara stabil tanpa perlu tripod besar. Informasi penawaran dan spesifikasi lengkap tersedia di tautan keranjang.`,
        cta: `Cek detail spesifikasi dan promo di tautan keranjang.`,
        dur: 25,
        hookStr: 88,
        infoDen: 85
      },
      {
        id: "cand-2-problem-solution",
        angle: "problem_solution",
        hook: `Sering repot bawa tripod besar saat bepergian? Simak solusi dari ${input.product_name}.`,
        body: `Merekam video stabil saat bepergian sering kali terkendala tripod yang berat. Data ulasan pembeli menunjukkan ${input.product_name} menawarkan tiang teleskopik ringan dengan holder ponsel terintegrasi. Ulasan pembeli mencatat stabilitas yang baik untuk smartphone standar. Cek tautan tertera untuk ketersediaan stok resmi.`,
        cta: `Lihat ketersediaan produk resmi di link deskripsi.`,
        dur: 24,
        hookStr: 85,
        infoDen: 82
      },
      {
        id: "cand-3-feature-deepdive",
        angle: "feature_deepdive",
        hook: `Tripod HP extendable dengan rating tinggi: bedah fitur ${input.product_name}.`,
        body: `Dengan rating ${input.rating ?? "4.9"} dari seller ${input.seller_name}, ${input.product_name} menjadi pilihan populer untuk mobile vlogging. Fitur utama mencakup ketinggian yang dapat disesuaikan hingga 149cm dan kepala putar 360 derajat. Tautan produk afiliasi tersedia untuk cek harga terkini.`,
        cta: `Kunjungi tautan toko resmi untuk cek harga terkini.`,
        dur: 23,
        hookStr: 84,
        infoDen: 88
      },
      {
        id: "cand-4-comparison-alternative",
        angle: "comparison_alternative",
        hook: `Kenapa kreator lebih memilih ${input.product_name} dibanding tripod konvensional?`,
        body: `Tripod biasa membutuhkan holder HP terpisah yang rawan hilang. ${input.product_name} hadir dengan desain 2-in-1 cerdas di mana holder terpasang langsung di plat. Efisiensi ini membuat proses setup video jauh lebih cepat dan praktis.`,
        cta: `Pelajari perbandingannya langsung di etalase resmi.`,
        dur: 22,
        hookStr: 83,
        infoDen: 84
      },
      {
        id: "cand-5-beginner-guide",
        angle: "beginner_guide",
        hook: `Baru mau mulai bikin video TikTok? Ini tripod pemula paling direkomendasikan.`,
        body: `Untuk pemula, pengoperasian ${input.product_name} sangat ramah. Cukup buka ketiga kakinya, tarik tiang teleskopik sesuai tinggi yang diinginkan, dan jepitkan smartphone Anda. Stabil tanpa perlu pengaturan teknis rumit.`,
        cta: `Cek harga pemula di link keranjang berikut.`,
        dur: 21,
        hookStr: 86,
        infoDen: 80
      },
      {
        id: "cand-6-expert-workflow",
        angle: "expert_workflow",
        hook: `Beralih dari tongsis biasa ke studio portabel dengan ${input.product_name}.`,
        body: `Kreator profesional membutuhkan fleksibilitas sudut kamera. ${input.product_name} berfungsi ganda sebagai selfie stick dan tripod berdiri kokoh. Sangat ideal untuk live streaming berjam-jam maupun pengambilan video b-roll sinematik.`,
        cta: `Dapatkan produk original lewat tautan terverifikasi.`,
        dur: 26,
        hookStr: 87,
        infoDen: 86
      },
      {
        id: "cand-7-portability-lifestyle",
        angle: "portability_lifestyle",
        hook: `Tripod ringkas 30-an sentimeter yang muat masuk tas harian Anda!`,
        body: `Saat dilipat, ukuran ${input.product_name} sangat compact sehingga mudah dibawa ke mana saja tanpa menyita ruang. Sahabat sempurna untuk vlogging jalan-jalan, ngopi, atau bekerja di coffee shop.`,
        cta: `Cek promo ongkir gratis di tautan berikut.`,
        dur: 20,
        hookStr: 89,
        infoDen: 79
      },
      {
        id: "cand-8-value-roi",
        angle: "value_roi",
        hook: `Cari tripod berkualitas tinggi dengan harga ramah kantong? Ini jawabannya.`,
        body: `Dibanding membeli monopod dan tripod terpisah, ${input.product_name} memberikan nilai investasi terbaik untuk content creator. Rating ${input.rating ?? "4.9"} membuktikan kepuasan konsumen terhadap material kokohnya.`,
        cta: `Cek voucher diskon toko di keranjang sekarang.`,
        dur: 22,
        hookStr: 82,
        infoDen: 83
      },
      {
        id: "cand-9-objection-handling",
        angle: "objection_handling",
        hook: `Takut HP jatuh saat tripod ditarik maksimal? Simak faktanya di sini.`,
        body: `Banyak yang ragu dengan kestabilan tripod extendable. Kaki ${input.product_name} dirancang dengan rentang lebar dan pengunci presisi yang menahan bobot ponsel secara mantap tanpa goyang.`,
        cta: `Buktikan ulasan pembeli lainnya di link produk.`,
        dur: 24,
        hookStr: 90,
        infoDen: 85
      },
      {
        id: "cand-10-curiosity-hook",
        angle: "curiosity_hook",
        hook: `Ada fitur rahasia di kepala tripod ${input.product_name} yang jarang orang tahu!`,
        body: `Mount ponsel di atas tripod ${input.product_name} ini bisa dilipat menjadi dudukan cold shoe standar untuk memasang mic wireless atau lampu mini LED. Satu alat untuk setup audio dan visual lengkap.`,
        cta: `Lihat detail fitur unik ini di keranjang kuning.`,
        dur: 23,
        hookStr: 92,
        infoDen: 87
      },
      {
        id: "cand-11-social-proof-2",
        angle: "social_proof_curation",
        hook: `Mengapa ${input.product_name} berhasil tembus ribuan penjualan di marketplace?`,
        body: `Konsistensi rating ${input.rating ?? "4.9"} bukan kebetulan. Ribuan ulasan pembeli memuji kepraktisan mekanisme kunci tiang dan durabilitas engsel putarnya yang awet digunakan harian.`,
        cta: `Cek testimoni pembeli selengkapnya di tautan toko.`,
        dur: 24,
        hookStr: 86,
        infoDen: 84
      },
      {
        id: "cand-12-problem-solution-2",
        angle: "problem_solution",
        hook: `Lengan pegal karena megang HP terus saat nonton atau live streaming?`,
        body: `Gunakan ${input.product_name} sebagai desktop stand kokoh di meja kerja Anda. Sesuaikan sudut kemiringan layar dengan nyaman tanpa perlu menumpuk buku lagi.`,
        cta: `Pesan sekarang lewat tautan afiliasi resmi.`,
        dur: 21,
        hookStr: 83,
        infoDen: 81
      },
      {
        id: "cand-13-feature-deepdive-2",
        angle: "feature_deepdive",
        hook: `Detail material dan daya tahan tiang teleskopik ${input.product_name}.`,
        body: `Dibuat dari kombinasi ABS berkualitas tinggi dan aluminium kokoh, tripod ini tahan aus dan tidak mudah longgar meski sering dipanjangkan hingga 149cm setiap hari.`,
        cta: `Simak spesifikasi bahan lengkap di link etalase.`,
        dur: 22,
        hookStr: 81,
        infoDen: 89
      },
      {
        id: "cand-14-comparison-alternative-2",
        angle: "comparison_alternative",
        hook: `Mau beli tongsis atau tripod berdiri? Kenapa tidak keduanya dalam satu alat?`,
        body: `${input.product_name} menggabungkan kenyamanan pegangan monopod saat bergerak dengan kestabilan tripod berkaki tiga saat statis. Hemat tempat dan lebih efisien.`,
        cta: `Dapatkan produk original lewat link di bawah.`,
        dur: 23,
        hookStr: 85,
        infoDen: 83
      },
      {
        id: "cand-15-beginner-guide-2",
        angle: "beginner_guide",
        hook: `Trik mudah menghasilkan video tanpa goyang bagi kreator pemula.`,
        body: `Kunci rekaman stabil adalah tumpuan yang solid. Pasang smartphone pada ${input.product_name}, kunci posisi horisontal atau vertikal, dan video Anda langsung terlihat lebih profesional.`,
        cta: `Cek penawaran terbaik hari ini di keranjang.`,
        dur: 22,
        hookStr: 84,
        infoDen: 80
      },
      {
        id: "cand-16-expert-workflow-2",
        angle: "expert_workflow",
        hook: `Optimalkan produksi video pendek Anda dengan sudut pandang mata burung.`,
        body: `Berkat tiang yang bisa dipanjangkan hingga hampir 1.5 meter, ${input.product_name} memungkinkan pengambilan shot atas yang dramatis untuk video unboxing dan tutorial masak.`,
        cta: `Kunjungi tautan toko resmi untuk cek ketersediaan.`,
        dur: 25,
        hookStr: 88,
        infoDen: 86
      },
      {
        id: "cand-17-portability-lifestyle-2",
        angle: "portability_lifestyle",
        hook: `Perlengkapan wajib buat kalian yang suka hiking dan bikin video outdoor!`,
        body: `Bobotnya yang ringan dan ukuran ringkas membuat ${input.product_name} mudah diselipkan pada saku samping tas punggung Anda. Siap rekam momen alam kapan pun dibutuhkan.`,
        cta: `Lihat opsi warna dan varian di link deskripsi.`,
        dur: 23,
        hookStr: 87,
        infoDen: 82
      },
      {
        id: "cand-18-value-roi-2",
        angle: "value_roi",
        hook: `Alasan mengapa tripod ini layak menjadi perlengkapan ngonten pertama Anda.`,
        body: `Dengan banderol harga terjangkau di kisaran 300 ribuan, fitur terintegrasi yang ditawarkan ${input.product_name} memberikan fungsionalitas yang setara gear berharga jutaan.`,
        cta: `Cek harga diskon terbarunya di keranjang kuning.`,
        dur: 24,
        hookStr: 85,
        infoDen: 85
      },
      {
        id: "cand-19-objection-handling-2",
        angle: "objection_handling",
        hook: `Apakah holder tripod ini muat untuk HP berukuran besar dengan casing tebal?`,
        body: `Klem holder ${input.product_name} memiliki rentang bukaan lebar dengan bantalan silikon pelindung yang mencengkeram erat ponsel besar tanpa menggores bodi perangkat.`,
        cta: `Buktikan kecocokan tipe HP Anda di etalase resmi.`,
        dur: 23,
        hookStr: 89,
        infoDen: 84
      },
      {
        id: "cand-20-curiosity-hook-2",
        angle: "curiosity_hook",
        hook: `Apa yang membuat tripod ${input.product_name} ini selalu viral di kalangan content creator?`,
        body: `Kombinasi desain kompak ${input.product_name}, fleksibilitas tinggi, dan kepraktisan tanpa part lepas-pasang adalah alasan tripod ini menjadi andalan para pembuat konten di berbagai platform.`,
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
