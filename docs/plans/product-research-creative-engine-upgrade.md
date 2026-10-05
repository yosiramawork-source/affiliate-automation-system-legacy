# DESIGN DOCUMENT: Product Research + Creative Engine + Telegram UX Upgrade

## Versi: 1.0
## Tanggal: 2026-10-06
## Status: DRAFT — Menunggu Persetujuan Sebelum Implementasi

---

## A. CURRENT ARCHITECTURE ASSESSMENT

### A1. Alur Existing (Saat Ini)

```
CLI Input (product name, images, specs)
  → ProductTruthAssembler.assemble()     [Statis, hardcoded catalog + CLI specs]
  → ContentStrategist.run()
    → GeminiScriptAdapter.generateCandidates()  [Online: Gemini API / Offline: hardcoded list]
    → MultiAngleEngine.processCandidates()      [Validate, dedup, rank]
  → ProductAssetGatherer.gatherProductAssets()  [Fetch URLs / local files → binary validate]
  → Telegram: sendAnglePicker (10 angles + inline buttons)
  → Operator klik → runAngleSelected()
    → TTS voiceover
    → FullPromptBuilder.buildFullPrompt()
    → FlowPackageBuilder.build() + saveToDisk()
    → Telegram: sendCreativePackage (photos + prompt)
  → Google Flow → MP4
  → runFinalize (ingest, overlay, audio, QC, manifest)
```

### A2. Kekuatan Yang Dipertahankan

| Komponen | Status | Catatan |
|---|---|---|
| ProductTruth interface | SOLID | Kontrak data yang bersih |
| ClaimValidator | SOLID | Regex-based forbidden claim detection |
| MultiAngleEngine | SOLID | Dedup, diversity, ranking pipeline |
| ContentStrategist | SOLID | Orchestrator strategy → candidates → ranking |
| FlowPackageBuilder | SOLID | Package assembly + disk persistence |
| FullPromptBuilder | SOLID | 14-section prompt dengan visual profiles |
| CreativeSelectionDelivery | SOLID | Telegram angle picker + creative package |
| ProductAssetGatherer | SOLID | Binary validation + provenance |
| Idempotency | SOLID | Per-phase idempotency keys |
| CQRS / Database | SOLID | research_observation, product, offer tables |
| runPrepare / runAngleSelected / runFinalize | SOLID | Phase-based pipeline |

### A3. Kelemahan Kritis

| Area | Masalah | Dampak |
|---|---|---|
| **Product Research** | TIDAK ADA. Sistem menerima input mentah tanpa enrichment. | Creative berdasarkan data minimal; banyak UNKNOWN yang tidak terdeteksi |
| **Product Enrichment** | TIDAK ADA. `ProductTruthAssembler` hanya merge input CLI + hardcoded catalog. | Hanya bekerja untuk produk yang sudah di-hardcode (ULANZI MT-44 saja) |
| **Source Evidence** | TIDAK ADA. Tidak ada provenance tracking per-fakta. | Tidak bisa membedakan VERIFIED vs UNKNOWN vs CONFLICTED |
| **Fact → Benefit → Problem → Story** | TIDAK ADA. Creative langsung dari taxonomy. | 10 angle terasa seperti ringkasan katalog, bukan affiliate marketer |
| **SKU Disambiguation** | TIDAK ADA. | Risiko mencampurkan spesifikasi variant berbeda |
| **Conflict Detection** | TIDAK ADA. | Diam-diam menerima data terakhir tanpa validasi |
| **Creative Ranking** | TERBATAS. Hanya hook_strength + info_density + claim_score. | Tidak mengevaluasi visualizability, originality, production feasibility |
| **Online Candidates** | Gemini prompt TERLALU GENERIK. | Menghasilkan script pendek, bukan creative hypothesis yang kaya |
| **Offline Candidates** | HARDCODED per produk. | Tidak scalable ke produk lain |
| **Asset Enrichment** | Hanya menerima URL/path dari CLI input. | Tidak mencari gambar dari sumber produk |

---

## B. GAP ANALYSIS

| Target (Master Prompt) | Current State | Gap |
|---|---|---|
| Product enrichment dari sumber online | Tidak ada web scraping/extraction | **BESAR** — perlu modul baru |
| Source hierarchy Tier 1-6 | Tidak ada source tracking | **BESAR** — perlu schema baru |
| SKU/variant disambiguation | Tidak ada | **SEDANG** — logic di enrichment |
| Evidence per fakta | Tidak ada | **BESAR** — perlu data model baru |
| Conflict detection antar sumber | Tidak ada | **SEDANG** — logic baru |
| VERIFIED / SUPPORTED / UNKNOWN / CONFLICTED | Tidak ada classification | **SEDANG** — enum + logic |
| Fact → Benefit → Problem → Story chains | Tidak ada | **BESAR** — perlu engine baru |
| 15-20 candidate → filter → 10 angle | Sudah 20 offline, tapi hardcoded | **SEDANG** — perlu dynamic generation |
| Creative ranking multi-dimensi | 3 dimensi saja | **SEDANG** — tambah dimensi |
| Telegram: inline button → real callback | ✅ Sudah ada | Sudah DONE |
| Telegram: 1 pesan 10 angle → klik → photos + prompt | ✅ Sudah ada | Sudah DONE |
| Full prompt 14-section product-specific | ✅ Sudah ada | Perlu diperkaya dengan enrichment data |
| Voiceover hanya setelah angle dipilih | ✅ Sudah benar | Sudah DONE |
| Reference image dari sumber relevan | Hanya dari CLI input | **SEDANG** — enrichment bisa tambah |
| Placeholder transparan | ✅ Sudah filtered | Sudah DONE |

---

## C. PROPOSED DESIGN

### C1. Arsitektur Baru (Incremental, Bukan Redesign)

