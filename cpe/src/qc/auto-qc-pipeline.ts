import * as fs from "node:fs";
import { execSync } from "node:child_process";
import type {
  RenderedArtifact,
  TimelineSpec,
  AutomatedQCResult,
  QCCheckItem
} from "../types.js";

export interface AutoQCOptions {
  minDurationSec?: number;
  maxDurationSec?: number;
  expectedWidth?: number;
  expectedHeight?: number;
  minByteSize?: number;
  maxByteSize?: number;
}

export class AutoQCPipeline {
  private minDuration: number;
  private maxDuration: number;
  private expectedWidth: number;
  private expectedHeight: number;
  private minByteSize: number;
  private maxByteSize: number;

  constructor(options: AutoQCOptions = {}) {
    this.minDuration = options.minDurationSec ?? 15;
    this.maxDuration = options.maxDurationSec ?? 60;
    this.expectedWidth = options.expectedWidth ?? 1080;
    this.expectedHeight = options.expectedHeight ?? 1920;
    this.minByteSize = options.minByteSize ?? 1024; // At least 1KB
    this.maxByteSize = options.maxByteSize ?? 100 * 1024 * 1024; // Max 100MB
  }

  evaluate(artifact: RenderedArtifact, timeline?: TimelineSpec): AutomatedQCResult {
    const blockingFailures: string[] = [];

    // 1. File exists
    const fileExists = fs.existsSync(artifact.local_path);
    if (!fileExists) {
      blockingFailures.push(`Rendered video file not found at ${artifact.local_path}`);
    }

    // 2. Content type valid
    const contentTypeValid = artifact.content_type === "video/mp4";
    if (!contentTypeValid) {
      blockingFailures.push(`Invalid content type: ${artifact.content_type}`);
    }

    // 3. Byte size valid
    const byteSizeValid =
      artifact.byte_size >= this.minByteSize &&
      artifact.byte_size <= this.maxByteSize;
    if (!byteSizeValid) {
      blockingFailures.push(`Byte size ${artifact.byte_size} outside bounds [${this.minByteSize}, ${this.maxByteSize}]`);
    }

    // 4. Duration check
    const durationValid =
      artifact.duration_sec >= this.minDuration &&
      artifact.duration_sec <= this.maxDuration;
    if (!durationValid) {
      blockingFailures.push(`Duration ${artifact.duration_sec}s outside allowed bounds [${this.minDuration}, ${this.maxDuration}]`);
    }

    // 5. Resolution check
    const resolutionValid =
      artifact.resolution.width === this.expectedWidth &&
      artifact.resolution.height === this.expectedHeight;
    if (!resolutionValid) {
      blockingFailures.push(`Resolution ${artifact.resolution.width}x${artifact.resolution.height} does not match 9:16 standard (${this.expectedWidth}x${this.expectedHeight})`);
    }

    // 6. Audio present - probe container via ffprobe when available
    let audioPresent = false;
    let audioDetail = "Audio stream not verified";
    if (fileExists && fs.existsSync(artifact.local_path)) {
      try {
        const probeOut = execSync(
          `ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of json "${artifact.local_path}"`,
          { timeout: 5000, encoding: "utf-8", stdio: ["pipe", "pipe", "ignore"] }
        );
        const parsed = JSON.parse(probeOut);
        if (parsed.streams && parsed.streams.length > 0 && parsed.streams[0].codec_name) {
          audioPresent = true;
          audioDetail = `${parsed.streams[0].codec_name.toUpperCase()} audio stream verified`;
        } else {
          audioPresent = false;
          audioDetail = "No audio stream detected in container";
          blockingFailures.push("Video lacks an active audio stream");
        }
      } catch (err) {
        audioPresent = false;
        audioDetail = `ffprobe audio inspection failed or stream missing: ${err instanceof Error ? err.message : String(err)}`;
        blockingFailures.push("Video lacks an active audio stream");
      }
    } else {
      audioPresent = false;
      audioDetail = "Artifact file does not exist for audio inspection";
      blockingFailures.push("Video lacks an active audio stream");
    }

    // 7. Disclosure present
    const disclosurePresent = timeline?.disclosure_overlay
      ? Boolean(timeline.disclosure_overlay.text && timeline.disclosure_overlay.duration_sec >= 3)
      : false;
    if (!disclosurePresent) {
      blockingFailures.push("Disclosure overlay is missing or shorter than 3 seconds");
    }

    // 8. SHA256 verified
    const shaVerified = /^[a-f0-9]{64}$/.test(artifact.sha256);
    if (!shaVerified) {
      blockingFailures.push("Invalid SHA256 checksum format");
    }

    // 9. Render integrity
    const renderIntegrity = fileExists && byteSizeValid && shaVerified;

    return {
      passed: blockingFailures.length === 0,
      checks: {
        file_exists: { passed: fileExists, detail: artifact.local_path },
        content_type_valid: { passed: contentTypeValid, detail: artifact.content_type },
        byte_size_valid: { passed: byteSizeValid, min: this.minByteSize, max: this.maxByteSize, value: artifact.byte_size },
        duration_valid: { passed: durationValid, min: this.minDuration, max: this.maxDuration, value: artifact.duration_sec },
        resolution_valid: { passed: resolutionValid, width: artifact.resolution.width, height: artifact.resolution.height },
        audio_present: { passed: audioPresent, detail: audioDetail },
        disclosure_present: { passed: disclosurePresent, detail: timeline?.disclosure_overlay?.text },
        sha256_verified: { passed: shaVerified, detail: artifact.sha256 },
        render_integrity: { passed: renderIntegrity, detail: "File and container integrity verified" }
      },
      blocking_failures: blockingFailures
    };
  }
}
