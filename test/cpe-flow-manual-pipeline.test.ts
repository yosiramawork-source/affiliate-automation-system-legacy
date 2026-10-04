import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";

describe("CPE: FLOW_MANUAL Phased Pipeline Execution", () => {
  const testDir = path.resolve(process.cwd(), "cpe/output/test-flow-pipeline");
  const sampleFlowMp4 = path.join(testDir, "mock-google-flow.mp4");

  const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === "string" ? url : url.toString();

    if (urlStr.includes("generativelanguage.googleapis.com")) {
      if (urlStr.includes("/v1beta/models?key=")) {
        return { ok: true, status: 200, json: async () => ({ models: [] }) } as unknown as Response;
      }

      const bodyStr = init?.body ? String(init.body) : "";
      let returnJson: string;

      if (bodyStr.includes("creative content strategy")) {
        returnJson = JSON.stringify({
          content_type: "informational_curation",
          hook_approach: "problem-solution",
          narrative_voice: "informed_curator",
          key_selling_points: ["Tripod multifungsi", "Tinggi hingga 149cm"],
          disclosure_placement: "bottom_persistent",
          constraint_notes: ["informational only", "no false ownership"]
        });
      } else {
        returnJson = JSON.stringify([
          {
            candidate_id: "cand-gemini-1",
            script_text: "ULANZI MT-44 adalah tripod multifungsi dengan rating 4.9. Cek keranjang sekarang! #afiliasi",
            hook_line: "Cari tripod all-in-one buat ngonten?",
            cta_text: "Cek keranjang sekarang!",
            estimated_duration_sec: 18,
            disclosure_text: "#afiliasi",
            quality_signals: {
              hook_strength: 9,
              information_density: 9,
              disclosure_compliance: true,
              no_false_claims: true
            }
          }
        ]);
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: returnJson }] } }]
        })
      } as unknown as Response;
    }

    if (urlStr.includes("api.openai.com")) {
      if (urlStr.includes("/v1/models")) {
        return { ok: true, status: 200, json: async () => ({ data: [] }) } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(8192)
      } as unknown as Response;
    }

    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  };

  beforeAll(() => {
    fs.mkdirSync(testDir, { recursive: true });

    // Generate a valid 4-second 1080x1920 test MP4 simulating Google Flow download
    execSync(
      `ffmpeg -y -f lavfi -i color=c=0x1e293b:s=1080x1920:r=30:d=4 -c:v libx264 -pix_fmt yuv420p "${sampleFlowMp4}"`,
      { stdio: "ignore" }
    );
  });

  afterAll(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  function createTestPipeline() {
    return new ProductionPipeline({
      geminiApiKey: "test-gemini-key",
      openaiApiKey: "test-openai-key",
      fetchFn: mockFetch as typeof fetch
    });
  }

  it("runPrepare & runAngleSelected: generates FlowProductionPackage and sets status to flow_package_ready", async () => {
    const pipeline = createTestPipeline();

    const prepResult = await pipeline.runPrepare({
      accountId: "acc_test_001",
      contentId: "cnt_test_001",
      contentVersionId: "ver_test_001",
      productName: "ULANZI MT-44",
      category: "Kamera & Aksesoris",
      targetAudience: "Content Creators",
      hasPhysicalProduct: false
    });

    // 1. Prepare stage: awaiting angle selection
    expect(prepResult.identity.status).toBe("awaiting_angle_selection");
    expect(prepResult.identity.idempotency_key).toContain("flow_prepare");
    expect(prepResult.router_plan.resolved_mode).toBe("flow_manual");

    // 2. Select angle stage: produces full FlowProductionPackage
    const result = await pipeline.runAngleSelected({
      jobId: prepResult.identity.production_job_id,
      contentVersionId: "ver_test_001",
      selectedAngleIndex: 0
    });

    expect(result.identity.status).toBe("flow_package_ready");
    expect(result.flow_package).toBeDefined();
    expect(result.flow_package?.product_name).toBe("ULANZI MT-44");
    expect(result.flow_package?.aspect_ratio).toBe("9:16");
    expect(result.flow_package?.flow_generation_prompt).toContain("Vertical 9:16 portrait video");
    expect(result.flow_package?.scene_plan).toHaveLength(4);
    expect(result.flow_package?.disclosure.required).toBe(true);

    // 3. Audio artifact
    expect(result.voice_artifact?.local_path).toBeDefined();
    expect(fs.existsSync(result.voice_artifact!.local_path)).toBe(true);

    // 4. Output files exist on disk
    const pkgPath = (result.identity.output_artifacts as any)?.package_json_path;
    expect(fs.existsSync(pkgPath)).toBe(true);
  }, 30000);

  it("runFinalize: ingests external MP4, renders #afiliasi overlay, passes Auto QC, and builds manifest", async () => {
    const pipeline = createTestPipeline();

    const result = await pipeline.runFinalize({
      accountId: "acc_test_002",
      contentId: "cnt_test_002",
      contentVersionId: "ver_test_002",
      productName: "ULANZI MT-44",
      externalVideoPath: sampleFlowMp4,
      autoApproveQCForTesting: true
    });

    // 1. Identity
    expect(result.identity.status).toBe("done");
    expect(result.identity.idempotency_key).toContain("flow_finalize");

    // 2. Rendered video
    expect(result.rendered_video).toBeDefined();
    expect(fs.existsSync(result.rendered_video!.local_path)).toBe(true);
    expect(result.rendered_video?.resolution.width).toBe(1080);
    expect(result.rendered_video?.resolution.height).toBe(1920);

    // 3. Auto QC (9 gates all passed)
    expect(result.auto_qc?.passed).toBe(true);
    expect(result.auto_qc?.checks.file_exists.passed).toBe(true);
    expect(result.auto_qc?.checks.content_type_valid.passed).toBe(true);
    expect(result.auto_qc?.checks.resolution_valid.passed).toBe(true);
    expect(result.auto_qc?.checks.disclosure_present.passed).toBe(true);
    expect(result.auto_qc?.checks.sha256_verified.passed).toBe(true);

    // 4. Manifest compliance
    expect(result.manifest).toBeDefined();
    expect(result.manifest?.length).toBeGreaterThan(0);
    expect(result.manifest![0].sourceType).toBe("assisted_production");
    expect(result.manifest![0].sha256).toBe(result.rendered_video?.sha256);

    // 5. Storage receipt
    expect(result.storage_receipt?.sha256).toBe(result.rendered_video?.sha256);
  }, 30000);

  it("run end-to-end: with externalVideoPath executes full FLOW_MANUAL lifecycle seamlessly", async () => {
    const pipeline = createTestPipeline();

    const result = await pipeline.run({
      accountId: "acc_test_003",
      contentId: "cnt_test_003",
      contentVersionId: "ver_test_003",
      productName: "ULANZI MT-44",
      modePreference: "flow_manual",
      externalVideoPath: sampleFlowMp4,
      autoApproveQCForTesting: true
    });

    expect(result.identity.status).toBe("done");
    expect(result.flow_package).toBeDefined();
    expect(result.rendered_video).toBeDefined();
    expect(result.auto_qc?.passed).toBe(true);
    expect(result.manifest?.[0].sourceType).toBe("assisted_production");
  }, 30000);
});
