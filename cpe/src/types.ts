/**
 * Content Production Engine (CPE) v0.2 Type Definitions
 * Sibling media execution subsystem to Affiliate Engine.
 */

export type ProviderCapability =
  | "script"
  | "voice"
  | "video"
  | "image"
  | "renderer"
  | "storage";

export type ProviderState =
  | "available"
  | "degraded"
  | "quota_exhausted"
  | "rate_limited"
  | "disabled"
  | "unavailable";

export type ProductionMode = "flow_manual" | "auto_ai" | "assisted_ai" | "human";

export interface ProviderAvailability {
  state: ProviderState;
  quota_remaining: number | null;
  detail: string | null;
}

export interface ProviderAdapter {
  readonly capability: ProviderCapability;
  readonly providerId: string;
  checkAvailability(): Promise<ProviderAvailability>;
}

export interface AdapterConfig {
  model?: string;
  voice?: string;
  binary?: string;
  base_path?: string;
  capability?: string;
  [key: string]: unknown;
}

export interface CapabilityConfig {
  enabled: boolean;
  priority: string[];
  adapters: Record<string, AdapterConfig>;
}

export interface ProvidersConfig {
  providers: {
    script: CapabilityConfig;
    voice: CapabilityConfig;
    video: CapabilityConfig;
    image: CapabilityConfig;
    renderer: CapabilityConfig;
    storage: CapabilityConfig;
  };
}

export interface FallbackPolicy {
  flow_manual_fallback: "assisted_ai";
  auto_ai_fallback: "flow_manual" | "assisted_ai";
  assisted_ai_fallback: "human";
  human_fallback: null;
}

export interface ProviderAssignments {
  script: string | null;
  voice: string | null;
  video: string | null;
  image: string | null;
  renderer: string | null;
  storage: string | null;
}

export interface ProductionRouterPlan {
  resolved_mode: ProductionMode;
  downgraded: boolean;
  downgrade_reason: string | null;
  provider_assignments: ProviderAssignments;
}

export interface RuntimeFallbackInput {
  current_plan: ProductionRouterPlan;
  failed_stage: "script" | "voice" | "asset" | "video" | "render";
  failure_reason: string;
  provider_states: Record<string, ProviderAvailability>;
  completed_artifacts?: string[];
}

export interface RuntimeFallbackPlan extends ProductionRouterPlan {
  fallback_from_stage: string;
  preserved_artifacts: string[];
}

export interface ProductTruth {
  product_id?: string;
  product_name: string;
  brand?: string;
  category: string;
  verified_attributes: Record<string, string | number | boolean>;
  pricing: {
    amount: number | null;
    currency: string;
    formatted?: string;
  };
  rating: {
    score: number | null;
    review_count?: number;
    formatted?: string;
  };
  sales_signal: string | null;
  seller: {
    name: string;
    is_official: boolean;
  };
  permissible_angles: string[];
  forbidden_claim_rules: string[];
  raw_factual_summary: string;
  enrichment?: EnrichedProductTruth;
}

// Product Research & Enrichment Types
export type SourceTier = 1 | 2 | 3 | 4 | 5 | 6;
export type FactClassification = "known" | "likely" | "unknown" | "conflicted";

export interface SourceEvidence {
  source_id: string;
  tier: SourceTier;
  source_name: string;
  source_url: string;
  source_domain: string;
  retrieved_at: string;
  extraction_method?: "web_extract" | "manual" | "api" | "catalog";
  raw_content_snippet?: string;
}

export interface EnrichedFact {
  attribute_name: string;
  value: string | number | boolean;
  classification: FactClassification;
  confidence: number;
  sources: SourceEvidence[];
  conflict_note?: string;
}

export interface SpecConflict {
  attribute_name: string;
  conflicting_values: Array<{
    source_name: string;
    tier?: SourceTier;
    value: string | number | boolean;
  }>;
  is_material: boolean;
  resolution_note?: string;
}

export interface FactDerivation {
  fact: string;
  benefit: string;
  customer_problem: string;
  persuasive_story: string;
  classification: FactClassification;
  evidence_source_ids?: string[];
}

export interface CreativeScore {
  audience_relevance: number;
  hook_strength: number;
  visualizability: number;
  originality: number;
  product_fit: number;
  cta_potential: number;
  production_feasibility: number;
  claim_safety: number;
  composite_score: number;
}

