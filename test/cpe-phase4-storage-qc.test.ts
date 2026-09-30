import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { LocalFsStorage } from "../cpe/src/storage/local-fs-storage.js";
import { ManifestBuilder } from "../cpe/src/manifest/manifest-builder.js";
import { HumanQCManager } from "../cpe/src/qc/human-qc.js";
import { validateAssetManifest } from "../src/application/production/asset-manifest.js";
import type { RenderedArtifact, ChampionScript, AssetEntry } from "../cpe/src/types.js";

describe("CPE Phase 4: Storage Provider & Manifest Builder", () => {
  it("stores rendered video and builds manifest passing Affiliate Engine validation", async () => {
    const tempFile = path.resolve(process.cwd(), "artifacts/temp-video.mp4");
    fs.mkdirSync(path.dirname(tempFile), { recursive: true });
    fs.writeFileSync(tempFile, Buffer.from("VIDEO_STREAM_DATA_TEST_12345"));

    const storage = new LocalFsStorage();
    const receipt = await storage.store(tempFile, "content-versions/version-123");

    expect(receipt.storage_key).toMatch(/^content-versions\/version-123\/[a-f0-9]{16}\.mp4$/);
    expect(receipt.sha256).toHaveLength(64);
    expect(receipt.byte_size).toBeGreaterThan(0);
    expect(receipt.verified).toBe(true);

    const builder = new ManifestBuilder();
    const manifest = builder.build([receipt], "assisted_ai");

    // CRITICAL: Validate that our output satisfies Affiliate Engine's validateAssetManifest!
    const validated = validateAssetManifest(manifest);
    expect(validated).toHaveLength(1);
    expect(validated[0].sourceType).toBe("assisted_production");
    expect(validated[0].storageKey).toBe(receipt.storage_key);
    expect(validated[0].sha256).toBe(receipt.sha256);
  });

  it("maps human mode to human_upload and rejects duplicate storageKeys", () => {
    const builder = new ManifestBuilder();
    const receipts = [
      {
        storage_key: "videos/video1.mp4",
        sha256: "a".repeat(64),
        byte_size: 1024,
        content_type: "video/mp4",
        verified: true
      },
      {
        storage_key: "videos/video1.mp4", // duplicate key!
        sha256: "b".repeat(64),
        byte_size: 2048,
        content_type: "video/mp4",
        verified: true
      }
    ];

    expect(() => builder.build(receipts, "human")).toThrow(/Duplicate storageKey detected/);
  });
});

describe("CPE Phase 4: Human QC Telegram Flow", () => {
  const sampleRender: RenderedArtifact = {
    local_path: "/tmp/fake.mp4",
    duration_sec: 25,
    resolution: { width: 1080, height: 1920 },
    sha256: "d".repeat(64),
    byte_size: 5 * 1024 * 1024,
    content_type: "video/mp4"
  };

  const sampleScript: ChampionScript = {
    candidate_id: "c-1",
    script_text: "Script content",
    hook_line: "Tripod viral buat ngonten!",
    cta_text: "Beli sekarang!",
    estimated_duration_sec: 25,
    disclosure_text: "#afiliasi",
    selection_rationale: "Champion"
  };

  const sampleHeldAssets: AssetEntry[] = [
    {
      asset_ref: "/tmp/ulanzi-shopee.jpg",
      source_type: "platform_provided",
      source_reference: "https://shopee.co.id/ulanzi-mt44.jpg",
      rights_status: "requires_review",
      sha256: "e".repeat(64),
      byte_size: 12000,
      content_type: "image/jpeg"
    }
  ];

  it("formats review message with video preview link and held assets warning", async () => {
    const manager = new HumanQCManager();
    const review = await manager.sendForReview({
      production_job_id: "job_v1_att1",
      content_version_id: "v-1",
      attempt: 1,
      rendered_video: sampleRender,
      champion_script: sampleScript,
      video_preview_url: "https://storage.local/preview.mp4",
      assets_requiring_review: sampleHeldAssets
    });

    expect(review.message_text).toContain("Content Production QC Review");
    expect(review.message_text).toContain("Tripod viral buat ngonten!");
    expect(review.message_text).toContain("https://storage.local/preview.mp4");
    expect(review.message_text).toContain("Assets Held for Operator Rights Clearance");
    expect(review.inline_keyboard[0][0].text).toBe("✅ Approve");
    expect(review.inline_keyboard[0][1].text).toBe("❌ Reject");
    expect(review.inline_keyboard[1][0].text).toBe("🔄 Regenerate");
  });

  it("handles approve and reject callbacks", () => {
    const manager = new HumanQCManager();

    const approveDecision = manager.handleCallback("cpe:qc:approve:job_123");
    expect(approveDecision.decision).toBe("approved");
    expect(approveDecision.job_id).toBe("job_123");

    const rejectDecision = manager.handleCallback("cpe:qc:reject:job_123", {
      reasonCode: "audio_unclear",
      notes: "Voiceover volume too low"
    });
    expect(rejectDecision.decision).toBe("rejected");
    expect(rejectDecision.reason_code).toBe("audio_unclear");
    expect(rejectDecision.notes).toBe("Voiceover volume too low");
  });

  it("handles regenerate callback idempotently with next attempt number", () => {
    const manager = new HumanQCManager();
    const regenDecision = manager.handleCallback("cpe:qc:regenerate:ver_999:1");

    expect(regenDecision.decision).toBe("regenerate");
    expect(regenDecision.content_version_id).toBe("ver_999");
    expect(regenDecision.next_attempt).toBe(2);
    expect(regenDecision.new_production_job_id).toBe("job_ver_999_att2");
  });
});
