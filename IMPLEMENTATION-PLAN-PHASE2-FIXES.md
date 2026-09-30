# IMPLEMENTATION PLAN: Perbaikan Gap Phase 2A–2F
# Sumber Kebenaran: REVIEW-PHASE2A-2F.md + Change Design sebelumnya
# Target: Memperbaiki seluruh temuan CRITICAL, HIGH, dan MEDIUM
# Constraint: Tidak ada redesign arsitektur. Tidak ada scope baru.

---

## PRINSIP EKSEKUSI

1. Setiap phase: IMPLEMENT → TEST → VERIFY → CHECKPOINT
2. Checkpoint = `tsc --noEmit --project cpe/tsconfig.json` HARUS 0 error
   DAN `npm run typecheck && npm run test && npm run build` HARUS exit 0
3. Jangan gabungkan perubahan lintas phase — commit per phase
4. Jika menemukan bug tambahan saat implementasi, perbaiki di phase
   yang sedang berjalan JIKA terkait, atau catat untuk phase selanjutnya
5. Git commit dan push akan dilakukan oleh user secara manual

---

## PHASE FIX-A: Type Safety & Compilation (CRITICAL C-1, C-2)

### Tujuan
Membuat seluruh CPE code lolos type-check tanpa error,
dan mengintegrasikan CPE type-check ke pipeline build.

### Perubahan yang diperlukan

1. **File: `cpe/src/pipeline/production-pipeline.ts`**
   - Tambahkan `import * as fs from "node:fs";` di baris pertama
   - Fix line 321: hapus property `artifact_id` yang tidak ada di
     interface `AudioArtifact` (atau tambahkan ke interface jika memang
     diperlukan — periksa apakah field digunakan di downstream)

2. **File: `cpe/src/types.ts`**
   - Line 536: ganti `RightsStatus` menjadi `AssetRightsStatus`
     (nama type yang benar sesuai definisi di line 232)

3. **File: `cpe/src/flow/flow-ingestion.ts`**
   - Line 150 dan 156: `source_type: "assisted_production"` bukan
     member valid dari `AssetSourceType`. Pilihan:
     a. Tambahkan `"assisted_production"` ke union `AssetSourceType`
        di `cpe/src/types.ts` (DIREKOMENDASIKAN — karena ini adalah
        tipe sumber yang sah untuk video dari Google Flow)
     b. Atau ganti ke `"ai_generated"` jika secara bisnis ekuivalen

4. **File: `package.json`**
   - Ubah script `typecheck`:
     DARI: `"typecheck": "tsc --noEmit --project tsconfig.json"`
     MENJADI: `"typecheck": "tsc --noEmit --project tsconfig.json && tsc --noEmit --project cpe/tsconfig.json"`

### Verification
- `npx tsc --noEmit --project cpe/tsconfig.json` → 0 errors
- `npm run typecheck` → exit 0 (sekarang mengecek KEDUA project)
- `npm run test` → semua test tetap PASS
- `npm run build` → exit 0

### Kondisi selesai
Seluruh CPE code lolos strict TypeScript compilation. Pipeline CI
tidak bisa lagi melewatkan type error di CPE.

---

## PHASE FIX-B: Disclosure Overlay Rendering (CRITICAL C-3)

### Tujuan
Video output benar-benar mengandung teks `#afiliasi` yang terlihat
di pixel video, bukan hanya di metadata.

### Perubahan yang diperlukan

1. **File: `cpe/src/renderer/ffmpeg-renderer.ts`**
   - Di method `render()`, baca `timeline.disclosure_overlay` dan
     tambahkan filter `drawtext` ke FFmpeg video filter chain
   - Implementasi:
     ```
     Jika timeline.disclosure_overlay ada dan text tidak kosong:
       Tambahkan ke videoFilter:
       drawtext=text='<escaped_text>'
         :fontsize=28
         :fontcolor=white
         :borderw=2
         :bordercolor=black
         :x=(w-text_w)/2
         :y=h-th-40
         :enable='gte(t,<start_sec>)'
     ```
   - Escape karakter khusus FFmpeg di teks disclosure (terutama `#`
     yang harus di-escape sebagai `\#` di FFmpeg drawtext)
   - Parameter `start_sec` dan duration dari `disclosure_overlay`
   - Pastikan filter ditambahkan SEBELUM `format=yuv420p` di chain

