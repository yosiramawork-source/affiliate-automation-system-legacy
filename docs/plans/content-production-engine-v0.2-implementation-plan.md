# Content Production Engine v0.2 — Implementation Plan

## Phase Dependency Graph

```
Phase 0: Router + Registry
  |
Phase 1: Script Adapter
  |
Phase 2: Voice + Asset Adapters
  |
Phase 3: Renderer + Auto QC
  |
Phase 4: Storage + Manifest + Human QC
  |
Phase 5: n8n Integration + E2E  <-- VERTICAL SLICE COMPLETE (ASSISTED_AI baseline)
  |
Phase 6: Video Generation Provider (AUTO_AI & FLOW_MANUAL paths)
  |
Phase 7: Hardening + Failure Matrix Validation
```

Phases 0–5 constitute the ASSISTED_AI baseline vertical slice.
Phase 5 E2E verification is the baseline acceptance gate.
Phase 6 establishes FLOW_MANUAL as the DEFAULT production path for MVP, while preserving VideoGenerationProvider and Veo 3.1 adapter as an inactive pluggable capability for future cloud activation. AUTO_AI via Gemini/Veo API is temporarily disabled and no API key is required for current MVP runs.
Phase 7 hardens and comprehensively validates failure scenarios across FLOW_MANUAL → ASSISTED_AI → HUMAN.

Each phase is independently committable and testable.
No phase requires changes to Affiliate Engine source code.

---

## Phase 0: Foundation & Project Scaffold

### Objective

Membuat project CPE sebagai directory terpisah di dalam monorepo affiliate, dengan konfigurasi dasar, provider registry, dan production router — tanpa menyentuh Affiliate Engine.

### Components

```
cpe/                          (new directory, sibling to src/)
  config/
    providers.yaml            (provider registry)
  src/
    router/
      production-router.ts    (decision layer)
      provider-registry.ts    (config reader + runtime state)
    types.ts                  (shared types/interfaces)
  package.json                (if needed, or use root tsconfig)
```

### Interfaces / Contracts

**providers.yaml:**

```yaml
providers:
  script:
    enabled: true
    priority: ["gemini"]
    adapters:
      gemini: { model: "gemini-3.8-flash-high", capability: "script" }
  voice:
    enabled: true
    priority: ["openai-tts"]
    adapters:
      openai-tts: { model: "gpt-4o-mini-tts", voice: "coral", capability: "voice" }
  video:
    enabled: false
    priority: []
    adapters:
      google-veo: { model: "veo-3", capability: "video" }
  image:
    enabled: false
    priority: []
    adapters: {}
  renderer:
    enabled: true
    priority: ["ffmpeg-local"]
    adapters:
      ffmpeg-local: { binary: "ffmpeg", capability: "renderer" }
  storage:
    enabled: true
    priority: ["local-fs"]
    adapters:
      local-fs: { base_path: "./artifacts", capability: "storage" }
```

Config stores only static properties: capability, enabled, priority, and adapter-specific parameters (model, binary path, etc.). Runtime state (available, degraded, quota_exhausted, rate_limited, disabled, unavailable) is determined by each adapter's `checkAvailability()` method at invocation time — never stored in config.

**ProductionRouter input:**

```typescript
{
  requested_mode: "flow_manual" | "auto_ai" | "assisted_ai" | "human"  // default: "flow_manual"
  provider_registry: ProviderRegistry  // parsed from yaml + runtime
  fallback_policy: {
    flow_manual_fallback: "assisted_ai"
    assisted_ai_fallback: "human"
    human_fallback: null
    auto_ai_fallback: "flow_manual"      // preserved for future cloud activation
  }
}
```

**ProductionRouter output:**

```typescript
{
  resolved_mode: "flow_manual" | "auto_ai" | "assisted_ai" | "human"
  downgraded: boolean
  downgrade_reason: string | null
  provider_assignments: {
    script: string | null
    voice: string | null
    video: string | null
    image: string | null
    renderer: string
  }
}
```

**ProviderAdapter interface (all adapters implement):**

```typescript
{
  checkAvailability(): Promise<{
    state: "available" | "degraded" | "quota_exhausted"
           | "rate_limited" | "disabled" | "unavailable"
    quota_remaining: number | null
    detail: string | null
  }>
}
```

Production Router has two functions:
1. **Pre-flight routing**: evaluate all required providers before pipeline starts
2. **Runtime failure fallback**: called by n8n when a stage fails mid-execution, re-routes remaining stages to lower mode, preserves already-completed artifacts

### Dependencies

- Node.js runtime (same as Affiliate Engine)
- yaml parser (js-yaml or native)
- No Affiliate Engine code imports

### Implementation Tasks

1. Create `cpe/` directory structure
2. Write `providers.yaml` with all capabilities, video disabled
3. Implement `provider-registry.ts`: parse yaml, expose typed config
4. Implement ProviderAdapter interface (`checkAvailability` contract)
5. Implement `production-router.ts`:
   - Pre-flight routing: evaluate all required providers
   - Downgrade chain: `auto_ai` → `assisted_ai` → `human`
   - Return resolved plan with assignments