export interface CreativeHypothesis extends CreativeAngleDetails {
  hypothesis_id: string;
  taxonomy_category: string;
  grounding_facts: string[];
  production_feasibility?: "high" | "medium" | "low";
  score_breakdown?: CreativeScore;
}

export interface EnrichedProductTruth extends ProductTruth {
  identified_variant?: {
    model_name: string;
    sku_or_mpn?: string;
    color_or_finish?: string;
    included_accessories?: string[];
  };
  enrichment_sources: SourceEvidence[];
  enriched_attributes: EnrichedFact[];
  attribute_conflicts: SpecConflict[];
  discovered_asset_urls: string[];
  fact_derivations: FactDerivation[];
  enrichment_metadata?: {
    enriched_at: string;
    sources_checked: number;
    duration_ms: number;
    enrichment_mode: "live" | "cached" | "fallback";
  };
}

export type ClaimType = "verified_factual" | "permissible_subjective" | "forbidden_claim";

export interface ClaimEvaluation {
  claim_text: string;
  claim_type: ClaimType;
  passed: boolean;
  reason?: string;
}

export interface ClaimValidationResult {
  passed: boolean;
  score: number; // 0.0 - 10.0
  evaluations: ClaimEvaluation[];
  forbidden_claims_detected: string[];
  unsupported_facts_detected: string[];
}

// Strategy & Script Types
export interface StrategyInput {
  product_name: string;
  seller_name: string;
  platform: string;
  price_amount: number | null;
  rating: number | null;
  sales_signal: string | null;
  research_signals: Record<string, string>;
  product_truth?: ProductTruth;
  brief_description: string;
  audience: { target: string; locale: string };
  angle: string | null;
  intended_format: string | null;
  required_disclosures: string[];
  content_constraints: {
    has_physical_product: boolean;
    max_duration_sec: number;
    aspect_ratio: "9:16";
  };
}

export interface ContentStrategy {
  content_type:
    | "informational_curation"
    | "review"
    | "comparison"
    | "tutorial"
    | "unboxing";
  hook_approach: string;
  narrative_voice: string;
  key_selling_points: string[];
  disclosure_placement: string;
  constraint_notes: string[];
}

export interface CreativeAngleDetails {
  angle_name: string;
  target_audience: string;
  core_problem: string;
  creative_idea: string;
  why_compelling: string;
  product_presentation: string;
  recommended_cta: string;
}

export interface ScriptCandidate {
  candidate_id: string;
  script_text: string;
  hook_line: string;
  cta_text: string;
  estimated_duration_sec: number;
  disclosure_text: string;
  creative_details?: CreativeAngleDetails;
  quality_signals: {
    hook_strength: number;
    information_density: number;
    disclosure_compliance: boolean;
    no_false_claims: boolean;
    claim_validation_score?: number;
    angle_category?: string;
    claim_validation?: ClaimValidationResult;
  };
}

export interface ChampionScript {
  candidate_id: string;
  script_text: string;
  hook_line: string;
  cta_text: string;
  estimated_duration_sec: number;
  disclosure_text: string;
  selection_rationale: string;
}

// Voice Types
export interface VoiceSynthesisInput {
  script_text: string;
  voice_config: { voice_id: string; speed: number };
  output_format: "mp3" | "wav";
}

export interface AudioArtifact {
  local_path: string;
  duration_sec: number;
  sha256: string;
  byte_size: number;
  content_type: string;
  source_type: "ai_generated";
  provider_id: string;
  cost_estimate: number | null;
}

// Asset Types
export type AssetSourceType =
  | "creator_owned"
  | "seller_authorized"
  | "licensed"
  | "platform_provided"
  | "ai_generated"
  | "assisted_production"
  | "unknown";

export type AssetRightsStatus =
  | "cleared"
  | "fair_use_affiliate"
  | "ai_generated_owned"
  | "requires_review"
  | "restricted";

export interface AssetEntry {
  asset_ref: string;
  source_type: AssetSourceType;
  source_reference: string;
  rights_status: AssetRightsStatus;
  sha256: string;
  byte_size: number;
  content_type: string;
}

export interface AssetGatherInput {
  product_name: string;
  image_urls: string[];
  raw_reference?: Record<string, unknown>;
  require_real_visuals?: boolean;
  discovered_image_urls?: string[];
}

// Video Generation Types
export interface VideoGenInput {
  script: ChampionScript;
  assets: AssetEntry[];
  style: { aspect_ratio: "9:16"; duration_target_sec: number };
  idempotency_key: string;
}