2. **File: `cpe/src/qc/auto-qc-pipeline.ts`** (improvement)
   - Gate `disclosure_present` TETAP mengecek metadata timeline
     sebagai minimum check. Pixel-level OCR verification adalah
     out-of-scope untuk MVP, tapi pastikan check tidak default
     ke `true` jika timeline tidak diberikan.
   - Ubah fallback di line 102 dari `true` menjadi `false`:
     DARI: `: true;`
     MENJADI: `: false;`
     Artinya jika `timeline` tidak di-pass ke `evaluate()`,
     disclosure_present GAGAL (bukan silently pass).

### Verification
- Buat test baru atau perluas `test/cpe-phase3-render-qc.test.ts`:
  - Render video dengan disclosure overlay
  - Gunakan `ffprobe` untuk memverifikasi bahwa video output
    memiliki filter metadata atau periksa file size bertambah
    dibanding render tanpa drawtext
  - Alternatively: render video kecil (2 detik) dan verifikasi
    file valid dengan ffprobe
- Test existing tetap PASS
- Jalankan manual: render satu video dan buka hasilnya, konfirmasi
  teks `#afiliasi` terlihat di bagian bawah frame

### Kondisi selesai
FFmpeg command yang dieksekusi mengandung filter `drawtext`.
Video output berisi teks disclosure yang terlihat secara visual.
QC gate `disclosure_present` gagal jika timeline tidak diberikan.

---

## PHASE FIX-C: Audio QC Reliability (HIGH C-4)

### Tujuan
QC gate `audio_present` tidak silently pass saat ffprobe gagal.

### Perubahan yang diperlukan

1. **File: `cpe/src/qc/auto-qc-pipeline.ts`**
   - Lines 93-95: ubah catch block:
     DARI:
       ```
       catch {
         audioPresent = true;
         audioDetail = "Audio stream check bypassed ...";
       }
       ```
     MENJADI:
       ```
       catch (err) {
         audioPresent = false;
         audioDetail = `Audio stream verification failed: ${err instanceof Error ? err.message : String(err)}`;
         blockingFailures.push("Audio stream could not be verified (ffprobe unavailable or failed)");
       }
       ```

2. **Dampak pada test suite**:
   - Test yang mengandalkan bypass ffprobe (karena file mock bukan
     MP4 sesungguhnya) MUNGKIN mulai gagal.
   - Untuk test yang menggunakan mock rendered artifact (bukan file
     MP4 riil), pastikan file test MP4 dibuat via FFmpeg (sudah
     dilakukan di `beforeAll` beberapa test files).
   - Identifikasi test mana yang gagal setelah perubahan ini dan
     pastikan setiap test menggunakan file MP4 riil yang dihasilkan
     FFmpeg (sehingga ffprobe bisa membacanya).

### Verification
- `npm run test` → semua test PASS
- Tambah unit test di `test/cpe-phase3-render-qc.test.ts`:
  - Test bahwa video tanpa audio stream → `audio_present: false`
  - Test bahwa video dengan audio stream → `audio_present: true`
  - Test bahwa file non-MP4 → `audio_present: false`
    (BUKAN silently pass)

### Kondisi selesai
Tidak ada catch block yang set `audioPresent = true`.
Video tanpa audio atau file corrupt SELALU gagal gate audio.

---

## PHASE FIX-D: Hardcoded Data & Pilot Cleanup (HIGH C-6, C-7, C-8)

### Tujuan
Menghapus semua default value spesifik ULANZI MT-44 dari production
code, menjadikan input wajib di-supply oleh caller, dan memastikan
offline fallback menghasilkan konten generik yang relevan terhadap
produk apapun.

### Perubahan yang diperlukan

1. **File: `cpe/src/pipeline/production-pipeline.ts`**
   - Lines 149-150, 160-161: hapus default `?? 349000` dan `?? 4.9`
     Ganti menjadi `input.priceAmount ?? null` dan `input.rating ?? null`
     Propagate null ke `ProductTruthAssembler` (sudah support `null`)
   - Lines 449-456, 689-697 (`cost_summary`): ganti hardcoded values
     - `tokens_used`: ambil dari return value strategyResult
       (`token_cost_estimate` sudah dihitung di ContentStrategist)
     - `script_cost_usd` dan `voice_cost_usd`: hitung dari
       `tokens_used * rate_per_token` (buat constant rate di config)
       ATAU jika instrumentasi API belum ready, set ke `null`
       dengan comment yang jelas bahwa ini placeholder, BUKAN
       hardcoded angka yang terlihat seperti data asli
     - `total_cost_usd`: jumlahkan komponen non-null
   - Line 434: ganti `candidates_generated: 3` — pass nilai aktual.
     Di `runFinalize()`, jika datang dari package, simpan jumlah
     kandidat di package metadata saat prepare. Jika re-synthesize
     karena package missing, gunakan `strategyResult.candidates.length`.

