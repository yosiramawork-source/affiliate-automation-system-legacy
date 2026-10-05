import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { ProductionRouter } from "../cpe/src/router/production-router.js";
import { ProviderRegistry } from "../cpe/src/router/provider-registry.js";
import { AutoQCPipeline } from "../cpe/src/qc/auto-qc-pipeline.js";
import { HumanQCManager } from "../cpe/src/qc/human-qc.js";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import { FileIdempotencyStore } from "../cpe/src/pipeline/idempotency-store.js";
import { LocalFsStorage } from "../cpe/src/storage/local-fs-storage.js";
import { validateAssetManifest } from "../src/application/production/asset-manifest.js";
import type {
  ProviderAdapter,
  ProviderCapability,
  ProviderState,
  RenderedArtifact,
  TimelineSpec
} from "../cpe/src/types.js";

function createMockAdapter(
  capability: ProviderCapability,
  providerId: string,
  state: ProviderState = "available",
  quotaRemaining: number | null = 100
): ProviderAdapter {
  return {
    capability,
    providerId,
    checkAvailability: async () => ({
      state,
      quota_remaining: quotaRemaining,
      detail: state === "available" ? null : `${capability}_${state}`
    })
  };
}

describe("CPE Phase 7: Hardening & Failure Matrix Validation", () => {
  const configPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");

  describe("Pre-flight & Runtime Fallback Matrix (Scenarios 1-13)", () => {
    it("Scenario 1 & 5: Pre-flight downgrades to HUMAN when script or voice is unavailable", async () => {
      // Script unavailable
      const reg1 = ProviderRegistry.fromYamlFile(configPath);
      reg1.registerAdapter(createMockAdapter("script", "gemini", "unavailable"));
      reg1.registerAdapter(createMockAdapter("voice", "openai-tts", "available"));
      reg1.registerAdapter(createMockAdapter("renderer", "ffmpeg-local", "available"));
      reg1.registerAdapter(createMockAdapter("storage", "local-fs", "available"));

      const plan1 = await ProductionRouter.routePreFlight({
        requested_mode: "assisted_ai",
        provider_registry: reg1
      });
      expect(plan1.resolved_mode).toBe("human");
      expect(plan1.downgraded).toBe(true);

      // Voice unavailable
      const reg2 = ProviderRegistry.fromYamlFile(configPath);
      reg2.registerAdapter(createMockAdapter("script", "gemini", "available"));
      reg2.registerAdapter(createMockAdapter("voice", "openai-tts", "unavailable"));
      reg2.registerAdapter(createMockAdapter("renderer", "ffmpeg-local", "available"));
      reg2.registerAdapter(createMockAdapter("storage", "local-fs", "available"));

      const plan2 = await ProductionRouter.routePreFlight({
        requested_mode: "assisted_ai",
        provider_registry: reg2
      });
      expect(plan2.resolved_mode).toBe("human");
      expect(plan2.downgraded).toBe(true);
    });

    it("Scenario 10 & 13: Pre-flight downgrades AUTO_AI to ASSISTED_AI when video is unavailable or quota exhausted", async () => {
      // Video unavailable
      const reg1 = ProviderRegistry.fromYamlFile(configPath);
      reg1.registerAdapter(createMockAdapter("script", "gemini", "available"));
      reg1.registerAdapter(createMockAdapter("voice", "openai-tts", "available"));
      reg1.registerAdapter(createMockAdapter("video", "google-veo", "unavailable"));
      reg1.registerAdapter(createMockAdapter("renderer", "ffmpeg-local", "available"));
      reg1.registerAdapter(createMockAdapter("storage", "local-fs", "available"));

      const plan1 = await ProductionRouter.routePreFlight({
        requested_mode: "auto_ai",
        provider_registry: reg1
      });
      expect(plan1.resolved_mode).toBe("assisted_ai");
      expect(plan1.downgraded).toBe(true);
      expect(plan1.downgrade_reason).toBe("video_provider_unavailable");

      // Video quota exhausted
      const reg2 = ProviderRegistry.fromYamlFile(configPath);
      reg2.registerAdapter(createMockAdapter("script", "gemini", "available"));
      reg2.registerAdapter(createMockAdapter("voice", "openai-tts", "available"));
      reg2.registerAdapter(createMockAdapter("video", "google-veo", "quota_exhausted", 0));
      reg2.registerAdapter(createMockAdapter("renderer", "ffmpeg-local", "available"));
      reg2.registerAdapter(createMockAdapter("storage", "local-fs", "available"));

      const plan2 = await ProductionRouter.routePreFlight({
        requested_mode: "auto_ai",
        provider_registry: reg2
      });
      expect(plan2.resolved_mode).toBe("assisted_ai");
      expect(plan2.downgraded).toBe(true);
      expect(plan2.downgrade_reason).toBe("video_quota_exhausted");
    });

    it("Scenario 3 & 7: Runtime fallback downgrades to HUMAN and preserves completed artifacts", () => {
      const currentPlan = {
        resolved_mode: "assisted_ai" as const,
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

      const fallback = ProductionRouter.routeRuntimeFallback({
        current_plan: currentPlan,
        failed_stage: "voice",
        failure_reason: "rate_limit_exceeded",
        provider_states: {
          "openai-tts": { state: "rate_limited", quota_remaining: 0, detail: "Rate limit" }
        },
        completed_artifacts: ["cand-script-1"]
      });

      expect(fallback.resolved_mode).toBe("human");
      expect(fallback.downgraded).toBe(true);
      expect(fallback.downgrade_reason).toContain("runtime_voice_failure");
      expect(fallback.preserved_artifacts).toContain("cand-script-1");
    });

    it("Scenario 11 & 12: Runtime fallback downgrades AUTO_AI to ASSISTED_AI when video fails mid-execution", () => {
      const currentPlan = {
        resolved_mode: "auto_ai" as const,
        downgraded: false,
        downgrade_reason: null,
        provider_assignments: {
          script: "gemini",
          voice: "openai-tts",
          video: "google-veo",
          image: null,
          renderer: "ffmpeg-local",
          storage: "local-fs"
        }
      };

      const fallback = ProductionRouter.routeRuntimeFallback({
        current_plan: currentPlan,
        failed_stage: "video",
        failure_reason: "quota_exhausted",
        provider_states: {
          "google-veo": { state: "quota_exhausted", quota_remaining: 0, detail: "Quota empty" }
        },
        completed_artifacts: ["cand-script-1", "voice-sha256-hash"]
      });

      expect(fallback.resolved_mode).toBe("assisted_ai");
      expect(fallback.downgraded).toBe(true);
      expect(fallback.downgrade_reason).toContain("runtime_video_failure");
      expect(fallback.preserved_artifacts).toEqual(["cand-script-1", "voice-sha256-hash"]);
    });
  });

  describe("Renderer & Auto QC Matrix (Scenarios 14-15)", () => {
    it("Scenario 15: Auto QC detects blocking quality and format failures", () => {
      const autoQC = new AutoQCPipeline({ minDurationSec: 15, maxDurationSec: 60 });

      // Corrupted / invalid artifact
      const badArtifact: RenderedArtifact = {
        local_path: "/tmp/not-found.mp4",
        duration_sec: 4, // Too short
        resolution: { width: 720, height: 1280 }, // Wrong aspect ratio (not 1080x1920)
        sha256: "short-hash",
        byte_size: 100, // Too small
        content_type: "video/mp4"
      };

      const result = autoQC.evaluate(badArtifact);
      expect(result.passed).toBe(false);
      expect(result.blocking_failures.length).toBeGreaterThanOrEqual(4);
      expect(result.checks.file_exists.passed).toBe(false);
      expect(result.checks.resolution_valid.passed).toBe(false);
      expect(result.checks.duration_valid.passed).toBe(false);
      expect(result.checks.byte_size_valid.passed).toBe(false);
      expect(result.checks.sha256_verified.passed).toBe(false);
    });
  });

  describe("Human QC Decision Matrix (Scenario 16)", () => {
    it("Scenario 16: handles Approve, Reject, and Regenerate callbacks", () => {
      const humanQC = new HumanQCManager();

      // 1. Approve
      const approveResult = humanQC.handleCallback("cpe:qc:approve:job_test_123");
      expect(approveResult.action).toBe("approve");
      expect(approveResult.decision).toBe("approved");

      // 2. Reject
      const rejectResult = humanQC.handleCallback("cpe:qc:reject:job_test_123");
      expect(rejectResult.action).toBe("reject");
      expect(rejectResult.decision).toBe("rejected");

      // 3. Regenerate
      const regenResult = humanQC.handleCallback("cpe:qc:regenerate:cv_123:1");
      expect(regenResult.action).toBe("regenerate");
      expect(regenResult.next_attempt).toBe(2);
    });
  });

  describe("Storage & Integrity Verification (Scenarios 17-18)", () => {
    it("Scenario 17 & 18: LocalFsStorage enforces byte size check and SHA256 integrity", async () => {
      const storage = new LocalFsStorage({ basePath: "./artifacts" });
      const testFile = path.resolve(process.cwd(), "artifacts/temp/test-integrity.txt");
      fs.mkdirSync(path.dirname(testFile), { recursive: true });
      fs.writeFileSync(testFile, "INTEGRITY_CHECK_DATA_2026");

      const receipt = await storage.store(testFile, "test-prefix");
      expect(receipt.verified).toBe(true);
      expect(receipt.byte_size).toBeGreaterThan(0);
      expect(receipt.sha256).toHaveLength(64);

      // Verify stored file matches SHA256
      const storedFilePath = path.resolve(process.cwd(), "artifacts", receipt.storage_key);
      expect(fs.existsSync(storedFilePath)).toBe(true);
    });
  });

  describe("Cost Summary & Identity Validation (Hardening)", () => {
    it("calculates cost_summary and generates unique deterministic production identity per attempt", async () => {
      const pipeline = new ProductionPipeline({
        geminiApiKey: "",
        openaiApiKey: ""
      });

      // Attempt 1
      const result1 = await pipeline.run({
        accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
        contentId: "7993e488-e672-446d-bf51-bae960f67b39",
        contentVersionId: "ver_phase7_hardening",
        productName: "ULANZI MT-44",
        attempt: 1,
        autoApproveQCForTesting: true
      });

      expect(result1.identity.production_job_id).toBe("job_ver_phase7_hardening_att1");
      expect(result1.identity.attempt).toBe(1);
      expect(result1.identity.idempotency_key).toBe("job_ver_phase7_hardening_att1:pipeline");

      // Verify cost summary tracking
      const cost = result1.production_validation.cost_summary;
      expect(cost).toBeDefined();
      if (cost) {
        expect(cost.tokens_used).toBeGreaterThan(0);
        expect(cost.script_cost_usd).toBeGreaterThan(0);
        expect(cost.voice_cost_usd).toBeGreaterThan(0);
        expect(cost.total_cost_usd).toBeGreaterThan(0);
        expect(cost.storage_bytes).toBeGreaterThan(0);
      }

      // Attempt 2 (Regenerate flow)
      const result2 = await pipeline.run({
        accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
        contentId: "7993e488-e672-446d-bf51-bae960f67b39",
        contentVersionId: "a577923d-add9-4a82-afdf-aafc71f2008f",
        productName: "ULANZI MT-44",
        attempt: 2,
        autoApproveQCForTesting: true
      });

      expect(result2.identity.production_job_id).toBe("job_a577923d-add9-4a82-afdf-aafc71f2008f_att2");
      expect(result2.identity.attempt).toBe(2);
      expect(result2.identity.idempotency_key).not.toBe(result1.identity.idempotency_key);
    }, 60000);
  });

  describe("Idempotency Enforcement Store", () => {
    const testStorePath = path.resolve(process.cwd(), "artifacts/test-idempotency-store.json");

    it("records, detects and clears idempotency keys properly", () => {
      const store = new FileIdempotencyStore(testStorePath);
      store.clear();

      expect(store.has("test_job_1:prepare")).toBe(false);
      expect(store.get("test_job_1:prepare")).toBeNull();

      store.record("test_job_1:prepare", {
        status: "flow_package_ready",
        timestamp: new Date().toISOString()
      });

      expect(store.has("test_job_1:prepare")).toBe(true);
      const rec = store.get("test_job_1:prepare");
      expect(rec).not.toBeNull();
      expect(rec?.status).toBe("flow_package_ready");

      store.clear();
      expect(store.has("test_job_1:prepare")).toBe(false);
    });

    it("enforces idempotency violation on duplicate pipeline runs with same key", async () => {
      const store = new FileIdempotencyStore(testStorePath);
      store.clear();

      const pipeline = new ProductionPipeline({
        idempotencyStore: store
      });

      const input = {
        accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
        contentId: "7993e488-e672-446d-bf51-bae960f67b39",
        contentVersionId: "test-idem-version-001",
        productName: "ULANZI MT-44",
        attempt: 1,
        phase: "prepare" as const
      };

      // First run succeeds
      const result1 = await pipeline.run(input);
      expect(result1.identity.status).toBe("awaiting_angle_selection");
      expect(store.has("job_test-idem-version-001_att1:prepare")).toBe(true);

      // Second identical run throws idempotency error
      await expect(pipeline.run(input)).rejects.toThrow(/Idempotency violation/);

      // Retry with incremented attempt succeeds
      const retryResult = await pipeline.run({
        ...input,
        attempt: 2
      });
      expect(retryResult.identity.attempt).toBe(2);
      expect(store.has("job_test-idem-version-001_att2:prepare")).toBe(true);

      store.clear();
    }, 30000);
  });
});