```
┌─────────────────────────────────────────────────────────────────┐
│                    PHASE 0: INPUT                                │
│  product_name, merchant_url?, image_urls?, existing_specs?       │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 1: PRODUCT ENRICHMENT SERVICE  [NEW]                      │
│                                                                   │
│  1. SKU Identification & Variant Disambiguation                   │
│     - Extract exact model/SKU from product name                   │
│     - Validate against known brand naming conventions             │
│                                                                   │
│  2. Hierarchical Source Collection                                │
│     Tier 1: Official product page → web_extract()                 │
│     Tier 2: Official spec sheet / manual                          │
│     Tier 3: Official store / authorized seller                    │
│     Tier 4: Marketplace product listing                           │
│     Tier 5: Trusted retailer / distributor                        │
│     Tier 6: Supporting sources (reviews, teardowns)               │
│                                                                   │
│  3. Structured Fact Extraction                                    │
│     - specs, dimensions, weight, materials, features              │
│     - compatibility, included items, use cases                    │
│     - price signals, rating signals, visual characteristics       │
│                                                                   │
│  4. Multi-Source Conflict Detection                               │
│     - Cross-reference facts across sources                        │
│     - Flag CONFLICTED when values differ                          │
│     - No silent selection                                         │
│                                                                   │
│  5. Fact Classification                                           │
│     VERIFIED_FACT: ≥2 sources agree OR Tier 1 source              │
│     SUPPORTED_INTERPRETATION: Logical derivation from facts       │
│     UNKNOWN: No source data                                       │
│     CONFLICTED: Sources disagree, frozen from claims              │
│                                                                   │
│  6. Asset Discovery                                               │
│     - Extract product image URLs from sources                     │
│     - Binary validate + provenance track                          │
│                                                                   │
│  Output: EnrichedProductTruth                                     │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 2: FACT DERIVATION ENGINE  [NEW]                          │
│                                                                   │
│  For each VERIFIED_FACT or SUPPORTED_INTERPRETATION:              │
│                                                                   │
│  FACT ──► FUNCTIONAL BENEFIT                                      │
│       ──► CUSTOMER PROBLEM / FRICTION                             │
│       ──► PERSUASIVE STORY HOOK                                   │
│                                                                   │
│  Persuasion techniques allowed:                                   │
│  curiosity, contrast, emotional framing, problem agitation,       │
│  transformation, convenience, urgency (if justified),             │
│  vivid scenario, strong CTA, benefit-oriented language            │
│                                                                   │
│  FORBIDDEN:                                                       │
│  fabricated stats, fake experience, unsupported superlatives,     │
│  benefits not derivable from facts, cross-variant data            │
│                                                                   │
│  Output: FactDerivation[]                                         │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│  PHASE 3: CREATIVE HYPOTHESIS GENERATOR  [NEW]                   │
│                                                                   │
│  Input: EnrichedProductTruth + FactDerivation[]                   │
│                                                                   │
│  1. Generate 15-20 candidate hypotheses                           │
│     Each hypothesis = PRODUCT TRUTH + CUSTOMER PROBLEM            │
│                      + PERSUASIVE OPPORTUNITY                     │
│     NOT just taxonomy labels                                      │
│                                                                   │
│  2. Per hypothesis:                                               │
│     - angle_name (concrete video idea, not category)              │
│     - target_audience (specific segment)                          │
│     - customer_problem (specific friction)                        │
│     - creative_idea (what the video shows)                        │
│     - why_compelling (persuasion mechanism)                       │
│     - product_presentation (how product appears)                  │
│     - recommended_cta                                             │
│     - production_feasibility                                      │
│     - grounding_facts[] (references to FactDerivation)            │
│                                                                   │
│  3. Validate all candidates:                                      │
│     - ClaimValidator pass                                         │
│     - All referenced facts are VERIFIED or SUPPORTED              │
│     - No CONFLICTED facts used as hard claims                     │
│     - Product-specific (not generic)                              │
│                                                                   │
│  4. Rank by multi-dimensional scoring:                            │
│     - audience_relevance (20%)                                    │
│     - hook_strength (15%)                                         │
│     - visualizability (15%)                                       │
│     - originality/diversity (15%)                                 │
│     - product_fit (10%)                                           │
│     - cta_potential (10%)                                         │
│     - production_feasibility (10%)                                │
│     - claim_safety (5%)                                           │
│                                                                   │
│  5. Dedup + diversity filter → Top 10                             │
│     If <10 valid: regenerate or flag shortage                     │
│                                                                   │
│  Output: RankedCreativeAngle[10]                                  │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────────┐
│  EXISTING PIPELINE (ENHANCED)                                    │
│                                                                   │
│  Telegram Tahap 1:                                               │
│    1 pesan: product name + 10 angles + inline buttons            │
│    Setiap angle: nama, ide video, alasan                         │
│    TANPA: tutorial, voiceover, gambar, prompt                    │
│                                                                   │
│  Operator klik inline button                                     │
│    → callback_query → validation → idempotency                   │
│    → runAngleSelected()                                          │
│                                                                   │
│  Telegram Tahap 2:                                               │
│    Reference images (real only, transparent if unavailable)       │
│    1 full video prompt (14-section, product-specific)            │
│    TANPA: voiceover, tutorial, extra summary                     │
│                                                                   │
│  FullPromptBuilder: Enhanced with enrichment data                │
│    - Scene narration from FactDerivation chains                  │
│    - Visual direction from actual product characteristics        │
│    - Camera/lighting from physical attributes                    │
│                                                                   │
│  Google Flow → MP4 → runFinalize                                 │
└─────────────────────────────────────────────────────────────────┘
```

### C2. Prinsip Desain