2. **File: `cpe/src/cli/run-pipeline.ts`**
   - Line 96: hapus default `"ULANZI MT-44"`.
     Jika `productName` tidak tersedia dari semua sumber (arg, package,
     input file, env), tampilkan error:
     `"Missing required parameter: --product-name"`
     dan `process.exit(1)`

3. **File: `cpe/src/adapters/script/gemini-script-adapter.ts`**
   - Method `generateOfflineCandidates()` (lines 267-503):
     Buat konten template yang GENERIK berdasarkan `input.product_name`,
     `input.product_truth?.category`, dan `input.rating`.
     BUKAN narasi spesifik tripod/vlogging/cold shoe.
     Contoh pendekatan:
     - Pertahankan STRUKTUR 20 candidates x 10 angles
     - Ganti body text hardcoded tripod menjadi template string
       yang menyebut `${input.product_name}` dan atribut generik
       dari `input.research_signals` atau `input.product_truth`
     - Misal angle `feature_deepdive`:
       "Mari bedah fitur unggulan ${product_name}. Dengan rating
        ${rating} dari ${sales_signal} pembeli, produk ini..."
     - JANGAN menyebut 149cm, cold shoe, holder HP, monopod,
       tongsis, atau atribut spesifik tripod manapun
   - Method `generateOfflineStrategy()`:
     - Lines 254-255: ganti `extendable design for versatile mobile
       vlogging` menjadi template generik:
       `"${input.product_name} — fitur unggulan dan ulasan pembeli"`

4. **File: `cpe/src/adapters/asset/product-asset-gatherer.ts`**
   - Line 137: ganti labels tripod-specific:
     DARI: `["front-view", "extendable-feature", "vlogging-stability"]`
     MENJADI: `["product-main", "product-detail", "product-lifestyle"]`
     (generik, berlaku untuk semua kategori produk)

### Verification
- `npm run test` → semua test PASS (test yang referensi hardcoded
  ULANZI values perlu disesuaikan assertion-nya)
- Jalankan pipeline dengan product name selain ULANZI:
  `npm run cpe:prepare -- --content-version-id=test123 \
   --content-id=test456 --account-id=test789 \
   --product-name="Headphone Sony WH-1000XM5"`
  - Verifikasi: prompt.txt TIDAK menyebut tripod
  - Verifikasi: script candidates menyebut "Headphone Sony WH-1000XM5"
- Jalankan tanpa `--product-name` → exit code 1 dengan error message

### Kondisi selesai
Tidak ada string literal "ULANZI", "MT-44", "349000", "tripod",
"149cm", "cold shoe", "monopod", "tongsis" di production code
(boleh di test fixtures). Pipeline menghasilkan konten relevan
untuk produk apapun.

---

## PHASE FIX-E: ClaimValidator & Truth Assembler Fixes
             (MEDIUM C-9, C-13, HIGH C-5 documentation)

### Tujuan
Fix typo regex, sinkronkan taxonomy, dan perbaiki dokumentasi
agar sesuai implementasi aktual.

### Perubahan yang diperlukan

1. **File: `cpe/src/truth/claim-validator.ts`**
   - Line 22: ganti `sejapad` menjadi `sejagad`
   - Tambahkan regression test di `test/cpe-product-truth-assembler.test.ts`
     yang memverifikasi script mengandung "paling sempurna sejagad"
     terdeteksi sebagai superlative

2. **File: `cpe/src/truth/product-truth-assembler.ts`**
   - Lines 58-67: sinkronkan `permissible_angles` dengan
     `AngleTaxonomy` dari `multi-angle-engine.ts`:
     ```
     DARI                        → MENJADI
     "feature_focus"             → "feature_deepdive"
     "use_case_vlogging"         → HAPUS (bukan angle taxonomy)
     "value_budget"              → "value_roi"
     "beginner_friendly"         → "beginner_guide"
     "portability_travel"        → "portability_lifestyle"
     "creator_workflow"          → "expert_workflow"
     "practical_comparison"      → "comparison_alternative"
     ```
     Tambahkan angle yang missing:
     `"objection_handling"`, `"social_proof_curation"`, `"curiosity_hook"`

