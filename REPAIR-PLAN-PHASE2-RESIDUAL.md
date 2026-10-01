# REPAIR PLAN: Sisa Temuan Review Phase 2 FIX-A–FIX-H

Sumber: Review independen kesesuaian implementasi terhadap
`IMPLEMENTATION-PLAN-PHASE2-FIXES.md`, 1 Oktober 2026.

Dari 14 temuan asli, 12 sudah SESUAI. Plan ini menangani 4 sisa
temuan SEBAGIAN + 1 temuan baru yang ditemukan saat review.

---

## PRINSIP EKSEKUSI

1. Satu phase: IMPLEMENT → TEST → VERIFY → COMMIT
2. Checkpoint: `npm run typecheck && npm run test && npm run build` exit 0
3. Tidak ada redesign — hanya menutup gap terhadap plan yang sudah disetujui
4. Git commit dan push dilakukan oleh user secara manual

---

## PHASE REPAIR-1: Asset Label Generik (sisa C-6)

### Konteks
Plan FIX-D poin 4 meminta fallback asset labels diganti dari
tripod-specific ke label generik. Implementasi melewatkan ini.

### Perubahan

**File: `cpe/src/adapters/asset/product-asset-gatherer.ts`**
- Line 151: ganti array labels
  DARI: `["front-view", "extendable-feature", "vlogging-stability"]`
  MENJADI: `["product-main", "product-detail", "product-lifestyle"]`

### Verification
- `npm run typecheck && npm run test && npm run build` → exit 0
- Grep: `grep -rn "extendable-feature\|vlogging-stability" cpe/src/` → 0 results

---

## PHASE REPAIR-2: permissible_angles Filtering (sisa C-13)

### Konteks
Plan FIX-E poin 3 meminta MultiAngleEngine memfilter candidate
berdasarkan `truth.permissible_angles`. Nama angle sudah disinkronkan,
tapi filtering belum diimplementasi.

### Perubahan

**File: `cpe/src/creative/multi-angle-engine.ts`**
- Di method `processCandidates()`, di step 2 (Deduplication & Diversity
  Filtering), tambahkan check sebelum loop deduplication:

  ```
  // Filter by permissible angles if specified
  let filteredValidated = validated;
  if (truth.permissible_angles && truth.permissible_angles.length > 0) {
    filteredValidated = validated.filter((cand) => {
      const angle = (cand.quality_signals.angle_category || "").toLowerCase();
      return truth.permissible_angles.includes(angle);
    });
    // Fall back to full set if filtering eliminates all candidates
    if (filteredValidated.length === 0) {
      filteredValidated = validated;
    }
  }
  ```

- Ganti `for (const cand of validated)` menjadi `for (const cand of filteredValidated)`
  di loop deduplication (line 151).

### Verification
- Tambah test di `test/cpe-product-truth-assembler.test.ts` atau file baru:
  - Test: jika `truth.permissible_angles` hanya berisi 3 angle,
    candidates di luar 3 angle tersebut di-filter
  - Test: jika `permissible_angles` kosong, semua candidates dipertahankan
  - Test: jika filtering menghapus semua, fallback ke full set
- `npm run typecheck && npm run test && npm run build` → exit 0

---

## PHASE REPAIR-3: CLI productName Wajib (sisa C-6)

### Konteks
Plan FIX-D poin 2 meminta CLI menampilkan error dan exit(1) jika
productName tidak tersedia dari semua sumber. Implementasi saat ini
menggunakan default "Sample Product".

### Perubahan

**File: `cpe/src/cli/run-pipeline.ts`**
- Lines 90-96: hapus default fallback "Sample Product"
  DARI:
  ```
  const productName =
    args["product-name"] ||
    packageData.product_name ||
    inputFileData.brief?.product_name ||
    inputFileData.product_name ||
    process.env.CPE_PRODUCT_NAME ||
    "Sample Product";
  ```
  MENJADI:
  ```
  const productName =
    args["product-name"] ||
    packageData.product_name ||
    inputFileData.brief?.product_name ||
    inputFileData.product_name ||
    process.env.CPE_PRODUCT_NAME;

  if (!productName) {
    console.error(
      JSON.stringify({
        error: "Missing required parameter: --product-name (or via --input / --package / CPE_PRODUCT_NAME env)"
      })
    );
    process.exit(1);
  }
  ```

### Dampak pada test
- Test yang menjalankan CLI tanpa --product-name mungkin perlu
  disesuaikan. Periksa apakah ada test yang bergantung pada
  default "Sample Product".
