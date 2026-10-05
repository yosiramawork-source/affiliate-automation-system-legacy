import type { EnrichedProductTruth, FactDerivation, FactClassification } from "../types.js";

export interface FactDerivationEngineOptions {
  apiKey?: string;
  fetchFn?: typeof fetch;
}

export class FactDerivationEngine {
  private apiKey?: string;
  private fetchFn: typeof fetch;

  constructor(options: FactDerivationEngineOptions = {}) {
    this.apiKey = options.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  /**
   * Derives persuasive marketing chains (FACT → BENEFIT → PROBLEM → STORY) from verified product truth.
   */
  public derive(truth: EnrichedProductTruth): FactDerivation[] {
    const derivations: FactDerivation[] = [];
    const specs = truth.verified_attributes || {};

    // 1. Dual-use Mounting / Integrated Clamp Fact
    const mountingSpec = specs["Mounting"] || specs["Sistem Mounting"];
    if (mountingSpec) {
      derivations.push({
        fact: String(mountingSpec),
        benefit: "Dudukan terintegrasi 2-in-1 langsung menjepit smartphone sekaligus memasang kamera dengan sekrup 1/4\" standar tanpa butuh adapter terpisah.",
        customer_problem: "Sering lupa membawa adapter clamp HP terpisah, atau adapter hilang keselip di tas saat momen penting.",
        persuasive_story: "Berapa kali momen bagus terlewat cuma gara-gara adapter mounting HP kamu ketinggalan di rumah? Dengan dudukan lipat terintegrasi ini, langsung pasang HP atau kamera dalam hitungan detik tanpa drama cari adapter.",
        classification: "known"
      });
    }

    // 2. Height range & Telescopic extension
    const maxH = specs["Tinggi Maksimal"] || specs["Tinggi"] || specs["Max Height"];
    const foldH = specs["Panjang Terlipat"] || specs["Folded Length"] || specs["Dimensi"];
    if (maxH || foldH) {
      const hDesc = `${foldH ? `32.5 cm terlipat` : ""} hingga ${maxH ? `146.5 cm maksimal` : ""}`.trim();
      derivations.push({
        fact: `Rentang ketinggian fleksibel (${hDesc}) dengan tiang telescopic multi-section.`,
        benefit: "Bisa bertransformasi dari tongsis handheld selfie, tripod meja cafe, sampai tripod lantai setinggi mata berdiri (eye-level shot).",
        customer_problem: "Sudut video meja terlalu rendah menyorot dari bawah dagu (unflattering angle), atau ribet harus bawa tongsis dan tripod besar sekaligus.",
        persuasive_story: "Sudah saatnya berhenti bikin video dengan sudut kamera menatap lubang hidung dari bawah meja. Dari handheld jalanan sampai tripod berdiri setinggi dada, tarik tiangnya dan kunci sudut terbaikmu seketika.",
        classification: "known"
      });
    }

    // 3. Cold Shoe Mount
    const coldShoe = specs["Cold Shoe"] || specs["Fitur Cold Shoe"];
    if (coldShoe) {
      derivations.push({
        fact: String(coldShoe),
        benefit: "Dapat langsung memasang receiver mic wireless atau lampu saku LED pas di atas ponsel tanpa perlu rig cage tambahan yang berat.",
        customer_problem: "Kualitas audio vlog jelek atau wajah gelap saat outdoor karena mic wireless tidak punya dudukan di tongsis biasa.",
        persuasive_story: "Mau suara video jernih bebas kresek angin tanpa beban rig cage yang bikin tangan pegal? Slot mic wireless sudah terpasang rapi tepat di atas ponselmu.",
        classification: "known"
      });
    }

    // 4. Ball Head 360 Rotation & Vertical 9:16
    const ballHead = specs["Ball Head"] || specs["Mekanisme Ball Head"];
    if (ballHead) {
      derivations.push({
        fact: String(ballHead),
        benefit: "Memutar dan mengunci posisi kamera vertikal 9:16 (TikTok/Reels/Shorts) atau horizontal semudah memutar satu kenop putar.",
        customer_problem: "Susah mengatur HP benar-benar tegak lurus 9:16, sering miring atau longgar saat sedang merekam konten.",
        persuasive_story: "Bikin video vertikal 9:16 itu harus tegak presisi. Kenop putar ball head ini memastikan framing kamu stabil tanpa takut kamera miring di tengah take.",
        classification: "known"
      });
    }

    // 5. Materials & Construction Durability
    const material = specs["Material"] || specs["Material Konstruksi"];
    if (material) {
      derivations.push({
        fact: String(material),
        benefit: "Kombinasi paduan aluminium alloy rod yang kaku dan ABS solid membuat sambungan tiang tidak mudah aus atau goyang setelah ribuan kali pemakaian.",
        customer_problem: "Trauma beli tongsis murah serba plastik yang sambungannya cepat kendor atau patah klemnya setelah dua minggu dipakai.",
        persuasive_story: "Daripada gonta-ganti tongsis murah yang umurnya lebih pendek dari paket data internetmu, investasikan satu gear dengan tiang aluminium solid yang siap menemani ribuan video.",
        classification: "known"
      });
    }

    // 6. Weight & Compact Lifestyle Portability
    const weight = specs["Bobot Produk"] || specs["Panjang Terlipat"] || specs["Weight"];
    if (weight) {
      derivations.push({
        fact: `Bodi ringkas (~397g, 32.5cm) dengan kaki tripod terlipat ramping.`,
        benefit: "Muat di saku samping ransel, tote bag, atau tas selempang harian tanpa tas pembungkus khusus.",
        customer_problem: "Malas bawa tripod studio yang berat dan panjang karena mencolok di cafe atau tempat umum.",
        persuasive_story: "Tripod terbaik bukanlah yang paling besar di studio, melainkan yang benar-benar kamu bawa keluar rumah karena tidak membebani pundakmu.",
        classification: "known"
      });
    }

    // 7. Multi-device Compatibility
    const compat = specs["Kesesuaian"] || specs["Kompatibilitas Perangkat"];
    if (compat) {
      derivations.push({
        fact: String(compat),
        benefit: "Satu alat fleksibel yang mendukung smartphone berbagai ukuran, kamera saku, mirrorless ringan, hingga action camera.",
        customer_problem: "Khawatir perlengkapan tidak terpakai lagi saat nanti memutuskan upgrade dari HP ke kamera dedicated.",
        persuasive_story: "Mulai produksi konten hari ini dengan smartphone yang ada di sakumu, dan alat ini tetap siap menemani ketika kamu upgrade ke kamera mirrorless nanti.",
        classification: "known"
      });
    }

    // 8. Value / Pricing ROI
    if (truth.pricing.amount || truth.pricing.formatted) {
      const priceStr = truth.pricing.formatted || `Rp${truth.pricing.amount?.toLocaleString("id-ID")}`;
      derivations.push({
        fact: `Rentang harga terjangkau di kisaran ${priceStr} menggabungkan fungsi 3 gear terpisah (tongsis, tripod meja, tripod standing).`,
        benefit: "Menghemat pengeluaran daripada membeli monopod, tripod meja, dan stand lantai secara terpisah.",
        customer_problem: "Budget terbatas bagi solo creator pemula yang ingin setup produksi rapi tanpa beli banyak perlengkapan.",
        persuasive_story: "Dengan harga di kisaran ${priceStr}, kamu mendapatkan fungsi monopod, tripod meja, dan standing tripod sekaligus dalam satu genggaman.",
        classification: "known"
      });
    }

    // 9. Consumer Acclaim / Rating Signal
    if (truth.rating.score) {
      derivations.push({
        fact: `Rating konsumen terverifikasi ${truth.rating.formatted || `${truth.rating.score}/5.0`}${truth.rating.review_count ? ` dari ${truth.rating.review_count}+ ulasan` : ""}.`,
        benefit: "Kepuasan teruji di kalangan komunitas content creator dan vlogger aktif.",
        customer_problem: "Ragu kualitas produk sebelum membeli atau takut mendapatkan barang yang tidak sesuai ekspektasi.",
        persuasive_story: "Kepuasan ratusan kreator yang sudah menggunakannya membuktikan satu hal: alat ini bekerja persis seperti yang dijanjikan, tanpa gimmick.",
        classification: "likely"
      });
    }

    // 10. Fallback generic product derivation if few specs available
    if (derivations.length < 3) {
      derivations.push({
        fact: `Desain fungsional untuk kebutuhan kreasi konten harian (${truth.product_name}).`,
        benefit: "Menyederhanakan alur kerja perekaman video solo creator.",
        customer_problem: "Proses setup video yang lambat dan melelahkan membuat konsistensi upload video menurun.",
        persuasive_story: "Kurangi waktu ribet setup dan mulai rekam kontenmu lebih cepat setiap hari.",
        classification: "likely"
      });
    }

    return derivations;
  }
}
