# Content Production Engine (CPE) v0.2

CPE is a stateless media execution subsystem decoupled from the Affiliate Engine. It executes production jobs according to approved content briefs and returns compliant media artifacts.

## Architecture Overview

- **Affiliate Engine** remains the single system of record for all business state (`content_version`, `work_item`, `asset_manifest`, audit trail).
- **n8n** orchestrates workflows: claims work items, invokes CPE stages, handles human interaction via Telegram, and submits final production results.
- **CPE Runtime** is a stateless media executor that coordinates script generation, voice synthesis, asset acquisition, video generation/rendering, and automated QC.
- **Storage** holds binary assets, rendered videos, and checksums.

```
Affiliate Engine (System of Record)
       |
       | HTTP API
       v
n8n (Orchestrator)
       |
       | CLI / function execution
       v
CPE Runtime (Stateless Media Executor)
       |
       v
Storage (local-fs / S3)
```

## Production Modes

1. **FLOW_MANUAL (DEFAULT MVP Production Mode)**:
   Brief -> Content Strategy -> Candidate scripts (2-3) -> Champion script -> Asset gathering -> Voice synthesis -> Complete `FlowProductionPackage` (champion script, Flow prompt, scene plan, asset requirements, disclosure, production instructions) -> Operator generates in Google Flow UI manually (Zero UI automation) -> Downloads MP4 -> hands MP4 back to CPE -> Ingestion -> Render/Finalize (disclosure `#afiliasi` overlay + audio sync) -> Automated QC (9 gates) -> Human QC (Telegram) -> Artifact manifest -> Production result.
   *FLOW_MANUAL is the primary production path for MVP, not an emergency fallback.*
2. **AUTO_AI (Pluggable Cloud API - Temporarily Paused for MVP)**:
   Brief -> Strategy -> Candidate scripts -> Champion script -> Voice synthesis -> Cloud video generation via Google Veo 3.1 API -> Rendering -> QC.
   *Preserved as an architectural pluggable capability in the codebase without deletion, but paused in operational config for current MVP runs so no Gemini/Veo API key is required.*
3. **ASSISTED_AI (Fallback 1)**:
   AI script + AI voice + static assets assembled into a slideshow video via FFmpeg. Baseline fallback mode if operator is unavailable or Flow manual generation is aborted.
4. **HUMAN (Fallback 2)**:
   Brief and script specifications generated for manual video production by a creator/operator.

## Provider Registry (`cpe/config/providers.yaml`)

Configuration maintains static provider declarations (`capability`, `enabled`, `priority`, adapter settings). Runtime availability (`available`, `degraded`, `quota_exhausted`, `rate_limited`, `disabled`, `unavailable`) is determined dynamically by each provider adapter's `checkAvailability()` method.

For the MVP operational run, `video.enabled` is configured to `false` (or paused) so the system does not require external Gemini/Veo API keys. The `VeoVideoAdapter` (Google Veo 3.1) remains intact in the codebase as a pluggable capability.

```yaml
providers:
  script:
    enabled: true
    priority: [gemini]
    adapters:
      gemini:
        model: gemini-3.8-flash-high
        capability: script
  voice:
    enabled: true
    priority: [openai-tts]
    adapters:
      openai-tts:
        model: gpt-4o-mini-tts
        voice: coral
  video:
    enabled: false  # Paused for MVP; pluggable Veo 3.1 adapter preserved in codebase
    priority: [google-veo]
    adapters:
      google-veo:
        model: veo-3.1-generate-preview
```

## Production Router

The Production Router evaluates provider operational readiness and directs the execution path:
- **Default Path**: `FLOW_MANUAL` is the default requested mode for MVP.
- **Pre-flight Routing**: Evaluates required providers prior to execution start. Resolves `FLOW_MANUAL` (requires script, voice, renderer; video generation is performed manually in Google Flow UI by the operator). Downgrades gracefully: `FLOW_MANUAL` -> `ASSISTED_AI` -> `HUMAN`. (When `AUTO_AI` is enabled in future, it downgrades to `FLOW_MANUAL`).
- **Runtime Failure Fallback**: If an operator aborts/times out on the Flow manual step, or a provider fails mid-execution, re-routes remaining stages to a lower mode while strictly preserving previously completed artifacts (script, voice audio, Flow package).

