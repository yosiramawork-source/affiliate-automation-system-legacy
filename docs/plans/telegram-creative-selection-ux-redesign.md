# Telegram Creative Selection UX Redesign
# Desain & Implementation Plan

Status: DRAFT — Menunggu persetujuan sebelum implementasi
Tanggal: 2026-10-05

---

## 1. Analisis Masalah UX Saat Ini

### Alur Lama (Flow Package Delivery)

runPrepare() menghasilkan 1 champion script otomatis dari 15 kandidat, lalu mengirim
4-6 pesan terpisah ke Telegram:

  1. Summary HTML (job metadata, operator instructions, tutorial Google Flow)
  2. Prompt (flow_generation_prompt pendek ~2 kalimat)
  3. Audio voiceover MP3
  4. 0-3 foto reference asset

Masalah:
- Operator tidak punya kontrol atas pilihan creative angle
- Champion dipilih otomatis oleh skor komposit — operator hanya menerima hasil jadi
- Pesan terlalu banyak dan berisi informasi teknis yang tidak relevan untuk keputusan kreatif
- Prompt yang dikirim terlalu pendek (hanya 2-3 kalimat generik), bukan script lengkap
- Audio voiceover dikirim sebelum angle dikonfirmasi — prematur dan wasteful
- Placeholder image tetap dikirim (sudah diperbaiki di Phase 2, tapi alur dasar tetap salah)

### Yang Dipertahankan Dari Arsitektur Existing

- ProductTruth assembly & ClaimValidator (product-truth-assembler.ts, claim-validator.ts)
- MultiAngleEngine dengan 10 angle taxonomy (multi-angle-engine.ts)
- ContentStrategist pipeline: strategy → candidates → validation → ranking
- GeminiScriptAdapter (online) + offline deterministic fallback
- Asset provenance & magic-byte validation (product-asset-gatherer.ts)
- Idempotency store & job identity
- Flow Manual lifecycle (prepare → operator Google Flow → finalize)
- HumanQCManager untuk tahap finalize (terpisah, tidak terpengaruh)

---

## 2. Desain Alur Telegram Baru

### Ikhtisar

Alur lama:  runPrepare → auto-select champion → kirim 4-6 pesan → operator copy prompt
Alur baru:  runPrepare → kirim 1 pesan angle picker → operator pilih → kirim creative package

### TAHAP 1: Angle Selection (1 Pesan Telegram)

Trigger: `npm run cpe:prepare -- --product-name="..." ...`

Pipeline menjalankan ContentStrategist.run() seperti biasa, menghasilkan ranked candidates.
Dari ranked candidates, ekstrak top 10 angle unik.

Telegram mengirim SATU pesan:

```
📦 ULANZI MT-44 — Pilih Creative Angle

1. 🔍 Problem Solution
   Solusi praktis yang langsung terasa manfaatnya

2. ⭐ Social Proof
   Data kepuasan ribuan pembeli sebagai bukti kualitas

3. 🔬 Feature Deep-Dive
   Bedah detail material dan keunggulan teknis

4. ⚖️ Comparison
   Nilai tambah dibanding opsi konvensional lainnya

5. 🎓 Beginner Guide
   Panduan pemula yang langsung bisa digunakan

6. 🛠️ Expert Workflow
   Tingkatkan produktivitas ke level berikutnya

7. 🎒 Portability & Lifestyle
   Desain ringkas untuk gaya hidup aktif dan mobile

8. 💰 Value & ROI
   Rasio harga dan manfaat terbaik di kelasnya

9. 🤔 Objection Handling
   Jawaban fakta untuk keraguan umum pembeli

10. 🧲 Curiosity Hook
    Rahasia di balik popularitas produk ini

[Inline Button: "1. Problem Solution"]
[Inline Button: "2. Social Proof"]
[Inline Button: "3. Feature Deep-Dive"]
[Inline Button: "4. Comparison"]
[Inline Button: "5. Beginner Guide"]
[Inline Button: "6. Expert Workflow"]
[Inline Button: "7. Portability"]
[Inline Button: "8. Value & ROI"]
[Inline Button: "9. Objection"]
[Inline Button: "10. Curiosity"]
```

