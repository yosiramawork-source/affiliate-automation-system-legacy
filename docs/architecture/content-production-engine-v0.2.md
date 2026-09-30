# Content Production Engine v0.2 — Design Document

## A. Architecture

CPE adalah subsistem eksekusi media yang terpisah dari Affiliate Engine.

Affiliate Engine tetap satu-satunya system-of-record untuk business state. CPE tidak menyimpan business state. CPE mengeksekusi production job dan mengembalikan artifact melalui kontrak yang sudah ada.

Sesuai Master Design v0.2 Section 6.4:
- Input ke production selalu sama (approved script/content package).
- Output dari production selalu konsisten (asset manifest, content version, validation result, rights metadata, failure reason).
- Production mode boundary: human, assisted, automated (future).

CPE v0.2 menambahkan AUTO_AI sebagai varian dari "assisted" yang memaksimalkan otomasi tetapi tetap mematuhi contract existing.

### Hierarchy

```
Affiliate Engine (System of Record)
  content_version, work_item, asset_manifest, activity_log
  Business state, validation, idempotency, audit
      |
      | HTTP API (existing contracts only)
      |   POST .../production-results
      |   GET work-item payload (via claim)
      |
n8n (Orchestrator)
  claim work_item, invoke CPE stages, route by provider,
  trigger human QC, submit production result, ACK work item
      |
      | Function/CLI invocation
      |
CPE Runtime (Stateless Media Executor)
  Production Router, Provider Adapters, Renderer,
  QC Pipeline, Artifact Builder
      |
      | File I/O
      |
Object Storage (local-fs / S3 / R2)
  Binary assets, rendered video, checksums
```

Hubungan bersifat unidirectional:
- Affiliate Engine tidak mengetahui CPE ada.
- n8n memanggil CPE, bukan sebaliknya.
- CPE tidak memanggil Affiliate Engine; n8n yang menyerahkan hasil.
- CPE tidak melakukan SQL terhadap database Affiliate Engine.

---

## B. Component Diagram

```
n8n Workflow: Content Production Pipeline
  |
  +-- [1. Claim work_item]
  |     consumer: workflow.production.ContentProduction
  |     extract: content_version_id, production_mode, brief, script,
  |              audience, disclosures, research context
  |
  +-- [2. Production Router]
  |     query provider registry (config file)
  |     evaluate state/quota per provider
  |     resolve production_mode -> resolved_mode
  |     emit: routed_plan
  |
  +-- [3. Script Stage]  (skipped if mode=HUMAN)
  |     ScriptProvider.generateStrategy()
  |     ScriptProvider.generateCandidates() -> 2-3 internal
  |     ScriptProvider.selectChampion() -> 1 winner
  |     emit: champion_script
  |
  +-- [4. Asset Stage]  (skipped if mode=HUMAN)
  |     AssetProvider.gatherProductAssets()
  |     AssetProvider.generateSupportVisual()  (if provider available)
  |     tag provenance per asset
  |     guardrail: hold requires_review assets
  |     emit: asset_collection[]
  |
  +-- [5. Voice Stage]  (skipped if mode=HUMAN)
  |     VoiceProvider.synthesize(champion_script)
  |     emit: audio_artifact
  |
  +-- [6. Video Stage]
  |     IF resolved_mode=AUTO_AI AND video_provider available:
  |       VideoGenerationProvider.generate()
  |     ELSE IF resolved_mode=ASSISTED_AI:
  |       Renderer.assembleSlideshow(assets, audio, subs, disclosure)
  |     ELSE (HUMAN):
  |       send production brief to operator
  |       wait for upload
  |     emit: draft_video_artifact
  |
  +-- [7. Render Stage]  (finalization, all modes)
  |     Renderer.finalize(draft, disclosure_overlay, output_spec)
  |     Renderer.checksum(sha256)
  |     emit: rendered_artifact
  |
  +-- [8. Upload Stage]
  |     StorageAdapter.upload()
  |     StorageAdapter.verify(sha256)
  |     emit: storage_receipt
  |
  +-- [9. Automated QC]
  |     validate: file, type, size, duration, resolution,
  |               audio, disclosure, sha256, render integrity
  |     IF fail: remediate or escalate
  |     emit: auto_qc_result
  |
  +-- [10. Human QC]
  |      send draft + metadata to Telegram
  |      wait for Approve / Reject
  |      IF reject: re-script or abort
  |      emit: human_qc_result
  |
  +-- [11. Artifact Manifest Builder]
  |      assemble assetManifest[] (per existing contract)
  |      assemble productionValidation{}
  |      emit: production_result_payload
  |
  +-- [12. Submit to Affiliate Engine]
         POST /v1/commands/content-versions/{newId}/production-results
         ACK work_item
```