6. Implement runtime-failure-fallback function:
   - Called by n8n when a stage fails mid-execution
   - Re-routes remaining stages to lower mode
   - Preserves already-completed artifacts

### Tests

- Unit: router selects `auto_ai` when all providers available
- Unit: router downgrades to `assisted_ai` when video disabled
- Unit: router downgrades to `human` when script+voice unavailable
- Unit: runtime fallback from `auto_ai` mid-execution preserves script
- Unit: provider registry parses yaml correctly
- Unit: disabled provider returns `state="disabled"`

### E2E Verification

- Import router in Node REPL, pass mock registry, verify output

### Failure Cases

- Malformed yaml → clear error, do not start pipeline
- All providers disabled → resolve to HUMAN
- Provider throws during `checkAvailability` → treat as unavailable

### Acceptance Criteria

- Router can resolve all 3 modes
- Downgrade chain works for every combination
- Runtime fallback re-routes without losing completed work
- Config is a file, not code constants
- Zero imports from `src/` (Affiliate Engine)

### Git Checkpoint

```
feat(cpe): production router and provider registry
```

### Documentation Update

- `cpe/README.md`: architecture overview, provider config format, router behavior, mode definitions

---

## Phase 1: Script Generation Adapter

### Objective

Menghasilkan 1 champion script dari approved content brief secara otomatis, dengan kualitas cukup untuk menjadi narasi video pendek.

### Components

```
cpe/src/
  adapters/
    script/
      script-provider.ts        (interface)
      gemini-script-adapter.ts   (default implementation: Gemini 3.8 Flash High)
  strategy/
    content-strategist.ts       (brief -> strategy -> candidates -> champion)
```

### Interfaces / Contracts

**ScriptProvider interface:**

```typescript
generateStrategy(input: StrategyInput): Promise<ContentStrategy>
generateCandidates(strategy: ContentStrategy, count: number): Promise<ScriptCandidate[]>
rankAndSelect(candidates: ScriptCandidate[]): Promise<ChampionScript>
```

**StrategyInput** (assembled by n8n from work_item + DB data):

```typescript
{
  product_name: string
  seller_name: string
  platform: string
  price_amount: number | null
  rating: number | null
  sales_signal: string | null
  research_signals: Record<string, string>  // from raw_reference
  brief_description: string
  audience: { target: string, locale: string }
  angle: string | null
  intended_format: string | null
  required_disclosures: string[]
  content_constraints: {
    has_physical_product: boolean   // CRITICAL for ULANZI case
    max_duration_sec: number
    aspect_ratio: "9:16"
  }
}
```

**ContentStrategy:**

```typescript
{
  content_type: "informational_curation" | "review" | "comparison"
               | "tutorial" | "unboxing"
  hook_approach: string
  narrative_voice: string   // e.g. "curator", "reviewer"
  key_selling_points: string[]
  disclosure_placement: string
  constraint_notes: string[]   // e.g. "no hands-on claims"
}
```

**ScriptCandidate:**

```typescript
{
  candidate_id: string
  script_text: string
  hook_line: string
  cta_text: string
  estimated_duration_sec: number
  disclosure_text: string
  quality_signals: {
    hook_strength: number       // 0-100
    information_density: number
    disclosure_compliance: boolean
    no_false_claims: boolean
  }
}
```

**ChampionScript:**

```typescript
{
  candidate_id: string
  script_text: string
  hook_line: string
  cta_text: string
  estimated_duration_sec: number
  disclosure_text: string
  selection_rationale: string
}
```

### Dependencies

- Phase 0 (router determines if script provider is used)
- Gemini API key (env var, not in code)
- No Affiliate Engine imports

### Implementation Tasks

1. Define ScriptProvider interface
2. Implement `gemini-script-adapter.ts`:
   - `generateStrategy`: single LLM call, structured output
   - `generateCandidates`: 1 LLM call generating 3 candidates
   - `rankAndSelect`: LLM or deterministic scoring
3. Implement `content-strategist.ts`:
   - Orchestrates the 3-step flow
   - Handles `has_physical_product=false` constraint:
     System prompt explicitly instructs:
     > "This creator does NOT own the product. Use factual data from research only. Narrative voice: informed curator, NOT owner/reviewer. DO NOT use phrases like 'I tried', 'in my experience'. USE phrases like 'according to buyers', 'rated 4.9 by 1000+ users'."
   - Returns ChampionScript
4. Implement cost tracking:
   - Count tokens per call
   - Log total cost per champion generation
5. Implement timeout + error handling:
   - API timeout → throw with retryable flag
   - Rate limit → throw with rate_limited flag
   - Invalid response → throw with terminal flag

### Tests

- Unit: strategy generation with mock LLM returns valid structure
- Unit: candidate generation returns correct count
- Unit: champion selection picks highest-scored candidate
- Unit: `has_physical_product=false` constrains narrative voice
- Unit: disclosure text is always present
- Unit: timeout produces retryable error
- Integration: real Gemini call with ULANZI brief (manual, gated)

### E2E Verification

- Run content-strategist with ULANZI data from DB
- Verify champion script contains no false ownership claims
- Verify disclosure is present
- Verify estimated duration is 15–60 seconds

### Failure Cases

