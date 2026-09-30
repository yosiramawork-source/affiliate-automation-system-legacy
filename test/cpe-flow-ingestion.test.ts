import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { FlowVideoIngestion } from "../cpe/src/flow/flow-ingestion.js";

describe("CPE: FlowVideoIngestion", () => {
  const testDir = path.resolve(process.cwd(), "cpe/output/test-ingestion");
  const validMp4Path = path.join(testDir, "sample-flow.mp4");
  const invalidTextPath = path.join(testDir, "invalid.txt");
  const emptyMp4Path = path.join(testDir, "empty.mp4");

  beforeAll(() => {
    fs.mkdirSync(testDir, { recursive: true });

    // Generate a valid 2-second 1080x1920 test MP4 using FFmpeg
    execSync(
      `ffmpeg -y -f lavfi -i color=c=blue:s=1080x1920:r=30:d=4 -c:v libx264 -pix_fmt yuv420p "${validMp4Path}"`,
      { stdio: "ignore" }
    );

    // Create invalid files for negative testing
    fs.writeFileSync(invalidTextPath, "This is not a video file");
    fs.writeFileSync(emptyMp4Path, "");
  });

  afterAll(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it("successfully ingests and validates a valid portrait MP4 file", () => {
    const result = FlowVideoIngestion.ingest({
      video_path: validMp4Path,
      production_job_id: "job_ingest_001",
      destination_dir: path.join(testDir, "managed_artifacts"),
      enforce_aspect_ratio: true,
      min_duration_sec: 1,
      max_duration_sec: 30
    });

    expect(result.local_path).toContain("ingested-flow-video.mp4");
    expect(fs.existsSync(result.local_path)).toBe(true);
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.byte_size).toBeGreaterThan(1000);
    expect(result.resolution.width).toBe(1080);
    expect(result.resolution.height).toBe(1920);
    expect(result.content_type).toBe("video/mp4");
    expect(result.source_type).toBe("assisted_production");
    expect(result.external_provider).toBe("google-flow");

    // Test conversion methods
    const assetEntry = result.toAssetEntry();
    expect(assetEntry.asset_ref).toBe(result.local_path);
    expect(assetEntry.source_type).toBe("assisted_production");
    expect(assetEntry.sha256).toBe(result.sha256);

    const rendered = result.toRenderedArtifact();
    expect(rendered.local_path).toBe(result.local_path);
    expect(rendered.resolution.width).toBe(1080);
    expect(rendered.resolution.height).toBe(1920);
  });

  it("throws when file does not exist", () => {
    expect(() => {
      FlowVideoIngestion.ingest({
        video_path: path.join(testDir, "non-existent.mp4"),
        production_job_id: "job_err_1"
      });
    }).toThrow(/does not exist/);
  });

  it("throws when file is empty (0 bytes)", () => {
    expect(() => {
      FlowVideoIngestion.ingest({
        video_path: emptyMp4Path,
        production_job_id: "job_err_2"
      });
    }).toThrow(/empty \(0 bytes\)/);
  });

  it("throws when file is not an MP4 container", () => {
    expect(() => {
      FlowVideoIngestion.ingest({
        video_path: invalidTextPath,
        production_job_id: "job_err_3"
      });
    }).toThrow(/not a valid MP4 container/);
  });
});
