import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type {
  ProductionMode,
  ProductionJobIdentity,
  StrategyInput,
  ChampionScript,
  AudioArtifact,
  AssetEntry,
  TimelineSpec,
  RenderedArtifact,
  AutomatedQCResult,
  StorageReceipt,
  ArtifactManifest,
  ProductionValidation,
  PipelineExecutionResult,
  FlowProductionPackage,
  AnglePickerResult,
  CreativePackageResult,
  PrepareJobState
} from "../types.js";
import { ProductionRouter } from "../router/production-router.js";
import { ProviderRegistry } from "../router/provider-registry.js";
import { ContentStrategist } from "../strategy/content-strategist.js";
import { GeminiScriptAdapter } from "../adapters/script/gemini-script-adapter.js";
import { OpenAITTSAdapter } from "../adapters/voice/openai-tts-adapter.js";
import { ProductAssetGatherer } from "../adapters/asset/product-asset-gatherer.js";
import { TimelineAssembler } from "../renderer/timeline-assembler.js";
import { FFmpegRenderer } from "../renderer/ffmpeg-renderer.js";
import { AutoQCPipeline } from "../qc/auto-qc-pipeline.js";
import { LocalFsStorage } from "../storage/local-fs-storage.js";
import { ManifestBuilder } from "../manifest/manifest-builder.js";
import { HumanQCManager } from "../qc/human-qc.js";
import { ProductTruthAssembler } from "../truth/product-truth-assembler.js";
import { VeoVideoAdapter } from "../adapters/video/veo-video-adapter.js";
import type { VideoGenerationProvider } from "../adapters/video/video-provider.js";
import type { VideoArtifact } from "../types.js";
import { FlowPackageBuilder } from "../flow/flow-package-builder.js";
import { FlowPackageDelivery } from "../flow/flow-package-delivery.js";
import { CreativeSelectionDelivery } from "../flow/creative-selection-delivery.js";
import { FullPromptBuilder } from "../flow/full-prompt-builder.js";
import { FlowVideoIngestion } from "../flow/flow-ingestion.js";
import { IdempotencyStore, FileIdempotencyStore } from "./idempotency-store.js";
import { ProductEnrichmentService } from "../research/product-enrichment-service.js";
import type { EnrichedProductTruth } from "../types.js";

export interface ProductionPipelineConfig {
  configPath?: string;
  outputBaseDir?: string;
  baseUrl?: string;
  telegramBotToken?: string;
  reviewerChatId?: string;
  geminiApiKey?: string;
  openaiApiKey?: string;
  veoApiKey?: string;
  videoAdapter?: VideoGenerationProvider;
  fetchFn?: typeof fetch;
  idempotencyStore?: IdempotencyStore;
}

export interface RunPipelineInput {
  accountId: string;
  contentId: string;
  contentVersionId: string;
  versionNumber?: number;
  productName: string;
  category?: string;
  priceAmount?: number;
  rating?: number;
  salesSignal?: string;
  sellerName?: string;
  keyBenefits?: string[];
  specs?: Record<string, unknown>;
  targetAudience?: string;
  platform?: string;
  hasPhysicalProduct?: boolean;
  imageUrls?: string[];
  modePreference?: ProductionMode;
  attempt?: number;
  correlationId?: string;
  autoApproveQCForTesting?: boolean;
  phase?: "prepare" | "select-angle" | "finalize" | "full";
  externalVideoPath?: string;
  preparedPackagePath?: string;
  requireRealVisuals?: boolean;
  notifyTelegram?: boolean;
  jobId?: string;
  selectedAngleIndex?: number;
  merchantUrl?: string;
  enableEnrichment?: boolean;
  enrichmentTimeoutMs?: number;
}

export class ProductionPipeline {
  private registry: ProviderRegistry;
  private router: ProductionRouter;
  private strategist: ContentStrategist;
  private ttsAdapter: OpenAITTSAdapter;
  private assetGatherer: ProductAssetGatherer;
  private timelineAssembler: TimelineAssembler;
  private renderer: FFmpegRenderer;
  private autoQC: AutoQCPipeline;
  private storage: LocalFsStorage;
  private manifestBuilder: ManifestBuilder;
  private humanQC: HumanQCManager;
  private packageDelivery: FlowPackageDelivery;
  private creativeDelivery: CreativeSelectionDelivery;
  private videoAdapter: VideoGenerationProvider;
  private idempotencyStore?: IdempotencyStore;
  private fetchFn?: typeof fetch;

