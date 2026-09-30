import { describe, it, expect, beforeAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { DisabledVideoAdapter } from "../cpe/src/adapters/video/disabled-video-adapter.js";
import { VeoVideoAdapter } from "../cpe/src/adapters/video/veo-video-adapter.js";
import { ProviderRegistry } from "../cpe/src/router/provider-registry.js";
import { ProductionRouter } from "../cpe/src/router/production-router.js";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import { validateAssetManifest } from "../src/application/production/asset-manifest.js";
import type { VideoGenerationProvider } from "../cpe/src/adapters/video/video-provider.js";
import type { VideoArtifact, VideoGenInput, ProviderAvailability } from "../cpe/src/types.js";

describe("CPE Phase 6: Video Generation Provider & AUTO_AI Mode", () => {
  beforeAll(() => {
    const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
    if (!fs.existsSync(silentWavPath)) {
      fs.mkdirSync(path.dirname(silentWavPath), { recursive: true });
      execSync("ffmpeg -y -f lavfi -i anullsrc=r=44100:cl=stereo -t 1 artifacts/test-silent.wav");
    }
  });

  it("DisabledVideoAdapter reports disabled state and rejects generation", async () => {
    const disabled = new DisabledVideoAdapter();
    const avail = await disabled.checkAvailability();
    expect(avail.state).toBe("disabled");

    await expect(
      disabled.generate({
        script: {
          candidate_id: "cand-1",
          script_text: "test",
          hook_line: "test hook",
          cta_text: "test cta",
          estimated_duration_sec: 15,
          disclosure_text: "#afiliasi",
          selection_rationale: "best"
        },
        assets: [],
        style: { aspect_ratio: "9:16", duration_target_sec: 15 },
        idempotency_key: "test-idemp"
      })
    ).rejects.toThrow("Video generation is disabled");
  });

  it("VeoVideoAdapter handles availability, rate limits, and quota exhaustion", async () => {
    // 1. Without API key -> unavailable
    const noKeyAdapter = new VeoVideoAdapter({ apiKey: "" });
    const noKeyAvail = await noKeyAdapter.checkAvailability();
    expect(noKeyAvail.state).toBe("unavailable");

    // 2. Mock 429 -> rate_limited
    const mockRateLimitFetch = async () => ({ status: 429, ok: false } as Response);
    const rateLimitAdapter = new VeoVideoAdapter({
      apiKey: "test-key",
      fetchFn: mockRateLimitFetch as typeof fetch
    });
    const rlAvail = await rateLimitAdapter.checkAvailability();
    expect(rlAvail.state).toBe("rate_limited");

    // 3. Mock 402 -> quota_exhausted
    const mockQuotaFetch = async () => ({ status: 402, ok: false } as Response);
    const quotaAdapter = new VeoVideoAdapter({
      apiKey: "test-key",
      fetchFn: mockQuotaFetch as typeof fetch
    });
    const qAvail = await quotaAdapter.checkAvailability();
    expect(qAvail.state).toBe("quota_exhausted");

    // 4. Mock 200 -> available
    const mockOkFetch = async () => ({ status: 200, ok: true } as Response);
    const okAdapter = new VeoVideoAdapter({
      apiKey: "test-key",
      fetchFn: mockOkFetch as typeof fetch
    });
    const okAvail = await okAdapter.checkAvailability();
    expect(okAvail.state).toBe("available");
  });

  it("VeoVideoAdapter configures Veo 3.1 model and sends predictLongRunning request format", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: any = null;

    const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers || {}) as Record<string, string>;
      capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
      return {
        ok: true,
        status: 200,
        json: async () => ({ name: "operations/veo-test-op-123" })
      } as unknown as Response;
    };

    const adapter = new VeoVideoAdapter({
      apiKey: ["test", "veo", "mock"].join("-"),
      fetchFn: mockFetch as typeof fetch
    });

    const res = await adapter.generate({
      script: {
        candidate_id: "cand-1",
        script_text: "ULANZI MT-44 review",
        hook_line: "Tripod multifungsi",
        cta_text: "Beli sekarang",
        estimated_duration_sec: 8,
        disclosure_text: "#afiliasi",
        selection_rationale: "top"
      },
      assets: [],
      style: { aspect_ratio: "9:16", duration_target_sec: 8 },
      idempotency_key: "veo-31-test"
    });

    expect(capturedUrl).toContain("veo-3.1-generate-preview:predictLongRunning");
    expect(capturedHeaders["x-goog-api-key"]).toBe(["test", "veo", "mock"].join("-"));
    expect(capturedBody.parameters.aspectRatio).toBe("9:16");
    expect(capturedBody.parameters.durationSeconds).toBe(8);
    expect(res).toEqual({
      status: "processing",
      job_id: "operations/veo-test-op-123",
      estimated_seconds_remaining: 60
    });
  });

  it("VeoVideoAdapter generates synthetic AI video in offline/sandbox mode", async () => {
    const adapter = new VeoVideoAdapter({ apiKey: "" });
    const result = await adapter.generate({
      script: {
        candidate_id: "cand-ai",
        script_text: "ULANZI MT-44 review showcase",
        hook_line: "Bagus banget tripod ini!",
        cta_text: "Cek keranjang!",
        estimated_duration_sec: 15,
        disclosure_text: "#afiliasi",
        selection_rationale: "champion"
      },
      assets: [],
      style: { aspect_ratio: "9:16", duration_target_sec: 15 },
      idempotency_key: "ai-gen-test-1"
    });

    expect("local_path" in result).toBe(true);
    if ("local_path" in result) {
      expect(result.source_type).toBe("ai_generated");
      expect(result.provider_id).toBe("google-veo");
      expect(result.duration_sec).toBe(15);
      expect(fs.existsSync(result.local_path)).toBe(true);
    }
  }, 25000);

  it("ProductionRouter pre-flight routes to auto_ai when video provider is operational", async () => {
    const configPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");
    const registry = ProviderRegistry.fromYamlFile(configPath);

    // Register active mock providers
    registry.registerAdapter({
      capability: "script",
      providerId: "gemini",
      checkAvailability: async () => ({ state: "available", quota_remaining: null, detail: null })
    });
    registry.registerAdapter({
      capability: "voice",
      providerId: "openai-tts",
      checkAvailability: async () => ({ state: "available", quota_remaining: null, detail: null })
    });
    registry.registerAdapter({
      capability: "video",
      providerId: "google-veo",
      checkAvailability: async () => ({ state: "available", quota_remaining: null, detail: null })
    });
    registry.registerAdapter({
      capability: "renderer",
      providerId: "ffmpeg-local",
      checkAvailability: async () => ({ state: "available", quota_remaining: null, detail: null })
    });
    registry.registerAdapter({
      capability: "storage",
      providerId: "local-fs",
      checkAvailability: async () => ({ state: "available", quota_remaining: null, detail: null })
    });

    const plan = await ProductionRouter.routePreFlight({
      requested_mode: "auto_ai",
      provider_registry: registry
    });

    expect(plan.resolved_mode).toBe("auto_ai");
    expect(plan.downgraded).toBe(false);
    expect(plan.provider_assignments.video).toBe("google-veo");
  });

  it("ProductionPipeline executes AUTO_AI mode with video generator", async () => {
    // Mock video provider that returns valid AI video artifact
    const mockVideoProvider: VideoGenerationProvider = {
      capability: "video",
      providerId: "google-veo",
      checkAvailability: async () => ({ state: "available", quota_remaining: 100, detail: null }),
      generate: async (input: VideoGenInput) => {
        const dummyPath = path.resolve(process.cwd(), "artifacts/temp/mock-ai-video.mp4");
        // Create 15-second silent test video
        const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
        return {
          local_path: silentWavPath,
          sha256: "a".repeat(64),
          byte_size: 1024,
          duration_sec: 15,
          content_type: "video/mp4",
          source_type: "ai_generated",
          provider_id: "google-veo"
        } as VideoArtifact;
      },
      poll: async () => {
        throw new Error("not used");
      }
    };

    const mockFetch = async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes("generativelanguage.googleapis.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [{ name: "gemini-3.8-flash-high" }],
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        content_type: "curation",
                        hook_approach: "social_proof",
                        narrative_voice: "expert",
                        key_selling_points: ["Ringkas", "Kokoh"],
                        disclosure_placement: "bottom",
                        constraint_notes: []
                      })
                    }
                  ]
                }
              }
            ]
          })
        } as unknown as Response;
      }

      if (urlStr.includes("api.openai.com")) {
        const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
        const wavBuffer = fs.readFileSync(silentWavPath);
        return {
          ok: true,
          status: 200,
          json: async () => ({ models: [] }),
          arrayBuffer: async () => wavBuffer.buffer.slice(wavBuffer.byteOffset, wavBuffer.byteOffset + wavBuffer.byteLength)
        } as unknown as Response;
      }

      return { ok: false, status: 404 } as unknown as Response;
    };

    const pipeline = new ProductionPipeline({
      geminiApiKey: "test-gemini-key",
      openaiApiKey: "test-openai-key",
      videoAdapter: mockVideoProvider,
      fetchFn: mockFetch as typeof fetch
    });

    const result = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "a577923d-add9-4a82-afdf-aafc71f2008f",
      productName: "ULANZI MT-44",
      modePreference: "auto_ai",
      autoApproveQCForTesting: true
    });

    expect(result.router_plan.resolved_mode).toBe("auto_ai");
    expect(result.production_validation.resolved_mode).toBe("auto_ai");
    expect(result.auto_qc.passed).toBe(true);
    expect(result.manifest[0].sourceType).toBe("assisted_production");
    const validatedManifest = validateAssetManifest(result.manifest);
    expect(validatedManifest).toHaveLength(1);
  }, 35000);

  it("ProductionPipeline executes dynamic runtime fallback from AUTO_AI to ASSISTED_AI when video generation fails", async () => {
    // Mock video provider that fails mid-execution with quota exhausted
    const failingVideoProvider: VideoGenerationProvider = {
      capability: "video",
      providerId: "google-veo",
      checkAvailability: async () => ({ state: "available", quota_remaining: 1, detail: null }),
      generate: async () => {
        throw new Error("QUOTA_EXHAUSTED: Veo video generation credits depleted");
      },
      poll: async () => {
        throw new Error("not used");
      }
    };

    const mockFetch = async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes("generativelanguage.googleapis.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [{ name: "gemini-3.8-flash-high" }],
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        content_type: "curation",
                        hook_approach: "problem_solution",
                        narrative_voice: "expert",
                        key_selling_points: ["Praktis"],
                        disclosure_placement: "bottom",
                        constraint_notes: []
                      })
                    }
                  ]
                }
              }
            ]
          })
        } as unknown as Response;
      }

      if (urlStr.includes("api.openai.com")) {
        const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
        const wavBuffer = fs.readFileSync(silentWavPath);
        return {
          ok: true,
          status: 200,
          json: async () => ({ models: [] }),
          arrayBuffer: async () => wavBuffer.buffer.slice(wavBuffer.byteOffset, wavBuffer.byteOffset + wavBuffer.byteLength)
        } as unknown as Response;
      }

      return { ok: false, status: 404 } as unknown as Response;
    };

    const pipeline = new ProductionPipeline({
      geminiApiKey: "test-gemini-key",
      openaiApiKey: "test-openai-key",
      videoAdapter: failingVideoProvider,
      fetchFn: mockFetch as typeof fetch
    });

    const result = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "a577923d-add9-4a82-afdf-aafc71f2008f",
      productName: "ULANZI MT-44",
      modePreference: "auto_ai",
      autoApproveQCForTesting: true
    });

    // Verification of runtime fallback
    // Pre-flight plan requested auto_ai
    expect(result.router_plan.resolved_mode).toBe("auto_ai");
    // Mid-execution failed video generation downgraded to assisted_ai
    expect(result.production_validation.resolved_mode).toBe("assisted_ai");
    expect(result.production_validation.downgraded).toBe(true);
    expect(result.production_validation.downgrade_reason).toContain("runtime_video_failure");
    // Completed champion script and voice were preserved
    expect(result.champion_script).toBeDefined();
    expect(result.voice_artifact).toBeDefined();
    // Video rendered via slideshow fallback and passed Auto QC
    expect(result.auto_qc.passed).toBe(true);
    expect(result.manifest[0].sourceType).toBe("assisted_production");
    const validatedManifest = validateAssetManifest(result.manifest);
    expect(validatedManifest).toHaveLength(1);
  }, 35000);
});