Catatan penting:
- TIDAK mengirim audio, prompt, instructions, atau foto pada tahap ini
- Pesan menampilkan nama angle + deskripsi pembeda 1 baris
- Setiap button berisi callback_data: `cpe:angle:<jobId>:<angle_index>`
- State pipeline berubah ke `awaiting_angle_selection`

### TAHAP 2: Creative Package Delivery (Setelah Button Diklik)

Operator menekan salah satu inline button.
System menerima callback, lalu:

1. Mengambil ScriptCandidate yang sesuai dengan angle terpilih
2. Membangun FULL creative script/prompt berdasarkan candidate tersebut
3. Mengumpulkan dan memvalidasi reference assets
4. Mengirim ke Telegram HANYA 2 output:

**Output 2a: Reference Images (hanya jika ada aset riil)**

Foto produk nyata (bukan placeholder) dikirim via sendPhoto.
Jika tidak ada aset riil, TIDAK mengirim foto sama sekali.

**Output 2b: Satu Pesan Script/Prompt Lengkap**

```
🎬 ULANZI MT-44 — Creative Package
Angle: Problem Solution

━━━━━━━━━━━━━━━━━━━━━━━━━━━━

[FLOW GENERATION PROMPT — Salin seluruh teks di bawah]

Vertical 9:16 portrait video, cinematic commercial showcase for ULANZI MT-44.
Total duration: ~25 seconds. Aspect ratio 9:16 (1080x1920).

HOOK (0-5s):
Opening shot - fast push-in ke produk. Energi tinggi, visual punch.
Narration: "Sering kesulitan menemukan tripod yang pas untuk rutinitas
konten harian? Simak solusi dari ULANZI MT-44."
Camera: Fast push-in to product highlight. Dynamic lighting.

DEVELOPMENT / BODY (5-13s):
Konteks masalah → transisi ke introduksi produk dalam skenario nyata.
Narration: "Menjalankan aktivitas konten harian sering terkendala
peralatan yang kurang optimal. Data ulasan menunjukkan ULANZI MT-44
menawarkan kepraktisan dan kinerja yang terbukti membantu penggunanya."
Camera: Slow orbit around product. Realistic lighting, shallow DOF.
Visual: Tampilkan produk dalam konteks penggunaan sehari-hari.

DEMONSTRATION / VISUAL DIRECTION (13-20s):
Close-up beauty shots fitur utama. Macro detail material dan mekanisme.
Narration: "Dengan desain lipat kompak, kunci sendi yang solid, dan
ball head 360 derajat, semua pengaturan sudut menjadi cepat dan presisi."
Camera: Macro slide with shallow depth of field. Smooth motion tracking.
Visual: Detail produk in-action, tangan mengoperasikan mekanisme.

CTA (20-25s):
Hero packshot dengan backdrop bersih.
Narration: "Cek detail spesifikasi dan promo di tautan keranjang."
Camera: Slow pull-back to full hero shot.
Overlay: #afiliasi (bottom center, seluruh durasi terakhir)

STYLE DIRECTION:
Photorealistic textures, high clarity, dynamic studio lighting.
Crisp product details, modern lifestyle aesthetic.
Stable 30fps motion without warping or artifacts.
Clean background depth of field throughout.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━

📋 Job: job_xxx_att1
📷 Reference: 3 foto terlampir di atas
#afiliasi
```

Karakteristik script/prompt ini vs prompt lama:
- LENGKAP: hook + body + demo + CTA (bukan hanya 2 kalimat generik)
- Per-shot visual direction, camera movement, pacing, durasi
- Narration text lengkap per segmen (bukan potongan script_text)
- Arahan style dan technical direction
- Siap copy-paste langsung ke Google Flow sebagai satu prompt
- Disclosure terintegrasi dalam arahan
- Grounded pada ProductTruth — tidak membuat klaim palsu

---

## 3. Perubahan Arsitektur & Module

### 3a. Module Baru: `cpe/src/flow/creative-selection-delivery.ts`

Menggantikan peran `FlowPackageDelivery` untuk tahap prepare.

Class: `CreativeSelectionDelivery`

Tanggung jawab:
- sendAnglePicker(jobId, productName, rankedCandidates) → kirim 1 pesan + inline buttons
- handleAngleCallback(callbackData) → parse angle selection
- sendCreativePackage(selectedCandidate, assets, jobContext) → kirim foto + prompt