- Gemini API down → retryable, router can fallback
- Quota exhausted → `quota_exhausted` state, router downgrades
- Generated script contains ownership claims → automated check flags, re-generate with stricter prompt or escalate to human

### Acceptance Criteria

- 1 brief → 3 candidates → 1 champion, fully automated
- No false ownership claims for no-physical-access products
- Disclosure always present
- Token cost logged
- Works with any LLM that accepts structured output
- Adapter replaceable without changing strategist

### Git Checkpoint

```
feat(cpe): script generation adapter with content strategist
```

### Documentation Update

- `cpe/README.md`: script generation section
- `cpe/docs/content-strategy.md`: prompt design, constraint model

---

## Phase 2: Voice + Asset Adapters

### Objective

Menghasilkan audio voiceover dari champion script dan mengumpulkan aset visual produk dengan provenance tracking.

### Components

```
cpe/src/
  adapters/
    voice/
      voice-provider.ts         (interface)
      openai-tts-adapter.ts     (implementation)
    asset/
      asset-provider.ts         (interface)
      product-asset-gatherer.ts (implementation)
  models/
    asset-entry.ts              (provenance model)
```

### Interfaces / Contracts

**VoiceProvider interface:**

```typescript
synthesize(input: VoiceSynthesisInput): Promise<AudioArtifact>
```

**VoiceSynthesisInput:**

```typescript
{
  script_text: string
  voice_config: { voice_id: string, speed: number }
  output_format: "mp3" | "wav"
}
```

**AudioArtifact:**

```typescript
{
  local_path: string
  duration_sec: number
  sha256: string
  byte_size: number
  content_type: string
  source_type: "ai_generated"
  provider_id: string
  cost_estimate: number | null
}
```

**AssetProvider interface:**

```typescript
gatherProductAssets(input: AssetGatherInput): Promise<AssetEntry[]>
generateSupportVisual(input: VisualGenInput): Promise<AssetEntry | null>
```

**AssetEntry (provenance model):**

```typescript
{
  asset_ref: string          // local path or temp key
  source_type:
    "creator_owned"
    | "seller_authorized"
    | "licensed"
    | "platform_provided"
    | "ai_generated"
    | "unknown"
  source_reference: string   // URL, prompt hash, etc.
  rights_status:
    "cleared"
    | "fair_use_affiliate"
    | "ai_generated_owned"
    | "requires_review"
    | "restricted"
  sha256: string
  byte_size: number
  content_type: string       // "image/jpeg", "image/png"
}
```

**Asset guardrail rules:**

- `source_type "unknown"` → `rights_status` forced to `"requires_review"`
- `rights_status "requires_review"` → held for Human QC before render
- `rights_status "restricted"` → never used, logged and skipped
- All assets get sha256 at acquisition time

### Dependencies

- Phase 1 (champion script for voice input)
- Phase 0 (router for provider availability)
- OpenAI TTS API key (env var)
- Product image URLs from `research_observation.raw_reference` (passed by n8n, not read from DB by CPE)

### Implementation Tasks

1. Define VoiceProvider interface
2. Implement `openai-tts-adapter.ts`:
   - Call TTS API with script text
   - Save audio to local temp path
   - Compute sha256, duration, byte_size
   - Return AudioArtifact
3. Define AssetProvider interface and AssetEntry model
4. Implement `product-asset-gatherer.ts`:
   - Accept product image URLs from research context
   - Download images to local temp
   - Tag each with `source_type="platform_provided"`, `rights_status="requires_review"`
   - Compute sha256 per asset
   - If image provider available: generate 1 background visual, `source_type="ai_generated"`, `rights_status="ai_generated_owned"`
   - If image provider unavailable: skip, use only product images
   - Assets with `rights_status="requires_review"` are flagged for Human QC confirmation
5. Implement provenance validation function:
   - Reject restricted assets
   - Flag `requires_review` assets for human QC
   - No automatic rights clearance for platform/brand assets

### Tests

- Unit: TTS adapter returns valid AudioArtifact with correct fields
- Unit: asset gatherer downloads and tags provenance correctly
- Unit: unknown `source_type` forces `requires_review`
- Unit: restricted asset is skipped
- Unit: sha256 computed correctly
- Integration: real TTS call (manual, gated)

### E2E Verification

- Generate voiceover for ULANZI champion script
- Gather product images from research data
- Verify all assets have provenance metadata
- Verify audio duration matches estimated script duration

### Failure Cases

- TTS API timeout → retryable
- TTS quota exhausted → router downgrades to human
- Image download fails → skip image, log gap, continue
- All images fail → proceed with voice-only, flag for human QC

### Acceptance Criteria

- Voice output: MP3 with sha256 and duration
- Assets: each tagged with source_type and rights_status
- No asset used without provenance
- Provider replaceable (different TTS, different image source)

### Git Checkpoint

```
feat(cpe): voice synthesis and asset gathering with provenance
```

### Documentation Update

- `cpe/README.md`: voice and asset sections
- `cpe/docs/asset-provenance.md`: source types, rights statuses, rules

---

## Phase 3: Renderer + Automated QC

### Objective

Merakit video final 9:16 dari audio + gambar + subtitle + disclosure, lalu menjalankan automated quality check sebelum human review.

