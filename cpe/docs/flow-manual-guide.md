# FLOW_MANUAL Operator & Implementation Guide

This guide documents the **FLOW_MANUAL** production mode in the Content Production Engine (CPE) v0.2.

`FLOW_MANUAL` is the **default primary production mode** for MVP. It combines automated content strategy, script generation, and voice synthesis with manual video generation in the Google Flow UI by a human operator, followed by automated ingestion, overlay rendering, quality control, and manifest submission.

---

## 1. Architecture & Workflow

```
[Affiliate Engine / n8n]
         │
         ▼
Phase 1: CPE Prepare Stage (`--phase prepare`)
  ├── Content Strategy & Champion Script (Gemini 3.8 Flash High)
  ├── Voiceover Audio Synthesis (OpenAI TTS)
  ├── Static Product Asset Gathering & Provenance Check
  └── Assemble & Export Flow Production Package (`flow-package.json`)
         │
         ▼ (status: awaiting_manual_generation)
[Human Operator in Google Flow UI]
  ├── Reads `flow_prompt` and `production_instructions`
  ├── Pastes prompt into Google Flow UI (Zero UI Automation)
  ├── Verifies 9:16 vertical framing, motion style, duration
  ├── Generates video and previews
  └── Downloads MP4 to disk (e.g. `cpe/output/flow-downloads/video.mp4`)
         │
         ▼
Phase 2: CPE Finalize Stage (`--phase finalize --video-path <path>`)
  ├── Flow Video Ingestion (Container/Codec probe via ffprobe + SHA256)
  ├── FFmpeg Overlay Rendering (Burns `#afiliasi` disclosure + syncs audio)
  ├── Automated QC Pipeline (9 Gates: resolution, duration, disclosure, audio, sha256)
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
Runs strategy, script generation, voice synthesis, asset gathering, and generates the Flow production package:
```bash
node cpe/dist/cli/run-pipeline.js \
  --phase prepare \
  --content-version-id <UUID> \
  --content-id <UUID> \
  --account-id <UUID> \
  --product-name "ULANZI MT-44"
```
Output:
- Job status: `flow_package_ready` / `awaiting_manual_generation`.
- `FlowProductionPackage` exported to `artifacts/flow-packages/`.

### Phase 2: Finalize Stage
Ingests the manual MP4 downloaded from Google Flow, renders `#afiliasi` overlay, runs Auto QC, human review, and submits manifest:
```bash
node cpe/dist/cli/run-pipeline.js \
  --phase finalize \
  --video-path /path/to/downloaded-flow-video.mp4 \
  --content-version-id <UUID> \
  --content-id <UUID> \
  --account-id <UUID> \
  --product-name "ULANZI MT-44" \
  --submit true
```

### Combined / Streamlined End-to-End
When an operator already has the video path:
```bash
node cpe/dist/cli/run-pipeline.js \
  --mode flow_manual \
  --video-path /path/to/downloaded-flow-video.mp4 \
  --content-version-id <UUID> \
  --content-id <UUID> \
  --account-id <UUID> \
  --product-name "ULANZI MT-44" \
  --submit true
```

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