Method signatures:

```typescript
interface AnglePickerResult {
  delivered: boolean;
  message_id?: string;
  job_id: string;
  angles_presented: number;
  reason?: string;
}

interface CreativePackageResult {
  delivered: boolean;
  photo_count: number;
  prompt_message_id?: string;
  selected_angle: string;
  selected_candidate_id: string;
  reason?: string;
}

interface AngleCallbackData {
  job_id: string;
  angle_index: number;  // 0-9
  valid: boolean;
}
```

### 3b. Module Baru: `cpe/src/flow/full-prompt-builder.ts`

Menggantikan FlowPackageBuilder.build() untuk pembuatan prompt.

Class: `FullPromptBuilder`

Tanggung jawab:
- buildFullPrompt(candidate, productName, assets, productTruth) → string prompt lengkap

Prompt lama (FlowPackageBuilder):
  "Vertical 9:16 portrait video, cinematic commercial showcase for X.
   Hook: "...". Style: ... Action: ... Camera: ..."
  → 2-3 kalimat generik, identik untuk semua angle

Prompt baru (FullPromptBuilder):
  → Per-shot breakdown (HOOK / BODY / DEMO / CTA)
  → Narration text lengkap per segmen
  → Camera movement per segmen
  → Visual direction per segmen
  → Style direction
  → Durasi per segmen
  → Disclosure placement
  → Grounded pada ProductTruth

Input: ScriptCandidate + ProductTruth + asset metadata
Output: string (siap copy-paste)

### 3c. Perubahan Module Existing

#### `cpe/src/pipeline/production-pipeline.ts` — runPrepare()

Perubahan:
- Setelah ContentStrategist.run(), JANGAN auto-select champion
- Simpan SELURUH ranked_candidates ke disk (package state)
- Kirim angle picker via CreativeSelectionDelivery
- Set status → `awaiting_angle_selection` (bukan `flow_package_ready`)
- JANGAN generate voiceover pada tahap ini (defer ke setelah selection)
- JANGAN build FlowProductionPackage pada tahap ini

#### `cpe/src/pipeline/production-pipeline.ts` — Method baru: runAngleSelected()

Trigger: dipanggil saat callback diterima (via webhook atau CLI)

```typescript
async runAngleSelected(input: {
  jobId: string;
  contentVersionId: string;
  selectedAngleIndex: number;
  notifyTelegram?: boolean;
}): Promise<PipelineExecutionResult>
```

Alur:
1. Load saved candidates dari disk
2. Map angle_index → ScriptCandidate
3. Promote candidate menjadi ChampionScript
4. Generate voiceover (OpenAI TTS)
5. Gather assets (reuse existing dari prepare, atau re-gather)
6. Build full prompt via FullPromptBuilder
7. Build FlowProductionPackage (dengan prompt baru)
8. Save package ke disk
9. Kirim creative package ke Telegram via CreativeSelectionDelivery
10. Set status → `flow_package_ready`

#### `cpe/src/types.ts`

Penambahan:
- `AnglePickerResult` interface
- `CreativePackageResult` interface
- Status baru: `awaiting_angle_selection` (sudah ada di ProductionJobIdentity.status union)
- `PipelineExecutionResult` tambah field `angle_picker?: AnglePickerResult`

#### `cpe/src/cli/run-pipeline.ts`

Penambahan fase baru:
- `--phase=select-angle --job-id=<jobId> --angle=<0-9>`
- Memanggil pipeline.runAngleSelected()

#### `cpe/src/flow/flow-package-delivery.ts`

- TIDAK dihapus (backward compatible)
- Tidak dipanggil lagi dari runPrepare() untuk alur default
- Tetap tersedia jika diperlukan oleh mode lain atau testing

#### `cpe/src/flow/flow-package-builder.ts`

- TIDAK dihapus
- FlowPackageBuilder.build() tetap digunakan untuk menyimpan package ke disk
- Prompt di dalamnya diganti dengan output FullPromptBuilder

---

## 4. State Transition & Data Contract

### State Machine (Prepare → Select → Finalize)