### Components

```
cpe/src/
  renderer/
    timeline-builder.ts       (construct timeline from artifacts)
    ffmpeg-renderer.ts        (deterministic FFMPEG composition)
    renderer-types.ts         (timeline/segment types)
  qc/
    automated-qc.ts           (file validation pipeline)
    qc-types.ts               (check results)
```

### Interfaces / Contracts

**TimelineSpec:**

```typescript
{
  segments: [
    {
      type: "image" | "video" | "title_card"
      asset_ref: string
      start_sec: number
      duration_sec: number
      effect: "ken_burns" | "static" | "fade"
    }
  ]
  audio_track: {
    asset_ref: string      // voiceover path
    start_sec: number
  }
  subtitles: {
    srt_path: string       // generated from script
  }
  disclosure_overlay: {
    text: string           // "Video ini mengandung tautan afiliasi"
    position: "bottom"
    start_sec: number
    duration_sec: number
  }
  output_spec: {
    width: 1080
    height: 1920
    codec: "h264"
    audio_codec: "aac"
    format: "mp4"
    fps: 30
  }
}
```

**RenderedArtifact:**

```typescript
{
  local_path: string
  sha256: string
  byte_size: number
  content_type: "video/mp4"
  duration_sec: number
  resolution: { width: number, height: number }
}
```

**AutomatedQCResult:**

```typescript
{
  passed: boolean
  checks: {
    file_exists: { passed: boolean }
    content_type_valid: { passed: boolean, value: string }
    byte_size_valid: { passed: boolean, value: number, min: 100000 }
    duration_valid: { passed: boolean, value: number, min: 10, max: 180 }
    resolution_valid: { passed: boolean, width: number, height: number }
    audio_present: { passed: boolean }
    disclosure_present: { passed: boolean }
    sha256_verified: { passed: boolean }
    render_integrity: { passed: boolean }  // ffprobe exit 0
  }
  blocking_failures: string[]
}
```

### Dependencies

- Phase 2 (audio artifact + asset collection)
- ffmpeg binary available in runtime (Docker or local)
- ffprobe for QC inspection

### Implementation Tasks

1. Implement `timeline-builder.ts`:
   - Accept champion script, audio artifact, asset collection
   - Generate SRT subtitle file from script text + timing
   - Distribute images across timeline with Ken Burns effect
   - Place disclosure overlay in last 5 seconds
   - Output TimelineSpec
2. Implement `ffmpeg-renderer.ts`:
   - Accept TimelineSpec
   - Build deterministic ffmpeg command
   - Execute ffmpeg (child_process)
   - Compute sha256 of output
   - Return RenderedArtifact
   - Renderer contains NO business logic
3. Implement `automated-qc.ts`:
   - Accept RenderedArtifact path
   - Run ffprobe for duration, resolution, audio streams
   - Check file size, content type
   - Verify sha256
   - Check subtitle/disclosure track
   - Return AutomatedQCResult
4. Generate SRT from script:
   - Split script into timed segments
   - Simple word-count-based timing
   - Include disclosure line at end

### Tests

- Unit: timeline builder creates valid spec from test inputs
- Unit: SRT generation produces correct timing
- Unit: QC passes valid video file
- Unit: QC fails video missing audio
- Unit: QC fails video under minimum duration
- Unit: QC fails mismatched sha256
- Integration: ffmpeg render from test assets (requires ffmpeg)

### E2E Verification

- Build timeline from ULANZI voice + images
- Render to MP4
- Run automated QC
- Verify output is playable 9:16 video with audio and subtitles

### Failure Cases

- ffmpeg not found → terminal error, cannot render
- ffmpeg crash mid-render → retry 1x, then escalate
- Output file corrupt → QC catches, re-render
- Duration too short (< 10s) → QC fails, flag for human

### Acceptance Criteria

- Deterministic: same input → same output (modulo timestamps)
- 9:16 MP4 with H.264 + AAC
- Subtitles embedded or as separate track
- Disclosure visible in final seconds
- QC validates all 9 checks
- ffmpeg command is logged for reproducibility

### Git Checkpoint

```
feat(cpe): deterministic renderer and automated QC pipeline
```

### Documentation Update

- `cpe/README.md`: renderer and QC sections
- `cpe/docs/timeline-spec.md`: segment types, effects, output spec
- `cpe/docs/qc-checks.md`: all checks with thresholds

---

## Phase 4: Storage + Manifest + Human QC

### Objective

Upload video final ke storage, build artifact manifest sesuai contract Affiliate Engine, dan implementasi Human QC via Telegram.

### Components

```
cpe/src/
  storage/
    storage-adapter.ts        (interface)
    local-fs-adapter.ts       (implementation)
  manifest/
    artifact-builder.ts       (build assetManifest + productionValidation)
  qc/
    human-qc.ts               (Telegram QC message builder)
```

### Interfaces / Contracts

**StorageAdapter interface:**

```typescript
upload(local_path: string, target_key: string): Promise<StorageReceipt>
verify(target_key: string, expected_sha256: string): Promise<boolean>
```

**StorageReceipt:**