1. **Additive, Not Destructive**: Semua modul baru DITAMBAHKAN. Existing modules diperluas via optional parameters, tidak diubah signaturenya.
2. **Graceful Degradation**: Jika enrichment gagal (network error, source unavailable), sistem fallback ke behavior saat ini (CLI specs + hardcoded catalog). Pipeline tidak boleh crash karena enrichment failure.
3. **Evidence-First**: Setiap fakta yang masuk creative harus memiliki provenance. Fakta tanpa source = UNKNOWN.
4. **Scalability**: Tidak hardcode per-produk. Enrichment service bekerja untuk produk apa pun.

---

## D. DATA FLOW

```
Input: { productName, merchantUrl?, imageUrls?, specs? }
  │
  ▼
ProductEnrichmentService.enrich(productName, merchantUrl?)
  │ ├─ web_search(productName + "official site specifications")
  │ ├─ web_extract(found URLs, prioritized by tier)
  │ ├─ extractStructuredFacts(page content)
  │ ├─ detectConflicts(facts from multiple sources)
  │ ├─ classifyFacts(VERIFIED | SUPPORTED | UNKNOWN | CONFLICTED)
  │ └─ discoverAssetUrls(page images)
  │
  ▼
EnrichedProductTruth {
  ...ProductTruth,                    // backward compatible
  identified_variant: { model, sku, color, accessories },
  enrichment_sources: SourceEvidence[],
  enriched_attributes: EnrichedFact[],
  attribute_conflicts: SpecConflict[],
  discovered_asset_urls: string[],
  enrichment_metadata: { enriched_at, sources_checked, duration_ms }
}
  │
  ▼
FactDerivationEngine.derive(enrichedTruth)
  │ ├─ For each VERIFIED/SUPPORTED fact:
  │ │   fact → identifyBenefit() → identifyCustomerProblem() → craftPersuasiveStory()
  │ └─ Output: FactDerivation[]
  │
  ▼
CreativeHypothesisGenerator.generate(enrichedTruth, derivations)
  │ ├─ generateRawHypotheses(15-20)
  │ ├─ validateClaims(each hypothesis, enrichedTruth)
  │ ├─ scoreMultiDimensional(each hypothesis)
  │ ├─ deduplicateAndDiversify()
  │ └─ Output: RankedCreativeAngle[10]
  │
  ▼
ContentStrategist.run(strategyInput)  // Enhanced: receives enrichedTruth
  │
  ▼
runPrepare() → Telegram → runAngleSelected() → Google Flow → runFinalize()
```

---

## E. STATE TRANSITIONS

### E1. Product Enrichment States

```
PENDING ──► ENRICHING ──► ENRICHED
                     └──► ENRICHMENT_FAILED (fallback to existing behavior)
                     └──► PARTIALLY_ENRICHED (some sources failed)
```

### E2. Fact Classification States

```
RAW_EXTRACTED ──► VERIFIED_FACT (≥2 sources agree OR Tier 1)
             ──► SUPPORTED_INTERPRETATION (logical derivation)
             ──► UNKNOWN (no source found)
             ──► CONFLICTED (sources disagree)
```

### E3. Creative Pipeline States (Existing, No Change)

```
awaiting_angle_selection → flow_package_ready → awaiting_external_video
→ ingesting → rendering → auto_qc → human_qc → done
```

---

## F. MODULE CHANGES

### F1. Modul Baru (New Files)

| File | Tujuan | Ukuran Estimasi |
|---|---|---|
| `cpe/src/research/product-enrichment-service.ts` | Orchestrator: web search, extract, fact structuring | ~350 lines |
| `cpe/src/research/source-collector.ts` | Hierarchical source discovery + fetching | ~200 lines |
| `cpe/src/research/fact-extractor.ts` | Extract structured facts from page content | ~250 lines |
| `cpe/src/research/conflict-detector.ts` | Cross-source conflict detection | ~100 lines |
| `cpe/src/research/fact-classifier.ts` | Classify facts: VERIFIED/SUPPORTED/UNKNOWN/CONFLICTED | ~80 lines |
| `cpe/src/creative/fact-derivation-engine.ts` | FACT → BENEFIT → PROBLEM → STORY chains | ~200 lines |
| `cpe/src/creative/creative-hypothesis-generator.ts` | Generate 15-20 → validate → rank → top 10 | ~300 lines |
| `cpe/src/creative/creative-scorer.ts` | Multi-dimensional scoring (8 dimensions) | ~150 lines |

### F2. Modul Existing Yang Dimodifikasi

| File | Perubahan | Dampak |
|---|---|---|
| `cpe/src/types.ts` | Tambah interfaces: `EnrichedFact`, `SourceEvidence`, `SpecConflict`, `FactDerivation`, `EnrichedProductTruth`, `CreativeHypothesis`, `CreativeScore`. Extend `ProductTruth` dengan optional enrichment fields. | BACKWARD COMPATIBLE — semua field baru optional |
| `cpe/src/truth/product-truth-assembler.ts` | Tambah method `assembleEnriched()` yang memanggil `ProductEnrichmentService`. Method `assemble()` existing TIDAK DIUBAH. | BACKWARD COMPATIBLE |
| `cpe/src/truth/claim-validator.ts` | Tambah 4 rule baru: NO_UNSOURCED_POPULARITY, NO_UNGROUNDED_COMPARISONS, NO_FICTITIOUS_STATISTICS, LOGICAL_DERIVATION_CHECK. Existing rules TIDAK DIUBAH. | BACKWARD COMPATIBLE |
| `cpe/src/strategy/content-strategist.ts` | Di method `run()`, jika `input.product_truth` memiliki enrichment data, gunakan `CreativeHypothesisGenerator` bukan `GeminiScriptAdapter.generateOfflineCandidates()`. Fallback ke existing jika enrichment kosong. | BACKWARD COMPATIBLE |
| `cpe/src/adapters/script/gemini-script-adapter.ts` | Enhance `generateCandidates()` Gemini prompt untuk menerima enrichment context (verified specs, fact derivations). Offline fallback TIDAK DIUBAH. | BACKWARD COMPATIBLE |
| `cpe/src/flow/full-prompt-builder.ts` | Enhance `buildFullPrompt()` untuk inject enrichment-derived narration, product-specific visual cues, dan fact derivation chains ke scene descriptions. | BACKWARD COMPATIBLE — fallback ke existing behavior tanpa enrichment |
| `cpe/src/flow/creative-selection-delivery.ts` | Enhance `formatAnglePickerMessage()` untuk menampilkan `production_feasibility` dan `grounding_facts` count. | BACKWARD COMPATIBLE |
| `cpe/src/pipeline/production-pipeline.ts` | Di `runPrepare()`, tambah optional enrichment step sebelum strategy. Jika enrichment gagal, lanjut tanpa enrichment (graceful degradation). | BACKWARD COMPATIBLE |
| `cpe/src/cli/run-pipeline.ts` | Tambah CLI flag: `--merchant-url`, `--enrich` (enable/disable enrichment), `--enrichment-timeout`. | BACKWARD COMPATIBLE |
| `cpe/src/adapters/asset/product-asset-gatherer.ts` | Extend `gatherProductAssets()` untuk juga menerima `discovered_asset_urls` dari enrichment. | BACKWARD COMPATIBLE |