---

## C. Responsibility Boundaries

| Affiliate Engine | n8n | CPE Runtime |
|---|---|---|
| business state | orchestration | media execution |
| state transitions | claim/ack work items | script generation |
| validation/idempotency | invoke CPE stages | asset gathering |
| audit trail | route by provider state | voice synthesis |
| asset manifest storage | timeout management | video generation |
| domain rules | retry/fallback flow | rendering |
| account scoping | trigger human QC | checksum/manifest |
| production mode enum ("assisted"\|"human") | submit results | automated QC |
| | correlation tracking | provider adapters |

Rules:
- CPE does NOT perform SQL against Affiliate Engine database.
- CPE does NOT store business state.
- n8n does NOT contain business rules (validation, state machine).
- Affiliate Engine does NOT know which provider CPE uses.
- Affiliate Engine production_mode enum remains `"assisted"` | `"human"`. CPE internal modes (AUTO_AI, ASSISTED_AI, HUMAN) map to these at the submission boundary.

---

## D. Production Router

Production Router is the first decision layer after work_item claim.

### Input

```
requested_mode:     "auto_ai" | "assisted_ai" | "human"
provider_registry:  (from config file)
  [{
    capability:      "script" | "voice" | "video" | "image" | "renderer"
    provider_id:     string
    state:           "available" | "degraded" | "quota_exhausted"
                     | "rate_limited" | "disabled" | "unavailable"
    quota_remaining: number | null
    cost_per_unit:   number | null
  }]
fallback_policy:
  auto_ai_fallback:     "assisted_ai"
  assisted_ai_fallback: "human"
  human_fallback:       null  (terminal)
task_type:           "champion_video"
```

### Decision Logic

1. IF `requested_mode == "auto_ai"`:
   - required = [script, voice, video, renderer]
   - IF ALL required state IN (available, degraded): → proceed AUTO_AI
   - ELSE IF video unavailable but script+voice+renderer available: → downgrade to assisted_ai, reason: `"video_provider_unavailable"`
   - ELSE: → downgrade to human, reason: `"critical_providers_unavailable"`

2. IF `requested_mode == "assisted_ai"`:
   - required = [script, voice, renderer]
   - IF ALL required state IN (available, degraded): → proceed ASSISTED_AI
   - ELSE: → downgrade to human, reason: `"ai_providers_unavailable"`

3. IF `requested_mode == "human"`:
   - required = [renderer] (for final QC/checksum only)
   - → proceed HUMAN
   - IF renderer unavailable: accept raw upload, QC manually

### Output

```
resolved_mode:        "auto_ai" | "assisted_ai" | "human"
downgraded:           boolean
downgrade_reason:     string | null
provider_assignments:
  script:   provider_id | null
  voice:    provider_id | null
  video:    provider_id | null
  image:    provider_id | null
  renderer: provider_id
```

### Provider State Determination

Provider registry is a YAML config file, not a database. Config stores only `capability`, `enabled`, and `priority` — these are static configuration. Each adapter reports its own runtime state at invocation time via `checkAvailability()`, which determines the actual `state` (available, degraded, quota_exhausted, rate_limited, disabled, unavailable). This separation ensures that:

- Static config changes require a config file edit + restart.
- Runtime state (quota, rate limits, availability) is determined live by the adapter itself.
- The Production Router never assumes a provider is available just because it is enabled in config.

---

## E. Production Modes

### AUTO_AI

```
Brief -> ContentStrategy -> CandidateScripts(2-3)
      -> ChampionSelection -> VisualPlan
      -> AssetGathering -> VoiceGeneration -> VideoGeneration
      -> Rendering -> AutoQC -> HumanQC -> Artifact
```