```
                    runPrepare()
                        │
                        ▼
              ┌─────────────────────┐
              │ awaiting_angle_     │  ← Telegram: 1 pesan angle picker
              │ selection           │     + inline buttons
              └────────┬────────────┘
                       │  operator klik button
                       │  atau CLI --phase=select-angle
                       ▼
              ┌─────────────────────┐
              │ flow_package_ready  │  ← Telegram: foto + prompt lengkap
              │                     │     Package tersimpan di disk
              └────────┬────────────┘
                       │  operator Generate+Download MP4 di Google Flow
                       │  lalu CLI --phase=finalize --video=<path>
                       ▼
              ┌─────────────────────┐
              │ done                │  ← overlay, audio sync, QC, manifest
              └─────────────────────┘
```

### Saved State Contract (disk)

Setelah runPrepare(), disimpan ke:
`cpe/output/flow-packages/<jobId>/prepare-state.json`

```json
{
  "job_id": "job_xxx_att1",
  "content_version_id": "...",
  "product_name": "ULANZI MT-44",
  "account_id": "...",
  "status": "awaiting_angle_selection",
  "strategy": { ... },
  "ranked_candidates": [ ... ],    // 10+ ScriptCandidate objects
  "product_truth": { ... },
  "assets": [ ... ],               // AssetEntry[] dari gather
  "image_urls": [ ... ],           // input URLs untuk re-gather jika perlu
  "angle_picker_message_id": "42",
  "created_at": "2026-10-05T..."
}
```

Setelah runAngleSelected(), disimpan ke:
`cpe/output/flow-packages/<jobId>/flow-production-package.json` (seperti existing)

Plus update `prepare-state.json`:
```json
{
  "status": "flow_package_ready",
  "selected_angle_index": 3,
  "selected_candidate_id": "cand-4-comparison-alternative",
  "champion_script": { ... },
  "voice_artifact": { ... },
  "creative_package_message_id": "44",
  "selected_at": "2026-10-05T..."
}
```

### Callback Data Format

```
cpe:angle:<jobId>:<angleIndex>
```

Contoh: `cpe:angle:job_xxx_att1:3`

Parsing: split(":") → ["cpe", "angle", jobId, angleIndex]

### Idempotency

- runPrepare: key = `<jobId>:prepare` (tidak berubah)
- runAngleSelected: key = `<jobId>:angle_select` (baru)
- runFinalize: key = `<jobId>:finalize` (tidak berubah)

Jika runAngleSelected dipanggil ulang untuk job yang sama:
- Jika angle sama: return cached result (idempotent)
- Jika angle berbeda: tolak dengan error "angle already selected"
  (operator harus membuat attempt baru untuk angle berbeda)

---

## 5. Implementation Plan Bertahap

### PHASE 1: FullPromptBuilder
File: `cpe/src/flow/full-prompt-builder.ts`

Implementasi:
- Class FullPromptBuilder dengan method buildFullPrompt()
- Input: ScriptCandidate, productName, assets, productTruth
- Output: string prompt lengkap per-shot (hook/body/demo/cta)
- Setiap segmen memiliki narration, camera, visual direction, durasi
- Disclosure placement terintegrasi
- Grounded pada ProductTruth (factual attributes)
- Unit test: verify output structure, verify disclosure present, verify no false claims

Test: `test/cpe-full-prompt-builder.test.ts`
Verify: npm run typecheck
Commit: `feat(cpe): add FullPromptBuilder for detailed per-shot creative prompts`

### PHASE 2: CreativeSelectionDelivery
File: `cpe/src/flow/creative-selection-delivery.ts`

Implementasi:
- Class CreativeSelectionDelivery
- sendAnglePicker(): format 10 angle dengan emoji + deskripsi + inline buttons
- handleAngleCallback(): parse callback_data, validate
- sendCreativePackage(): kirim foto (jika real) + prompt (output FullPromptBuilder)
- Fail-safe: Telegram unconfigured → return {delivered: false}
- Reuse private method sendMessage/sendPhoto dari pattern FlowPackageDelivery

Test: `test/cpe-creative-selection-delivery.test.ts`
Verify: npm run typecheck
Commit: `feat(cpe): add CreativeSelectionDelivery for angle picker and package delivery`

### PHASE 3: Pipeline Integration — runPrepare() Refactor
File: `cpe/src/pipeline/production-pipeline.ts`