3. **File: `cpe/src/creative/multi-angle-engine.ts`**
   - Di method `processCandidates()`, tambahkan filtering berdasarkan
     `truth.permissible_angles` jika array tersebut tidak kosong:
     - Saat iterasi `validated` candidates di step 2 (deduplication),
       jika `truth.permissible_angles.length > 0`, skip candidate
       yang angle-nya TIDAK termasuk di `permissible_angles`
     - Ini membuat `permissible_angles` benar-benar fungsional,
       bukan field yang diabaikan

4. **File: `cpe/docs/content-strategy.md`**
   - Ubah klaim "Extract pricing, specs, selling signals from DB"
     menjadi deskripsi akurat:
     "Menerima data produk terstruktur dari caller (yang membaca
      dari database Affiliate Engine), lalu menyusun ringkasan
      fakta terverifikasi untuk injeksi ke LLM context."
   - Hapus referensi "PostgreSQL extraction" yang tidak sesuai

### Verification
- Test baru: script "paling sempurna sejagad" → `passed: false`
- Test existing `cpe-product-truth-assembler.test.ts` → PASS
  (update assertion `permissible_angles` count jika berubah)
- Test `cpe-multi-angle-engine.test.ts`:
  - Tambah test case: jika `truth.permissible_angles` hanya berisi
    3 angles, candidates di luar 3 angle tersebut di-filter
- `npm run typecheck && npm run test` → exit 0

### Kondisi selesai
Regex typo diperbaiki. Taxonomy sinkron antara assembler dan engine.
`permissible_angles` benar-benar digunakan untuk filtering.
Dokumentasi akurat terhadap implementasi.

---

## PHASE FIX-F: Asset Validator & Dead Code Cleanup
             (MEDIUM C-10, C-11, C-14)

### Tujuan
Melengkapi implementasi magic bytes sesuai dokumentasi, membersihkan
dead code, dan menambahkan logging di silent catch blocks.

### Perubahan yang diperlukan

1. **File: `cpe/src/adapters/asset/product-asset-gatherer.ts`**
   - Fungsi `isValidImageBuffer()`: tambahkan check GIF magic bytes:
     ```
     // GIF: 47 49 46 38 (GIF87a atau GIF89a)
     const isGif =
       buffer[0] === 0x47 &&
       buffer[1] === 0x49 &&
       buffer[2] === 0x46 &&
       buffer[3] === 0x38;

     return isJpeg || isPng || isWebp || isGif;
     ```

2. **File: `cpe/src/strategy/content-strategist.ts`**
   - Hapus lines 19-29 (`FORBIDDEN_OWNERSHIP_PATTERNS` dan
     semua regex di dalamnya) — ini dead code yang tidak digunakan
     di file ini. Validasi ownership ditangani oleh `ClaimValidator`.

3. **Silent catch blocks** — tambahkan `console.warn` minimal
   di setiap empty catch block berikut:

   | File | Line | Context |
   |------|------|---------|
   | `product-asset-gatherer.ts` | 109 | Network fetch failure |
   | `product-asset-gatherer.ts` | 155 | FFmpeg card generation |
   | `gemini-script-adapter.ts` | 117 | Strategy JSON parse |
   | `gemini-script-adapter.ts` | 165 | Candidates JSON parse |
   | `flow-package-builder.ts` | 171 | Asset file copy |
   | `flow-package-builder.ts` | 193 | Audio file copy |
   | `production-pipeline.ts` | 332 | Package JSON parse |
   | `human-qc.ts` | 118 | Telegram video upload |
   | `human-qc.ts` | 137 | Telegram text fallback |
   | `cli/run-pipeline.ts` | 227 | Output file write |

   Format logging:
   ```
   } catch (err) {
     console.warn(`[CPE][<module>] <context>: ${err instanceof Error ? err.message : String(err)}`);
   }
   ```

   JANGAN ubah behavior (tetap fallback/skip), hanya tambahkan log.

### Verification
- Tambah test di `test/cpe-phase2-voice-asset.test.ts`:
  - Valid GIF buffer (magic bytes `47 49 46 38 39 61`) →
    `isValidImageBuffer()` return `true`
- Test existing tetap PASS
- Grep codebase: `grep -rn "catch {}" cpe/src/` → 0 results
  (semua catch blocks sekarang punya logging)
- `npm run typecheck && npm run test` → exit 0

### Kondisi selesai
GIF format didukung. Dead code dihapus. Semua catch blocks
memiliki minimal warning log.

---

## PHASE FIX-G: Idempotency Enforcement (MEDIUM C-12)