```typescript
{
  storage_key: string      // matches Affiliate Engine storageKey
  sha256: string
  byte_size: number
  verified: boolean
}
```

**ArtifactManifest** (matches existing `asset-manifest.ts` contract):

```typescript
[
  {
    storageKey: string              // object key, not URL
    sha256: string                  // 64-char hex
    byteSize: number               // positive integer
    contentType: "video/mp4"
    sourceType: "assisted_production" | "human_upload"
    rightsReference: string | undefined
  }
]
```

**ProductionValidation:**

```typescript
{
  resolved_mode: string
  downgraded: boolean
  downgrade_reason: string | null
  auto_qc: AutomatedQCResult
  human_qc: {
    reviewer: string            // "telegram:<chat_id>"
    decision: "approved" | "rejected" | "regenerate"
    reason_code: string | null
    reviewed_at: string         // ISO timestamp
  }
  script_generation: {
    candidates_generated: number
    champion_candidate_id: string
    token_cost_estimate: number | null
  }
  voice_generation: {
    provider_id: string
    duration_sec: number
  }
  asset_provenance: AssetEntry[]
  render_spec: {
    resolution: string
    duration_sec: number
    codec: string
  }
}
```

**Human QC Telegram message:**

```
Content QC Required
Product: ULANZI MT-44 Extendable Phone Tripod
Mode: assisted_ai (downgraded: video_provider_disabled)
Duration: 32s
Auto QC: PASSED (9/9)
Disclosure: present
Assets: 4 (3 platform_provided, 1 ai_generated)

[View Video]  (storage URL or local path)

[Approve]  [Reject]  [Regenerate]
```

**Callback data format:**

```
"cpe|<production_job_id>|approved"
"cpe|<production_job_id>|rejected|<reason_code>"
"cpe|<production_job_id>|regenerate"
```

### Dependencies

- Phase 3 (rendered artifact + QC result)
- Existing Telegram bot credentials (same as A6)
- Existing Affiliate Engine `asset-manifest.ts` contract

### Implementation Tasks

1. Implement StorageAdapter interface
2. Implement `local-fs-adapter.ts`:
   - Copy file to `artifacts/<account>/<content_id>/`
   - Verify sha256 after copy
   - Return StorageReceipt
3. Implement `artifact-builder.ts`:
   - Accept: storage receipt, QC results, pipeline metadata
   - Build `assetManifest[]` matching existing contract exactly
   - Build `productionValidation{}` with full pipeline evidence
   - sourceType mapping:
     - CPE `resolved_mode` auto_ai|assisted_ai → `"assisted_production"`
     - CPE `resolved_mode` human → `"human_upload"`
4. Implement `human-qc.ts`:
   - Build Telegram message with inline keyboard
   - **Upload video file directly to Telegram** (or provide accessible storage URL) so operator can preview the actual video before deciding
   - 3 buttons: Approve, Reject, Regenerate
   - Parse callback: extract job_id and decision
5. Implement production job identity:
   - `production_job_id` = deterministic from `content_version_id` + attempt number
   - Stored in n8n execution variables
   - Passed through all stages for correlation
   - Regenerate creates new attempt number → new `production_job_id` (idempotent)

### Tests

- Unit: local-fs upload creates file and verifies checksum
- Unit: artifact builder produces valid assetManifest per contract
- Unit: sourceType mapping is correct per mode
- Unit: storageKey format is valid (no URL, no absolute path)
- Unit: sha256 is lowercase 64-char hex
- Unit: Telegram message builder produces correct callback_data
- Unit: callback parser extracts all fields

### E2E Verification

- Upload ULANZI rendered video to local storage
- Build manifest
- Validate manifest against `validateAssetManifest()` from `src/application/production/asset-manifest.ts` (import for test only)
- Send QC message to Telegram
- Verify buttons work

### Failure Cases

- Upload fails → retry 3x, then abort
- sha256 mismatch after upload → re-upload
- Human QC rejects → route to regenerate or abort
- Human QC regenerate → re-run from script stage
- Telegram send fails → retry, then exception

### Acceptance Criteria

- Manifest passes `validateAssetManifest()` without modification
- productionValidation contains full audit trail of pipeline
- Human sees video, can approve/reject/regenerate
- Regenerate loops back to script stage, new attempt number
- All artifacts have deterministic identity (sha256)

### Git Checkpoint

```
feat(cpe): storage, manifest builder, and human QC
```

### Documentation Update

- `cpe/README.md`: storage and human QC sections
- `cpe/docs/manifest-contract.md`: field mapping to Affiliate Engine

---

## Phase 5: n8n Orchestration + E2E Integration

### Objective

Menghubungkan seluruh pipeline CPE ke n8n workflow yang mengklaim work_item, menjalankan pipeline, dan menyerahkan production result ke Affiliate Engine — menghasilkan 1 champion video secara E2E.

### Components

```
n8n/workflows/
  a7-content-production-pipeline.json    (new workflow)
cpe/src/
  cli/
    run-pipeline.ts    (CLI entry point, invoked by n8n)
```

### Interfaces / Contracts

**CLI invocation (n8n → CPE):**

```bash
node cpe/dist/cli/run-pipeline.js \
  --input <path-to-input.json> \
  --output <path-to-output.json> \
  --config cpe/config/providers.yaml
```

