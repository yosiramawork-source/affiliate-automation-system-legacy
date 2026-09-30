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

1. **AUTO_AI**: Brief -> Strategy -> Candidate scripts (2-3) -> Champion script -> Asset gathering -> Voice synthesis -> AI video generation -> Rendering -> Automated QC -> Human QC -> Artifact manifest.
2. **ASSISTED_AI**: AI script + AI voice + static assets assembled into a slideshow video via FFMPEG. Baseline production mode when video generation provider is unavailable.
3. **HUMAN**: Brief and script specifications generated for manual video production by a creator/operator.

## Provider Registry (`cpe/config/providers.yaml`)

Configuration maintains static provider declarations (`capability`, `enabled`, `priority`, adapter settings). Runtime availability (`available`, `degraded`, `quota_exhausted`, `rate_limited`, `disabled`, `unavailable`) is determined dynamically by each provider adapter's `checkAvailability()` method.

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
    enabled: true
    priority: [google-veo]
    adapters:
      google-veo:
        model: veo-3.1-generate-preview
```

## Production Router

The Production Router evaluates provider operational readiness and directs the execution path:
- **Pre-flight Routing**: Evaluates all required providers prior to execution start. Downgrades gracefully: `AUTO_AI` -> `ASSISTED_AI` -> `HUMAN`.
- **Runtime Failure Fallback**: If a provider fails mid-execution (e.g. rate limit, quota exhaustion), re-routes remaining stages to a lower mode while strictly preserving previously completed artifacts (e.g. script, voice audio).

## Verification Status

- **Phase 0 (Foundation & Project Scaffold)**: Implemented & Unit-tested (12 tests passing).
- **Phase 1 (Script Generation Adapter & Content Strategist)**: Implemented & Unit-tested (6 tests passing). Default provider: Gemini 3.8 Flash High with zero-ownership guardrails for unpossessed products.
- **Phase 2 (Voice Synthesis & Asset Gathering with Provenance)**: Implemented & Unit-tested (6 tests passing). Default voice: OpenAI TTS (`gpt-4o-mini-tts`). Provenance model enforces SHA256 checksums and `requires_review` holds for platform assets.
- **Phase 3 (Renderer & Automated QC Pipeline)**: Implemented & Unit-tested (4 tests passing). Generates 1080x1920 (9:16) MP4 video via local FFmpeg, enforces disclosure overlay, and validates against 9 automated QC gates.
- **Phase 4 (Storage, Manifest Builder & Human QC)**: Implemented & Unit-tested (5 tests passing). Stores artifacts to local FS, builds manifests passing Affiliate Engine `validateAssetManifest`, and dispatches interactive Telegram QC with Approve/Reject/Regenerate.
- **Phase 5 (n8n Orchestration & E2E Integration)**: Implemented, Unit-tested (2 tests passing), and E2E verified against live Affiliate Engine Fastify API and PostgreSQL. Workflow `a7-content-production-pipeline.json` dispatches `cpe/src/cli/run-pipeline.ts`, produces champion 9:16 video, and submits 202 Accepted production results creating production stage content version.
- **Phase 6 (Video Generation Provider & AUTO_AI Mode)**: Implemented & Unit-tested (6 tests passing). Pluggable video provider interface implemented with VeoVideoAdapter (Google Veo) and DisabledVideoAdapter. AUTO_AI mode operational with automated mid-execution runtime fallback to ASSISTED_AI preserving completed script, voice audio, and assets upon quota exhaustion or API failure.
- **Phase 7 (Hardening, Failure Matrix & Complete Verification)**: Implemented & Unit-tested (8 tests passing). Comprehensive validation across all 19 Failure Matrix scenarios (preflight downgrades, mid-pipeline runtime fallbacks, quota exhaustion, asset corruption handling, blocking QC failure detection, deterministic retry/regenerate job identity segregation, and granular cost summary tracking).
- **TypeScript**: Strict compilation verified (`cpe/tsconfig.json` & root `tsconfig.json` 0 errors).
- **Overall Test Suite**: 26 test files, 122 tests passing (100% PASS).
