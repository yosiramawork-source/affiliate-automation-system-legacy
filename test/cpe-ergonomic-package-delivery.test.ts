import { describe, it, expect, beforeAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import { validateAssetManifest } from "../src/application/production/asset-manifest.js";

describe("CPE Phase 2E: Self-Contained Package & Ergonomic Delivery", () => {
  const silentWavPath = path.resolve(process.cwd(), "artifacts/test-silent.wav");
  const testOutputDir = path.resolve(process.cwd(), "cpe/output/flow-packages/job_test_phase2e_att1");
  const testIngestedVideo = path.resolve(process.cwd(), "artifacts/test-ingest-source.mp4");

  beforeAll(() => {
    if (!fs.existsSync(silentWavPath)) {
      fs.mkdirSync(path.dirname(silentWavPath), { recursive: true });
      execSync("ffmpeg -y -f lavfi -i anullsrc=r=44100:cl=stereo -t 1 artifacts/test-silent.wav");
    }

    // Generate valid 9:16 vertical test MP4 (1080x1920 5s)
    if (!fs.existsSync(testIngestedVideo)) {
      fs.mkdirSync(path.dirname(testIngestedVideo), { recursive: true });
      execSync(
        `ffmpeg -y -f lavfi -i color=c=blue:s=1080x1920:d=5 -f lavfi -i anullsrc=r=44100:cl=stereo -c:v libx264 -c:a aac -shortest "${testIngestedVideo}"`
      );
    }
  });

  it("prepare creates a 100% self-contained package folder and finalize successfully consumes it", async () => {
    const pipeline = new ProductionPipeline();

    // 1. EXECUTE PREPARE PHASE
    const prepResult = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "test_phase2e",
      productName: "ULANZI MT-44",
      phase: "prepare",
      modePreference: "flow_manual"
    });
    expect(prepResult.identity.status).toBe("awaiting_angle_selection");

    const prepareResult = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "test_phase2e",
      productName: "ULANZI MT-44",
      phase: "select-angle",
      selectedAngleIndex: 0
    });

    expect(prepareResult.identity.status).toBe("flow_package_ready");
    expect(prepareResult.flow_package).toBeDefined();

    const packageDir = prepareResult.identity.output_artifacts?.package_dir as string;
    expect(fs.existsSync(packageDir)).toBe(true);

    // Verify self-contained subfolders and files
    const assetsDir = path.join(packageDir, "assets");
    const audioDir = path.join(packageDir, "audio");
    const promptFile = path.join(packageDir, "prompt.txt");
    const manifestFile = path.join(packageDir, "manifest.json");
    const packageJsonFile = path.join(packageDir, "flow-production-package.json");
    const instructionsFile = path.join(packageDir, "production-instructions.txt");

    expect(fs.existsSync(assetsDir)).toBe(true);
    expect(fs.existsSync(audioDir)).toBe(true);
    expect(fs.existsSync(promptFile)).toBe(true);
    expect(fs.existsSync(manifestFile)).toBe(true);
    expect(fs.existsSync(packageJsonFile)).toBe(true);
    expect(fs.existsSync(instructionsFile)).toBe(true);

    // Verify prompt.txt is clean
    const promptContent = fs.readFileSync(promptFile, "utf-8");
    expect(promptContent).toContain("Vertical 9:16 portrait video");
    expect(promptContent).toContain("ULANZI MT-44");

    // Verify assets and audio copies
    const assetFiles = fs.readdirSync(assetsDir);
    expect(assetFiles.length).toBeGreaterThanOrEqual(1);

    const audioFiles = fs.readdirSync(audioDir);
    expect(audioFiles.length).toBe(1);
    expect(audioFiles[0]).toBe("voiceover.mp3");

    // 2. EXECUTE FINALIZE PHASE USING ONLY preparedPackagePath & externalVideoPath
    const finalizeResult = await pipeline.run({
      accountId: "78ad3d9b-13fc-4125-a5ce-6f5475352652",
      contentId: "7993e488-e672-446d-bf51-bae960f67b39",
      contentVersionId: "test_phase2e",
      productName: "ULANZI MT-44",
      phase: "finalize",
      modePreference: "flow_manual",
      preparedPackagePath: packageDir,
      externalVideoPath: testIngestedVideo,
      autoApproveQCForTesting: true
    });

    expect(finalizeResult.identity.status).toBe("done");
    expect(finalizeResult.rendered_video).toBeDefined();
    expect(finalizeResult.auto_qc.passed).toBe(true);
    expect(finalizeResult.auto_qc.checks.audio_present.passed).toBe(true);
    expect(finalizeResult.auto_qc.checks.disclosure_present.passed).toBe(true);
    expect(finalizeResult.manifest).toHaveLength(1);

    const validatedManifest = validateAssetManifest(finalizeResult.manifest);
    expect(validatedManifest[0].sourceType).toBe("assisted_production");
    expect(validatedManifest[0].sha256).toBe(finalizeResult.rendered_video.sha256);

    // Clean up created package folder
    fs.rmSync(packageDir, { recursive: true, force: true });
  }, 35000);
});