**Input JSON** (written by n8n from work_item + DB enrichment):

```typescript
{
  production_job_id: string
  content_version_id: string
  content_id: string
  account_id: string
  selection_id: string
  offer_id: string
  requested_mode: "auto_ai" | "assisted_ai" | "human"
  attempt: number
  idempotency_key: string
  correlation_id: string
  brief: { ... }
  script_data: { ... }
  audience_snapshot: { ... }
  research_context: { ... }    // from research_observation
  required_disclosures: string[]
  content_constraints: {
    has_physical_product: boolean
    max_duration_sec: number
    aspect_ratio: "9:16"
  }
}
```

**Output JSON** (read by n8n after CPE completes):

```typescript
{
  production_job_id: string
  status: "draft_ready" | "failed"
  resolved_mode: string
  downgraded: boolean
  downgrade_reason: string | null
  rendered_artifact: {
    local_path: string
    sha256: string
    byte_size: number
    duration_sec: number
  }
  auto_qc: AutomatedQCResult
  asset_provenance: AssetEntry[]
  champion_script: ChampionScript
  storage_receipt: StorageReceipt | null
  production_validation: ProductionValidation
  asset_manifest: ArtifactManifest
  error: string | null
}
```

**n8n workflow structure (a7):**

```
[Schedule trigger / manual trigger]
  -> Claim work_item (workflow.production.ContentProduction)
  -> Enrich: read content_unit, content_version, research data
     from Affiliate Engine API
  -> Write input JSON to temp file
  -> Execute CPE CLI (child process, timeout 5 min)
  -> Read output JSON
  -> IF status="draft_ready":
       Upload to storage (if not already done by CPE)
       Send Human QC to Telegram
       Wait for callback
       IF approved:
         POST /v1/commands/content-versions/{newId}/production-results
         ACK work_item
       IF rejected:
         Log rejection, mark work_item exception
       IF regenerate:
         Increment attempt, re-invoke CPE
  -> IF status="failed":
       Check if retryable
       IF yes: retry with lower mode
       IF no: mark work_item exception
```

**Submission to Affiliate Engine (final POST):**

```
POST /v1/commands/content-versions/{newContentVersionId}/production-results

{
  accountId: string
  contentId: string
  sourceContentVersionId: string   // original a577923d...
  contentVersionId: string         // NEW uuid, generated by n8n
  versionNumber: 2                 // source was 1
  approvalResult: "approved"
  productionMode: "assisted"       // mapped from CPE mode
  productionValidation: { ... }    // full pipeline evidence
  assetManifest: [ ... ]           // per existing contract
  context: { standard command context }
  contextSnapshotReference: "cpe://job/<production_job_id>"
}
```

### Dependencies

- Phases 0–4 (all CPE components)
- Existing Affiliate Engine API (no changes needed)
- Existing n8n Telegram bot credentials
- ffmpeg available in n8n container or accessible from n8n host

### Implementation Tasks

1. Implement `run-pipeline.ts` CLI:
   - Read input JSON
   - Run: router → script → voice → asset → render → QC
   - Handle runtime failures with fallback
   - Write output JSON
   - Exit code 0 = success, 1 = failure
2. Create n8n workflow `a7-content-production-pipeline.json`:
   - Schedule trigger (every 5 minutes) or manual
   - Claim ContentProduction work_item
   - Enrich from Affiliate Engine queries
   - Write temp input file
   - Execute node CPE CLI
   - Parse output
   - Human QC via Telegram (reuse A6 Telegram bot)
   - Submit production result
   - ACK work_item
3. Implement n8n enrichment:
   - Read content_unit (brief, audience, angle, format)
   - Read content_version (script_data, disclosures)
   - Read research_observation (raw_reference for product facts)
   - Read product + offer for name/seller
   - All via existing HTTP API endpoints or direct n8n HTTP nodes
4. Implement `production_job_id` generation:
   - Deterministic: `sha256(content_version_id + attempt)`
   - Used as idempotency anchor throughout pipeline
5. Implement retry/regenerate flow:
   - Regenerate increments attempt number
   - New `production_job_id`
   - Router re-evaluates with same or lower mode
   - Max 3 attempts before exception

### Tests

- Integration: CLI with mock providers, verify output JSON
- Integration: n8n workflow dry-run with test data
- Contract: output manifest passes `validateAssetManifest()`
- Contract: submission payload passes all Affiliate Engine validations

### E2E Verification (THE VERTICAL SLICE)

Using ULANZI MT-44 pilot data:

1. Existing `content_version` `a577923d...` is in state `ready_for_production`
2. `work_item` `workflow.production.ContentProduction` is pending
3. n8n claims work_item
4. n8n enriches from DB: brief, script_data, audience (Vloggers, id-ID), research (rating 4.9, 1000+ sold), disclosures (Affiliate Link)
5. CPE runs: `router(assisted_ai)` → script → voice → assets → render
6. Auto QC passes
7. Telegram sends video preview to operator
8. Operator approves
9. n8n POSTs production result to Affiliate Engine
10. New `content_version` (version 2) created with status `awaiting_publish_policy_review`
11. `work_item` completed
12. PostgreSQL verification: content_version, asset_manifest, activity_log

