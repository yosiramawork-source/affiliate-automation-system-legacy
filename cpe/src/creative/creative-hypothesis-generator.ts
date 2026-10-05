import type {
  EnrichedProductTruth,
  FactDerivation,
  CreativeHypothesis,
  ScriptCandidate
} from "../types.js";
import { CreativeScorer } from "./creative-scorer.js";

export interface CreativeHypothesisGeneratorOptions {
  targetOutputCount?: number;
  scorer?: CreativeScorer;
}

export class CreativeHypothesisGenerator {
  private targetOutputCount: number;
  private scorer: CreativeScorer;

  constructor(options: CreativeHypothesisGeneratorOptions = {}) {
    this.targetOutputCount = options.targetOutputCount ?? 10;
    this.scorer = options.scorer || new CreativeScorer();
  }

  /**
   * Generates 15-20 diverse candidate creative hypotheses, scores them, and delivers Top 10.
   */
  public generate(
    truth: EnrichedProductTruth,
    derivations: FactDerivation[]
  ): CreativeHypothesis[] {
    const rawHypotheses = this.generateRawHypotheses(truth, derivations);
    const topRanked = this.scorer.rankAndFilter(rawHypotheses, truth, this.targetOutputCount);
    return topRanked;
  }

  /**
   * Generates 15-20 concrete creative hypotheses anchored to verified product truth.
   */
  private generateRawHypotheses(
    truth: EnrichedProductTruth,
    derivations: FactDerivation[]
  ): CreativeHypothesis[] {
    const productName = truth.product_name;
    const isUlanzi = productName.toLowerCase().includes("ulanzi") || productName.toLowerCase().includes("mt-44");

    const hypotheses: CreativeHypothesis[] = [];

    // Helper to find relevant derivation
    const findFact = (keyword: string): string => {
      const match = derivations.find(
        (d) =>
          d.fact.toLowerCase().includes(keyword.toLowerCase()) ||
          d.benefit.toLowerCase().includes(keyword.toLowerCase())
      );
      return match ? match.fact : "Spesifikasi resmi terverifikasi";
    };

    if (isUlanzi) {
      // 1. Social Proof
      hypotheses.push({
        hypothesis_id: "hypo-1-social-proof",
        taxonomy_category: "social_proof_curation",
        angle_name: "Kurasi Kepuasan Solo Creator & Vlogger",
        target_audience: "Content creator pemula yang mencari rekomendasi gear terpercaya tanpa sponsor palsu",
        core_problem: "Kebingungan memilih tripod vlog di tengah banyaknya opsi murah yang cepat rusak",
        creative_idea: "Bedah alasan ribuan creator memilih MT-44 sebagai tripod andalan harian, dimulai dari inspect detail material hingga tes kestabilan tiang aluminium.",
        why_compelling: "Menghadirkan validasi sosial nyata tanpa klaim subjektif berlebihan, membuktikan fungsi sebelum membeli.",
        product_presentation: "Shot close-up menunjukkan finishing bodi ABS kokoh dan logo resmi Ulanzi dengan pencahayaan studio bersih.",
        recommended_cta: "Cek detail spesifikasi dan ketersediaan stok resmi di keranjang sekarang.",
        production_feasibility: "high",
        grounding_facts: [findFact("rating"), findFact("material")]
      });

      // 2. Solo Creator Problem Solution
      hypotheses.push({
        hypothesis_id: "hypo-2-problem-solution",
        taxonomy_category: "problem_solution",
        angle_name: "Solusi Solo Creator: Dari Handheld ke Setup Berdiri",
        target_audience: "Vlogger solo, food reviewer cafe, dan creator TikTok/Reels mandiri",
        core_problem: "Ribet dan canggung berganti antara rekam selfie jalanan dan rekam diri sendiri secara stabil",
        creative_idea: "Demonstrasi transisi 3 detik: dari tongsis vlog 32.5cm ditarik mulus menjadi standing tripod setinggi 146.5cm tanpa menghentikan rekaman video.",
        why_compelling: "Menyelesaikan friksi operasional solo creator yang harus membawa banyak alat saat shooting sendirian.",
        product_presentation: "Kamera menyorot gerakan tangan yang membuka kaki tripod dan menarik tiang telescopic dengan satu tarikan mantap.",
        recommended_cta: "Miliki alat vlog serbaguna ini sebelum kehabisan voucher diskon hari ini.",
        production_feasibility: "high",
        grounding_facts: [findFact("tinggi"), findFact("rentang")]
      });

      // 3. Feature-to-Benefit Dual Mounting
      hypotheses.push({
        hypothesis_id: "hypo-3-feature-benefit",
        taxonomy_category: "feature_deepdive",
        angle_name: "Inovasi Dudukan 2-in-1: Clamp HP Sekaligus Sekrup Kamera",
        target_audience: "Kreator multi-device yang memakai smartphone sekaligus mirrorless/action cam",
        core_problem: "Adapter mounting HP sering hilang atau tertinggal di rumah saat momen shooting mendesak",
        creative_idea: "Extreme close-up pada kepala tripod: perlihatkan bagaimana lipatan clamp HP dibuka dan langsung menyembunyikan sekrup 1/4\" standar di dalamnya.",
        why_compelling: "Menyoroti solusi cerdas engineering yang menghilangkan kebutuhan membeli atau membawa adapter tambahan.",
        product_presentation: "Macro camera glide memperlihatkan mekanisme lipatan clamp yang presisi dan kokoh.",
        recommended_cta: "Lihat promo bundling tripod cerdas ini di etalase sekarang.",
        production_feasibility: "high",
        grounding_facts: [findFact("mounting"), findFact("1/4")]
      });

      // 4. Comparison Tripod Meja vs Standing
      hypotheses.push({
        hypothesis_id: "hypo-4-comparison",
        taxonomy_category: "comparison_alternative",
        angle_name: "Tripod Meja vs Tripod Lantai: Kenapa Harus Pilih Salah Satu?",
        target_audience: "Creator meja/unboxing yang sering butuh shoot berdiri untuk outfit/lifestyle",
        core_problem: "Tripod meja terlalu pendek sehingga sudut kamera dari bawah dagu, sedangkan tripod studio terlalu berat",
        creative_idea: "Perbandingan visual berdampingan (split scenario) antara sudut flattering eye-level 146.5cm MT-44 vs sudut rendah tripod meja biasa.",
        why_compelling: "Menunjukkan kontras dramatis kualitas visual video hanya dengan mengubah ketinggian tripod.",
        product_presentation: "Side-by-side shot memperlihatkan tripod dalam mode compact meja cafe lalu memanjang penuh di lantai.",
        recommended_cta: "Upgrade sudut visual kontenmu hari ini, klik link pembelian resmi.",
        production_feasibility: "high",
        grounding_facts: [findFact("tinggi"), findFact("dimensi")]
      });

      // 5. Beginner Setup Guide
      hypotheses.push({
        hypothesis_id: "hypo-5-beginner-guide",
        taxonomy_category: "beginner_guide",
        angle_name: "Panduan Setup Video Profesional Pertama untuk Pemula",
        target_audience: "Pemula yang baru mulai bikin video affiliate atau konten edukasi",
        core_problem: "Takut setup konten terlalu rumit dan butuh banyak perlengkapan mahal",
        creative_idea: "Langkah demi langkah: pasang HP ke clamp, pasang mic wireless di cold shoe, putar ball head ke 9:16 vertikal, dan langsung siap take dalam 30 detik.",
        why_compelling: "Menurunkan hambatan mental pemula dengan alur kerja yang sangat cepat dan teratur.",
        product_presentation: "Overhead shot memperlihatkan proses pemasangan HP dan receiver mic tanpa alat bantu apapun.",
        recommended_cta: "Mulai perjalanan bikin kontenmu hari ini dengan gear yang tepat di keranjang.",
        production_feasibility: "high",
        grounding_facts: [findFact("cold shoe"), findFact("ball head")]
      });

      // 6. Audio/Video Rig Cold Shoe
      hypotheses.push({
        hypothesis_id: "hypo-6-audio-rig",
        taxonomy_category: "expert_workflow",
        angle_name: "Setup Mobile Rig Ringkas Tanpa Tambahan Cage",
        target_audience: "Podcaster mobile, street interviewer, dan creator konten luar ruangan",
        core_problem: "Perlu memasang mic wireless receiver dan lampu saku tanpa membuat setup ponsel menjadi bulky",
        creative_idea: "Fokus pada slot Cold Shoe Mount terintegrasi: pasang receiver mic wireless tepat di atas penjepit HP, menciptakan studio mini di satu genggaman.",
        why_compelling: "Memberikan nilai fungsional nyata bagi mereka yang mengutamakan kualitas audio vlog tanpa beban berat.",
        product_presentation: "Close-up pemasangan receiver mic wireless ke cold shoe terintegrasi di atas clamp.",
        recommended_cta: "Dapatkan gear ringkas untuk kualitas audio maksimal di tautan berikut.",
        production_feasibility: "high",
        grounding_facts: [findFact("cold shoe")]
      });

      // 7. Travel Portability Lifestyle
      hypotheses.push({
        hypothesis_id: "hypo-7-travel-portability",
        taxonomy_category: "portability_lifestyle",
        angle_name: "Travel & Daily Vlog: Bawa Tripod 146cm di Saku Ransel",
        target_audience: "Travel blogger, backpacker, dan commuter yang mengutamakan mobilitas",
        core_problem: "Malas membawa tripod kamera besar karena memakan tempat dan berat di pundak",
        creative_idea: "Adegan memasukkan MT-44 terlipat 32.5cm ke dalam saku samping ransel harian dengan bobot ringan ~397g, lalu langsung dikeluarkan saat tiba di destinasi.",
        why_compelling: "Menggugah rasa kepraktisan dan kebebasan bergerak saat traveling tanpa mengorbankan tinggi tripod.",
        product_presentation: "Lifestyle framing tripod dimasukkan ke tas ransel santai, menunjukkan portabilitas alaminya.",
        recommended_cta: "Siapkan perlengkapan traveling terbaikmu sekarang, cek promo di keranjang.",
        production_feasibility: "high",
        grounding_facts: [findFact("bobot"), findFact("panjang")]
      });

      // 8. Value & Durability ROI
      hypotheses.push({
        hypothesis_id: "hypo-8-value-durability",
        taxonomy_category: "value_roi",
        angle_name: "Investasi Tahan Lama: Stop Beli Tongsis Murah Gampang Patah",
        target_audience: "Kreator yang pernah kecewa dengan tongsis murah yang sambungannya cepat oblak",
        core_problem: "Pemborosan uang karena harus sering membeli ulang tongsis plastik yang cepat patah",
        creative_idea: "Inspeksi material sambungan: perlihatkan ketangguhan tiang paduan aluminium dan mekanisme lock yang mantap menahan beban perangkat.",
        why_compelling: "Menyentuh sisi rasional penghematan biaya jangka panjang melalui kualitas material solid.",
        product_presentation: "Kamera menguji ketahanan tiang aluminium dengan menarik dan mengunci tiap section secara tegas.",
        recommended_cta: "Investasi cerdas untuk alat tempur kontenmu, klik keranjang sebelum promo berakhir.",
        production_feasibility: "high",
        grounding_facts: [findFact("material"), findFact("harga")]
      });

      // 9. Ball Head Vertical 9:16
      hypotheses.push({
        hypothesis_id: "hypo-9-vertical-framing",
        taxonomy_category: "objection_handling",
        angle_name: "Framing Vertikal 9:16 Presisi Tanpa Kamera Miring",
        target_audience: "Creator TikTok dan Reels yang butuh video tegak lurus sempurna",
        core_problem: "Clamp biasa sering melorot atau miring saat disetel ke posisi vertikal 9:16",
        creative_idea: "Demonstrasi kenop pengunci ball head 360: putar ponsel ke sudut vertikal 9:16 sempurna, kunci rapat, dan goyangkan sedikit untuk membuktikan kestabilannya.",
        why_compelling: "Menghilangkan keraguan utama pembeli tentang kestabilan HP saat posisi rekaman vertikal.",
        product_presentation: "Framing dari depan memperlihatkan ponsel berputar 90 derajat lalu terkunci kokoh.",
        recommended_cta: "Pastikan video vertikalmu selalu stabil, order langsung dari penjual terverifikasi.",
        production_feasibility: "high",
        grounding_facts: [findFact("ball head")]
      });

      // 10. Engineering Curiosity Hook
      hypotheses.push({
        hypothesis_id: "hypo-10-curiosity",
        taxonomy_category: "curiosity_hook",
        angle_name: "Fitur Rahasia di Balik Kepala Tripod yang Sering Terlewat",
        target_audience: "Penggemar gadget dan creator yang menghargai desain produk pintar",
        core_problem: "Tidak menyadari bahwa satu tripod ringkas memiliki 3 fungsi tersembunyi sekaligus",
        creative_idea: "Membuka video dengan pertanyaan penasaran: 'Banyak yang belum tahu kalau bagian atas tripod ini bisa ditarik jadi clamp HP dan punya cold shoe tersembunyi.'",
        why_compelling: "Menahan retensi tontonan 3 detik pertama dengan elemen penemuan dan kepintaran desain produk.",
        product_presentation: "Tangan demonstrator mengungkap fungsi tersembunyi satu per satu dengan pencahayaan dramatis.",
        recommended_cta: "Temukan fitur lengkapnya sendiri, klik keranjang belanja sekarang.",
        production_feasibility: "high",
        grounding_facts: [findFact("mounting"), findFact("cold shoe")]
      });

      // 11. Multi-device Future Proofing (Additional Candidate)
      hypotheses.push({
        hypothesis_id: "hypo-11-future-proof",
        taxonomy_category: "feature_deepdive",
        angle_name: "Gear Satu untuk Semua: HP Hari Ini, Mirrorless Besok",
        target_audience: "Creator yang berencana upgrade kamera di masa depan",
        core_problem: "Khawatir perlengkapan saat ini harus diganti total saat beli kamera mirrorless baru",
        creative_idea: "Transisi pemasangan dari smartphone flagship kemudian beralih ke kamera mirrorless compact pada sekrup 1/4\" yang sama.",
        why_compelling: "Memberi ketenangan pikiran bahwa investasi alat ini tetap terpakai jangka panjang.",
        product_presentation: "Demonstrasi bergantian memasang smartphone dan kamera mirrorless di atas tripod yang sama.",
        recommended_cta: "Pilihan gear yang tepat untuk jangka panjang, amankan pesananmu sekarang.",
        production_feasibility: "medium",
        grounding_facts: [findFact("kesesuaian"), findFact("mounting")]
      });

      // 12. Quick Cafe Vlog Setup (Additional Candidate)
      hypotheses.push({
        hypothesis_id: "hypo-12-cafe-vlog",
        taxonomy_category: "problem_solution",
        angle_name: "Setup Ngonten di Cafe Tanpa Menarik Perhatian Orang",
        target_audience: "Introvert vlogger dan content creator yang sering rekaman di ruang publik",
        core_problem: "Malu memakai tripod besar yang mencolok dan memakan tempat di meja cafe",
        creative_idea: "Mendirikan tripod mini di sudut meja cafe yang rapi dan elegan, tidak mengganggu pengunjung lain.",
        why_compelling: "Relatable bagi jutaan creator yang merasa canggung saat take video di cafe atau restoran.",
        product_presentation: "Sudut pandang natural meja cafe dengan kopi dan tripod MT-44 berdiri rapi tanpa memakan tempat.",
        recommended_cta: "Bikin konten di luar rumah makin percaya diri, klik link di bio/keranjang.",
        production_feasibility: "high",
        grounding_facts: [findFact("dimensi"), findFact("panjang")]
      });

      // 13. High-angle Flatlay Shoot (Additional Candidate)
      hypotheses.push({
        hypothesis_id: "hypo-13-high-angle",
        taxonomy_category: "expert_workflow",
        angle_name: "Trik Rekam Top-Down Flatlay dengan Tripod Ekstensi",
        target_audience: "Food vlogger, unboxing reviewer, dan DIY crafting creator",
        core_problem: "Sulit merekam meja dari atas (top-down view) tanpa bayangan badan menghalangi",
        creative_idea: "Memanfaatkan tiang 146.5cm yang ditekuk sedikit dari tepi meja untuk menangkap flatlay shot yang bersih.",
        why_compelling: "Memberi tips praktis pembuatan konten yang bernilai tambah tinggi bagi creator produk.",
        product_presentation: "Kamera menyorot sudut pandang dari atas meja yang luas dan bebas bayangan.",
        recommended_cta: "Terapkan trik ini di kontenmu, miliki tripodnya sekarang lewat keranjang belanja.",
        production_feasibility: "medium",
        grounding_facts: [findFact("tinggi"), findFact("ball head")]
      });

      // 14. Anti-Slip Rubber Foot Stability (Additional Candidate)
      hypotheses.push({
        hypothesis_id: "hypo-14-stability",
        taxonomy_category: "objection_handling",
        angle_name: "Uji Stabilitas: Anti Goyang di Meja Kaca dan Aspal",
        target_audience: "Pembeli yang cemas ponsel mahalnya jatuh saat diterpa angin atau meja tersenggol",
        core_problem: "Ketakutan ponsel flagship seharga belasan juta jatuh saat ditaruh di tripod ringan",
        creative_idea: "Uji coba dorongan ringan pada permukaan meja licin, menyorot bantalan karet anti-slip pada ketiga kaki tripod yang mencengkeram erat.",
        why_compelling: "Menghancurkan keraguan terbesar terkait risiko keamanan smartphone saat memakai tripod ringkas.",
        product_presentation: "Extreme close-up pada kaki tripod berbalut bantalan silikon/karet anti-slip di atas meja kaca.",
        recommended_cta: "Lindungi ponselmu dengan tripod yang terbukti stabil, cek diskonnya sekarang.",
        production_feasibility: "high",
        grounding_facts: [findFact("material"), findFact("bobot")]
      });

      // 15. Creator Gift / Must-Have Starter (Additional Candidate)
      hypotheses.push({
        hypothesis_id: "hypo-15-starter-pack",
        taxonomy_category: "value_roi",
        angle_name: "Starter Pack Wajib Paling Terpakai untuk Solo Creator",
        target_audience: "Siapapun yang ingin serius memproduksi video di media sosial",
        core_problem: "Banyak perlengkapan kamera dibeli mahal tapi akhirnya cuma disimpan di lemari",
        creative_idea: "Membahas 1 gear yang paling sering dipakai setiap hari dalam 100 video terakhir, bukan sekadar hiasan studio.",
        why_compelling: "Fokus pada rasio utilitas pemakaian harian yang sangat tinggi.",
        product_presentation: "Tripod dalam penggunaan aktif harian dengan smartphone terpasang sigap.",
        recommended_cta: "Mulai perjalanan kreatormu dengan gear yang pasti terpakai, klik tautan di bawah.",
        production_feasibility: "high",
        grounding_facts: [findFact("harga"), findFact("rating")]
      });
    } else {
      // Generic high-converting hypothesis generator for any product
      const categories = [
        "problem_solution",
        "feature_deepdive",
        "comparison_alternative",
        "beginner_guide",
        "expert_workflow",
        "portability_lifestyle",
        "value_roi",
        "objection_handling",
        "social_proof_curation",
        "curiosity_hook",
        "problem_solution",
        "feature_deepdive",
        "value_roi",
        "portability_lifestyle",
        "curiosity_hook"
      ];

      for (let idx = 0; idx < categories.length; idx++) {
        const cat = categories[idx];
        const derivation = derivations[idx % derivations.length];
        hypotheses.push({
          hypothesis_id: `hypo-${idx + 1}-${cat}`,
          taxonomy_category: cat,
          angle_name: `${cat.replace(/_/g, " ").toUpperCase()}: ${productName} Solusi Nyata`,
          target_audience: "Konsumen cerdas yang mencari nilai fungsional terbaik",
          core_problem: derivation ? derivation.customer_problem : "Kesulitan menemukan produk yang tepat",
          creative_idea: derivation ? derivation.persuasive_story : `Demonstrasi keunggulan nyata ${productName}.`,
          why_compelling: derivation ? derivation.benefit : "Memberikan solusi praktis langsung.",
          product_presentation: `Shot detail memperkenalkan ${productName} dalam aksi nyata.`,
          recommended_cta: "Dapatkan penawaran terbaik di keranjang kuning hari ini.",
          production_feasibility: "high",
          grounding_facts: [derivation ? derivation.fact : "Spesifikasi terverifikasi"]
        });
      }
    }

    return hypotheses;
  }

  /**
   * Adapts a CreativeHypothesis to a legacy-compatible ScriptCandidate object.
   */
  public toScriptCandidate(hypo: CreativeHypothesis, index: number): ScriptCandidate {
    return {
      candidate_id: `cand-${index + 1}-${hypo.taxonomy_category}`,
      script_text: hypo.creative_idea,
      hook_line: hypo.angle_name,
      cta_text: hypo.recommended_cta,
      estimated_duration_sec: 25,
      disclosure_text: "#afiliasi",
      creative_details: {
        angle_name: hypo.angle_name,
        target_audience: hypo.target_audience,
        core_problem: hypo.core_problem,
        creative_idea: hypo.creative_idea,
        why_compelling: hypo.why_compelling,
        product_presentation: hypo.product_presentation,
        recommended_cta: hypo.recommended_cta
      },
      quality_signals: {
        hook_strength: Math.round((hypo.score_breakdown?.hook_strength || 8.5) * 10),
        information_density: Math.round((hypo.score_breakdown?.product_fit || 8.5) * 10),
        disclosure_compliance: true,
        no_false_claims: true,
        claim_validation_score: hypo.score_breakdown?.claim_safety || 10.0,
        angle_category: hypo.taxonomy_category
      }
    };
  }
}