### F3. Modul Yang TIDAK Diubah

- `ProductionRouter`, `ProviderRegistry` — routing logic tidak berubah
- `OpenAITTSAdapter` — voiceover tetap setelah angle dipilih
- `FlowPackageBuilder` — menerima enriched data transparan via existing types
- `FlowVideoIngestion` — tidak terkait enrichment
- `FFmpegRenderer`, `AutoQCPipeline` — rendering/QC tidak berubah
- `HumanQCManager` — tidak terkait
- `LocalFsStorage`, `ManifestBuilder` — tidak terkait
- Database schema — TIDAK ADA migration baru; enrichment data disimpan di `product.factual_attributes` JSONB yang sudah ada

---

## G. SOURCE / EVIDENCE STRATEGY

### G1. Source Discovery Flow

```
Input: productName = "ULANZI MT-44"

Step 1: web_search("ULANZI MT-44 official specifications site:ulanzi.com")
  → Tier 1 candidate URLs

Step 2: web_search("ULANZI MT-44 specifications")
  → General results, classified by domain

Step 3: URL Classification
  - ulanzi.com, ulanzi.net → Tier 1 (Official)
  - *.ulanzi.com/manual, spec sheet PDF → Tier 2 (Official docs)
  - shopee.co.id/ulanzi-official*, lazada.co.id/ulanzi* → Tier 3 (Official store)
  - tokopedia.com, shopee.co.id (non-official) → Tier 4 (Marketplace)
  - bhphoto.com, amazon.com → Tier 5 (Trusted retailer)
  - youtube.com, blog posts → Tier 6 (Supporting)

Step 4: web_extract(top 3-5 URLs by tier priority)
  → Raw page content

Step 5: Structured extraction from each page
  → SourceEvidence[] with facts
```

### G2. Evidence Data Model

```typescript
interface SourceEvidence {
  source_id: string;           // deterministic hash
  tier: 1 | 2 | 3 | 4 | 5 | 6;
  source_name: string;         // "ULANZI Official Website"
  source_url: string;
  source_domain: string;       // "ulanzi.com"
  retrieved_at: string;        // ISO timestamp
  extraction_method: "web_extract" | "manual" | "api";
  raw_content_hash: string;    // SHA256 of extracted content
}

interface EnrichedFact {
  attribute_name: string;      // "Tinggi Maksimal"
  value: string;               // "146.5 cm"
  classification: "VERIFIED_FACT" | "SUPPORTED_INTERPRETATION" | "UNKNOWN" | "CONFLICTED";
  confidence: number;          // 0.0 - 1.0
  sources: SourceEvidence[];   // Which sources provided this fact
  conflict_note?: string;      // If CONFLICTED, explain
}
```

### G3. Conflict Resolution Rules

| Situasi | Aksi |
|---|---|
| Tier 1 dan Tier 4 berbeda | Gunakan Tier 1, tandai Tier 4 value sebagai catatan |
| Tier 3 dan Tier 4 berbeda | Tandai CONFLICTED, jangan gunakan sebagai hard claim |
| Hanya 1 sumber | SUPPORTED_INTERPRETATION jika Tier 1-3, UNKNOWN jika Tier 4-6 saja |
| ≥2 sumber setuju | VERIFIED_FACT |
| Tidak ada sumber | UNKNOWN — jangan mengarang |

---

## H. CREATIVE GENERATION STRATEGY

### H1. Fact Derivation Chain (Contoh ULANZI MT-44)

```
FACT: Rentang tinggi 32.5cm – 146.5cm (4-section telescopic)
  BENEFIT: Satu alat untuk 3 konfigurasi: meja, handheld, berdiri
  PROBLEM: Solo creator ribet bawa tripod meja + tongsis + tripod lantai terpisah
  STORY: "3 alat jadi 1. Tarik, kunci, rekam. Tanpa drama ganti setup."

FACT: Dudukan lipat 2-in-1 (Phone Clip + 1/4" Screw)
  BENEFIT: Langsung beralih HP ↔ kamera tanpa adapter
  PROBLEM: Adapter HP sering hilang/ketinggalan saat momen penting
  STORY: "Berapa kali momen bagus terlewat karena adapter clamp HP ketinggalan?"

FACT: Cold Shoe Mount terintegrasi
  BENEFIT: Pasang mic wireless tanpa rig cage
  PROBLEM: Audio vlog jelek karena mic tidak bisa dipasang rapi
  STORY: "Setup audio profesional tanpa beban rig cage — slot sudah tersedia."

FACT: Material ABS + Aluminium Alloy Rod
  BENEFIT: Sambungan tidak cepat oblak meski ditarik-tutup ribuan kali
  PROBLEM: Trauma tongsis murah yang patah setelah 2 minggu
  STORY: "Berhenti buang uang untuk tongsis yang umurnya lebih pendek dari paket data."

FACT: Bobot ~397g, terlipat 32.5cm
  BENEFIT: Muat di kantong samping ransel tanpa tas khusus
  PROBLEM: Malas bawa tripod karena berat dan mencolok
  STORY: "Tripod terbaik adalah tripod yang benar-benar kamu bawa keluar rumah."
```