Perubahan pada runPrepare():
- Setelah ContentStrategist.run(), simpan ranked_candidates + product_truth ke disk
- Panggil CreativeSelectionDelivery.sendAnglePicker()
- JANGAN generate voiceover
- JANGAN build FlowProductionPackage
- Set status → `awaiting_angle_selection`
- Return result dengan angle_picker field

Update tipe:
- `cpe/src/types.ts`: tambah AnglePickerResult, CreativePackageResult
- `PipelineExecutionResult`: tambah angle_picker? field

Test: verifikasi runPrepare() output berubah (status, tidak ada voice, tidak ada package)
Verify: npm run typecheck, npm run test
Commit: `refactor(cpe): runPrepare sends angle picker instead of auto-champion`

### PHASE 4: Pipeline — runAngleSelected() Method
File: `cpe/src/pipeline/production-pipeline.ts`

Implementasi method baru runAngleSelected():
- Load prepare-state.json
- Map angle index → candidate
- Promote → ChampionScript
- Generate voiceover
- Build full prompt via FullPromptBuilder
- Build FlowProductionPackage (dengan prompt baru)
- Save ke disk
- Kirim creative package via CreativeSelectionDelivery
- Set status → `flow_package_ready`

Update: idempotency store key `<jobId>:angle_select`

Test: `test/cpe-angle-selection-pipeline.test.ts`
Verify: npm run typecheck, npm run test
Commit: `feat(cpe): add runAngleSelected pipeline method for operator angle choice`

### PHASE 5: CLI Binding & Routing
File: `cpe/src/cli/run-pipeline.ts`

Perubahan:
- Tambah `--phase=select-angle`
- Tambah `--angle=<0-9>` (index angle yang dipilih)
- Tambah `--job-id=<jobId>` (untuk lookup prepare state)
- Route ke pipeline.runAngleSelected()
- Update phase routing di pipeline.run()

Test: verify CLI parsing dan routing
Verify: npm run typecheck, npm run test, npm run build
Commit: `feat(cpe): CLI support for --phase=select-angle with angle picker`

### PHASE 6: Integration Test & Regression
File: `test/cpe-creative-selection-e2e.test.ts`

Test scenarios:
1. runPrepare → verify 1 pesan Telegram + 10 buttons, no voice, no package
2. runAngleSelected(index=3) → verify foto + prompt dikirim, package saved
3. runAngleSelected duplicate → verify idempotency rejection
4. runPrepare tanpa Telegram → verify offline fallback
5. runAngleSelected + runFinalize → verify full lifecycle E2E
6. Existing test regression: semua 33 test files tetap pass

Verify: npm run typecheck, npm run test, npm run build
Commit: `test(cpe): integration tests for creative angle selection flow`

---

## 6. Apa Yang TIDAK Berubah

- ProductTruth assembly (product-truth-assembler.ts)
- ClaimValidator dan forbidden claim rules (claim-validator.ts)
- MultiAngleEngine ranking dan deduplication (multi-angle-engine.ts)
- ContentStrategist orchestration flow (content-strategist.ts)
- GeminiScriptAdapter (online + offline) (gemini-script-adapter.ts)
- ProductAssetGatherer dan magic-byte validation (product-asset-gatherer.ts)
- FlowVideoIngestion (flow-ingestion.ts)
- FFmpegRenderer, TimelineAssembler
- AutoQCPipeline (9 gates)
- HumanQCManager (tahap finalize, terpisah)
- LocalFsStorage, ManifestBuilder
- Idempotency contract (hanya tambah key baru)
- runFinalize() flow — sepenuhnya tidak tersentuh
- Affiliate Engine CQRS contract
- N8n orchestration contract

---

## 7. Apa Yang DIHAPUS / Tidak Lagi Dipanggil

Di alur default (prepare):
- FlowPackageDelivery.sendPackage() — tidak dipanggil dari runPrepare()
- Pengiriman audio voiceover pada tahap prepare — didefer ke select-angle
- Pengiriman summary HTML teknis — diganti angle picker
- Pengiriman prompt pendek 2 kalimat — diganti full creative prompt
- production_instructions[] di FlowProductionPackage — tidak dikirim ke Telegram
  (tetap tersimpan di disk untuk referensi)

Module yang TIDAK dihapus (backward compatible):
- FlowPackageDelivery — tetap ada, bisa dipakai mode lain
- FlowPackageBuilder — tetap dipakai untuk save-to-disk

