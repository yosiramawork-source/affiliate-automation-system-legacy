import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { FlowPackageBuilder } from "../cpe/src/flow/flow-package-builder.js";
import type {
  ChampionScript,
  AudioArtifact,
  AssetEntry
} from "../cpe/src/types.js";

describe("CPE: FlowPackageBuilder", () => {
  const mockScript: ChampionScript = {
    candidate_id: "cand_001",
    hook_line: "Pernah gak sih tripod kamu jatuh saat lagi live penting?",
    script_text: "Ulanzi MT-44 ini solusinya. Material kokoh, phone clamp 2-in-1, dan bisa dipanjangkan hingga 1.4 meter. Cocok buat konten kreator.",
    cta_text: "Klik keranjang kuning sekarang untuk promo terbatas!",
    estimated_duration_sec: 15,
    disclosure_text: "#afiliasi",
    selection_rationale: "Strong hook with clear problem and CTA"
  };

  const mockAudio: AudioArtifact = {
    local_path: "/tmp/voice-001.mp3",
    duration_sec: 14.8,
    sha256: "abc123audiohash",
    byte_size: 450000,
    content_type: "audio/mpeg",
    source_type: "ai_generated",
    provider_id: "openai-tts",
    cost_estimate: 0.015
  };

  const mockAssets: AssetEntry[] = [
    {
      asset_ref: "/tmp/product-1.jpg",
      source_type: "seller_authorized",
      source_reference: "https://seller.com/img1.jpg",
      rights_status: "seller_authorized",
      sha256: "imgsha1",
      byte_size: 120000,
      content_type: "image/jpeg"
    }
  ];

  it("builds a complete FlowProductionPackage with all required fields", () => {
    const pkg = FlowPackageBuilder.build({
      production_job_id: "job_test_001",
      content_version_id: "ver_test_001",
      product_name: "Ulanzi MT-44 Tripod",
      champion_script: mockScript,
      voice_artifact: mockAudio,
      assets: mockAssets
    });

    expect(pkg.package_id).toBeDefined();
    expect(pkg.production_job_id).toBe("job_test_001");
    expect(pkg.content_version_id).toBe("ver_test_001");
    expect(pkg.product_name).toBe("Ulanzi MT-44 Tripod");
    expect(pkg.aspect_ratio).toBe("9:16");
    expect(pkg.target_resolution).toBe("1080x1920");

    // Flow prompt checks
    expect(pkg.flow_generation_prompt).toContain("Vertical 9:16 portrait video");
    expect(pkg.flow_generation_prompt).toContain("Ulanzi MT-44 Tripod");
    expect(pkg.flow_generation_prompt).toContain(mockScript.hook_line);

    // Scene plan checks
    expect(pkg.scene_plan).toHaveLength(4);
    expect(pkg.scene_plan[0].segment_title).toBe("Hook");
    expect(pkg.scene_plan[0].narration_text).toBe(mockScript.hook_line);
    expect(pkg.scene_plan[3].segment_title).toBe("Call to Action (CTA)");

    // Asset requirements checks
    expect(pkg.asset_requirements).toHaveLength(1);
    expect(pkg.asset_requirements[0].source_reference).toBe("https://seller.com/img1.jpg");

    // Disclosure & instructions checks
    expect(pkg.disclosure.required).toBe(true);
    expect(pkg.disclosure.text).toBe("#afiliasi");
    expect(pkg.production_instructions.length).toBeGreaterThan(4);
    expect(pkg.voice_audio_path).toBe("/tmp/voice-001.mp3");
  });

  it("serializes package to disk as self-contained package with assets, audio, prompt.txt, and manifest.json", () => {
    // Setup test source files
    const tempAudioPath = path.resolve(process.cwd(), "artifacts/test-temp-audio.mp3");
    const tempAssetPath = path.resolve(process.cwd(), "artifacts/test-temp-asset.jpg");
    fs.mkdirSync(path.dirname(tempAudioPath), { recursive: true });
    fs.writeFileSync(tempAudioPath, Buffer.from("mock-audio-bytes"));
    fs.writeFileSync(tempAssetPath, Buffer.from("mock-image-bytes"));

    const testAudio: AudioArtifact = {
      ...mockAudio,
      local_path: tempAudioPath
    };
    const testAssets: AssetEntry[] = [
      {
        ...mockAssets[0],
        asset_ref: tempAssetPath
      }
    ];

    const pkg = FlowPackageBuilder.build({
      production_job_id: "job_test_disk_002",
      content_version_id: "ver_test_disk_002",
      product_name: "Ulanzi MT-44 Tripod",
      champion_script: mockScript,
      voice_artifact: testAudio,
      assets: testAssets
    });

    const testDir = path.resolve(process.cwd(), "cpe/output/flow-packages/test-job-002");
    const result = FlowPackageBuilder.saveToDisk(pkg, testDir);

    expect(fs.existsSync(result.packageJsonPath)).toBe(true);
    expect(fs.existsSync(result.manifestJsonPath)).toBe(true);
    expect(fs.existsSync(result.instructionsPath)).toBe(true);
    expect(fs.existsSync(result.promptPath)).toBe(true);
    expect(fs.existsSync(result.assetsDir)).toBe(true);
    expect(fs.existsSync(result.audioDir)).toBe(true);

    // Verify prompt.txt content is clean
    const promptText = fs.readFileSync(result.promptPath, "utf-8");
    expect(promptText).toBe(pkg.flow_generation_prompt.trim());

    // Verify local copies inside assets/ and audio/
    const assetFiles = fs.readdirSync(result.assetsDir);
    expect(assetFiles.length).toBe(1);
    expect(assetFiles[0]).toBe("asset_1.jpg");

    const audioFiles = fs.readdirSync(result.audioDir);
    expect(audioFiles.length).toBe(1);
    expect(audioFiles[0]).toBe("voiceover.mp3");

    const savedJson = JSON.parse(fs.readFileSync(result.packageJsonPath, "utf-8"));
    expect(savedJson.package_id).toBe(pkg.package_id);
    expect(savedJson.product_name).toBe("Ulanzi MT-44 Tripod");
    expect(savedJson.asset_requirements[0].local_path).toContain("assets");
    expect(savedJson.voice_audio_path).toContain("audio");

    const instructionsContent = fs.readFileSync(result.instructionsPath, "utf-8");
    expect(instructionsContent).toContain("GOOGLE FLOW PRODUCTION PACKAGE");
    expect(instructionsContent).toContain(pkg.flow_generation_prompt);
    expect(instructionsContent).toContain("npm run cpe:finalize");

    // Cleanup test artifacts
    fs.rmSync(testDir, { recursive: true, force: true });
    if (fs.existsSync(tempAudioPath)) fs.unlinkSync(tempAudioPath);
    if (fs.existsSync(tempAssetPath)) fs.unlinkSync(tempAssetPath);
  });
});
