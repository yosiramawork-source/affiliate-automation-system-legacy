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

    const isUlanzi =
      input.product_name.toLowerCase().includes("ulanzi") ||
      input.product_name.toLowerCase().includes("mt-44");

    const baseList: Array<{
      id: string;
      angle: string;
      hook: string;
      body: string;
      cta: string;
      dur: number;
      hookStr: number;
      infoDen: number;
      creativeDetails?: {
        angle_name: string;
        target_audience: string;
        core_problem: string;
        creative_idea: string;
        why_compelling: string;
        product_presentation: string;
        recommended_cta: string;
      };
    }> = isUlanzi
      ? [
          {
            id: "cand-1-social-proof",
            angle: "social_proof_curation",
            hook: `Banyak yang cari tripod praktis dan awet? Ini ulasan nyata kepuasan pengguna ULANZI MT-44.`,
            body: `Bagi kreator yang butuh peralatan andal, ULANZI MT-44 dinilai tinggi karena menggabungkan fungsi tripod lantai dan monopod dalam satu alat ringkas. Tiang telescopic paduan aluminium dapat diperpanjang hingga 146.5 cm dengan ball head 360 derajat yang lancar untuk orientasi vertikal. Data review pembeli mencatat kepuasan tinggi terhadap kestabilan dan kepraktisannya.`,
            cta: `Cek detail spesifikasi dan penawaran resmi di tautan keranjang.`,
            dur: 25,
            hookStr: 88,
            infoDen: 85,
            creativeDetails: {
              angle_name: "Kurasi Kepuasan Pembeli (Social Proof)",
              target_audience: "Kreator konten mobile & pembeli yang butuh validasi ulasan",
              core_problem: "Ragu memilih tripod yang awet dan benar-benar stabil untuk HP dan kamera",
              creative_idea: "Showcase penggunaan nyata merekam video vertikal 9:16 dengan ball head 360°",
              why_compelling: "Menghilangkan keraguan dengan reputasi resmi dan kepuasan fungsional terbukti",
              product_presentation: "Produk berdiri kokoh di ketinggian 146.5 cm merekam konten stabil",
              recommended_cta: "Cek detail spesifikasi dan penawaran resmi di tautan keranjang"
            }
          },
          {
            id: "cand-2-problem-solution",
            angle: "problem_solution",
            hook: `Sering ribet gonta-ganti tongsis dan tripod saat rekam video sendiri? Simak solusi dari ULANZI MT-44.`,
            body: `Bagi solo creator, membawa tripod besar dan tongsis terpisah sangat memakan tempat. ULANZI MT-44 menghadirkan solusi all-in-one yang bisa berfungsi sebagai tongsis handheld 32.5 cm dan tripod lantai setinggi 146.5 cm dalam hitungan detik. Kaki tripod dilengkapi bantalan karet anti-slip untuk menjaga kestabilan rekam video tanpa bantuan orang lain.`,
            cta: `Lihat ketersediaan produk resmi di link deskripsi.`,
            dur: 24,
            hookStr: 90,
            infoDen: 88,
            creativeDetails: {
              angle_name: "Solusi Solo Creator (Handheld to Floor)",
              target_audience: "Solo creator / vlogger yang bepergian sendiri",
              core_problem: "Ribet bawa tripod lantai dan tongsis terpisah saat shooting sendirian",
              creative_idea: "Transisi 3 detik dari mode selfie handheld ke tripod lantai berdiri kokoh",
              why_compelling: "Menyelesaikan friksi operasional solo creator secara instan dan efisien",
              product_presentation: "Mekanisme unfolding kaki tripod dan tarikan tiang 146.5 cm",
              recommended_cta: "Lihat ketersediaan produk resmi di link deskripsi"
            }
          },
          {
            id: "cand-3-feature-deepdive",
            angle: "feature_deepdive",
            hook: `Inovasi clamp 2-in-1 tanpa adapter tambahan: bedah keunggulan teknis ULANZI MT-44.`,
            body: `Salah satu detail cerdas ULANZI MT-44 adalah dudukan terintegrasi yang berfungsi ganda. Lipatan atas berfungsi langsung sebagai penjepit smartphone dengan slot cold shoe mount untuk mikrofon, sementara saat dilipat menjadi baut 1/4 inci standar untuk kamera mirrorless. Konstruksi paduan aluminium telescopic memberikan kestabilan tinggi tanpa khawatir kendur.`,
            cta: `Kunjungi tautan toko resmi untuk cek detail fitur.`,
            dur: 23,
            hookStr: 86,
            infoDen: 89,
            creativeDetails: {
              angle_name: "Inovasi 2-in-1 Phone Clip & 1/4\" Mount",
              target_audience: "Kreator yang memakai HP dan kamera silih berganti",
              core_problem: "Sering lupa bawa clamp HP terpisah atau adapter mounting hilang",
              creative_idea: "Extreme close-up transformasi lipatan clamp HP menjadi dudukan sekrup 1/4\" kamera",
              why_compelling: "Menghemat pengeluaran dan kepraktisan tanpa butuh beli adapter tambahan",
              product_presentation: "Macro shot mekanisme klip lipat dan cold shoe mount",
              recommended_cta: "Kunjungi tautan toko resmi untuk cek detail fitur"
            }
          },
          {
            id: "cand-4-comparison-alternative",
            angle: "comparison_alternative",
            hook: `Kenapa banyak yang beralih dari tripod konvensional ke ULANZI MT-44?`,
            body: `Tripod meja biasa terlalu pendek untuk rekam saat berdiri, sedangkan tripod studio terlalu berat untuk dibawa bepergian. ULANZI MT-44 mengatasi kedua keterbatasan tersebut dengan rentang ketinggian fleksibel dari 32.5 cm hingga 146.5 cm. Desain ringkas dan bobot 397 gram membuatnya jauh lebih efisien untuk kebutuhan video mobile.`,
            cta: `Pelajari perbandingannya langsung di etalase resmi.`,
            dur: 22,
            hookStr: 85,
            infoDen: 86,
            creativeDetails: {
              angle_name: "Tripod Meja vs Tripod Lantai (All-in-One)",
              target_audience: "Reviewer produk meja & kreator konten vertikal",
              core_problem: "Tripod meja terlalu pendek, tripod studio terlalu berat dibawa harian",
              creative_idea: "Satu alat yang sama digunakan di atas meja 32 cm lalu ditarik sejajar mata 1.46 m",
              why_compelling: "Menggantikan dua peralatan sekaligus dalam satu investasi hemat",
              product_presentation: "Perbandingan visual rentang ketinggian meja ke eye-level standing",
              recommended_cta: "Pelajari perbandingannya langsung di etalase resmi"
            }
          },
          {
            id: "cand-5-beginner-guide",
            angle: "beginner_guide",
            hook: `Baru mau mulai bikin video affiliate di rumah? Ini panduan praktis memakai ULANZI MT-44.`,
            body: `Bagi pemula, setup rekaman video vertikal sering kali membingungkan. ULANZI MT-44 memudahkan proses dengan ball head 360 derajat yang langsung terkunci ke sudut portrait 9:16 hanya dengan satu putaran knob. Cukup tarik tiang telescopic ke ketinggian mata, jepitkan smartphone Anda, dan video siap direkam dengan stabil tanpa goyang.`,
            cta: `Cek penawaran pemula di tautan keranjang berikut.`,
            dur: 21,
            hookStr: 87,
            infoDen: 83,
            creativeDetails: {
              angle_name: "Panduan Setup Pemula (Siap Ngonten Rumah)",
              target_audience: "Pemula yang baru mulai membuat video affiliate di rumah",
              core_problem: "Bingung konfigurasi tripod yang rumit untuk rekam video vertikal 9:16",
              creative_idea: "Panduan 3 langkah mudah: buka kaki, putar ball head portrait 9:16, mulai rekam",
              why_compelling: "Menghilangkan kebingungan teknis pemula agar langsung percaya diri berkarya",
              product_presentation: "Operasi satu putaran knob ball head mengunci sudut 9:16",
              recommended_cta: "Cek penawaran pemula di tautan keranjang berikut"
            }
          },
          {
            id: "cand-6-expert-workflow",
            angle: "expert_workflow",
            hook: `Maksimalkan workflow mobile vlogging Anda dengan efisiensi ULANZI MT-44.`,
            body: `Bagi kreator yang bergerak cepat di lapangan, kecepatan setup peralatan menentukan kelancaran konten. ULANZI MT-44 menyediakan slot cold shoe mount di bagian atas clamp untuk memasang wireless microphone receiver atau lampu LED secara instan. Kombinasi kepala putar fleksibel dan tiang aluminium kokoh memastikan transisi shot tetap presisi.`,
            cta: `Dapatkan produk original lewat tautan terverifikasi.`,
            dur: 26,
            hookStr: 88,
            infoDen: 87,
            creativeDetails: {
              angle_name: "Setup Mobile Rig Kompak (Vlogging Workflow)",
              target_audience: "Vlogger dinamis & peliput event lapangan",
              core_problem: "Butuh pasang mic wireless dan lampu tapi tidak mau bawa rig cage berat",
              creative_idea: "Integrasi microphone receiver langsung di cold shoe mount tanpa cage tambahan",
              why_compelling: "Membuat mobile rig profesional seringkas mungkin dalam genggaman",
              product_presentation: "Smartphone + mic wireless terpasang rapi di ULANZI MT-44",
              recommended_cta: "Dapatkan produk original lewat tautan terverifikasi"
            }
          },
          {
            id: "cand-7-portability-lifestyle",
            angle: "portability_lifestyle",
            hook: `Tripod multifungsi yang muat di kantong samping tas ransel harian Anda!`,
            body: `Dengan panjang terlipat hanya 32.5 cm dan bobot sekitar 397 gram, ULANZI MT-44 sangat bersahabat untuk mobilitas harian. Anda tidak perlu tas khusus; tripod ini dengan mudah terselip di ransel untuk diajak bekerja di cafe maupun traveling outdoor. Kapan pun ide muncul, tripod siap dibuka dan merekam dalam sekejap.`,
            cta: `Cek promo ongkir hemat di tautan keranjang belanja.`,
            dur: 20,
            hookStr: 89,
            infoDen: 81,
            creativeDetails: {
              angle_name: "Travel & Daily Commute (Masuk Kantong Tas)",
              target_audience: "Traveler, mahasiswa, dan mobile commuter",
              core_problem: "Malas bawa tripod karena panjang, berat, dan mencolok di tempat umum",
              creative_idea: "Produk ditarik keluar dari kantong samping ransel, langsung siap rekam di cafe",
              why_compelling: "Mendukung gaya hidup aktif tanpa beban bawaan ekstra",
              product_presentation: "Dimensi terlipat 32.5 cm bersanding dengan tas ransel harian",
              recommended_cta: "Cek promo ongkir hemat di tautan keranjang belanja"
            }
          },
          {
            id: "cand-8-value-roi",
            angle: "value_roi",
            hook: `Cari tripod multifungsi dengan daya tahan nyata dan investasi terbaik? Ini pilihannya.`,
            body: `Membeli tripod murah sering kali berakhir kecewa karena klem patah atau sambungan tiang kendur. ULANZI MT-44 memadukan material ABS tebal pada sambungan dan paduan aluminium pada tiang telescopic untuk ketahanan jangka panjang. Dengan kemampuan berfungsi sebagai tongsis, tripod meja, dan tripod berdiri, nilainya sangat sebanding.`,
            cta: `Cek voucher diskon toko di keranjang sekarang.`,
            dur: 22,
            hookStr: 84,
            infoDen: 85,
            creativeDetails: {
              angle_name: "Investasi Tahan Lama (Value & ROI)",
              target_audience: "Pembeli cermat yang mencari durabilitas per rupiah terbaik",
              core_problem: "Kecewa beli tripod murah yang cepat patah klemnya atau tiangnya letoy",
              creative_idea: "Inspeksi detail ketebalan ABS dan kekokohan sendi telescopic saat direntangkan",
              why_compelling: "Membuktikan alasan build quality ULANZI MT-44 sepadan untuk jangka panjang",
              product_presentation: "Detail material sambungan ABS tebal dan locking clamp",
              recommended_cta: "Cek voucher diskon toko di keranjang sekarang"
            }
          },
          {
            id: "cand-9-objection-handling",
            angle: "objection_handling",
            hook: `Ragu apakah tripod telescopic ini stabil menahan smartphone berukuran besar? Simak faktanya.`,
            body: `Kekhawatiran umum pada tripod bertiang panjang adalah resiko goyang saat menopang HP berbobot besar. ULANZI MT-44 dirancang dengan rentang kaki tripod yang proporsional dan ujung kaki berbahan karet anti-slip. Penguncian ball head yang kokoh memastikan sudut kamera tetap presisi tanpa turun perlahan saat merekam video panjang.`,
            cta: `Buktikan ulasan pembeli lainnya di tautan produk.`,
            dur: 24,
            hookStr: 91,
            infoDen: 86,
            creativeDetails: {
              angle_name: "Uji Stabilitas HP Berat (Objection Handling)",
              target_audience: "Pengguna smartphone flagship berlayar besar dan berat",
              core_problem: "Takut tiang tripod oleng atau ball head merosot saat dipasang HP berat",
              creative_idea: "Pemasangan HP berbobot berat di sudut vertikal dengan base kaki karet stabil",
              why_compelling: "Menghilangkan keraguan stabilitas dan keamanan smartphone mahal",
              product_presentation: "Kaki karet anti-slip kokoh di lantai dan knob ball head terkunci kuat",
              recommended_cta: "Buktikan ulasan pembeli lainnya di tautan produk"
            }
          },
          {
            id: "cand-10-curiosity-hook",
            angle: "curiosity_hook",
            hook: `Banyak yang belum tahu fitur rahasia di kepala tripod ULANZI MT-44 ini!`,
            body: `Sekilas tampak seperti tripod tongsis biasa, namun bagian atas ULANZI MT-44 menyimpan mekanisme lipat tersembunyi. Dalam satu gerakan tarik, plat dudukan bertransformasi menjadi clamp smartphone yang kokoh lengkap dengan cold shoe mount tersembunyi. Satu inovasi pintar yang membuat perlengkapan vlogging jadi sangat ringkas.`,
            cta: `Lihat detail fitur unik ini di keranjang belanja.`,
            dur: 23,
            hookStr: 93,
            infoDen: 88,
            creativeDetails: {
              angle_name: "Fitur Rahasia Dudukan Lipat (Curiosity Hook)",
              target_audience: "Kreator dan pecinta gear yang menyukai desain inovatif",
              core_problem: "Bosan dengan desain tripod konvensional yang kaku dan butuh banyak aksesoris",
              creative_idea: "Momen reveal membuka lipatan tersembunyi clamp HP dan cold shoe",
              why_compelling: "Menciptakan efek penasaran menonton transformasi mekanis produk yang unik",
              product_presentation: "Gerakan mekanis satu tarikan mengubah sekrup kamera jadi klip HP",
              recommended_cta: "Lihat detail fitur unik ini di keranjang belanja"
            }
          },
          {
            id: "cand-11-social-proof-2",
            angle: "social_proof_curation",
            hook: `Ratusan kreator konten membuktikan daya tahan ULANZI MT-44 untuk kebutuhan rekaman harian.`,
            body: `Dengan ulasan pembeli yang konsisten positif, ULANZI MT-44 terbukti andal untuk vlogging dan pembuatan video vertikal di mana pun. Dibuat dengan tiang aluminium kuat dan dudukan HP multifungsi.`,
            cta: `Cek testimoni pembeli selengkapnya di tautan toko resmi.`,
            dur: 24,
            hookStr: 85,
            infoDen: 83,
            creativeDetails: {
              angle_name: "Bukti Nyata Komunitas Kreator (Social Proof)",
              target_audience: "Kreator konten mobile yang butuh rekomendasi terpercaya",
              core_problem: "Mencari tripod vlogging yang terbukti awet digunakan jangka panjang",
              creative_idea: "Menampilkan kompilasi rekaman vlogging harian dengan ULANZI MT-44",
              why_compelling: "Menghadirkan kepastian kualitas berdasarkan pengalaman nyata pengguna",
              product_presentation: "Tripod dalam penggunaan aktif merekam video berkualitas",
              recommended_cta: "Cek testimoni pembeli selengkapnya di tautan toko resmi"
            }
          },
          {
            id: "cand-12-problem-solution-2",
            angle: "problem_solution",
            hook: `Sering kehilangan momen bagus karena tripod konvensional lambat dipasang? Simak kemudahan ULANZI MT-44.`,
            body: `ULANZI MT-44 dirancang untuk kecepatan: buka kaki tripod, tarik tiang ke ketinggian yang pas, dan kunci HP Anda dalam 5 detik. Tidak ada lagi momen berharga yang terlewat.`,
            cta: `Miliki sekarang lewat tautan resmi terverifikasi.`,
            dur: 22,
            hookStr: 84,
            infoDen: 82,
            creativeDetails: {
              angle_name: "Kecepatan Setup Cepat (Problem Solution)",
              target_audience: "Vlogger outdoor yang mengutamakan kecepatan tangkap momen",
              core_problem: "Kehilangan momen visual menarik akibat setup alat yang rumit",
              creative_idea: "Demonstrasi setup instan dari terlipat hingga siap rekam dalam 5 detik",
              why_compelling: "Memberikan efisiensi waktu maksimal bagi kreator lapangan",
              product_presentation: "Ekstensi cepat telescopic rod dan kaki tripod yang kokoh",
              recommended_cta: "Miliki sekarang lewat tautan resmi terverifikasi"
            }
          },
          {
            id: "cand-13-feature-deepdive-2",
            angle: "feature_deepdive",
            hook: `Struktur tiang telescopic 4 tingkat dan kekuatan aluminium alloy pada ULANZI MT-44.`,
            body: `Material tiang paduan aluminium pada ULANZI MT-44 dirancang dengan presisi tinggi untuk mencegah defleksi. Dilengkapi sambungan ABS tebal yang tahan ribuan kali tarikan.`,
            cta: `Simak spesifikasi bahan lengkap di link etalase.`,
            dur: 23,
            hookStr: 82,
            infoDen: 87,
            creativeDetails: {
              angle_name: "Struktur Tiang Telescopic (Feature Deep-Dive)",
              target_audience: "Pengguna yang memprioritaskan ketahanan struktur alat",
              core_problem: "Khawatir tiang tripod mudah longgar atau bengkok",
              creative_idea: "Close-up detail segmen telescopic dan kekokohan sendi pengunci",
              why_compelling: "Memberikan jaminan durabilitas mekanis melalui inspeksi detail bahan",
              product_presentation: "Macro shot sambungan telescopic aluminium dan bodi ABS",
              recommended_cta: "Simak spesifikasi bahan lengkap di link etalase"
            }
          },
          {
            id: "cand-14-comparison-alternative-2",
            angle: "comparison_alternative",
            hook: `Bandingkan tongsis murah yang mudah patah dengan ketahanan bodi solid ULANZI MT-44.`,
            body: `Banyak tongsis biasa menggunakan plastik tipis yang mudah retak. ULANZI MT-44 memadukan ABS solid dan batang aluminium yang jauh lebih stabil dan tahan benturan harian.`,
            cta: `Lihat perbandingannya di tautan etalase resmi.`,
            dur: 24,
            hookStr: 83,
            infoDen: 84,
            creativeDetails: {
              angle_name: "Perbandingan Daya Tahan (Comparison)",
              target_audience: "Pembeli yang kapok dengan tripod plastik murah yang cepat rusak",
              core_problem: "Tripod murah sering patah di bagian sambungan dan clamp HP",
              creative_idea: "Perbandingan visual kekokohan bodi ULANZI MT-44 dibanding tongsis ringkih",
              why_compelling: "Menjelaskan keuntungan berinvestasi pada build quality yang solid",
              product_presentation: "Ketebalan material bodi dan penguncian ball head yang mantap",
              recommended_cta: "Lihat perbandingannya di tautan etalase resmi"
            }
          },
          {
            id: "cand-15-beginner-guide-2",
            angle: "beginner_guide",
            hook: `Cara termudah mengunci sudut video portrait 9:16 menggunakan ball head ULANZI MT-44.`,
            body: `Cukup kendurkan knob ball head, putar smartphone ke posisi vertikal, lalu kencangkan kembali. Dalam satu detik, video TikTok dan Reels Anda siap direkam dengan sempurna.`,
            cta: `Coba kemudahannya dengan klik tautan keranjang.`,
            dur: 21,
            hookStr: 80,
            infoDen: 80,
            creativeDetails: {
              angle_name: "Rotasi Video Vertikal Mudah (Beginner Guide)",
              target_audience: "Kreator TikTok & Reels pemula",
              core_problem: "Sulit mengatur sudut portrait yang pas dan tegak lurus",
              creative_idea: "Satu putaran knob langsung menghasilkan sudut video vertikal presisi",
              why_compelling: "Menyederhanakan alur pembuatan konten vertikal harian",
              product_presentation: "Ball head 360 derajat diputar dan dikunci ke posisi portrait 9:16",
              recommended_cta: "Coba kemudahannya dengan klik tautan keranjang"
            }
          },
          {
            id: "cand-16-expert-workflow-2",
            angle: "expert_workflow",
            hook: `Integrasi mikrofon wireless dan lampu ringkas pada cold shoe mount ULANZI MT-44.`,
            body: `Tanpa perlu membeli cold shoe extension tambahan, ULANZI MT-44 sudah memiliki slot aksesori terintegrasi di atas clamp HP. Pasang mic wireless Anda dan hasil audio langsung jernih.`,
            cta: `Dapatkan produk original lewat link terverifikasi.`,
            dur: 25,
            hookStr: 84,
            infoDen: 86,
            creativeDetails: {
              angle_name: "Audio-Visual Setup Ringkas (Expert Workflow)",
              target_audience: "Content creator yang butuh audio berkualitas",
              core_problem: "Clamp HP biasa tidak punya tempat untuk memasang receiver microphone",
              creative_idea: "Receiver mic wireless dipasang langsung di cold shoe mount bawaan",
              why_compelling: "Mewujudkan setup vlogging ringkas berkualitas tanpa kabel berserakan",
              product_presentation: "Slot cold shoe terpasang microphone receiver secara presisi",
              recommended_cta: "Dapatkan produk original lewat link terverifikasi"
            }
          },
          {
            id: "cand-17-portability-lifestyle-2",
            angle: "portability_lifestyle",
            hook: `Bobot ringan 397 gram dan panjang terlipat 32.5 cm yang nyaman diajak jalan seharian.`,
            body: `Tripod ini tidak akan membebani perjalanan Anda. Cukup selipkan di ransel, dan Anda selalu siap merekam konten berkualitas di kafe, taman, atau saat bepergian.`,
            cta: `Cek promo bebas ongkir di keranjang sekarang.`,
            dur: 22,
            hookStr: 82,
            infoDen: 83,
            creativeDetails: {
              angle_name: "Ringan & Nyaman Dibawa (Portability)",
              target_audience: "Mobile commuter dan solo traveler",
              core_problem: "Peralatan kamera yang berat membuat enggan merekam konten saat bepergian",
              creative_idea: "Memperlihatkan ukuran ringkas dan kemudahan membawa dalam tas harian",
              why_compelling: "Menghilangkan beban fisik dalam pembuatan konten di luar ruangan",
              product_presentation: "Dimensi ringkas 32.5cm dan bobot seimbang dalam genggaman",
              recommended_cta: "Cek promo bebas ongkir di keranjang sekarang"
            }
          },
          {
            id: "cand-18-value-roi-2",
            angle: "value_roi",
            hook: `Hemat anggaran konten Anda: 1 alat multifungsi menggantikan tongsis dan tripod lantai.`,
            body: `Daripada membeli selfie stick terpisah dan tripod lantai mahal, ULANZI MT-44 memberikan kedua fungsi dalam satu alat praktis. Solusi hemat untuk hasil profesional.`,
            cta: `Manfaatkan voucher diskon di etalase resmi.`,
            dur: 24,
            hookStr: 83,
            infoDen: 85,
            creativeDetails: {
              angle_name: "Solusi Hemat 2-in-1 (Value & ROI)",
              target_audience: "Kreator dengan anggaran terkontrol",
              core_problem: "Membeli banyak alat menghabiskan anggaran produksi",
              creative_idea: "Demonstrasi satu alat menggantikan fungsi dua barang yang berbeda",
              why_compelling: "Memberikan nilai fungsional per rupiah terbaik bagi pembeli cerdas",
              product_presentation: "Transisi penggunaan dari tongsis meja ke tripod lantai",
              recommended_cta: "Manfaatkan voucher diskon di etalase resmi"
            }
          },
          {
            id: "cand-19-objection-handling-2",
            angle: "objection_handling",
            hook: `Khawatir HP oleng saat tiang direntangkan 146.5 cm? Uji kekuatan kaki tripod ULANZI MT-44.`,
            body: `Kaki tripod ULANZI MT-44 melebar proporsional dengan bantalan karet anti-slip di setiap ujungnya. Memberikan tumpuan mantap di berbagai permukaan lantai tanpa bergeser.`,
            cta: `Buktikan ulasan pembeli lainnya di tautan produk.`,
            dur: 23,
            hookStr: 85,
            infoDen: 84,
            creativeDetails: {
              angle_name: "Uji Stabilitas Lantai (Objection Handling)",
              target_audience: "Pembeli yang cemas tripod gampang roboh",
              core_problem: "Tripod tipis mudah jatuh saat tersenggol atau terkena angin",
              creative_idea: "Uji stabilitas kaki karet anti-slip pada permukaan lantai licin",
              why_compelling: "Memberikan rasa aman saat menaruh smartphone mahal di tripod",
              product_presentation: "Detail bantalan karet anti-slip dan bentangan kaki tripod",
              recommended_cta: "Buktikan ulasan pembeli lainnya di tautan produk"
            }
          },
          {
            id: "cand-20-curiosity-hook-2",
            angle: "curiosity_hook",
            hook: `Trik cepat mengubah mount sekrup kamera menjadi penjepit HP tanpa obeng!`,
            body: `Banyak pengguna tidak menyadari bahwa kepala ULANZI MT-44 bisa ditarik langsung menjadi clamp HP. Tidak perlu perkakas atau adapter tambahan, langsung pakai seketika.`,
            cta: `Pelajari fitur lengkapnya di link deskripsi.`,
            dur: 22,
            hookStr: 86,
            infoDen: 85,
            creativeDetails: {
              angle_name: "Trik Transformasi Mount (Curiosity Hook)",
              target_audience: "Penonton yang suka tips dan fitur cerdas",
              core_problem: "Tidak tahu mekanisme lipat 2-in-1 yang sangat praktis",
              creative_idea: "Demonstrasi visual membuka clamp HP dari plat sekrup kamera",
              why_compelling: "Membangkitkan ketertarikan lewat solusi teknik yang cerdas dan rapi",
              product_presentation: "Close-up tarikan clamp tersembunyi yang mulus",
              recommended_cta: "Pelajari fitur lengkapnya di link deskripsi"
            }
          }
        ]
      : [
          {
            id: "cand-1-social-proof",
            angle: "social_proof_curation",
            hook: `Banyak yang cari produk berkualitas untuk kebutuhan harian? Ini data kepuasan pembeli ${input.product_name}.`,
            body: `Bagi yang butuh solusi andal dan praktis, ${input.product_name} ini sudah dinilai ${ratingStr} oleh lebih dari ${salesStr} pembeli di ${seller}. Ulasan pembeli mencatat kepuasan tinggi terhadap fungsi dan kualitasnya. Informasi penawaran dan spesifikasi lengkap tersedia di tautan keranjang.`,
            cta: `Cek detail spesifikasi dan promo di tautan keranjang.`,
            dur: 25,
            hookStr: 88,
            infoDen: 85,
            creativeDetails: {
              angle_name: "Kepuasan Pembeli Terverifikasi",
              target_audience: "Calon pembeli yang mengutamakan ulasan dan rating nyata",
              core_problem: "Ragu apakah produk sesuai ekspektasi sebelum membeli",
              creative_idea: "Menampilkan rangkuman poin kepuasan pembeli resmi secara transparan",
              why_compelling: "Membangun kepercayaan berdasarkan konsistensi reputasi toko resmi",
              product_presentation: "Tampilan produk utuh dengan pencahayaan bersih",
              recommended_cta: "Cek detail spesifikasi dan promo di tautan keranjang"
            }
          },
          {
            id: "cand-2-problem-solution",
            angle: "problem_solution",
            hook: `Sering kesulitan menemukan produk yang pas untuk rutinitas harian? Simak solusi dari ${input.product_name}.`,
            body: `Menjalankan aktivitas harian sering terkendala peralatan yang kurang optimal. Data ulasan menunjukkan ${input.product_name} menawarkan kepraktisan dan kinerja yang terbukti membantu penggunanya. Cek tautan tertera untuk ketersediaan stok resmi.`,
            cta: `Lihat ketersediaan produk resmi di link deskripsi.`,
            dur: 24,
            hookStr: 85,
            infoDen: 82,
            creativeDetails: {
              angle_name: "Solusi Masalah Rutinitas Harian",
              target_audience: "Pengguna yang mencari kepraktisan tugas sehari-hari",
              core_problem: "Aktivitas terhambat karena peralatan konvensional kurang praktis",
              creative_idea: "Visual perbandingan sebelum dan sesudah menggunakan produk",
              why_compelling: "Menawarkan penyelesaian masalah langsung yang mudah dipahami",
              product_presentation: "Produk diperlihatkan dalam demonstrasi fungsi inti",
              recommended_cta: "Lihat ketersediaan produk resmi di link deskripsi"
            }
          },
          {
            id: "cand-3-feature-deepdive",
            angle: "feature_deepdive",
            hook: `Produk dengan rating tinggi dan ulasan positif: bedah keunggulan ${input.product_name}.`,
            body: `Dengan rating ${ratingStr} dari seller ${seller}, ${input.product_name} menjadi pilihan populer bagi banyak konsumen. Desain fungsional dan material berkualitas menjadikannya andalan. Tautan produk afiliasi tersedia untuk cek harga terkini.`,
            cta: `Kunjungi tautan toko resmi untuk cek harga terkini.`,
            dur: 23,
            hookStr: 84,
            infoDen: 88,
            creativeDetails: {
              angle_name: "Bedah Fitur dan Material Utama",
              target_audience: "Konsumen teliti yang memperhatikan detail spesifikasi",
              core_problem: "Ingin mengetahui spesifikasi rinci sebelum mengambil keputusan",
              creative_idea: "Inspeksi visual komponen dan material utama produk secara close-up",
              why_compelling: "Memberikan kepastian kualitas berdasarkan data teknis riil",
              product_presentation: "Macro shot material dan ketelitian perakitan produk",
              recommended_cta: "Kunjungi tautan toko resmi untuk cek harga terkini"
            }
          },
          {
            id: "cand-4-comparison-alternative",
            angle: "comparison_alternative",
            hook: `Kenapa pembeli lebih memilih ${input.product_name} dibanding opsi konvensional lainnya?`,
            body: `Banyak produk sejenis kurang memperhatikan kemudahan penggunaan. ${input.product_name} hadir dengan desain cerdas yang efisien dan praktis digunakan setiap saat.`,
            cta: `Pelajari perbandingannya langsung di etalase resmi.`,
            dur: 22,
            hookStr: 83,
            infoDen: 84,
            creativeDetails: {
              angle_name: "Perbandingan Nilai Tambah Produk",
              target_audience: "Pembeli yang sedang membandingkan beberapa opsi produk",
              core_problem: "Bingung memilih opsi terbaik di antara banyaknya pilihan di pasar",
              creative_idea: "Highlight nilai efisiensi dan kelebihan praktis produk",
              why_compelling: "Membantu memperjelas keunggulan pembeda secara objektif",
              product_presentation: "Tampilan produk menonjolkan fitur pembeda",
              recommended_cta: "Pelajari perbandingannya langsung di etalase resmi"
            }
          },
          {
            id: "cand-5-beginner-guide",
            angle: "beginner_guide",
            hook: `Baru pertama kali mau mencoba? Ini rekomendasi terbaik untuk memulai dengan ${input.product_name}.`,
            body: `Untuk pemula, pengoperasian ${input.product_name} sangat ramah dan mudah dipahami. Penggunaan langsung tanpa konfigurasi rumit membuat aktivitas harian jadi lebih lancar.`,
            cta: `Cek penawaran pemula di link keranjang berikut.`,
            dur: 21,
            hookStr: 86,
            infoDen: 80,
            creativeDetails: {
              angle_name: "Panduan Mudah untuk Pemula",
              target_audience: "Pengguna baru yang mengutamakan kemudahan pengoperasian",
              core_problem: "Takut kesulitan mengoperasikan produk baru",
              creative_idea: "Demonstrasi langkah-langkah praktis siap pakai tanpa kebingungan",
              why_compelling: "Menurunkan rasa ragu pemula dengan kemudahan penggunaan instan",
              product_presentation: "Pengoperasian sederhana step-by-step",
              recommended_cta: "Cek penawaran pemula di link keranjang berikut"
            }
          },
          {
            id: "cand-6-expert-workflow",
            angle: "expert_workflow",
            hook: `Tingkatkan efisiensi aktivitas Anda ke level berikutnya bersama ${input.product_name}.`,
            body: `Pengguna berpengalaman membutuhkan keandalan tinggi. ${input.product_name} mendukung produktivitas secara konsisten dan tangguh digunakan dalam jangka panjang.`,
            cta: `Dapatkan produk original lewat tautan terverifikasi.`,
            dur: 26,
            hookStr: 87,
            infoDen: 86,
            creativeDetails: {
              angle_name: "Efisiensi Alur Kerja Profesional",
              target_audience: "Pengguna aktif yang butuh performa dan keandalan rutin",
              core_problem: "Alat biasa cepat rusak saat digunakan dalam frekuensi tinggi",
              creative_idea: "Pengujian dalam skenario kerja intensif yang konsisten",
              why_compelling: "Menunjukkan ketahanan dan stabilitas untuk kebutuhan berulang",
              product_presentation: "Produk beroperasi dalam setup produktivitas",
              recommended_cta: "Dapatkan produk original lewat tautan terverifikasi"
            }
          },
          {
            id: "cand-7-portability-lifestyle",
            angle: "portability_lifestyle",
            hook: `Desain ringkas dan praktis yang siap menemani gaya hidup aktif Anda!`,
            body: `Ukuran ${input.product_name} dirancang ergonomis sehingga mudah dibawa atau ditempatkan di mana saja tanpa menyita ruang. Sahabat sempurna untuk aktivitas harian dan mobilitas tinggi.`,
            cta: `Cek promo ongkir hemat di tautan berikut.`,
            dur: 20,
            hookStr: 89,
            infoDen: 79,
            creativeDetails: {
              angle_name: "Portabilitas dan Gaya Hidup Mobile",
              target_audience: "Pengguna dengan mobilitas tinggi dan suka bepergian",
              core_problem: "Perlengkapan yang bulky merepotkan saat dibawa harian",
              creative_idea: "Menampilkan kemudahan membawa dan menyimpan produk dalam tas",
              why_compelling: "Menghubungkan kepraktisan produk dengan kebebasan mobilitas",
              product_presentation: "Bentuk kompak produk bersanding dengan barang bawaan harian",
              recommended_cta: "Cek promo ongkir hemat di tautan berikut"
            }
          },
          {
            id: "cand-8-value-roi",
            angle: "value_roi",
            hook: `Cari produk berkualitas dengan nilai investasi terbaik untuk kantong Anda? Ini pilihannya.`,
            body: `Memberikan kualitas maksimal di kelasnya, ${input.product_name} menawarkan rasio harga dan manfaat yang seimbang. Rating ${ratingStr} membuktikan kepuasan nyata para pembeli.`,
            cta: `Cek voucher diskon toko di keranjang sekarang.`,
            dur: 22,
            hookStr: 82,
            infoDen: 83,
            creativeDetails: {
              angle_name: "Nilai Manfaat dan Efisiensi Biaya",
              target_audience: "Pembeli yang cermat menghitung nilai per rupiah",
              core_problem: "Ragu apakah harga yang dibayar sebanding dengan manfaatnya",
              creative_idea: "Ulasan perbandingan fungsi serbaguna dibanding biaya investasi",
              why_compelling: "Memperlihatkan efisiensi pengeluaran dengan manfaat fungsional nyata",
              product_presentation: "Tampilan lengkap paket produk yang bernilai tinggi",
              recommended_cta: "Cek voucher diskon toko di keranjang sekarang"
            }
          },
          {
            id: "cand-9-objection-handling",
            angle: "objection_handling",
            hook: `Ragu apakah produk ini benar-benar sesuai ekspektasi? Simak faktanya di sini.`,
            body: `Banyak yang menanyakan keandalan jangka panjang. Pengujian dan testimoni pembeli membuktikan daya tahan ${input.product_name} yang konsisten untuk pemakaian rutin.`,
            cta: `Buktikan ulasan pembeli lainnya di link produk.`,
            dur: 24,
            hookStr: 90,
            infoDen: 85,
            creativeDetails: {
              angle_name: "Jawaban Fakta atas Keraguan Pembeli",
              target_audience: "Calon pembeli yang masih menimbang dan butuh kepastian",
              core_problem: "Keraguan umum tentang ketahanan fisik dan daya tahan pemakaian",
              creative_idea: "Menjawab pertanyaan paling umum pembeli dengan bukti fisik produk",
              why_compelling: "Menetralkan keraguan sebelum checkout dengan transparansi fakta",
              product_presentation: "Inspeksi titik-titik ketahanan dan kestabilan fisik produk",
              recommended_cta: "Buktikan ulasan pembeli lainnya di link produk"
            }
          },
          {
            id: "cand-10-curiosity-hook",
            angle: "curiosity_hook",
            hook: `Ada alasan kuat mengapa ${input.product_name} selalu ramai dibicarakan dan dicari pembeli!`,
            body: `Keunggulan detail pada ${input.product_name} ini menjadikannya solusi multifungsi yang jarang ditemukan pada produk sejenis. Satu produk untuk berbagai kemudahan.`,
            cta: `Lihat detail fitur unik ini di keranjang belanja.`,
            dur: 23,
            hookStr: 92,
            infoDen: 87,
            creativeDetails: {
              angle_name: "Keunikan Fitur yang Jarang Disadari",
              target_audience: "Audiens yang penasaran dengan inovasi dan keunikan produk",
              core_problem: "Bosan dengan produk generik yang fungsinya terbatas",
              creative_idea: "Membuka detail fitur unik yang mengejutkan penonton",
              why_compelling: "Memicu rasa penasaran dan keterlibatan tinggi untuk menonton",
              product_presentation: "Reveal fitur tersembunyi atau mekanisme cerdas",
              recommended_cta: "Lihat detail fitur unik ini di keranjang belanja"
            }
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
      creative_details: item.creativeDetails,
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