### Tujuan
Pipeline menolak eksekusi duplikat berdasarkan idempotency key.

### Perubahan yang diperlukan

1. **File baru: `cpe/src/pipeline/idempotency-store.ts`**
   - Implementasi sederhana file-based idempotency store:
     ```
     class FileIdempotencyStore {
       private storePath: string;

       constructor(storePath?: string)
         // default: cpe/output/.idempotency-store.json

       has(key: string): boolean
         // Baca file JSON, cek apakah key sudah ada

       record(key: string, result: { status: string; timestamp: string }): void
         // Tulis key + result ke file JSON

       get(key: string): { status: string; timestamp: string } | null
     }
     ```
   - File JSON format: `{ "key1": { "status": "done", "timestamp": "..." }, ... }`

2. **File: `cpe/src/pipeline/production-pipeline.ts`**
   - Tambahkan `IdempotencyStore` sebagai dependency di constructor
   - Di awal `run()`, `runPrepare()`, `runFinalize()`:
     ```
     const idemKey = `${jobId}:<phase>`;
     if (this.idempotencyStore.has(idemKey)) {
       throw new Error(
         `Idempotency violation: job ${idemKey} already executed. ` +
         `Use a new attempt number or content version for retry.`
       );
     }
     ```
   - Di akhir eksekusi sukses:
     ```
     this.idempotencyStore.record(idemKey, {
       status: identity.status,
       timestamp: new Date().toISOString()
     });
     ```
   - Store bersifat OPTIONAL — jika tidak di-pass ke constructor,
     skip enforcement (backward compatible dengan test existing)

### Verification
- Test baru di `test/cpe-phase7-failure-matrix.test.ts` (atau file baru):
  - Run pipeline dengan idempotency store → sukses
  - Run pipeline kedua kali dengan key sama → throw error
  - Run dengan attempt berbeda → sukses (key berbeda)
- Test existing tanpa store → tetap PASS (no enforcement)
- `npm run typecheck && npm run test` → exit 0

### Kondisi selesai
Pipeline dengan store menolak duplikat. Pipeline tanpa store
tetap backward compatible.

---

## PHASE FIX-H: Dokumentasi & Verification Akhir

### Tujuan
Memastikan seluruh dokumentasi sesuai implementasi aktual,
dan seluruh test suite PASS.

### Perubahan yang diperlukan

1. **File: `cpe/docs/content-strategy.md`**
   - Pastikan deskripsi sesuai implementasi aktual (sudah
     dicakup di Phase FIX-E point 4)
   - Verifikasi bahwa flow diagram sesuai code path aktual

2. **File: `cpe/docs/qc-checks.md`**
   - Perbaiki deskripsi gate `audio_present`:
     Jelaskan bahwa ffprobe failure = gate GAGAL (bukan bypass)
   - Tambahkan catatan bahwa `disclosure_present` mengecek
     metadata timeline, dan `drawtext` filter membakar teks
     ke video pixel

3. **File: `cpe/docs/flow-manual-guide.md`**
   - Pastikan CLI commands sesuai implementasi terkini
   - Pastikan deskripsi paket sesuai struktur folder aktual

4. **File: `cpe/README.md`**
   - Update "Verification Status" per phase
   - Update jumlah test dan test file count

5. **File: `REVIEW-PHASE2A-2F.md`**
   - JANGAN hapus. Tambahkan section di akhir:
     ```
     ## F. STATUS REMEDIASI
     - C-1: FIXED di commit <hash>
     - C-2: FIXED di commit <hash>
     - ...
     ```

### Verification AKHIR (wajib dilakukan sebelum dianggap selesai)

```bash
# 1. Type check KEDUA project
npm run typecheck
# Harus exit 0, dan command harus mencakup cpe/tsconfig.json

# 2. Full test suite
npm run test
# Harus exit 0, semua test PASS

# 3. Build
npm run build
# Harus exit 0

# 4. CPE-specific type check (redundant tapi explicit)
npx tsc --noEmit --project cpe/tsconfig.json
# Harus 0 errors

# 5. Functional smoke test dengan produk NON-ULANZI
npm run cpe:prepare -- \
  --content-version-id=smoke-test-001 \
  --content-id=smoke-test-002 \
  --account-id=smoke-test-003 \
  --product-name="Headphone Sony WH-1000XM5"
# Harus exit 0
# Verifikasi: prompt.txt tidak menyebut tripod
# Verifikasi: script candidates menyebut Sony

# 6. Grep hardcoded ULANZI di production code
grep -rn "ULANZI\|MT-44\|349000" cpe/src/ --include="*.ts"
# Harus 0 results (boleh ada di test fixtures)

# 7. Grep empty catch blocks
grep -rn "catch {}" cpe/src/ --include="*.ts"
# Harus 0 results

# 8. Grep dead code
grep -rn "FORBIDDEN_OWNERSHIP_PATTERNS" cpe/src/strategy/
# Harus 0 results
```