---

## 8. Test & Verification

### Unit Tests Baru
1. `test/cpe-full-prompt-builder.test.ts`
   - Output mengandung HOOK / BODY / DEMO / CTA sections
   - Setiap section memiliki narration, camera, visual
   - Disclosure text terintegrasi
   - ProductTruth facts digunakan (bukan klaim fabricated)
   - Output > 500 chars (bukan prompt pendek)

2. `test/cpe-creative-selection-delivery.test.ts`
   - Angle picker: 1 pesan, 10 buttons, correct callback_data
   - handleAngleCallback: parse valid/invalid
   - sendCreativePackage: foto + prompt, skip placeholder
   - Telegram unconfigured: {delivered: false}

3. `test/cpe-angle-selection-pipeline.test.ts`
   - runAngleSelected: load state, select candidate, generate voice, build package
   - Idempotency: second call same angle → cached
   - Idempotency: second call different angle → error

4. `test/cpe-creative-selection-e2e.test.ts`
   - Full lifecycle: prepare → select → finalize

### Existing Tests (Regression)
- Semua 33 test files / 167 tests HARUS tetap pass
- npm run typecheck: 0 errors
- npm run build: 0 errors

### Manual Verification
- Jalankan `npm run cpe:prepare` → verifikasi 1 pesan Telegram + buttons
- Klik button → verifikasi foto + prompt terkirim
- Copy-paste prompt ke Google Flow → verifikasi prompt cukup detail
- Jalankan `npm run cpe:finalize` → verifikasi full pipeline tetap bekerja

---

## 9. Definition of Done

SEMUA kriteria berikut WAJIB terpenuhi:

1. [  ] runPrepare() mengirim SATU pesan Telegram dengan 10 angle + inline buttons
2. [  ] Tidak ada audio, prompt, instructions, atau foto pada tahap prepare
3. [  ] Operator memilih angle via button click
4. [  ] Setelah selection, Telegram menerima foto produk (jika real) + 1 prompt lengkap
5. [  ] Prompt berisi hook/body/demo/cta dengan narration, camera, visual per segmen
6. [  ] Prompt > 500 chars dan siap copy-paste ke Google Flow
7. [  ] Prompt grounded pada ProductTruth — tidak ada klaim fabricated
8. [  ] Disclosure terintegrasi dalam prompt
9. [  ] CLI mendukung --phase=select-angle --angle=N --job-id=X
10. [  ] State tersimpan di disk (prepare-state.json) dan dapat di-resume
11. [  ] Idempotency terjaga untuk prepare, angle_select, dan finalize
12. [  ] Placeholder tidak dikirim ke Telegram (filter existing tetap berlaku)
13. [  ] Semua test lama (167 tests) tetap pass
14. [  ] npm run typecheck: 0 errors
15. [  ] npm run test: all pass
16. [  ] npm run build: 0 errors
17. [  ] E2E manual: prepare → angle picker terkirim → select → package terkirim
18. [  ] runFinalize() tidak terpengaruh oleh perubahan ini

---

## 10. Risiko & Mitigasi

### R1: Webhook Telegram untuk Callback
Saat ini tidak ada webhook server yang mendengarkan callback dari inline buttons.
Mitigasi: Fase pertama menggunakan CLI (`--phase=select-angle --angle=N`) sebagai
mekanisme pemilihan. Webhook integration bisa ditambahkan kemudian sebagai enhancement
terpisah tanpa mengubah pipeline core.

### R2: State File Corruption
prepare-state.json bisa corrupt atau hilang.
Mitigasi: Validasi JSON saat load. Jika corrupt, return error yang jelas dan
instruksikan operator untuk re-run prepare.

### R3: Backward Compatibility Test Failure
Existing tests mungkin mengasumsikan runPrepare() menghasilkan flow_package_ready.
Mitigasi: Phase 3 harus update test expectations bersama refactor.
FlowPackageDelivery tidak dihapus, test existing yang mock-nya tetap valid.

### R4: Timing — Voice Generation Delay
Memindahkan voiceover ke setelah selection menambah latency pada tahap 2.
Mitigasi: Latency ini (2-5 detik) terjadi di background sebelum creative package
dikirim. Tidak menambah friction bagi operator karena terjadi otomatis setelah klik.