### Failure Cases

- CPE CLI timeout → kill process, mark retryable
- CPE exits with code 1 → read error from output, route accordingly
- All providers fail → HUMAN fallback, send brief to operator
- Human QC reject → mark exception with reason
- Human QC regenerate → new attempt, re-run pipeline
- Affiliate Engine rejects production result → log error, do not retry (likely contract violation, needs investigation)
- Duplicate submission (idempotency) → Affiliate Engine returns 200 `replayed=true`, n8n treats as success

### Acceptance Criteria

- 1 approved `content_version` + 1 pending `work_item` → 1 champion video → 1 human QC → 1 production result
- Total human effort: 1 Telegram tap (approve) ~5 seconds
- Total wall clock (excl. human): < 3 minutes
- Full audit trail in productionValidation
- Asset manifest passes existing contract validation
- New `content_version` created in Affiliate Engine
- No SQL mutations by CPE
- No Affiliate Engine code changes

### Git Checkpoint

```
feat(cpe): n8n production pipeline and E2E integration
```

### Documentation Update

- `cpe/README.md`: E2E flow, n8n workflow, CLI usage
- `n8n/README.md`: add A7 workflow documentation
- `README.md`: update MVP capability matrix

---

## Phase 6: FLOW_MANUAL Default Path & Pluggable Video Provider

### Objective

Menetapkan `FLOW_MANUAL` sebagai DEFAULT production path untuk MVP, menghasilkan `FlowProductionPackage` yang lengkap (champion script, Flow generation prompt, scene/shot plan, asset requirements, disclosure, production instructions) untuk eksekusi manual di Google Flow UI, serta mempertahankan kontrak `VideoGenerationProvider` dan `VeoVideoAdapter` (Veo 3.1) sebagai pluggable capability yang dinonaktifkan sementara tanpa ketergantungan API key untuk MVP saat ini.

### Components

```
cpe/src/
  adapters/
    video/
      video-provider.ts              (interface: preserved pluggable capability)
      disabled-video-adapter.ts      (fallback: returns disabled)
      veo-video-adapter.ts           (preserved implementation: Google Veo 3.1)
  flow/
    flow-package-builder.ts          (generates Flow-ready production package)
    flow-ingestion.ts                (ingests manual Flow video MP4 for rendering/QC)
```

### Interfaces / Contracts

**VideoGenerationProvider interface (Preserved Pluggable Capability):**

```typescript
checkAvailability(): Promise<ProviderState>
generate(input: VideoGenInput): Promise<VideoArtifact | PendingJob>
poll(job_id: string): Promise<VideoArtifact | Pending | Failure>
```

**FlowProductionPackage (Primary MVP Contract):**

```typescript
{
  production_job_id: string
  content_version_id: string
  product_name: string
  content_strategy: ContentStrategy
  champion_script: ChampionScript
  video_prompt: {
    prompt_text: string
    negative_prompt?: string
    aspect_ratio: "9:16"
    target_duration_sec: number
    style_guidelines: string[]
  }
  shot_list: {
    scene_number: number
    description: string
    duration_sec: number
    visual_focus: string
    voiceover_segment: string
  }[]
  asset_requirements: {
    asset_id: string
    local_path: string
    purpose: string
  }[]
  disclosure: {
    tag: "#afiliasi"
    placement: "bottom_center"
  }
  production_instructions: string[]  // Step-by-step for user in Google Flow UI
  voice_audio_path: string           // Pre-synthesized TTS audio
}
```

**VideoGenInput:**

```typescript
{
  script: ChampionScript
  assets: AssetEntry[]
  style: { aspect_ratio: "9:16", duration_target_sec: number }
  idempotency_key: string
}
```

**VideoArtifact:**

```typescript
{
  local_path: string
  sha256: string
  byte_size: number
  duration_sec: number
  content_type: "video/mp4"
  source_type: "ai_generated"
  provider_id: string
}
```

### Dependencies

- Phases 0–5 complete (baseline pipeline working)
- No requirement or dependency on Gemini/Veo API key for MVP operation
- Production Router supporting `FLOW_MANUAL → ASSISTED_AI → HUMAN` fallback

### Implementation Tasks

1. Maintain `VideoGenerationProvider` interface and `veo-video-adapter.ts` (Google Veo 3.1) intact in codebase without deletion.
2. In `cpe/config/providers.yaml`, configure `video.enabled: false` for MVP operational runs (pausing cloud API).
3. Implement `flow-package-builder.ts` for `FLOW_MANUAL` default path:
   - Formats content strategy, champion script, and scene plan into Google Flow prompt package
   - Produces step-by-step human instructions (Zero UI automation)
   - Packages asset requirements and synthesized voiceover audio
4. Implement manual video ingestion (`flow-ingestion.ts`):
   - Ingests downloaded MP4 from user
   - Integrates with renderer for disclosure overlay (`#afiliasi`) and audio synchronization
   - Routes to Automated QC and Human QC
5. Update Production Router integration:
   - Sets default `requested_mode` to `flow_manual`
   - Pre-flight routing resolves `flow_manual` without requiring video provider API
   - Runtime fallback: if operator aborts/times out on Flow manual step, falls back to ASSISTED_AI (slideshow) or HUMAN