### H2. Hypothesis Generation Strategy

1. **Input**: EnrichedProductTruth + FactDerivation[]
2. **Taxonomy sebagai KERANGKA** (bukan hasil akhir):
   - problem_solution, feature_to_benefit, comparison, beginner_guide
   - expert_workflow, portability_lifestyle, value_roi, objection_handling
   - social_proof, curiosity_hook, transformation, urgency
3. **Generator menghasilkan IDE VIDEO KONKRET** per taxonomy slot:
   - Bukan "Problem Solution" → melainkan "Solo Creator Tanpa Tripod Partner"
   - Bukan "Feature Deep-Dive" → melainkan "Extreme Close-Up Mekanisme Lipat Tersembunyi"
4. **Cross-reference setiap hypothesis dengan grounding facts**:
   - Setiap claim dalam hypothesis harus map ke ≥1 FactDerivation
   - Jika claim tidak grounded → reject hypothesis
5. **Diversity enforcement**:
   - Tidak boleh >2 hypothesis dari taxonomy yang sama
   - Harus berbeda pada: audience, problem, narrative, visual opportunity

### H3. Ranking Dimensions (8 dimensi)

| Dimensi | Bobot | Penjelasan |
|---|---|---|
| audience_relevance | 20% | Seberapa spesifik dan realistis target audience |
| hook_strength | 15% | Kekuatan 3 detik pertama untuk menahan scroll |
| visualizability | 15% | Apakah ide video bisa divisualisasikan di Google Flow |
| originality | 15% | Seberapa berbeda dari angle lain di batch yang sama |
| product_fit | 10% | Seberapa erat kaitannya dengan karakteristik unik produk ini |
| cta_potential | 10% | Seberapa natural transisi ke pembelian |
| production_feasibility | 10% | Apakah bisa dieksekusi dengan Google Flow + foto referensi |
| claim_safety | 5% | ClaimValidator score (sudah ada) |

---

## I. TELEGRAM UX DESIGN

### I1. Tahap 1: Angle Picker (TIDAK BERUBAH SECARA KONSEPTUAL)

**Satu pesan** berisi:
```
📦 ULANZI MT-44 — Pilih Creative Angle

1. ⭐ Solo Creator Tanpa Partner
   🎯 Target: Solo vlogger yang selalu rekam sendirian
   ⚠️ Masalah: Ribet ganti setup dari handheld ke tripod berdiri
   💡 Ide: Transisi 3 detik dari selfie ke full standing shot
   ⚡ Strategi: Menyelesaikan friksi operasional solo creator

2. 🔬 Mekanisme Lipat Tersembunyi
   ...

[10 inline buttons, 5 baris x 2 kolom]
```

**TIDAK dikirim**: tutorial, voiceover, gambar, prompt, audio

### I2. Tahap 2: Creative Package

Setelah operator klik button:

1. **Real product images** (dari enrichment + CLI input)
   - Jika tidak ada: pesan transparan "Reference image tidak tersedia"
   - BUKAN placeholder hitam
2. **Satu pesan full prompt** (14-section, product-specific)

**TIDAK dikirim**: voiceover, tutorial, production instructions, extra summary

### I3. Perubahan Teknis

- `formatAnglePickerMessage()`: Tambah `production_feasibility` badge jika available
- `formatCreativePackageMessage()`: Tambah enrichment source count + confidence indicator
- Inline button callback: TIDAK BERUBAH (sudah berfungsi)

---

## J. IMPLEMENTATION PLAN (Phased)

### PHASE 1: Data Model & Types
**Tujuan**: Definisikan semua interface baru tanpa mengubah behavior existing

**Files**:
- `cpe/src/types.ts`

**Perubahan**:
- Tambah `SourceTier` type alias: `1 | 2 | 3 | 4 | 5 | 6`
- Tambah `FactClassification` type: `"VERIFIED_FACT" | "SUPPORTED_INTERPRETATION" | "UNKNOWN" | "CONFLICTED"`
- Tambah interface `SourceEvidence` (8 fields)
- Tambah interface `EnrichedFact` (7 fields)
- Tambah interface `SpecConflict` (4 fields)
- Tambah interface `FactDerivation` (6 fields: fact, benefit, customer_problem, persuasive_story, classification, evidence_source_ids)
- Tambah interface `CreativeHypothesis` (extends `CreativeAngleDetails` + grounding_facts, production_feasibility, score_breakdown)
- Tambah interface `EnrichedProductTruth` (extends `ProductTruth` + enrichment_sources, enriched_attributes, attribute_conflicts, discovered_asset_urls, fact_derivations, enrichment_metadata)
- Tambah interface `CreativeScore` (8 dimension scores + composite)

**Dependency**: Tidak ada
**Test**: `npm run typecheck` PASS
**Verification**: Semua existing tests tetap PASS tanpa perubahan
**Definition of Done**: Types compile, existing tests unaffected
**Checkpoint**: Git commit "feat(types): add enrichment, evidence, and creative hypothesis interfaces"

---

### PHASE 2: Source Collection & Fact Extraction
**Tujuan**: Modul yang bisa mencari dan mengekstrak fakta produk dari web