### Kondisi selesai
Seluruh 8 verifikasi di atas PASS. Dokumentasi sesuai implementasi.

---

## RINGKASAN URUTAN EKSEKUSI

```
PHASE FIX-A: Type Safety & Compilation ──────── [CRITICAL]
    │  C-1: fs import
    │  C-2: CPE typecheck integration
    │  Type errors di types.ts dan flow-ingestion.ts
    ▼
PHASE FIX-B: Disclosure Overlay Rendering ───── [CRITICAL]
    │  C-3: drawtext filter di FFmpeg
    │  QC disclosure_present default false
    ▼
PHASE FIX-C: Audio QC Reliability ──────────── [HIGH]
    │  C-4: ffprobe catch block
    ▼
PHASE FIX-D: Hardcoded Data & Pilot Cleanup ── [HIGH]
    │  C-6: ULANZI defaults
    │  C-7: Cost summary
    │  C-8: candidates_generated
    ▼
PHASE FIX-E: ClaimValidator & Truth Fixes ───── [HIGH/MEDIUM]
    │  C-5: Dokumentasi truth assembler
    │  C-9: Typo regex
    │  C-13: Taxonomy sync
    ▼
PHASE FIX-F: Asset Validator & Cleanup ──────── [MEDIUM]
    │  C-10: GIF magic bytes
    │  C-11: Dead code
    │  C-14: Silent catch blocks
    ▼
PHASE FIX-G: Idempotency Enforcement ──────── [MEDIUM]
    │  C-12: File-based idempotency store
    ▼
PHASE FIX-H: Dokumentasi & Verification ────── [FINAL]
    │  Semua docs sesuai implementasi
    │  8-point verification checklist
    ▼
   DONE: Phase 2A–2F COMPLETE
```

---

## MAPPING TEMUAN → PHASE

| Temuan | Tingkat  | Phase   | File Utama                          |
|--------|----------|---------|-------------------------------------|
| C-1    | CRITICAL | FIX-A   | production-pipeline.ts              |
| C-2    | CRITICAL | FIX-A   | package.json, cpe/tsconfig.json     |
| C-3    | CRITICAL | FIX-B   | ffmpeg-renderer.ts, auto-qc.ts      |
| C-4    | HIGH     | FIX-C   | auto-qc-pipeline.ts                 |
| C-5    | HIGH     | FIX-E   | content-strategy.md                 |
| C-6    | HIGH     | FIX-D   | production-pipeline.ts, cli, adapter|
| C-7    | HIGH     | FIX-D   | production-pipeline.ts              |
| C-8    | HIGH     | FIX-D   | production-pipeline.ts              |
| C-9    | MEDIUM   | FIX-E   | claim-validator.ts                  |
| C-10   | MEDIUM   | FIX-F   | product-asset-gatherer.ts           |
| C-11   | MEDIUM   | FIX-F   | content-strategist.ts               |
| C-12   | MEDIUM   | FIX-G   | production-pipeline.ts (+ new file) |
| C-13   | MEDIUM   | FIX-E   | product-truth-assembler.ts, engine  |
| C-14   | LOW→MED  | FIX-F   | 10 files dengan empty catch         |

---

## ESTIMASI EFFORT

| Phase   | Estimasi | Risiko Regresi |
|---------|----------|----------------|
| FIX-A   | Kecil    | Rendah         |
| FIX-B   | Sedang   | Sedang (FFmpeg filter syntax) |
| FIX-C   | Kecil    | Sedang (test yang bypass ffprobe) |
| FIX-D   | Besar    | Tinggi (20 candidates rewrite + test update) |
| FIX-E   | Sedang   | Rendah         |
| FIX-F   | Kecil    | Rendah         |
| FIX-G   | Sedang   | Rendah (backward compatible) |
| FIX-H   | Kecil    | Rendah         |

Phase FIX-D adalah yang paling besar karena melibatkan rewrite
20 offline candidates dari ULANZI-specific menjadi template generik,
plus penyesuaian semua test assertions yang referensi konten ULANZI.