### Tests

- Unit: `FlowProductionPackage` correctly formats prompts, shot list, and instructions
- Unit: Video ingestion validates MP4, applies disclosure overlay, and syncs audio
- Unit: Production Router defaults to `flow_manual`
- Unit: Fallback chain `FLOW_MANUAL → ASSISTED_AI → HUMAN`
- Unit: `VideoGenerationProvider` and `VeoVideoAdapter` remain structurally intact and loadable
- Integration: Full pipeline `FLOW_MANUAL` package export and video ingestion
- Integration: Full pipeline `FLOW_MANUAL → ASSISTED_AI` fallback

### E2E Verification

Using ULANZI MT-44 pilot data:
1. Target Flow:
   1 product
   → 1 champion concept
   → 1 champion script
   → 1 FlowProductionPackage
   → 1 video via Google Flow
   → 1 human QC
   → production result
2. CPE executes with default `requested_mode=flow_manual`
3. CPE outputs `FlowProductionPackage`, operator performs Generate + Download in Google Flow UI manually, hands MP4 back to CPE
4. CPE ingests MP4, overlays disclosure `#afiliasi`, syncs voice audio, passes Automated QC (9 checks) and Telegram Human QC
5. Result submitted to Affiliate Engine with `production_mode: "assisted"`

### Failure Cases

- FLOW_MANUAL operator timeout or aborted → fallback to ASSISTED_AI (slideshow) or HUMAN
- Ingested Flow video corrupt or wrong aspect ratio → Auto QC catches, prompt operator retry or fallback to ASSISTED_AI
- All providers fail → downgrade chain terminates at HUMAN
- outcome_unknown → never auto-retry; log and escalate

### Acceptance Criteria

- FLOW_MANUAL is the default production path for MVP
- FlowProductionPackage contains complete champion script, Flow prompt, scene plan, asset requirements, disclosure, and instructions
- User action in Google Flow is strictly manual (Zero UI automation)
- No Gemini/Veo API credentials required for MVP execution
- VideoGenerationProvider interface and Veo adapter preserved as pluggable capability
- Fallback chain works: FLOW_MANUAL → ASSISTED_AI → HUMAN
- Zero changes to Affiliate Engine business model/state

### Git Checkpoint

```
feat(cpe): FLOW_MANUAL default production path with preserved video provider capability
```

### Documentation Update

- `cpe/README.md`: FLOW_MANUAL default mode, pluggable provider architecture
- `cpe/docs/adding-a-provider.md`: step-by-step guide for video providers
- `cpe/docs/flow-manual-guide.md`: operational guide for Google Flow manual execution

---

## Phase 7: Hardening + Failure Matrix Validation

### Objective

Memperkuat error handling, memvalidasi seluruh failure matrix secara komprehensif, dan memastikan semua fallback path bekerja end-to-end.

### Components

No new components — this phase tests and hardens existing ones.

### Dependencies

- Phases 0–6 complete

### Implementation Tasks

1. Implement comprehensive failure test suite:
   - Simulate every failure in the failure matrix (architecture doc Section M)
   - Verify correct pre-flight AND runtime fallback behavior for each
   - Verify no blind retry on outcome_unknown
   - Test fallback chain: AUTO_AI → FLOW_MANUAL → ASSISTED_AI → HUMAN
2. Implement cost summary logging:
   - Per-pipeline: tokens, TTS cost, video generation cost, render time, storage bytes
   - Logged in productionValidation for business analysis
3. Validate production job identity:
   - Verify production_job_id is deterministic and unique per attempt
   - Verify regenerate creates new job_id
   - Verify idempotency_key prevents duplicate submissions
4. Validate Human QC flow:
   - Video preview is accessible in Telegram
   - Approve/Reject/Regenerate all produce correct outcomes
   - Regenerate creates idempotent new attempt
5. Validate asset provenance flow:
   - All `requires_review` assets are held for Human QC
   - No automatic rights clearance
   - Provenance metadata is complete in production validation

### Tests

- Unit: every failure mode in the matrix produces correct action
- Unit: outcome_unknown is never auto-retried
- Unit: runtime fallback preserves completed artifacts
- Integration: full pipeline AUTO_AI with all providers available
- Integration: full pipeline AUTO_AI → FLOW_MANUAL fallback
- Integration: full pipeline FLOW_MANUAL → ASSISTED_AI fallback
- Integration: full pipeline ASSISTED_AI → HUMAN fallback
- Integration: full pipeline HUMAN mode
- Integration: regenerate flow with new attempt
- Integration: idempotent duplicate submission

### Acceptance Criteria

- All 19 failure scenarios from the matrix are tested
- Pre-flight AND runtime fallback paths verified
- No unhandled failure mode
- Cost tracking present in all production validations
- All provider adapters replaceable without core changes
- Documentation complete and consistent with implementation

### Git Checkpoint

```
feat(cpe): failure matrix validation and production hardening
```

### Documentation Update

- `cpe/docs/failure-matrix.md`: complete failure/action table with test results
- `cpe/README.md`: hardening and operational notes