- Jika ada, tambahkan --product-name eksplisit ke test tersebut.

### Verification
- Jalankan CLI tanpa --product-name → exit code 1 dengan error message
- Jalankan CLI dengan --product-name → exit code 0
- `npm run typecheck && npm run test && npm run build` → exit 0

---

## PHASE REPAIR-4: Structured Warning di Idempotency Store (temuan baru)

### Konteks
FIX-F menghapus semua empty catch blocks di codebase lama.
File baru `idempotency-store.ts` (FIX-G) memperkenalkan 1 bare
catch block baru di `readStore()` line 37 tanpa logging.

### Perubahan

**File: `cpe/src/pipeline/idempotency-store.ts`**
- Line 37: tambah warning logging
  DARI:
  ```
  } catch {
    return {};
  }
  ```
  MENJADI:
  ```
  } catch (err) {
    console.warn(
      `[CPE][IdempotencyStore] Failed to parse store at ${this.storePath}: ${err instanceof Error ? err.message : String(err)}`
    );
    return {};
  }
  ```

### Verification
- `grep -rn "catch {" cpe/src/ --include="*.ts"` → 0 results
- `npm run typecheck && npm run test && npm run build` → exit 0

---

## PHASE REPAIR-5: Dynamic Cost Estimate di Online TTS Path (sisa C-7)

### Konteks
Offline TTS path sudah menghitung cost_estimate secara dinamis
(`text.length / 1000 * 0.015`). Online path masih mengembalikan
hardcoded `0.015` yang tidak proporsional terhadap panjang teks.

### Perubahan

**File: `cpe/src/adapters/voice/openai-tts-adapter.ts`**
- Line 136: ganti hardcoded cost_estimate
  DARI: `cost_estimate: 0.015 // Typical TTS cost estimate`
  MENJADI: `cost_estimate: Number(((input.script_text.length / 1000) * 0.015).toFixed(4)) || 0.001`

### Verification
- `npm run typecheck && npm run test && npm run build` → exit 0

---

## RINGKASAN URUTAN EKSEKUSI

```
REPAIR-1: Asset Label Generik ─────── [sisa C-6, LOW]
    │  1 file, 1 line change
    ▼
REPAIR-2: permissible_angles Filter ─ [sisa C-13, MEDIUM]
    │  1 file + 1 test, ~15 lines
    ▼
REPAIR-3: CLI productName Wajib ───── [sisa C-6, LOW]
    │  1 file, ~10 lines
    ▼
REPAIR-4: Idempotency Store Logging ─ [temuan baru, LOW]
    │  1 file, 3 lines
    ▼
REPAIR-5: Online TTS Cost Estimate ── [sisa C-7, LOW]
    │  1 file, 1 line
    ▼
VERIFY: npm run typecheck && npm run test && npm run build
        + grep audits (catch, labels, dead code)
    ▼
   DONE
```

---

## ESTIMASI EFFORT

| Phase    | Estimasi | Risiko Regresi |
|----------|----------|----------------|
| REPAIR-1 | Trivial  | Rendah         |
| REPAIR-2 | Kecil    | Sedang (test filtering behavior baru) |
| REPAIR-3 | Kecil    | Sedang (test CLI tanpa product-name)  |
| REPAIR-4 | Trivial  | Rendah         |
| REPAIR-5 | Trivial  | Rendah         |

Total: ~30 menit implementasi + testing.

---

## MAPPING TEMUAN → REPAIR PHASE

| Temuan Asli | Sisa Dari  | Repair Phase | Deskripsi                     |
|-------------|------------|--------------|-------------------------------|
| C-6         | FIX-D      | REPAIR-1     | Asset labels generik          |
| C-13        | FIX-E      | REPAIR-2     | permissible_angles filtering  |
| C-6         | FIX-D      | REPAIR-3     | CLI productName wajib         |
| (baru)      | FIX-G      | REPAIR-4     | Bare catch di idempotency     |
| C-7         | FIX-D      | REPAIR-5     | Online TTS cost dinamis       |

---

## KONDISI SELESAI

Setelah seluruh REPAIR-1 s/d REPAIR-5:
1. `npm run typecheck && npm run test && npm run build` → exit 0
2. `grep -rn "extendable-feature\|vlogging-stability" cpe/src/` → 0 results
3. `grep -rn "catch {" cpe/src/ --include="*.ts"` → 0 results
4. CLI tanpa --product-name → exit 1 dengan error message
5. permissible_angles filtering terverifikasi oleh test baru
6. Working tree clean setelah commit