**Files**:
- `cpe/src/research/source-collector.ts` [NEW]
- `cpe/src/research/fact-extractor.ts` [NEW]
- `cpe/src/research/conflict-detector.ts` [NEW]
- `cpe/src/research/fact-classifier.ts` [NEW]

**Perubahan per file**:

`source-collector.ts`:
- Class `SourceCollector`
- Method `discoverSources(productName: string, merchantUrl?: string): Promise<SourceEvidence[]>`
- Menggunakan `web_search` untuk menemukan URL relevan
- Menggunakan `web_extract` untuk mengambil konten halaman
- Klasifikasi URL ke Tier 1-6 berdasarkan domain matching
- Membatasi ke 5 source teratas (sorted by tier)
- Timeout per source: 10 detik
- Graceful failure: source yang gagal di-skip, tidak crash pipeline

`fact-extractor.ts`:
- Class `FactExtractor`
- Method `extractFacts(pageContent: string, productName: string): EnrichedFact[]`
- Pattern matching untuk: dimensions, weight, material, features, price
- Regex-based structured extraction dari markdown content
- Mengembalikan raw facts dengan source reference

`conflict-detector.ts`:
- Class `ConflictDetector`
- Method `detectConflicts(facts: EnrichedFact[]): SpecConflict[]`
- Group facts by attribute_name
- Jika values differ → create SpecConflict
- Return list of conflicts

`fact-classifier.ts`:
- Class `FactClassifier`
- Method `classify(fact: EnrichedFact, allSources: SourceEvidence[]): FactClassification`
- Rules sesuai Section G3

**Dependency**: Phase 1 (types)
**Test**: Unit test `test/cpe-source-collection.test.ts` (mock web responses)
- Test URL tier classification
- Test fact extraction dari sample page content
- Test conflict detection dengan sample conflicting facts
- Test classification rules
**Verification**: `npm run check` PASS
**Definition of Done**: Can extract facts from sample HTML, classify correctly, detect conflicts
**Checkpoint**: Git commit "feat(research): add source collection, fact extraction, conflict detection"

---

### PHASE 3: Product Enrichment Service
**Tujuan**: Orchestrator yang menggabungkan Phase 2 modules menjadi satu enrichment pipeline

**Files**:
- `cpe/src/research/product-enrichment-service.ts` [NEW]

**Perubahan**:
- Class `ProductEnrichmentService`
- Constructor: `options: { fetchFn?, timeoutMs?, maxSources? }`
- Method `enrich(productName: string, merchantUrl?: string, existingSpecs?: Record<string, any>): Promise<EnrichedProductTruth>`
- Orchestrates: SourceCollector → FactExtractor → ConflictDetector → FactClassifier
- Merges enriched facts with existing specs (existing specs take precedence for same attribute)
- Discovers asset URLs from page content
- Graceful degradation: if entire enrichment fails, returns minimal ProductTruth from existing specs
- Saves enrichment cache to disk: `cpe/output/enrichment-cache/{productName-hash}.json`
- Cache TTL: 24 hours (skip re-enrichment if cached)

**Dependency**: Phase 1, Phase 2
**Test**: Integration test `test/cpe-product-enrichment.test.ts` (mock web)
- Test full enrichment flow with mock pages
- Test graceful degradation on network failure
- Test cache read/write
- Test merge with existing specs
**Verification**: `npm run check` PASS
**Definition of Done**: Full enrichment pipeline works with mocks, degrades gracefully
**Checkpoint**: Git commit "feat(research): add ProductEnrichmentService orchestrator"

---

### PHASE 4: Fact Derivation Engine
**Tujuan**: Transform facts into persuasive chains

**Files**:
- `cpe/src/creative/fact-derivation-engine.ts` [NEW]

**Perubahan**:
- Class `FactDerivationEngine`
- Method `derive(enrichedTruth: EnrichedProductTruth): FactDerivation[]`
- For each VERIFIED/SUPPORTED fact:
  - `identifyBenefit(fact)`: What does this mean for the user?
  - `identifyCustomerProblem(fact, benefit)`: What pain does this solve?
  - `craftPersuasiveStory(fact, benefit, problem)`: Vivid, compelling hook
- Uses Gemini API if available, deterministic templates as fallback
- Gemini prompt includes enrichedTruth context + persuasion guidelines + forbidden claim rules
- Output: `FactDerivation[]` (typically 8-15 derivations)

**Dependency**: Phase 1, Phase 3
**Test**: `test/cpe-fact-derivation.test.ts`
- Test derivation from sample enriched facts
- Test that derivations are product-specific (not generic)
- Test that forbidden claims are not generated
- Test offline/deterministic fallback
**Verification**: `npm run check` PASS
**Definition of Done**: Can produce derivation chains that pass ClaimValidator
**Checkpoint**: Git commit "feat(creative): add FactDerivationEngine for persuasive chain generation"

---

### PHASE 5: Creative Hypothesis Generator & Scorer
**Tujuan**: Generate, validate, score, and rank creative angles

**Files**:
- `cpe/src/creative/creative-hypothesis-generator.ts` [NEW]
- `cpe/src/creative/creative-scorer.ts` [NEW]

**Perubahan**:

`creative-hypothesis-generator.ts`:
- Class `CreativeHypothesisGenerator`
- Method `generate(enrichedTruth: EnrichedProductTruth, derivations: FactDerivation[]): CreativeHypothesis[]`
- Generates 15-20 raw hypotheses using taxonomy as framework
- Each hypothesis references specific FactDerivation entries
- Uses Gemini API if available, deterministic generation as fallback
- Validates each hypothesis: ClaimValidator + fact grounding check
- Rejects hypotheses with ungrounded claims