export interface VideoArtifact {
  local_path: string;
  sha256: string;
  byte_size: number;
  duration_sec: number;
  content_type: "video/mp4";
  source_type: "ai_generated";
  provider_id: string;
}

// Render Types
export interface TimelineSegment {
  type: "image" | "video" | "title_card";
  asset_ref: string;
  start_sec: number;
  duration_sec: number;
  effect: "ken_burns" | "static" | "fade";
}

export interface TimelineSpec {
  segments: TimelineSegment[];
  audio_track: {
    asset_ref: string;
    start_sec: number;
  };
  subtitles: {
    srt_path: string;
  };
  disclosure_overlay: {
    text: string;
    position: "bottom";
    start_sec: number;
    duration_sec: number;
  };
  output_spec: {
    width: 1080;
    height: 1920;
    codec: "h264";
    audio_codec: "aac";
    format: "mp4";
    fps: 30;
  };
}

export interface RenderedArtifact {
  local_path: string;
  sha256: string;
  byte_size: number;
  content_type: "video/mp4";
  duration_sec: number;
  resolution: { width: number; height: number };
}

// Automated QC Types
export interface QCCheckItem {
  passed: boolean;
  value?: unknown;
  min?: number;
  max?: number;
  width?: number;
  height?: number;
  detail?: string;
}

export interface AutomatedQCResult {
  passed: boolean;
  checks: {
    file_exists: QCCheckItem;
    content_type_valid: QCCheckItem;
    byte_size_valid: QCCheckItem;
    duration_valid: QCCheckItem;
    resolution_valid: QCCheckItem;
    audio_present: QCCheckItem;
    disclosure_present: QCCheckItem;
    sha256_verified: QCCheckItem;
    render_integrity: QCCheckItem;
  };
  blocking_failures: string[];
}

// Storage Receipt
export interface StorageReceipt {
  storage_key: string;
  sha256: string;
  byte_size: number;
  content_type?: string;
  url?: string;
  verified: boolean;
}

// Artifact Manifest (matches Affiliate Engine contract)
export interface ManifestItem {
  storageKey: string;
  sha256: string;
  byteSize: number;
  contentType: string;
  sourceType: "assisted_production" | "human_upload";
  rightsReference?: string;
}

export type ArtifactManifest = ManifestItem[];

// Human QC & Production Validation
export interface HumanQCRecord {
  reviewer: string;
  decision: "approved" | "rejected" | "regenerate";
  reason_code: string | null;
  reviewed_at: string;
}

export interface HumanQCDecision {
  decision: "approved" | "rejected" | "regenerate";
  action: "approve" | "reject" | "regenerate";
  job_id: string;
  reason_code?: string;
  notes?: string;
  content_version_id?: string;
  next_attempt?: number;
  new_production_job_id?: string;
  timestamp: string;
}

export interface CostSummary {
  tokens_used?: number;
  script_cost_usd: number;
  voice_cost_usd: number;
  video_cost_usd: number;
  render_duration_ms: number;
  storage_bytes: number;
  total_cost_usd: number;
}

export interface ProductionValidation {
  resolved_mode: string;
  downgraded: boolean;
  downgrade_reason: string | null;
  auto_qc: AutomatedQCResult;
  human_qc: HumanQCRecord;
  script_generation: {
    candidates_generated: number;
    champion_candidate_id: string;
    token_cost_estimate: number | null;
  };
  voice_generation: {
    provider_id: string;
    duration_sec: number;
  };
  asset_provenance: AssetEntry[];
  render_spec: {
    resolution: string;
    duration_sec: number;
    codec: string;
  };
  cost_summary?: CostSummary;
}

// Durable Production Job Identity
export interface ProductionJobIdentity {
  production_job_id: string;
  content_version_id: string;
  attempt: number;
  idempotency_key: string;
  correlation_id: string;
  status:
    | "routed"
    | "scripting"
    | "asset_gathering"
    | "generating"
    | "awaiting_angle_selection"
    | "flow_package_ready"
    | "awaiting_external_video"
    | "ingesting"
    | "rendering"
    | "auto_qc"
    | "human_qc"
    | "submitting"
    | "done"
    | "failed";
  input_artifacts?: Record<string, unknown>;
  output_artifacts?: Record<string, unknown>;
}