  constructor(config: ProductionPipelineConfig = {}) {
    this.fetchFn = config.fetchFn;
    this.idempotencyStore = config.idempotencyStore;
    const configPath = config.configPath || path.resolve(process.cwd(), "cpe/config/providers.yaml");
    this.registry = ProviderRegistry.fromYamlFile(configPath);
    this.router = new ProductionRouter();

    const scriptAdapter = new GeminiScriptAdapter({
      apiKey: config.geminiApiKey,
      fetchFn: config.fetchFn
    });
    this.registry.registerAdapter(scriptAdapter);

    this.ttsAdapter = new OpenAITTSAdapter({
      apiKey: config.openaiApiKey,
      fetchFn: config.fetchFn
    });
    this.registry.registerAdapter(this.ttsAdapter);

    this.videoAdapter =
      config.videoAdapter ||
      new VeoVideoAdapter({
        apiKey: config.veoApiKey || config.geminiApiKey,
        fetchFn: config.fetchFn
      });
    this.registry.registerAdapter(this.videoAdapter);

    this.assetGatherer = new ProductAssetGatherer({
      fetchFn: config.fetchFn
    });
    this.registry.registerAdapter(this.assetGatherer);

    this.renderer = new FFmpegRenderer();
    this.registry.registerAdapter(this.renderer);

    this.storage = new LocalFsStorage({
      baseUrl: config.baseUrl
    });
    this.registry.registerAdapter(this.storage);

    this.strategist = new ContentStrategist(scriptAdapter);
    this.timelineAssembler = new TimelineAssembler();
    this.autoQC = new AutoQCPipeline();
    this.manifestBuilder = new ManifestBuilder();
    this.humanQC = new HumanQCManager({
      botToken: config.telegramBotToken,
      reviewerChatId: config.reviewerChatId,
      fetchFn: config.fetchFn
    });
    this.packageDelivery = new FlowPackageDelivery({
      botToken: config.telegramBotToken,
      reviewerChatId: config.reviewerChatId,
      fetchFn: config.fetchFn
    });
    this.creativeDelivery = new CreativeSelectionDelivery({
      botToken: config.telegramBotToken,
      reviewerChatId: config.reviewerChatId,
      fetchFn: config.fetchFn
    });
  }

  /**
   * Centralized strategy input builder reading research signals and constraints.
   */
  private buildStrategyInput(input: RunPipelineInput): StrategyInput {
    const truthAssembler = new ProductTruthAssembler();
    const productTruth = truthAssembler.assemble({
      productName: input.productName,
      category: input.category,
      priceAmount: input.priceAmount ?? null,
      rating: input.rating ?? null,
      salesSignal: input.salesSignal || null,
      sellerName: input.sellerName || "Official Store",
      specs: input.specs ? Object.fromEntries(Object.entries(input.specs).map(([k, v]) => [k, String(v)])) : {}
    });

    return {
      product_name: input.productName,
      seller_name: input.sellerName || "Official Store",
      platform: input.platform || "tiktok",
      price_amount: input.priceAmount ?? null,
      rating: input.rating ?? null,
      sales_signal: input.salesSignal || null,
      product_truth: productTruth,
      research_signals: {
        category: input.category || "General",
        ...(input.specs ? Object.fromEntries(Object.entries(input.specs).map(([k, v]) => [k, String(v)])) : {})
      },
      brief_description: productTruth.raw_factual_summary,
      audience: {
        target: input.targetAudience || "General Buyers",
        locale: "id-ID"
      },
      angle: "practical_utility",
      intended_format: "short_video",
      required_disclosures: ["#afiliasi"],
      content_constraints: {
        has_physical_product: input.hasPhysicalProduct ?? false,
        max_duration_sec: 60,
        aspect_ratio: "9:16"
      }
    };
  }