`creative-scorer.ts`:
- Class `CreativeScorer`
- Method `score(hypothesis: CreativeHypothesis, allHypotheses: CreativeHypothesis[]): CreativeScore`
- 8-dimension scoring (see Section H3)
- Method `rankAndFilter(hypotheses: CreativeHypothesis[], minValid: number): CreativeHypothesis[]`
- Dedup by Jaccard similarity (reuse existing `calculateTextSimilarity`)
- Diversity cap: max 2 per taxonomy category
- Return top 10 (or fewer with shortage flag)

**Dependency**: Phase 1, Phase 4
**Test**: `test/cpe-creative-hypothesis.test.ts`
- Test 15-20 hypotheses generated
- Test diversity: no >2 per taxonomy
- Test all hypotheses have grounding facts
- Test ranking produces different order than input
- Test shortage flag when <10 valid
- Test ClaimValidator integration
**Verification**: `npm run check` PASS
**Definition of Done**: Can generate diverse, grounded, ranked creative angles
**Checkpoint**: Git commit "feat(creative): add CreativeHypothesisGenerator and multi-dimensional scorer"

---

### PHASE 6: Integration Into Existing Pipeline
**Tujuan**: Wire new modules into ContentStrategist and ProductionPipeline

**Files** (MODIFY):
- `cpe/src/truth/product-truth-assembler.ts`
- `cpe/src/truth/claim-validator.ts`
- `cpe/src/strategy/content-strategist.ts`
- `cpe/src/pipeline/production-pipeline.ts`
- `cpe/src/cli/run-pipeline.ts`
- `cpe/src/flow/full-prompt-builder.ts`
- `cpe/src/flow/creative-selection-delivery.ts`
- `cpe/src/adapters/asset/product-asset-gatherer.ts`

**Perubahan per file**:

`product-truth-assembler.ts`:
- ADD method `assembleEnriched(input, enrichmentOptions?): Promise<EnrichedProductTruth>`
- Existing `assemble()` UNCHANGED

`claim-validator.ts`:
- ADD 4 new forbidden patterns (see Section F2)
- ADD method `validateHypothesis(hypothesis: CreativeHypothesis, truth: EnrichedProductTruth): ClaimValidationResult`
- Existing `validate()` UNCHANGED

`content-strategist.ts`:
- In `run()`, detect if `strategyInput.product_truth` has enrichment data
- If yes: use `CreativeHypothesisGenerator` + `FactDerivationEngine`
- If no: existing path (GeminiScriptAdapter)
- Map `CreativeHypothesis[]` to `ScriptCandidate[]` for compatibility

`production-pipeline.ts`:
- In `buildStrategyInput()`, optionally call `ProductEnrichmentService.enrich()`
- New optional config: `enableEnrichment`, `enrichmentTimeoutMs`
- `runPrepare()`: pass enrichment data through to strategist
- `runAngleSelected()`: NO CHANGE (receives enriched data via prepare-state.json)

`run-pipeline.ts`:
- ADD CLI flags: `--merchant-url`, `--enrich` (default: true), `--enrichment-timeout` (default: 30000)
- Pass to pipeline config

`full-prompt-builder.ts`:
- Enhance `buildFullPrompt()`: if enrichment data available, use enriched narration
- Inject verified specs list from EnrichedProductTruth
- Use FactDerivation chains for scene narration
- Fallback to existing behavior without enrichment

`creative-selection-delivery.ts`:
- `formatAnglePickerMessage()`: use `production_feasibility` if available
- `formatCreativePackageMessage()`: show enrichment source count

`product-asset-gatherer.ts`:
- Accept `discovered_asset_urls` from enrichment as additional image sources
- Process them through existing binary validation pipeline

**Dependency**: Phase 1-5
**Test**: Integration test `test/cpe-enriched-pipeline.test.ts`
- Test full pipeline with enrichment enabled (mock web)
- Test full pipeline with enrichment disabled (existing behavior)
- Test full pipeline with enrichment failure (graceful degradation)
- Test that enriched angles are more specific than non-enriched
- Test backward compatibility: all existing tests still PASS
**Verification**: `npm run check` PASS, `npm run build` PASS
**Definition of Done**: Pipeline works with and without enrichment; all existing tests pass
**Checkpoint**: Git commit "feat(pipeline): integrate enrichment into CPE pipeline with graceful degradation"

---

### PHASE 7: Enhanced ClaimValidator Rules
**Tujuan**: Mencegah klaim tanpa bukti yang lebih spesifik

**Files**:
- `cpe/src/truth/claim-validator.ts`

**Perubahan**:
- ADD `FORBIDDEN_POPULARITY_PATTERNS`: "paling laris", "terlaris", "pilihan nomor 1", "bestseller" (tanpa data sales)
- ADD `FORBIDDEN_COMPARISON_PATTERNS`: "paling kuat", "paling murah", "terkuat" (tanpa pembanding)
- ADD `FORBIDDEN_STATISTICS_PATTERNS`: pattern regex untuk persentase/angka tanpa sumber
- ADD `validateFactGrounding(hypothesis, enrichedTruth)`: memastikan setiap claim dalam hypothesis memiliki grounding fact

**Dependency**: Phase 1
**Test**: `test/cpe-claim-validator-enhanced.test.ts`
- Test new forbidden patterns terdeteksi
- Test false positives: legitimate claims NOT blocked
- Test fact grounding validation
**Verification**: `npm run check` PASS
**Definition of Done**: New rules catch ungrounded claims without false positives on existing content
**Checkpoint**: Git commit "feat(claim-validator): add unsourced popularity, comparison, and statistics detection"

---

### PHASE 8: End-to-End Live Test
**Tujuan**: Verifikasi seluruh sistem bekerja dengan produk nyata

