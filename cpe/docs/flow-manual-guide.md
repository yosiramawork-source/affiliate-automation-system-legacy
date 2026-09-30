# FLOW_MANUAL Operator & Implementation Guide

This guide documents the **FLOW_MANUAL** production mode in the Content Production Engine (CPE) v0.2.

`FLOW_MANUAL` is the **default primary production mode** for MVP. It combines automated content strategy, multi-angle script generation, and voice synthesis with manual video generation in the Google Flow UI by a human operator, followed by automated ingestion, overlay rendering, quality control, and manifest submission.

---

## 1. Architecture & Workflow

```
[Affiliate Engine / n8n]
         │
         ▼
Phase 1: CPE Prepare Stage (`npm run cpe:prepare` / `--phase prepare`)
  ├── Product Truth Assembly (Extract pricing, specs, selling signals from DB)
  ├── Multi-Angle Creative Engine (15–20 candidates across 10 angle taxonomy)
  ├── Deduplication & Quality Gating (Jaccard token similarity < 0.65)
  ├── Claim Validation & Scoring (Enforce no-false-ownership, truthful pricing)
  ├── Champion Selection & Voiceover Synthesis (OpenAI TTS)
  ├── Visual Asset Gathering (Validation of JPEG/PNG binary magic bytes)
  └── Self-Contained Flow Package Generation (`cpe/output/flow-packages/<job_id>/`)
         │
         ▼ (status: awaiting_manual_generation)
[Human Operator in Google Flow UI]
  ├── Reads `prompt.txt` (clean, ready-to-paste generative prompt)
  ├── Pastes prompt into Google Flow UI (https://labs.google/flow)
  ├── (Optional) Uploads reference images from `assets/` subfolder
  ├── Sets 9:16 vertical portrait format and ~15s–25s duration
  ├── Clicks 'Generate' (Veo 3.1) and verifies visual output
  └── Downloads rendered MP4 to disk
         │
         ▼
Phase 2: CPE Finalize Stage (`npm run cpe:finalize -- --package="<path>" --video="<path>"`)
  ├── Package Auto-Detection (Reads script and voice from package, no re-synthesis)
  ├── Flow Video Ingestion (Container/Codec probe via ffprobe + SHA256)
  ├── FFmpeg Overlay Rendering (Burns `#afiliasi` disclosure + syncs voiceover audio)
  ├── Automated QC Pipeline (9 Gates: resolution, duration, disclosure, audio stream via ffprobe, sha256)
  ├── Storage Persistence (`storage_key`, SHA256 verified)
  ├── Telegram Human QC Review Notification (Approve / Reject / Regenerate)
  └── Affiliate Engine Manifest Submission (`sourceType: assisted_production`)
```

---

## 2. Flow Production Package Structure

The package is serialized to `artifacts/flow-packages/flow-pkg-<contentVersionId>-att<attempt>.json` and contains:

```json
{
  "package_id": "flow-pkg-ver-123_att1",
  "job_id": "job_ver-123_att1",
  "content_version_id": "ver-123",
  "product_name": "ULANZI MT-44",
  "champion_script": {
    "script_text": "...",
    "hook_line": "...",
    "cta_text": "...",
    "estimated_duration_sec": 17,
    "disclosure_text": "#afiliasi"
  },
  "flow_prompt": {
    "prompt_text": "9:16 vertical aspect ratio, ultra-high definition cinematic commercial...",
    "negative_prompt": "blurry, low quality, distorted, horizontal, amateur",
    "aspect_ratio": "9:16",
    "duration_seconds": 8
  },
  "scene_plan": [
    {
      "scene_number": 1,
      "description": "Dynamic opening hook establishing product form factor",
      "visual_cues": "Crisp studio lighting, vertical TikTok framing",
      "voiceover_snippet": "...",
      "duration_sec": 5
    }
  ],
  "asset_requirements": [
    {
      "asset_type": "product_image",
      "description": "Product front view reference",
      "source_reference": "platform://product-catalog/...",
      "sha256": "..."
    }
  ],
  "production_instructions": [
    {
      "step_number": 1,
      "instruction": "Open Google Flow workspace.",
      "ui_target": "https://flow.google.com/studio"
    },
    {
      "step_number": 2,
      "instruction": "Set canvas aspect ratio to 9:16 (vertical).",
      "ui_target": "Project Settings -> Aspect Ratio"
    },
    {
      "step_number": 3,
      "instruction": "Copy prompt_text into prompt input box.",
      "ui_target": "Generation Prompt Box"
    },
    {
      "step_number": 4,
      "instruction": "Generate video preview and verify visual quality.",
      "ui_target": "Generate Button"
    },
    {
      "step_number": 5,
      "instruction": "Download final generated MP4 file to local storage.",
      "ui_target": "Download Menu -> MP4 (1080p)"
    }
  ]
}
```

---

## 3. CLI Usage

### Phase 1: Prepare Stage
Runs strategy, script generation, voice synthesis, asset gathering, and generates the self-contained package folder:
```bash
npm run cpe:prepare -- \
  --content-version-id=a577923d-add9-4a82-afdf-aafc71f2008f \
  --content-id=7993e488-e672-446d-bf51-bae960f67b39 \
  --account-id=78ad3d9b-13fc-4125-a5ce-6f5475352652 \
  --product-name="Wireless Earbuds Pro"
```
Output:
- Job status: `flow_package_ready` / `awaiting_manual_generation`.
- Package folder created at `cpe/output/flow-packages/<job_id>/` with `assets/`, `audio/`, `prompt.txt`, `flow-production-package.json`, `manifest.json`, and `production-instructions.txt`.

### Phase 2: Finalize Stage
Ingests the manual MP4 downloaded from Google Flow, burns `#afiliasi` visual overlay via FFmpeg `drawtext`, runs Auto QC (with strict ffprobe real audio stream check), human review, and submits manifest:
```bash
npm run cpe:finalize -- \
  --package="cpe/output/flow-packages/job_a577923d-add9-4a82-afdf-aafc71f2008f_att1" \
  --video="path/to/downloaded-video.mp4" \
  --submit=true
```
*(The `--package` parameter automatically loads all context, voiceover, and script from the package, avoiding re-synthesis).*

---

## 4. Quality Control & Governance

- **Auto QC (9 Gates)**:
  1. `file_exists`: Output MP4 exists on filesystem.
  2. `content_type_valid`: MIME type is `video/mp4`.
  3. `byte_size_valid`: File size between 1 KB and 100 MB.
  4. `duration_valid`: Duration between 15s and 60s.
  5. `resolution_valid`: Strictly 1080x1920 (9:16 aspect ratio).
  6. `audio_present`: AAC audio track synchronized.
  7. `disclosure_present`: `#afiliasi` overlay present on bottom third.
  8. `sha256_verified`: Artifact hash matches storage record.
  9. `render_integrity`: FFmpeg container integrity check passes.

- **Human QC (Telegram Review)**:
  - Interactive notification sent to Telegram reviewer with video preview stream link.
  - Operator actions: **Approve**, **Reject**, or **Regenerate**.

- **Asset Manifest**:
  - Validated against Affiliate Engine's `validateAssetManifest`.
  - Artifact source marked as `assisted_production`.