// Pipeline Input & Output Contracts
export interface PipelineInput {
  production_job_id: string;
  content_version_id: string;
  content_id: string;
  account_id: string;
  selection_id: string;
  offer_id: string;
  requested_mode: ProductionMode;
  attempt: number;
  idempotency_key: string;
  correlation_id: string;
  brief: {
    description?: string;
    [key: string]: unknown;
  };
  script_data?: {
    [key: string]: unknown;
  };
  audience_snapshot?: {
    locale?: string;
    target?: string;
    [key: string]: unknown;
  };
  research_context?: {
    rating?: number;
    signals?: Record<string, string>;
    platform?: string;
    seller_name?: string;
    product_name?: string;
    sales_volume_string?: string;
    image_urls?: string[];
    [key: string]: unknown;
  };
  required_disclosures: string[];
  content_constraints: {
    has_physical_product: boolean;
    max_duration_sec: number;
    aspect_ratio: "9:16";
  };
}

export interface PipelineOutput {
  production_job_id: string;
  status: "draft_ready" | "failed";
  resolved_mode: ProductionMode;
  downgraded: boolean;
  downgrade_reason: string | null;
  rendered_artifact?: RenderedArtifact;
  auto_qc?: AutomatedQCResult;
  asset_provenance?: AssetEntry[];
  champion_script?: ChampionScript;
  storage_receipt?: StorageReceipt | null;
  production_validation?: ProductionValidation;
  asset_manifest?: ArtifactManifest;
  flow_package?: FlowProductionPackage;
  error?: string | null;
}

export interface FlowPackageDeliveryResult {
  delivered: boolean;
  reason?: string;
  summary_message_id?: string;
  prompt_message_id?: string;
  audio_sent?: boolean;
  assets_sent_count?: number;
  error?: string;
}

export interface AnglePickerResult {
  delivered: boolean;
  message_id?: string;
  job_id: string;
  angles_presented: number;
  reason?: string;
  error?: string;
}

export interface CreativePackageResult {
  delivered: boolean;
  photo_count: number;
  prompt_message_id?: string;
  selected_angle: string;
  selected_candidate_id: string;
  reason?: string;
  error?: string;
}

export interface PrepareJobState {
  job_id: string;
  content_version_id: string;
  product_name: string;
  account_id: string;
  content_id: string;
  attempt: number;
  correlation_id: string;
  status: "awaiting_angle_selection" | "flow_package_ready";
  strategy: ContentStrategy;
  ranked_candidates: ScriptCandidate[];
  product_truth: ProductTruth;
  assets: AssetEntry[];
  image_urls?: string[];
  package_dir: string;
  angle_picker_message_id?: string;
  created_at: string;
  selected_angle_index?: number;
  selected_candidate_id?: string;
  champion_script?: ChampionScript;
  voice_audio_path?: string;
  creative_package_message_id?: string;
  selected_at?: string;
}

export interface PipelineExecutionResult {
  identity: ProductionJobIdentity;
  router_plan: ProductionRouterPlan;
  champion_script?: ChampionScript;
  voice_artifact?: AudioArtifact;
  assets: AssetEntry[];
  timeline?: TimelineSpec;
  rendered_video?: RenderedArtifact;
  auto_qc?: AutomatedQCResult;
  storage_receipt?: StorageReceipt;
  manifest?: ArtifactManifest;
  human_qc_notification?: unknown;
  production_validation?: ProductionValidation;
  flow_package?: FlowProductionPackage;
  package_delivery?: FlowPackageDeliveryResult;
  angle_picker?: AnglePickerResult;
  creative_package?: CreativePackageResult;
}

// Flow Production Package Types
export interface FlowShotItem {
  shot_index: number;
  segment_title: string;
  duration_sec: number;
  visual_prompt: string;
  camera_movement: string;
  narration_text: string;
}

export interface FlowAssetRequirement {
  asset_id: string;
  source_reference: string;
  local_path: string;
  provenance: {
    source_type: AssetSourceType;
    rights_status: AssetRightsStatus;
  };
}

export interface FlowProductionPackage {
  package_id: string;
  production_job_id: string;
  content_version_id: string;
  product_name: string;
  aspect_ratio: "9:16";
  target_resolution: "1080x1920";
  champion_script: ChampionScript;
  candidates_generated?: number;
  flow_generation_prompt: string;
  scene_plan: FlowShotItem[];
  asset_requirements: FlowAssetRequirement[];
  voice_audio_path: string;
  disclosure: {
    required: boolean;
    text: string;
    placement: string;
  };
  production_instructions: string[];
  created_at: string;
}