**Steps**:
1. Generate UUID baru
2. Run `cpe:prepare --product-name="ULANZI MT-44" --enrich --merchant-url=https://www.ulanzi.com/products/ulanzi-mt-44`
3. Verify: enrichment sources found, fact derivations generated, 10 angles product-specific
4. Verify: Telegram receives 1 message with 10 enriched angles
5. Click inline button
6. Verify: callback received, angle selected, photos + enriched prompt sent
7. Verify: prompt contains enrichment-derived narration
8. Report PASS/FAIL per tahap

**Dependency**: Phase 1-7
**Verification**: Live Telegram interaction, HTTP status verification
**Definition of Done**: Full E2E with enrichment produces measurably better creative output than without
**Checkpoint**: Git commit "test(e2e): verified enriched pipeline live test"

---

## K. TEST STRATEGY

### K1. Unit Tests (Per Module)

| Test File | Module Under Test | Coverage |
|---|---|---|
| `test/cpe-source-collection.test.ts` | SourceCollector | URL tier classification, domain matching |
| `test/cpe-fact-extractor.test.ts` | FactExtractor | Structured extraction from HTML/markdown |
| `test/cpe-conflict-detector.test.ts` | ConflictDetector | Conflict flagging, resolution |
| `test/cpe-fact-classifier.test.ts` | FactClassifier | Classification rules |
| `test/cpe-product-enrichment.test.ts` | ProductEnrichmentService | Full enrichment, graceful degradation |
| `test/cpe-fact-derivation.test.ts` | FactDerivationEngine | Chain generation, product-specificity |
| `test/cpe-creative-hypothesis.test.ts` | CreativeHypothesisGenerator | Generation, validation, diversity |
| `test/cpe-creative-scorer.test.ts` | CreativeScorer | 8-dimension scoring, ranking |
| `test/cpe-claim-validator-enhanced.test.ts` | ClaimValidator (enhanced) | New rules, false positive prevention |

### K2. Integration Tests

| Test File | Scope |
|---|---|
| `test/cpe-enriched-pipeline.test.ts` | Full pipeline with/without enrichment |
| `test/cpe-enrichment-degradation.test.ts` | Graceful degradation scenarios |

### K3. Test Principles

- Semua external calls (web_search, web_extract, Gemini API) di-mock dalam unit tests
- Integration tests menggunakan mock HTTP responses
- Existing test suite TIDAK BOLEH diubah (backward compatibility proof)
- `npm run check` harus PASS di setiap phase

---

## L. VERIFICATION STRATEGY

| Level | Method | Frequency |
|---|---|---|
| Type Safety | `npm run typecheck` | Setiap phase |
| Unit Tests | `npm run test` | Setiap phase |
| Linting | `npm run check` | Setiap phase |
| Build | `npm run build` | Phase 6, 8 |
| Integration | Mock pipeline run | Phase 6 |
| E2E Live | Real Telegram + web enrichment | Phase 8 |
| Regression | All existing tests pass | Setiap phase |

---

## M. DEFINITION OF DONE

Proyek ini SELESAI ketika:

1. ✅ Pipeline dapat melakukan product enrichment dari web untuk produk apa pun (bukan hanya ULANZI MT-44)
2. ✅ Setiap fakta dalam creative memiliki evidence provenance yang bisa ditelusuri
3. ✅ Konflik antar sumber terdeteksi dan ditandai (tidak dipilih diam-diam)
4. ✅ 10 creative angles berasal dari FACT → BENEFIT → PROBLEM → STORY chains
5. ✅ Creative terasa seperti affiliate marketer yang memahami produk (bukan ringkasan katalog)
6. ✅ ClaimValidator mencegah klaim popularitas/perbandingan/statistik tanpa bukti
7. ✅ Telegram UX tetap sederhana: 1 pesan angle picker → klik → photos + prompt
8. ✅ Full prompt 14-section menggunakan enrichment data untuk narration dan visual direction
9. ✅ Sistem graceful degrade tanpa enrichment (backward compatible)
10. ✅ Semua existing tests tetap PASS
11. ✅ `npm run check` dan `npm run build` PASS
12. ✅ E2E live test dengan Telegram berhasil end-to-end

---

## N. RISKS & MITIGATION

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Web extraction gagal / rate limited | TINGGI | SEDANG | Graceful degradation ke existing behavior. Cache enrichment 24 jam. Retry 1x dengan backoff. |
| Source URL berubah / tidak tersedia | SEDANG | RENDAH | Multiple source strategy (search, bukan hardcode URL). Fallback ke Tier 4-6. |
| Extracted data tidak terstruktur / noise | TINGGI | SEDANG | Robust regex extraction + Gemini API fallback untuk structured extraction. Manual validation patterns per product category. |
| Gemini API rate limit saat generating hypotheses | SEDANG | SEDANG | Deterministic offline fallback generator. Enrichment data cached, hypotheses regenerated. |
| Enrichment menambah latency pipeline | TINGGI | RENDAH | Parallel enrichment + cache. Timeout 30 detik. Operator tidak menunggu enrichment (dilakukan di prepare phase). |
| Conflict detection false positives | RENDAH | RENDAH | Conservative: hanya flag CONFLICTED, tidak reject. Operator masih melihat semua angles. |
| Breaking existing tests | RENDAH | TINGGI | Semua perubahan additive/optional. Existing method signatures unchanged. Test di setiap phase. |
| Database schema migration needed | RENDAH | SEDANG | TIDAK DIPERLUKAN. Enrichment data disimpan di file system (prepare-state.json) dan existing JSONB columns (product.factual_attributes). |
| Prompt terlalu panjang setelah enrichment | SEDANG | RENDAH | Existing 3400 char Telegram truncation sudah ada. FullPromptBuilder selects top facts, not all. |
| Creative masih terasa generik setelah enrichment | SEDANG | TINGGI | FactDerivationEngine memaksa chain FACT→STORY. CreativeScorer penalizes generic hypotheses. Phase 8 E2E test validates output quality manually. |
