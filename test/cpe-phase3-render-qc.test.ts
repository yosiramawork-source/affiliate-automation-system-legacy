import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { TimelineAssembler } from "../cpe/src/renderer/timeline-assembler.js";
import { FFmpegRenderer } from "../cpe/src/renderer/ffmpeg-renderer.js";
import { AutoQCPipeline } from "../cpe/src/qc/auto-qc-pipeline.js";
import type { ChampionScript, AudioArtifact, AssetEntry, RenderedArtifact } from "../cpe/src/types.js";

const sampleScript: ChampionScript = {
  candidate_id: "cand-1",
  script_text: "ULANZI MT-44 adalah tripod multifungsi dengan rating 4.9 dari ribuan pembeli.",
  hook_line: "Cari tripod vlogging praktis?",
  cta_text: "Cek keranjang sekarang!",
  estimated_duration_sec: 18,
  disclosure_text: "#afiliasi Komisi diperoleh",
  selection_rationale: "Highest quality score and zero ownership claims"
};

const sampleVoice: AudioArtifact = {
  local_path: "/tmp/mock-audio.mp3",
  duration_sec: 18,
  sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  byte_size: 10240,
  content_type: "audio/mpeg",
  source_type: "ai_generated",
  provider_id: "openai-tts"
};

const sampleAssets: AssetEntry[] = [
  {
    asset_ref: "/tmp/mock-img-1.jpg",
    source_type: "platform_provided",
    source_reference: "https://shopee.co.id/img1.jpg",
    rights_status: "requires_review",
    sha256: "a".repeat(64),
    byte_size: 2048,
    content_type: "image/jpeg"
  },
  {
    asset_ref: "/tmp/mock-img-2.jpg",
    source_type: "platform_provided",
    source_reference: "https://shopee.co.id/img2.jpg",
    rights_status: "requires_review",
    sha256: "b".repeat(64),
    byte_size: 4096,
    content_type: "image/jpeg"
  }
];

describe("CPE Phase 3: Timeline Assembler", () => {
  it("assembles 9:16 vertical short timeline spec with disclosure and distributed segments", () => {
    const assembler = new TimelineAssembler();
    const timeline = assembler.assemble({
      script: sampleScript,
      voice_artifact: sampleVoice,
      assets: sampleAssets
    });

    expect(timeline.output_spec.width).toBe(1080);
    expect(timeline.output_spec.height).toBe(1920);
    expect(timeline.output_spec.fps).toBe(30);
    expect(timeline.segments).toHaveLength(2);
    expect(timeline.disclosure_overlay.text).toBe("#afiliasi Komisi diperoleh");
    expect(timeline.disclosure_overlay.duration_sec).toBeGreaterThanOrEqual(15);
  });
});