  /**
   * Phase 1 (Prepare): Generate strategy, rank unique creative angles,
   * gather reference visual assets, save prepare state to disk, and deliver
   * single Angle Picker message with inline buttons to Telegram operator.
   */
  async runPrepare(input: RunPipelineInput): Promise<PipelineExecutionResult> {
    const attempt = input.attempt || 1;
    const jobId = input.jobId || `job_${input.contentVersionId}_att${attempt}`;
    const correlationId = input.correlationId || crypto.randomUUID();

    const idemKey = `${jobId}:prepare`;
    if (this.idempotencyStore?.has(idemKey)) {
      throw new Error(
        `Idempotency violation: job ${idemKey} already executed. Use a new attempt number or content version for retry.`
      );
    }

    // 1. Pre-flight routing
    const routerPlan = await ProductionRouter.routePreFlight({
      requested_mode: input.modePreference || "flow_manual",
      provider_registry: this.registry
    });

    // 2. Product Research & Enrichment
    let enrichedTruth: EnrichedProductTruth | undefined;
    if (input.enableEnrichment !== false) {
      try {
        const enrichmentService = new ProductEnrichmentService({
          fetchFn: this.fetchFn,
          timeoutMs: input.enrichmentTimeoutMs ?? 20000
        });
        enrichedTruth = await enrichmentService.enrich({
          productName: input.productName,
          merchantUrl: input.merchantUrl,
          existingSpecs: input.specs as Record<string, any>,
          priceAmount: input.priceAmount,
          rating: input.rating,
          salesSignal: input.salesSignal,
          sellerName: input.sellerName,
          category: input.category
        });
      } catch (err) {
        console.warn(`[Pipeline] Product enrichment skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 3. Script strategy and candidate generation
    const strategyInput = this.buildStrategyInput(input);
    if (enrichedTruth) {
      strategyInput.product_truth = enrichedTruth;
      strategyInput.brief_description = enrichedTruth.raw_factual_summary;
    }
    const strategyResult = await this.strategist.run(strategyInput);

    // 4. Asset gathering with provenance (including discovered assets)
    const assets: AssetEntry[] = await this.assetGatherer.gatherProductAssets({
      product_name: input.productName,
      image_urls: input.imageUrls || [],
      discovered_image_urls: enrichedTruth?.discovered_asset_urls || [],
      require_real_visuals: input.requireRealVisuals
    });

    // 4. Save prepare state to disk
    const packageDir = path.resolve(process.cwd(), "cpe/output/flow-packages", jobId);
    fs.mkdirSync(packageDir, { recursive: true });
    const prepareStatePath = path.join(packageDir, "prepare-state.json");

    const prepareState: PrepareJobState = {
      job_id: jobId,
      content_version_id: input.contentVersionId,
      product_name: input.productName,
      account_id: input.accountId,
      content_id: input.contentId,
      attempt,
      correlation_id: correlationId,
      status: "awaiting_angle_selection",
      strategy: strategyResult.strategy,
      ranked_candidates: strategyResult.candidates,
      product_truth: strategyInput.product_truth || new ProductTruthAssembler().assemble({
        productName: input.productName,
        category: input.category,
        priceAmount: input.priceAmount ?? null,
        rating: input.rating ?? null,
        salesSignal: input.salesSignal || null,
        sellerName: input.sellerName || "Official Store"
      }),
      assets,
      image_urls: input.imageUrls,
      package_dir: packageDir,
      created_at: new Date().toISOString()
    };

    // 5. Deliver single Angle Picker message with inline buttons to Telegram operator
    let anglePickerResult: AnglePickerResult | undefined = undefined;
    if (input.notifyTelegram !== false) {
      anglePickerResult = await this.creativeDelivery.sendAnglePicker({
        jobId,
        productName: input.productName,
        candidates: strategyResult.candidates
      });
      if (anglePickerResult?.message_id) {
        prepareState.angle_picker_message_id = anglePickerResult.message_id;
      }
    }

    fs.writeFileSync(prepareStatePath, JSON.stringify(prepareState, null, 2), "utf-8");

    const identity: ProductionJobIdentity = {
      production_job_id: jobId,
      content_version_id: input.contentVersionId,
      attempt,
      idempotency_key: `${jobId}:flow_prepare`,
      correlation_id: correlationId,
      status: "awaiting_angle_selection",
      input_artifacts: {
        product_name: input.productName,
        attempt
      },
      output_artifacts: {
        prepare_state_path: prepareStatePath,
        package_dir: packageDir,
        angle_picker: anglePickerResult
      }
    };

    this.idempotencyStore?.record(idemKey, {
      status: identity.status,
      timestamp: new Date().toISOString()
    });

    return {
      identity,
      router_plan: routerPlan,
      assets,
      angle_picker: anglePickerResult
    };
  }

  /**
   * Phase 1b (Angle Selected): Triggered after operator chooses a creative angle.
   * Loads prepare state, promotes candidate to champion, synthesizes voiceover,
   * generates full Google Flow prompt, builds and saves FlowProductionPackage to disk,
   * and delivers real photos + full prompt to Telegram.
   */
  async runAngleSelected(input: {
    jobId?: string;
    contentVersionId?: string;
    attempt?: number;
    selectedAngleIndex: number;
    notifyTelegram?: boolean;
    preparedPackagePath?: string;
    correlationId?: string;
  }): Promise<PipelineExecutionResult> {
    const attempt = input.attempt || 1;
    const jobId = input.jobId || (input.contentVersionId ? `job_${input.contentVersionId}_att${attempt}` : "");
    if (!jobId) {
      throw new Error("Cannot run angle selection without jobId or contentVersionId");
    }

    const packageDir = input.preparedPackagePath
      ? (fs.statSync(input.preparedPackagePath).isDirectory()
          ? input.preparedPackagePath
          : path.dirname(input.preparedPackagePath))
      : path.resolve(process.cwd(), "cpe/output/flow-packages", jobId);

    const prepareStatePath = path.join(packageDir, "prepare-state.json");
    if (!fs.existsSync(prepareStatePath)) {
      throw new Error(
        `Cannot select angle: prepare-state.json not found in ${packageDir}. Run prepare phase first.`
      );
    }

    let prepareState: PrepareJobState;
    try {
      prepareState = JSON.parse(fs.readFileSync(prepareStatePath, "utf-8"));
    } catch (err) {
      throw new Error(
        `Failed to parse prepare state at ${prepareStatePath}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const idemKey = `${jobId}:angle_select`;
    if (this.idempotencyStore?.has(idemKey)) {
      if (
        prepareState.status === "flow_package_ready" &&
        prepareState.selected_angle_index === input.selectedAngleIndex
      ) {
        // Idempotent replay: reload package and return
        const pkgFile = path.join(packageDir, "flow-production-package.json");
        let cachedPkg: FlowProductionPackage | undefined = undefined;
        if (fs.existsSync(pkgFile)) {
          cachedPkg = JSON.parse(fs.readFileSync(pkgFile, "utf-8"));
        }
        return {
          identity: {
            production_job_id: jobId,
            content_version_id: prepareState.content_version_id,
            attempt: prepareState.attempt,
            idempotency_key: `${jobId}:angle_select`,
            correlation_id: input.correlationId || prepareState.correlation_id,
            status: "flow_package_ready",
            input_artifacts: {
              product_name: prepareState.product_name,
              selected_angle_index: input.selectedAngleIndex
            },
            output_artifacts: {
              package_dir: packageDir,
              flow_package_id: cachedPkg?.package_id
            }
          },
          router_plan: {
            resolved_mode: "flow_manual",
            downgraded: false,
            downgrade_reason: null,
            provider_assignments: {
              script: "gemini",
              voice: "openai-tts",
              video: null,
              image: null,
              renderer: "ffmpeg-local",
              storage: "local-fs"
            }
          },
          champion_script: prepareState.champion_script,
          assets: prepareState.assets,
          flow_package: cachedPkg
        };
      } else {
        throw new Error(
          `Idempotency violation: angle already selected for job ${jobId} (angle index ${prepareState.selected_angle_index}). Start a new attempt to select a different angle.`
        );
      }
    }

    const candidates = prepareState.ranked_candidates || [];
    if (candidates.length === 0) {
      throw new Error(`Prepare state for ${jobId} has no candidates available`);
    }

    if (input.selectedAngleIndex < 0 || input.selectedAngleIndex >= candidates.length) {
      throw new Error(
        `Invalid angle index ${input.selectedAngleIndex}. Available range: 0 to ${candidates.length - 1}`
      );
    }

    const selectedCandidate = candidates[input.selectedAngleIndex];

    // 1. Promote chosen candidate to ChampionScript
    const championScript: ChampionScript = {
      candidate_id: selectedCandidate.candidate_id,
      script_text: selectedCandidate.script_text,
      hook_line: selectedCandidate.hook_line,
      cta_text: selectedCandidate.cta_text,
      estimated_duration_sec: selectedCandidate.estimated_duration_sec,
      disclosure_text: selectedCandidate.disclosure_text || "#afiliasi",
      selection_rationale: `Selected by operator via creative angle selection (Angle index ${input.selectedAngleIndex}: ${selectedCandidate.quality_signals.angle_category || "custom"}).`
    };

    // 2. Synthesize voiceover audio (deferred until angle selection)
    const voiceArtifact: AudioArtifact = await this.ttsAdapter.synthesize({
      script_text: championScript.script_text,
      voice_config: { voice_id: "coral", speed: 1.0 },
      output_format: "mp3"
    });

    // 3. Craft full prompt and scene plan via FullPromptBuilder
    const fullPrompt = FullPromptBuilder.buildFullPrompt({
      candidate: selectedCandidate,
      product_name: prepareState.product_name,
      assets: prepareState.assets,
      product_truth: prepareState.product_truth
    });

    const scenePlan = FullPromptBuilder.buildScenePlan({
      candidate: selectedCandidate,
      product_name: prepareState.product_name,
      assets: prepareState.assets,
      product_truth: prepareState.product_truth
    });

    // 4. Build and save FlowProductionPackage to disk
    const flowPackage = FlowPackageBuilder.build({
      production_job_id: jobId,
      content_version_id: prepareState.content_version_id,
      product_name: prepareState.product_name,
      champion_script: championScript,
      voice_artifact: voiceArtifact,
      assets: prepareState.assets,
      content_strategy: prepareState.strategy,
      candidates_count: candidates.length,
      product_truth: prepareState.product_truth,
      custom_prompt: fullPrompt,
      custom_scene_plan: scenePlan
    });

    const savedFiles = FlowPackageBuilder.saveToDisk(flowPackage, packageDir);

    // 5. Send real photos + full prompt to Telegram (Tahap 2)
    let creativePackageResult: CreativePackageResult | undefined = undefined;
    if (input.notifyTelegram !== false) {
      creativePackageResult = await this.creativeDelivery.sendCreativePackage({
        jobId,
        productName: prepareState.product_name,
        selectedCandidate,
        fullPrompt,
        assets: prepareState.assets,
        savedAssetsDir: savedFiles.assetsDir
      });
    }

    // 6. Update prepare state file on disk
    prepareState.status = "flow_package_ready";
    prepareState.selected_angle_index = input.selectedAngleIndex;
    prepareState.selected_candidate_id = selectedCandidate.candidate_id;
    prepareState.champion_script = championScript;
    prepareState.voice_audio_path = voiceArtifact.local_path;
    if (creativePackageResult?.prompt_message_id) {
      prepareState.creative_package_message_id = creativePackageResult.prompt_message_id;
    }
    prepareState.selected_at = new Date().toISOString();
    fs.writeFileSync(prepareStatePath, JSON.stringify(prepareState, null, 2), "utf-8");

    const identity: ProductionJobIdentity = {
      production_job_id: jobId,
      content_version_id: prepareState.content_version_id,
      attempt: prepareState.attempt,
      idempotency_key: `${jobId}:angle_select`,
      correlation_id: input.correlationId || prepareState.correlation_id,
      status: "flow_package_ready",
      input_artifacts: {
        product_name: prepareState.product_name,
        selected_angle_index: input.selectedAngleIndex,
        selected_candidate_id: selectedCandidate.candidate_id
      },
      output_artifacts: {
        flow_package_id: flowPackage.package_id,
        package_json_path: savedFiles.packageJsonPath,
        manifest_json_path: savedFiles.manifestJsonPath,
        instructions_path: savedFiles.instructionsPath,
        prompt_path: savedFiles.promptPath,
        package_dir: savedFiles.baseDir,
        assets_dir: savedFiles.assetsDir,
        audio_dir: savedFiles.audioDir,
        voice_audio_path: voiceArtifact.local_path,
        creative_package: creativePackageResult
      }
    };

    this.idempotencyStore?.record(idemKey, {
      status: identity.status,
      timestamp: new Date().toISOString()
    });

    const routerPlan = await ProductionRouter.routePreFlight({
      requested_mode: "flow_manual",
      provider_registry: this.registry
    });

    return {
      identity,
      router_plan: routerPlan,
      champion_script: championScript,
      voice_artifact: voiceArtifact,
      assets: prepareState.assets,
      flow_package: flowPackage,
      creative_package: creativePackageResult
    };
  }

  /**
   * Waits for an angle selection callback from Telegram long-polling,
   * then automatically executes runAngleSelected and delivers the creative package.
   */
  async waitForAngleSelection(
    jobId: string,
    options?: { timeoutMs?: number }
  ): Promise<PipelineExecutionResult | null> {
    const callback = await this.creativeDelivery.listenForAngleCallback({
      jobId,
      timeoutMs: options?.timeoutMs ?? 120000
    });
    if (!callback) {
      return null;
    }
    return this.runAngleSelected({
      jobId: callback.job_id,
      selectedAngleIndex: callback.angle_index,
      notifyTelegram: true
    });
  }

  /**
   * Continuously listens for incoming Telegram callbacks and processes angle selection.
   */
  async listenAndProcessCallbacks(options?: { timeoutMs?: number }): Promise<void> {
    const timeoutMs = options?.timeoutMs ?? 3600000;
    const startTime = Date.now();
    while (Date.now() - startTime < timeoutMs) {
      const callback = await this.creativeDelivery.listenForAngleCallback({
        timeoutMs: 30000
      });
      if (callback) {
        try {
          await this.runAngleSelected({
            jobId: callback.job_id,
            selectedAngleIndex: callback.angle_index,
            notifyTelegram: true
          });
        } catch (err) {
          console.warn(`[CPE] Error processing callback: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  /**
   * Phase 2 (Finalize): Ingest downloaded Google Flow MP4 video, burn #afiliasi disclosure overlay,
   * sync synthesized voiceover audio, run 9-gate Automated QC, upload to storage, build manifest, and notify Human QC.
   */
  async runFinalize(
    input: RunPipelineInput & {
      externalVideoPath: string;
      championScript?: ChampionScript;
      voiceArtifact?: AudioArtifact;
      assets?: AssetEntry[];
      flowPackage?: FlowProductionPackage;
    }
  ): Promise<PipelineExecutionResult> {
    const attempt = input.attempt || 1;
    const jobId = `job_${input.contentVersionId}_att${attempt}`;
    const correlationId = input.correlationId || crypto.randomUUID();

    const idemKey = `${jobId}:finalize`;
    if (this.idempotencyStore?.has(idemKey)) {
      throw new Error(
        `Idempotency violation: job ${idemKey} already executed. Use a new attempt number or content version for retry.`
      );
    }

    // 1. Ingest and validate external MP4 from Google Flow
    const ingestedVideo = FlowVideoIngestion.ingest({
      video_path: input.externalVideoPath,
      production_job_id: jobId,
      content_version_id: input.contentVersionId,
      enforce_aspect_ratio: true,
      min_duration_sec: 3,
      max_duration_sec: 120
    });

    // 2. Prepare or reuse champion script and voice
    let championScript = input.championScript;
    let voiceArtifact = input.voiceArtifact;
    let assets = input.assets || [];
    let loadedPkgData: any = input.flowPackage || null;

    // If preparedPackagePath is provided and components are missing, load from package
    if (input.preparedPackagePath && (!championScript || !voiceArtifact || !loadedPkgData)) {
      let pkgPath = "";
      try {
        const pkgDir = fs.statSync(input.preparedPackagePath).isDirectory()
          ? input.preparedPackagePath
          : path.dirname(input.preparedPackagePath);

        pkgPath = fs.existsSync(path.join(pkgDir, "flow-production-package.json"))
          ? path.join(pkgDir, "flow-production-package.json")
          : path.join(pkgDir, "manifest.json");

        if (fs.existsSync(pkgPath)) {
          const pkgData = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
          loadedPkgData = pkgData;
          if (pkgData.champion_script && !championScript) {
            championScript = pkgData.champion_script;
          }
          if (pkgData.voice_audio_path && !voiceArtifact) {
            const resolvedVoicePath = path.isAbsolute(pkgData.voice_audio_path)
              ? pkgData.voice_audio_path
              : path.resolve(pkgDir, pkgData.voice_audio_path);
            if (fs.existsSync(resolvedVoicePath)) {
              const voiceBuffer = fs.readFileSync(resolvedVoicePath);
              voiceArtifact = {
                source_type: "ai_generated",
                provider_id: "openai-tts",
                local_path: resolvedVoicePath,
                duration_sec: championScript?.estimated_duration_sec || 15,
                sha256: crypto.createHash("sha256").update(voiceBuffer).digest("hex"),
                byte_size: voiceBuffer.length,
                content_type: "audio/mpeg",
                cost_estimate: null
              };
            }
          }
        }
      } catch (err) {
        console.warn(
          `[CPE][ProductionPipeline] Failed to parse prepared package manifest at ${pkgPath}: ${err instanceof Error ? err.message : String(err)}`
        );
        // Fall back to synthesis
      }
    }

    if (!championScript || !voiceArtifact) {
      const strategyInput = this.buildStrategyInput(input);
      const strategyResult = await this.strategist.run(strategyInput);
      championScript = strategyResult.champion;
      voiceArtifact = await this.ttsAdapter.synthesize({
        script_text: championScript.script_text,
        voice_config: { voice_id: "coral", speed: 1.0 },
        output_format: "mp3"
      });
      if (assets.length === 0) {
        assets = await this.assetGatherer.gatherProductAssets({
          product_name: input.productName,
          image_urls: input.imageUrls || [],
          require_real_visuals: input.requireRealVisuals
        });
      }
    }

    // 3. Assemble timeline with ingested video as primary visual asset
    const videoAsset = ingestedVideo.toAssetEntry();
    const timeline: TimelineSpec = this.timelineAssembler.assemble({
      script: championScript,
      voice_artifact: voiceArtifact,
      assets: [videoAsset],
      disclosure_text: championScript.disclosure_text || "#afiliasi"
    });

    // 4. Render vertical video (burns disclosure overlay and syncs audio track)
    const renderedVideo: RenderedArtifact = await this.renderer.render(timeline, {
      outputFilename: `${jobId}_flow_final.mp4`
    });

    // 5. Automated QC checks (9 gates)
    const qcResult: AutomatedQCResult = this.autoQC.evaluate(renderedVideo, timeline);
    if (!qcResult.passed) {
      throw new Error(`Automated QC failed: ${qcResult.blocking_failures.join(", ")}`);
    }

    // 6. Store finalized video artifact
    const storageReceipt: StorageReceipt = await this.storage.store(
      renderedVideo.local_path,
      `content-versions/${input.contentVersionId}`
    );

    // 7. Build Affiliate Engine compliant asset manifest (sourceType: "assisted_production")
    const manifest: ArtifactManifest = this.manifestBuilder.build(
      [storageReceipt],
      "flow_manual"
    );

    // 8. Human QC notification
    const previewUrl = storageReceipt.url || `file://${renderedVideo.local_path}`;
    const heldAssets = assets.filter((a) => a.rights_status === "requires_review");

    const qcNotification = await this.humanQC.sendForReview({
      production_job_id: jobId,
      content_version_id: input.contentVersionId,
      attempt,
      rendered_video: renderedVideo,
      champion_script: championScript,
      video_preview_url: previewUrl,
      assets_requiring_review: heldAssets
    });

    // Operator decision handling
    let qcDecision = "pending_human_review";
    if (input.autoApproveQCForTesting) {
      const callbackResult = this.humanQC.handleCallback(`cpe:qc:approve:${jobId}`);
      qcDecision = callbackResult.decision;
    }

    const routerPlan = {
      resolved_mode: "flow_manual" as const,
      downgraded: false,
      downgrade_reason: null,
      provider_assignments: {
        script: "gemini",
        voice: "openai-tts",
        video: null,
        image: null,
        renderer: "ffmpeg-local",
        storage: "local-fs"
      }
    };

    const productionValidation: ProductionValidation = {
      resolved_mode: "flow_manual",
      downgraded: false,
      downgrade_reason: null,
      auto_qc: qcResult,
      human_qc: {
        reviewer: input.autoApproveQCForTesting ? "operator_test" : "telegram_reviewer",
        decision: (qcDecision === "rejected" ? "rejected" : qcDecision === "approved" ? "approved" : "pending_human_review") as any,
        reason_code: null,
        reviewed_at: new Date().toISOString()
      },
      script_generation: {
        candidates_generated: loadedPkgData?.candidates_generated ?? (championScript ? 1 : 0),
        champion_candidate_id: championScript.candidate_id,
        token_cost_estimate: Number(((championScript.script_text.length / 4) * 0.0000015).toFixed(6)) || 0.002
      },
      voice_generation: {
        provider_id: voiceArtifact.provider_id,
        duration_sec: voiceArtifact.duration_sec
      },
      asset_provenance: [videoAsset],
      render_spec: {
        resolution: `${renderedVideo.resolution.width}x${renderedVideo.resolution.height}`,
        duration_sec: renderedVideo.duration_sec,
        codec: "h264/aac"
      },
      cost_summary: {
        tokens_used: Math.round(championScript.script_text.length / 4) + 200,
        script_cost_usd: Number(((championScript.script_text.length / 4) * 0.0000015).toFixed(6)) || 0.001,
        voice_cost_usd: (voiceArtifact.cost_estimate && voiceArtifact.cost_estimate > 0)
          ? voiceArtifact.cost_estimate
          : (Number((voiceArtifact.duration_sec * 0.0001).toFixed(4)) || 0.001),
        video_cost_usd: 0.0,
        render_duration_ms: Math.round(renderedVideo.duration_sec * 100),
        storage_bytes: storageReceipt.byte_size,
        total_cost_usd: Number(
          (
            (Number(((championScript.script_text.length / 4) * 0.0000015).toFixed(6)) || 0.001) +
            ((voiceArtifact.cost_estimate && voiceArtifact.cost_estimate > 0)
              ? voiceArtifact.cost_estimate
              : (Number((voiceArtifact.duration_sec * 0.0001).toFixed(4)) || 0.001))
          ).toFixed(4)
        )
      }
    };

    const identity: ProductionJobIdentity = {
      production_job_id: jobId,
      content_version_id: input.contentVersionId,
      attempt,
      idempotency_key: `${jobId}:flow_finalize`,
      correlation_id: correlationId,
      status: "done",
      input_artifacts: {
        external_video_path: input.externalVideoPath,
        ingested_sha256: ingestedVideo.sha256,
        attempt
      },
      output_artifacts: {
        video_path: renderedVideo.local_path,
        storage_key: storageReceipt.storage_key,
        sha256: renderedVideo.sha256
      }
    };

    const executionResult: PipelineExecutionResult = {
      identity,
      router_plan: routerPlan,
      champion_script: championScript,
      voice_artifact: voiceArtifact,
      assets: [videoAsset],
      timeline,
      rendered_video: renderedVideo,
      auto_qc: qcResult,
      storage_receipt: storageReceipt,
      manifest,
      human_qc_notification: qcNotification,
      production_validation: productionValidation,
      flow_package: input.flowPackage
    };

    this.idempotencyStore?.record(idemKey, {
      status: executionResult.identity.status,
      timestamp: new Date().toISOString()
    });

    return executionResult;
  }

  async run(input: RunPipelineInput): Promise<PipelineExecutionResult> {
    // Explicit phase dispatch
    if (input.phase === "prepare") {
      return this.runPrepare(input);
    }

    if (input.phase === "select-angle") {
      if (input.selectedAngleIndex === undefined) {
        throw new Error("selectedAngleIndex is required when phase is 'select-angle'");
      }
      return this.runAngleSelected({
        jobId: input.jobId,
        contentVersionId: input.contentVersionId,
        attempt: input.attempt,
        selectedAngleIndex: input.selectedAngleIndex,
        notifyTelegram: input.notifyTelegram,
        preparedPackagePath: input.preparedPackagePath,
        correlationId: input.correlationId
      });
    }

    if (input.phase === "finalize") {
      if (!input.externalVideoPath) {
        throw new Error("externalVideoPath is required when phase is 'finalize'");
      }
      return this.runFinalize(input as any);
    }

    // FLOW_MANUAL mode handling:
    if (input.modePreference === "flow_manual" || (input.externalVideoPath && !input.modePreference)) {
      if (input.externalVideoPath) {
        // Full FLOW_MANUAL execution: Prepare package -> Ingest external MP4 -> Finalize render/QC
        const prepareResult = await this.runPrepare(input);
        const angleResult = await this.runAngleSelected({
          jobId: prepareResult.identity.production_job_id,
          contentVersionId: input.contentVersionId,
          attempt: input.attempt,
          selectedAngleIndex: input.selectedAngleIndex ?? 0,
          notifyTelegram: input.notifyTelegram,
          correlationId: input.correlationId
        });
        return this.runFinalize({
          ...input,
          externalVideoPath: input.externalVideoPath,
          championScript: angleResult.champion_script,
          voiceArtifact: angleResult.voice_artifact,
          assets: angleResult.assets,
          flowPackage: angleResult.flow_package
        });
      } else {
        // No external video provided yet -> run prepare and export package
        return this.runPrepare(input);
      }
    }

    const attempt = input.attempt || 1;
    const jobId = `job_${input.contentVersionId}_att${attempt}`;
    const correlationId = input.correlationId || crypto.randomUUID();

    const idemKey = `${jobId}:full`;
    if (this.idempotencyStore?.has(idemKey)) {
      throw new Error(
        `Idempotency violation: job ${idemKey} already executed. Use a new attempt number or content version for retry.`
      );
    }

    // 1. Pre-flight routing
    const routerPlan = await ProductionRouter.routePreFlight({
      requested_mode: input.modePreference || "assisted_ai",
      provider_registry: this.registry
    });

    // 2. Script strategy and candidate generation
    const strategyInput = this.buildStrategyInput(input);
    const strategyResult = await this.strategist.run(strategyInput);
    const championScript: ChampionScript = strategyResult.champion;

    // 3. Voice synthesis
    const voiceArtifact: AudioArtifact = await this.ttsAdapter.synthesize({
      script_text: championScript.script_text,
      voice_config: { voice_id: "coral", speed: 1.0 },
      output_format: "mp3"
    });

    // 4. Asset gathering with provenance
    const assets: AssetEntry[] = await this.assetGatherer.gatherProductAssets({
      product_name: input.productName,
      image_urls: input.imageUrls || [],
      require_real_visuals: input.requireRealVisuals
    });

    // 4b. Video generation for AUTO_AI mode with dynamic runtime fallback
    let resolvedMode = routerPlan.resolved_mode;
    let isDowngraded = routerPlan.downgraded;
    let downgradeReason = routerPlan.downgrade_reason;
    let visualAssets: AssetEntry[] = assets;

    if (resolvedMode === "auto_ai") {
      try {
        const videoResult = await this.videoAdapter.generate({
          script: championScript,
          assets,
          style: { aspect_ratio: "9:16", duration_target_sec: championScript.estimated_duration_sec || 15 },
          idempotency_key: `${jobId}:video`
        });

        if ("local_path" in videoResult) {
          visualAssets = [
            {
              asset_ref: videoResult.local_path,
              source_type: "ai_generated",
              source_reference: `provider://${this.videoAdapter.providerId}/video/${videoResult.sha256.slice(0, 16)}`,
              rights_status: "ai_generated_owned",
              sha256: videoResult.sha256,
              byte_size: videoResult.byte_size,
              content_type: "video/mp4"
            }
          ];
        }
      } catch (err: any) {
        // Dynamic mid-execution fallback to assisted_ai slideshow
        const fallback = ProductionRouter.routeRuntimeFallback({
          failed_stage: "video",
          failure_reason: err.message,
          provider_states: {
            "google-veo": {
              state: "quota_exhausted",
              quota_remaining: 0,
              detail: err.message
            }
          },
          completed_artifacts: [
            championScript.candidate_id,
            voiceArtifact.sha256
          ],
          current_plan: routerPlan
        });

        resolvedMode = fallback.resolved_mode;
        isDowngraded = fallback.downgraded;
        downgradeReason = fallback.downgrade_reason;
        visualAssets = assets; // Preserved static assets for slideshow fallback
      }
    }

    // 5. Assemble timeline
    const timeline: TimelineSpec = this.timelineAssembler.assemble({
      script: championScript,
      voice_artifact: voiceArtifact,
      assets: visualAssets,
      disclosure_text: championScript.disclosure_text
    });

    // 6. Render vertical video (1080x1920, 30fps)
    const renderedVideo: RenderedArtifact = await this.renderer.render(timeline, {
      outputFilename: `${jobId}.mp4`
    });

    // 7. Automated QC checks
    const qcResult: AutomatedQCResult = this.autoQC.evaluate(renderedVideo, timeline);
    if (!qcResult.passed) {
      throw new Error(`Automated QC failed: ${qcResult.blocking_failures.join(", ")}`);
    }

    // 8. Store video artifact to storage
    const storageReceipt: StorageReceipt = await this.storage.store(
      renderedVideo.local_path,
      `content-versions/${input.contentVersionId}`
    );

    // 9. Build Affiliate Engine compliant asset manifest
    const manifest: ArtifactManifest = this.manifestBuilder.build(
      [storageReceipt],
      resolvedMode
    );

    // 10. Human QC
    const previewUrl = storageReceipt.url || `file://${renderedVideo.local_path}`;
    const heldAssets = assets.filter((a) => a.rights_status === "requires_review");

    const qcNotification = await this.humanQC.sendForReview({
      production_job_id: jobId,
      content_version_id: input.contentVersionId,
      attempt,
      rendered_video: renderedVideo,
      champion_script: championScript,
      video_preview_url: previewUrl,
      assets_requiring_review: heldAssets
    });

    // Operator decision handling
    let qcDecision = "pending_human_review";
    if (input.autoApproveQCForTesting) {
      const callbackResult = this.humanQC.handleCallback(`cpe:qc:approve:${jobId}`);
      qcDecision = callbackResult.decision;
    }

    const productionValidation: ProductionValidation = {
      resolved_mode: resolvedMode,
      downgraded: isDowngraded,
      downgrade_reason: downgradeReason,
      auto_qc: qcResult,
      human_qc: {
        reviewer: input.autoApproveQCForTesting ? "operator_test" : "telegram_reviewer",
        decision: (qcDecision === "rejected" ? "rejected" : qcDecision === "approved" ? "approved" : "pending_human_review") as any,
        reason_code: null,
        reviewed_at: new Date().toISOString()
      },
      script_generation: {
        candidates_generated: strategyResult.candidates.length,
        champion_candidate_id: championScript.candidate_id,
        token_cost_estimate: 0.002
      },
      voice_generation: {
        provider_id: voiceArtifact.provider_id,
        duration_sec: voiceArtifact.duration_sec
      },
      asset_provenance: assets,
      render_spec: {
        resolution: `${renderedVideo.resolution.width}x${renderedVideo.resolution.height}`,
        duration_sec: renderedVideo.duration_sec,
        codec: "h264/aac"
      },
      cost_summary: {
        tokens_used: Math.round(championScript.script_text.length / 4) + 200,
        script_cost_usd: strategyResult.token_cost_estimate ?? 0.002,
        voice_cost_usd: (voiceArtifact.cost_estimate && voiceArtifact.cost_estimate > 0)
          ? voiceArtifact.cost_estimate
          : (Number((voiceArtifact.duration_sec * 0.0001).toFixed(4)) || 0.001),
        video_cost_usd: resolvedMode === "auto_ai" ? 0.05 : 0.0,
        render_duration_ms: Math.round(renderedVideo.duration_sec * 100),
        storage_bytes: storageReceipt.byte_size,
        total_cost_usd: Number(
          (
            (strategyResult.token_cost_estimate ?? 0.002) +
            ((voiceArtifact.cost_estimate && voiceArtifact.cost_estimate > 0)
              ? voiceArtifact.cost_estimate
              : (Number((voiceArtifact.duration_sec * 0.0001).toFixed(4)) || 0.001)) +
            (resolvedMode === "auto_ai" ? 0.05 : 0.0)
          ).toFixed(4)
        )
      }
    };

    const identity: ProductionJobIdentity = {
      production_job_id: jobId,
      content_version_id: input.contentVersionId,
      attempt,
      idempotency_key: `${jobId}:pipeline`,
      correlation_id: correlationId,
      status: "done",
      input_artifacts: {
        product_name: input.productName,
        attempt
      },
      output_artifacts: {
        video_path: renderedVideo.local_path,
        storage_key: storageReceipt.storage_key,
        sha256: renderedVideo.sha256
      }
    };

    const executionResult: PipelineExecutionResult = {
      identity,
      router_plan: routerPlan,
      champion_script: championScript,
      voice_artifact: voiceArtifact,
      assets,
      timeline,
      rendered_video: renderedVideo,
      auto_qc: qcResult,
      storage_receipt: storageReceipt,
      manifest,
      human_qc_notification: qcNotification,
      production_validation: productionValidation
    };

    this.idempotencyStore?.record(idemKey, {
      status: executionResult.identity.status,
      timestamp: new Date().toISOString()
    });

    return executionResult;
  }
}