## Verification Status

- **Phase 0 (Foundation & Project Scaffold)**: Implemented & Unit-tested.
- **Phase 1 (Script Generation Adapter & Content Strategist)**: Implemented & Unit-tested.
- **Phase 2 (Voice Synthesis & Asset Gathering with Provenance)**: Implemented & Unit-tested.
- **Phase 3 (Renderer & Automated QC Pipeline)**: Implemented & Unit-tested. 9 automated QC gates with ffprobe audio stream inspection.
- **Phase 4 (Storage, Manifest Builder & Human QC)**: Implemented & Unit-tested. Telegram QC review, valid asset manifests.
- **Phase 5 (n8n Orchestration & E2E Integration)**: Implemented & E2E verified against live Fastify API & PostgreSQL.
- **Phase 6 (Video Generation Provider & AUTO_AI Mode)**: Implemented & Unit-tested. Pluggable Veo 3.1 capability with runtime fallback.
- **Phase 7 (Hardening & Failure Matrix)**: Implemented & Unit-tested across all 19 Failure Matrix scenarios.
- **Phase 2A (Critical Bug Fixes & Hardening)**: Fixed Human QC dead ternary, replaced hardcoded Auto QC audio check with dynamic ffprobe stream inspection, DRY strategy input refactoring, and strict compliance fallback.
- **Phase 2B (Product Truth Assembler & Claim Validator)**: Structured factual summary extraction from PostgreSQL; active scanning and rejection of false first-person ownership, brand misrepresentations, and unverified pricing claims.
- **Phase 2C (Multi-Angle Creative Engine)**: Generation of 15–20 candidates across 10 angle taxonomy, Jaccard token similarity deduplication (< 0.65), quality gating to >=10 unique variations, and multi-factor champion ranking.
- **Phase 2D (Reference Asset System)**: Strict binary image magic bytes verification (JPEG/PNG/WEBP), prevention of fake text files, and deterministic FFmpeg 1080x1080 card fallback.
- **Phase 2E (Self-Contained Package & Ergonomic Delivery)**: Fully portable package workspace (`assets/`, `audio/`, `prompt.txt`, `manifest.json`, `production-instructions.txt`), and ergonomic CLI runner (`npm run cpe:prepare` & `npm run cpe:finalize`).
- **Phase 2F (E2E Verification & Documentation)**: End-to-end verified with live package preparation and finalization.
- **Phase FIX-A to FIX-H (Post-Phase 2 Review Remediation)**: Comprehensive remediation of all review findings:
  - FIX-A: Integrated CPE and root TypeScript compilation (`npm run typecheck`).
  - FIX-B: Physically burned `#afiliasi` visual disclosure overlay using FFmpeg `drawtext` filter with dark contrast border.
  - FIX-C: Hardened Auto QC audio stream verification; ffprobe failure or missing audio stream strictly fails gate without silent bypass.
  - FIX-D: Product-agnostic 20 offline script candidates with dynamic token/audio cost summary and candidate count tracking.
  - FIX-E: Corrected superlative regex typo (`sejagad`), synchronized 10-angle creative taxonomy across assembler and creative engine, and clarified in-memory truth assembly.
  - FIX-F: Full GIF magic bytes (`47 49 46 38`) support, eliminated dead regex code in `ContentStrategist`, and structured warning logging across all catch blocks.
  - FIX-G: Integrated `FileIdempotencyStore` for pipeline duplicate execution enforcement across prepare, finalize, and full runs.
  - FIX-H: Complete documentation update and 8-point verification checklist passed.
- **TypeScript**: Strict compilation verified (`cpe/tsconfig.json` & root `tsconfig.json` 0 errors).
- **Overall Test Suite**: 32 test files, 159 tests passing (100% PASS).
