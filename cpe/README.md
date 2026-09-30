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

- **Phase 0 (Foundation & Project Scaffold)**: Implemented & Unit-tested (12 tests passing).
- **Phase 1 (Script Generation Adapter & Content Strategist)**: Implemented & Unit-tested (6 tests passing). Default provider: Gemini 3.8 Flash High with zero-ownership guardrails for unpossessed products.
- **Phase 2 (Voice Synthesis & Asset Gathering with Provenance)**: Implemented & Unit-tested (6 tests passing). Default voice: OpenAI TTS (`gpt-4o-mini-tts`). Provenance model enforces SHA256 checksums and `requires_review` holds for platform assets.
- **Phase 3 (Renderer & Automated QC Pipeline)**: Implemented & Unit-tested (4 tests passing). Generates 1080x1920 (9:16) MP4 video via local FFmpeg, enforces disclosure overlay, and validates against 9 automated QC gates.
- **Phase 4 (Storage, Manifest Builder & Human QC)**: Implemented & Unit-tested (5 tests passing). Stores artifacts to local FS, builds manifests passing Affiliate Engine `validateAssetManifest`, and dispatches interactive Telegram QC with Approve/Reject/Regenerate.
- **Phase 5 (n8n Orchestration & E2E Integration)**: Implemented, Unit-tested (2 tests passing), and E2E verified against live Affiliate Engine Fastify API and PostgreSQL. Workflow `a7-content-production-pipeline.json` dispatches `cpe/src/cli/run-pipeline.ts`, produces champion 9:16 video, and submits 202 Accepted production results creating production stage content version.
- **Phase 6 (Video Generation Provider & AUTO_AI Mode)**: Implemented & Unit-tested (6 tests passing). Pluggable video provider interface implemented with VeoVideoAdapter (Google Veo) and DisabledVideoAdapter. AUTO_AI mode operational with automated mid-execution runtime fallback to ASSISTED_AI preserving completed script, voice audio, and assets upon quota exhaustion or API failure.
- **Phase 7 (Hardening, Failure Matrix & Complete Verification)**: Implemented & Unit-tested (8 tests passing). Comprehensive validation across all 19 Failure Matrix scenarios (preflight downgrades, mid-pipeline runtime fallbacks, quota exhaustion, asset corruption handling, blocking QC failure detection, deterministic retry/regenerate job identity segregation, and granular cost summary tracking).
- **FLOW_MANUAL Implementation & Guide**: Implemented & Unit-tested (3 dedicated test files, 12 new tests passing). Added `FlowPackageBuilder` (`cpe/src/flow/flow-package-builder.ts`), `FlowVideoIngestion` (`cpe/src/flow/flow-ingestion.ts`), phased CLI runner support (`--phase prepare|finalize`), and full operator guide (`cpe/docs/flow-manual-guide.md`).
- **TypeScript**: Strict compilation verified (`cpe/tsconfig.json` & root `tsconfig.json` 0 errors).
- **Overall Test Suite**: 29 test files, 134 tests passing (100% PASS).