- Human involvement: HumanQC only (final gate).
- Maps to Affiliate Engine production_mode: `"assisted"`

### ASSISTED_AI

```
Brief -> ContentStrategy -> CandidateScripts(2-3)
      -> ChampionSelection -> VisualPlan
      -> AssetGathering -> VoiceGeneration
      -> SlideshowAssembly -> Rendering
      -> AutoQC -> HumanQC -> Artifact
```

- Human involvement: HumanQC only (final gate).
- Difference from AUTO_AI: no video generation provider, uses slideshow rendering from static assets + voice.
- Maps to Affiliate Engine production_mode: `"assisted"`

### HUMAN

```
Brief -> ProductionBrief (system generates)
      -> Human produces video manually
      -> Upload via production-result contract
      -> AutoQC -> HumanQC -> Artifact
```

- System generates brief, script, and requirements.
- Human creates video manually.
- System receives final asset through production-result contract.
- Maps to Affiliate Engine production_mode: `"human"`

---

## F. Pluggable Providers

### Provider Interfaces

All providers implement a base contract:

```
ProviderAdapter:
  checkAvailability(): Promise<{
    state: "available" | "degraded" | "quota_exhausted"
           | "rate_limited" | "disabled" | "unavailable"
    quota_remaining: number | null
    detail: string | null
  }>
```

### Provider Types

```
ScriptProvider (creative reasoning / structured output)
├── Gemini Script Adapter  (default: gemini-3.8-flash-high)
├── (future) OpenAI Adapter
└── (future) other LLM adapters

VoiceProvider
├── OpenAI TTS Adapter  (default: gpt-4o-mini-tts)
└── (future) other TTS adapters

AssetProvider
├── ProductAssetGatherer
└── (future) AI image generation adapter

VideoGenerationProvider
├── (future) Google Veo Adapter
├── (future) other video generation adapters
└── DisabledVideoAdapter (default in Phase 0–5)

Renderer
├── FFMPEG Local Renderer
└── (future) cloud render adapter

StorageAdapter
├── LocalFS Adapter
└── (future) S3/R2 adapter
```

All providers are implementation adapters behind provider-agnostic interfaces. Architecture does not depend on any specific provider. Gemini, OpenAI, Veo, etc. are concrete adapters that can be swapped, added, or removed without changing core CPE.

---

## G. Content Strategy

Target output bukan banyak video.

### MVP Target

```
1 approved product/content version
-> internal candidate generation (2-3 candidates)
-> candidate evaluation
-> 1 champion concept
-> 1 final script
-> 1 final video
```

- Sistem boleh menghasilkan beberapa kandidat secara internal untuk memilih satu yang terbaik.
- Human tidak perlu menulis atau memilih semua kandidat.
- Human hanya melihat hasil akhir atau exception.

---

## H. Automation Target

### System (automated)

- Research interpretation
- Creative strategy
- Hook generation
- Script generation
- Visual plan
- Asset selection/generation
- Rendering
- Automated QC
- Manifest generation

### Human (manual)

- Selection approval
- Final content QC/approval
- Publishing
- Exception handling

Human bukan operator produksi video normal.

---

## I. Asset Provenance Model

### Source Types

| Source Type | Description | Default Rights Status |
|---|---|---|
| `creator_owned` | Creator's own photos/videos | `cleared` |
| `seller_authorized` | Authorized by seller | `cleared` |
| `licensed` | Licensed stock | `cleared` |
| `platform_provided` | From marketplace listing | `requires_review` |
| `ai_generated` | AI-generated visual | `ai_generated_owned` |
| `unknown` | Source unclear | `requires_review` |

### Rights Statuses

| Status | Action |
|---|---|
| `cleared` | Usable immediately |
| `fair_use_affiliate` | Usable for affiliate content |
| `ai_generated_owned` | Usable, creator owns output |
| `requires_review` | Hold for Human QC before render |
| `restricted` | Never used, logged and skipped |

### Guardrail Rules

