import { describe, it, expect, beforeAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import { validateAssetManifest } from "../src/application/production/asset-manifest.js";

describe("CPE Phase 5: End-to-End Production Pipeline", () => {
  beforeAll(() => {
    const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
    if (!fs.existsSync(silentWavPath)) {
      fs.mkdirSync(path.dirname(silentWavPath), { recursive: true });
      execSync("ffmpeg -y -f lavfi -i anullsrc=r=44100:cl=stereo -t 1 artifacts/test-silent.wav");
    }
  });

  it("executes vertical slice pipeline producing champion script, 9:16 video, and valid manifest under assisted_ai", async () => {
    const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes("generativelanguage.googleapis.com")) {
        if (urlStr.includes("models?key=")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ models: [] })
          } as unknown as Response;
        }

        // generateContent: determine if asking for strategy or candidates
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
              script_text: "ULANZI MT-44 adalah tripod multifungsi dengan rating 4.9 dari ribuan pembeli. Sangat cocok untuk vlogging dan live streaming. Cek keranjang sekarang! #afiliasi",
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
            candidates: [
              {
                content: {
                  parts: [{ text: returnJson }]
                }
              }
            ]
          })
        } as unknown as Response;
      }

      if (urlStr.includes("api.openai.com")) {
        if (urlStr.includes("/v1/models")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ models: [] })
          } as unknown as Response;
        }

        const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
        const wavBuffer = fs.readFileSync(silentWavPath);
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => wavBuffer.buffer.slice(wavBuffer.byteOffset, wavBuffer.byteOffset + wavBuffer.byteLength)
        } as unknown as Response;
      }

      return {
        ok: false,
        status: 404
      } as unknown as Response;
    };

    const pipeline = new ProductionPipeline({
      geminiApiKey: "test-gemini-key",
      openaiApiKey: "test-openai-key",
      fetchFn: mockFetch as typeof fetch
    });

    const result = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "a577923d-add9-4a82-afdf-aafc71f2008f",
      productName: "ULANZI MT-44",
      category: "Kamera & Aksesoris",
      targetAudience: "Content Creators",
      hasPhysicalProduct: false,
      autoApproveQCForTesting: true
    });

    // 1. Identity validation
    expect(result.identity.production_job_id).toBe("job_a577923d-add9-4a82-afdf-aafc71f2008f_att1");
    expect(result.identity.status).toBe("done");

    // 2. Champion script validation
    expect(result.champion_script.script_text).toContain("ULANZI MT-44");
    expect(result.champion_script.disclosure_text).toBe("#afiliasi");

    // 3. Audio artifact validation
    expect(result.voice_artifact.duration_sec).toBeGreaterThan(0);
    expect(result.voice_artifact.sha256).toHaveLength(64);

    // 4. Rendered video validation (1080x1920 30fps)
    expect(result.rendered_video.resolution.width).toBe(1080);
    expect(result.rendered_video.resolution.height).toBe(1920);
    expect(result.rendered_video.duration_sec).toBeGreaterThanOrEqual(15);
    expect(fs.existsSync(result.rendered_video.local_path)).toBe(true);

    // 5. Automated QC validation
    expect(result.auto_qc.passed).toBe(true);
    expect(result.auto_qc.blocking_failures).toHaveLength(0);

    // 6. Manifest validation against Affiliate Engine's validateAssetManifest
    const validatedManifest = validateAssetManifest(result.manifest);
    expect(validatedManifest).toHaveLength(1);
    expect(validatedManifest[0].sourceType).toBe("assisted_production");
    expect(validatedManifest[0].storageKey).toMatch(/^content-versions\/a577923d-add9-4a82-afdf-aafc71f2008f\/[a-f0-9]{16}\.mp4$/);
    expect(validatedManifest[0].sha256).toBe(result.rendered_video.sha256);

    // 7. Human QC notification
    expect(result.human_qc_notification).toBeDefined();

    // 8. Production validation summary
    expect(result.production_validation.resolved_mode).toBe("assisted_ai");
    expect(result.production_validation.auto_qc.passed).toBe(true);
    expect(result.production_validation.human_qc.decision).toBe("approved");
  }, 30000);

  it("safely downgrades to human mode when providers are unavailable, mapping manifest to human_upload", async () => {
    const pipeline = new ProductionPipeline({
      geminiApiKey: "",
      openaiApiKey: ""
    });

    const result = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "c577923d-add9-4a82-afdf-aafc71f2008f",
      productName: "ULANZI MT-44",
      autoApproveQCForTesting: true
    });

    expect(result.router_plan.resolved_mode).toBe("human");
    expect(result.router_plan.downgraded).toBe(true);
    expect(result.manifest[0].sourceType).toBe("human_upload");
    const validatedManifest = validateAssetManifest(result.manifest);
    expect(validatedManifest[0].sourceType).toBe("human_upload");
  }, 30000);
});