describe("CPE Phase 3: FFmpeg Renderer & Auto QC", () => {
  it("verifies FFmpeg binary availability", async () => {
    const renderer = new FFmpegRenderer();
    const avail = await renderer.checkAvailability();
    expect(avail.state).toBe("available");
  });

  it("renders a vertical short MP4 video and passes Auto QC", async () => {
    const renderer = new FFmpegRenderer();
    const assembler = new TimelineAssembler();
    const timeline = assembler.assemble({
      script: sampleScript,
      voice_artifact: sampleVoice,
      assets: sampleAssets,
      target_duration_sec: 15
    });

    const rendered = await renderer.render(timeline, {
      outputFilename: "test-vertical-slice.mp4"
    });

    expect(rendered.resolution.width).toBe(1080);
    expect(rendered.resolution.height).toBe(1920);
    expect(rendered.sha256).toHaveLength(64);
    expect(rendered.byte_size).toBeGreaterThan(1024);
    expect(fs.existsSync(rendered.local_path)).toBe(true);

    // Auto QC Evaluation
    const autoQC = new AutoQCPipeline();
    const qcResult = autoQC.evaluate(rendered, timeline);

    expect(qcResult.passed).toBe(true);
    expect(qcResult.blocking_failures).toHaveLength(0);
    expect(qcResult.checks.file_exists.passed).toBe(true);
    expect(qcResult.checks.resolution_valid.passed).toBe(true);
    expect(qcResult.checks.duration_valid.passed).toBe(true);
    expect(qcResult.checks.audio_present.passed).toBe(true);
    expect(qcResult.checks.disclosure_present.passed).toBe(true);
  }, 20000);

  it("fails Auto QC when resolution or duration does not meet standard", () => {
    const autoQC = new AutoQCPipeline({ minDurationSec: 15, maxDurationSec: 60 });
    const invalidArtifact: RenderedArtifact = {
      local_path: "/tmp/non-existent.mp4",
      duration_sec: 5, // Too short!
      resolution: { width: 720, height: 1280 }, // Not 1080x1920!
      sha256: "c".repeat(64),
      byte_size: 500, // Too small!
      content_type: "video/mp4"
    };

    const qcResult = autoQC.evaluate(invalidArtifact);
    expect(qcResult.passed).toBe(false);
    expect(qcResult.blocking_failures.length).toBeGreaterThanOrEqual(3);
  });

  it("fails Auto QC when video file lacks an audio stream", () => {
    const noAudioPath = path.resolve(process.cwd(), "cpe/output/test-no-audio.mp4");
    fs.mkdirSync(path.dirname(noAudioPath), { recursive: true });
    // Generate valid 1080x1920 video with NO audio stream
    execSync(`ffmpeg -y -f lavfi -i color=c=blue:s=1080x1920:d=15 -an -c:v libx264 "${noAudioPath}"`, {
      stdio: "ignore"
    });

    const autoQC = new AutoQCPipeline({ minDurationSec: 10, maxDurationSec: 30 });
    const artifact: RenderedArtifact = {
      local_path: noAudioPath,
      duration_sec: 15,
      resolution: { width: 1080, height: 1920 },
      sha256: "a".repeat(64),
      byte_size: fs.statSync(noAudioPath).size,
      content_type: "video/mp4"
    };

    const qcResult = autoQC.evaluate(artifact);
    expect(qcResult.passed).toBe(false);
    expect(qcResult.checks.audio_present.passed).toBe(false);
    expect(qcResult.blocking_failures).toContain("Video lacks an active audio stream");

    // Cleanup
    try {
      fs.unlinkSync(noAudioPath);
    } catch {}
  }, 20000);

  it("fails Auto QC when disclosure overlay is missing or shorter than 3 seconds", () => {
    const autoQC = new AutoQCPipeline();
    const artifact: RenderedArtifact = {
      local_path: "/tmp/mock.mp4",
      duration_sec: 15,
      resolution: { width: 1080, height: 1920 },
      sha256: "a".repeat(64),
      byte_size: 100000,
      content_type: "video/mp4"
    };

    // Case 1: no timeline passed
    const qcNoTimeline = autoQC.evaluate(artifact);
    expect(qcNoTimeline.checks.disclosure_present.passed).toBe(false);
    expect(qcNoTimeline.blocking_failures).toContain("Disclosure overlay is missing or shorter than 3 seconds");

    // Case 2: timeline with duration < 3
    const qcShortDisclosure = autoQC.evaluate(artifact, {
      ...({} as any),
      disclosure_overlay: { text: "#afiliasi", duration_sec: 2 }
    });
    expect(qcShortDisclosure.checks.disclosure_present.passed).toBe(false);
  });

  it("fails Auto QC audio check when file is corrupted or not a valid video", () => {
    const corruptPath = path.resolve(process.cwd(), "cpe/output/test-corrupt-probe.mp4");
    fs.mkdirSync(path.dirname(corruptPath), { recursive: true });
    fs.writeFileSync(corruptPath, "not a real mp4 video content");

    const autoQC = new AutoQCPipeline();
    const artifact: RenderedArtifact = {
      local_path: corruptPath,
      duration_sec: 15,
      resolution: { width: 1080, height: 1920 },
      sha256: "b".repeat(64),
      byte_size: 100,
      content_type: "video/mp4"
    };

    const qcResult = autoQC.evaluate(artifact);
    expect(qcResult.checks.audio_present.passed).toBe(false);
    expect(qcResult.blocking_failures).toContain("Video lacks an active audio stream");

    try {
      fs.unlinkSync(corruptPath);
    } catch {}
  });
});