- `source_type = "unknown"` → `rights_status` forced to `"requires_review"`
- `source_type = "platform_provided"` → `rights_status` defaults to `"requires_review"` (operator may override to `"cleared"` during Human QC if rights are confirmed)
- `rights_status = "requires_review"` → held for Human QC before render
- `rights_status = "restricted"` → never used, logged and skipped
- All assets get sha256 at acquisition time
- No asset source is automatically assumed to have cleared rights; provenance + explicit rights confirmation is required

---

## J. Asset Manifest Contract

Per existing `src/application/production/asset-manifest.ts`:

```
assetManifest: [
  {
    storageKey: string          // object key, not URL, no / or ?
    sha256: string              // 64-char lowercase hex
    byteSize: number            // positive integer
    contentType: "video/mp4"
    sourceType: "assisted_production" | "human_upload"
    rightsReference: string | undefined
  }
]
```

CPE mode mapping:
- `auto_ai` | `assisted_ai` → `sourceType: "assisted_production"`
- `human` → `sourceType: "human_upload"`

---

## K. Production Job Identity

Every production execution has a durable, traceable identity:

```
production_job_id:     deterministic from content_version_id + attempt
content_version_id:    from work_item
attempt:               integer, starts at 1
idempotency_key:       from command context
correlation_id:        from command context
status:                "routed" | "scripting" | "asset_gathering"
                       | "generating" | "rendering" | "auto_qc"
                       | "human_qc" | "submitting" | "done" | "failed"
input_artifacts:       references to input brief, script, research context
output_artifacts:      references to rendered video, audio, assets (sha256 + storage key)
```

**State boundary:**
- Business state (content_version state, work_item state) lives in Affiliate Engine.
- Execution state (production_job status, stage progress, intermediate artifacts) lives in CPE/n8n.
- CPE does not write business state; n8n submits results to Affiliate Engine.

Stored in n8n execution variables and CPE output JSON, not in a separate CPE database.

---

## L. QC Pipeline

### Automated QC (9 checks)

| Check | Threshold |
|---|---|
| file_exists | file must exist |
| content_type_valid | must be video/mp4 |
| byte_size_valid | min 100KB |
| duration_valid | 10-180 seconds |
| resolution_valid | 1080x1920 (9:16) |
| audio_present | at least 1 audio stream |
| disclosure_present | disclosure text in subtitle/overlay |
| sha256_verified | matches computed hash |
| render_integrity | ffprobe exit 0 |

### Human QC (Telegram)

Operator receives a Telegram message with:
- Production metadata (product, mode, duration, QC result)
- **Accessible video preview** (direct file upload or accessible storage URL — operator must be able to view the actual video in Telegram before deciding)
- Inline keyboard with action buttons

Actions:
- **Approve** → proceed to submission
- **Reject** → mark exception with reason_code
- **Regenerate** → create new attempt (new production_job_id, idempotent), re-run from script stage

Optional `reason_code` for reject/regenerate.

---

## M. Failure / Fallback Matrix

| Failure | Stage | Action |
|---|---|---|
| Script provider unavailable | Pre-flight | Downgrade to HUMAN |
| Script generation timeout | Script | Retry 1x, then HUMAN fallback |
| Script generation fails mid-pipeline | Runtime | Runtime fallback: downgrade to HUMAN, preserve completed artifacts |
| Script quality too low | Script | Regenerate, max 2x |
| Voice provider unavailable | Pre-flight | Downgrade to HUMAN |
| Voice synthesis fails | Voice | Retry 1x, then HUMAN fallback |
| Voice provider quota exhausted mid-pipeline | Runtime | Runtime fallback: downgrade to HUMAN |
| Asset download fails | Asset | Skip asset, log gap, continue |
| All assets fail | Asset | Voice-only render, flag for Human QC |
| Video provider unavailable | Pre-flight | Downgrade to ASSISTED_AI |
| Video generation fails mid-pipeline | Runtime | Runtime fallback to ASSISTED_AI (slideshow), preserve script + voice + assets |
| Video provider quota exhausted mid-pipeline | Runtime | Runtime fallback to ASSISTED_AI |
| Video quota exhausted | Pre-flight | Downgrade to ASSISTED_AI |
| Renderer fails | Render | Retry 1x, then exception |
| Auto QC fails | QC | Remediate or escalate |
| Human QC rejects | QC | Exception or regenerate (new attempt, new job_id) |
| Storage upload fails | Upload | Retry 3x, then abort |
| SHA256 mismatch after upload | Upload | Re-upload |
| Affiliate Engine rejects result | Submit | Log error, investigate (contract violation) |

Provider failure never kills the entire production pipeline. Fallback can occur both at pre-flight (before pipeline starts) and at runtime (when a provider fails mid-execution). Runtime fallback preserves all artifacts completed before the failure point.

---

## N. n8n Orchestration Boundary

n8n is responsible for:
- Claiming `workflow.production.ContentProduction` work_item
- Enriching input from Affiliate Engine (content_unit, content_version, research_observation, product, offer)
- Invoking CPE CLI with input JSON
- Parsing CPE output JSON
- Routing Human QC via Telegram
- Submitting production result to Affiliate Engine
- ACK/exception on work_item
- Timeout management and retry logic
- Correlation tracking

n8n is NOT responsible for:
- Business rules (validation, state machine)
- Script quality evaluation
- Provider selection logic (delegated to Production Router)
- Asset provenance enforcement (delegated to CPE)

---

## O. Affiliate Engine Boundary

Affiliate Engine provides:
- `content_version` with state `ready_for_production`
- `work_item` with consumer `workflow.production.ContentProduction`
- POST endpoint for production results
- Asset manifest validation
- State transition `ready_for_production` → next state
- Activity log / audit trail

Affiliate Engine does NOT:
- Know CPE exists
- Know which AI provider was used
- Validate script quality
- Store intermediate production artifacts
- Handle provider failures

---

## P. ULANZI MT-44 Example Flow

Using pilot data:
- content_version_id: `a577923d-add9-4a82-afdf-aafc71f2008f`
- product: ULANZI MT-44 Extendable Phone Tripod
- has_physical_product: `false`
- mode: `assisted_ai` (video provider disabled)

```
1. n8n claims ContentProduction work_item
2. Enriches: brief, script_data, audience (Vloggers, id-ID),
   research (rating 4.9, 1000+ sold), disclosures (Affiliate Link)
3. Production Router: requested=assisted_ai, video=disabled
   → resolved=assisted_ai, no downgrade
4. Script: strategy=informational_curation, voice=curator
   → 3 candidates → 1 champion
   Constraint: no ownership claims (has_physical_product=false)
   Uses: "rated 4.9 by 1000+ buyers", NOT "I tested this tripod"
5. Voice: TTS generates narration from champion script
6. Assets: product images from Shopee listing
   source_type=platform_provided, rights_status=requires_review
   → held for operator confirmation during Human QC
7. Render: slideshow (images + Ken Burns) + voice + subtitles
   + disclosure overlay "Video ini mengandung tautan afiliasi"
8. Auto QC: 9/9 checks pass
9. Human QC: Telegram preview → Approve
10. Manifest built, POST to Affiliate Engine
11. New content_version created, work_item completed
```

---

## Q. MVP Scope

In scope:
- AUTO_AI mode with real video generation provider (Phase 6+)
- ASSISTED_AI mode as baseline/fallback (slideshow + voice + subtitles)
- HUMAN mode (brief generation + manual upload)
- Script generation via LLM (default adapter: Gemini 3.8 Flash High)
- TTS voice synthesis (default adapter: OpenAI TTS)
- Product image gathering with provenance and rights review
- FFMPEG deterministic rendering
- Automated QC (9 checks)
- Human QC via Telegram with accessible video preview (approve/reject/regenerate)
- Local filesystem storage
- Asset manifest per existing contract
- Production result submission
- Provider registry (YAML config: static enabled/capability/priority)
- Runtime adapter state determination (availability, quota, rate-limit)
- Production Router with pre-flight routing + runtime failure fallback
- Durable production job identity (production_job_id, attempt, idempotency_key, correlation_id)
- AUTO_AI → ASSISTED_AI → HUMAN fallback chain

## R. Out of Scope

- AI image generation
- Multi-video production (1 champion only)
- Autonomous quality optimization
- TikTok/platform API publishing
- ML-based script scoring
- A/B testing of video variants
- Cloud rendering
- S3/R2 storage (adapter slot prepared)
- Real-time provider health monitoring
- Cost optimization engine
- Licensing subsystem
