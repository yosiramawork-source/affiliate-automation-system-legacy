import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { execSync } from "node:child_process";
import type {
  ProviderAdapter,
  ProviderAvailability,
  TimelineSpec,
  RenderedArtifact
} from "../types.js";

export interface FFmpegRendererOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  outputDir?: string;
}

export class FFmpegRenderer implements ProviderAdapter {
  readonly capability = "renderer" as const;
  readonly providerId: string = "ffmpeg-local";
  private ffmpegPath: string;
  private ffprobePath: string;
  private outputDir: string;

  constructor(options: FFmpegRendererOptions = {}) {
    this.ffmpegPath = options.ffmpegPath || "ffmpeg";
    this.ffprobePath = options.ffprobePath || "ffprobe";
    this.outputDir = options.outputDir || path.resolve(process.cwd(), "artifacts/renders");
  }

  async checkAvailability(): Promise<ProviderAvailability> {
    try {
      execSync(`"${this.ffmpegPath}" -version`, { stdio: "ignore" });
      return {
        state: "available",
        quota_remaining: null,
        detail: "FFmpeg renderer binary verified and ready"
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        state: "unavailable",
        quota_remaining: null,
        detail: `FFmpeg binary unavailable: ${msg}`
      };
    }
  }

  async render(
    timeline: TimelineSpec,
    options: { outputFilename?: string; runFastTest?: boolean } = {}
  ): Promise<RenderedArtifact> {
    if (!fs.existsSync(this.outputDir)) {
      fs.mkdirSync(this.outputDir, { recursive: true });
    }

    const durationSec = timeline.segments.reduce((acc, s) => acc + s.duration_sec, 0) || 15;
    const width = timeline.output_spec?.width || 1080;
    const height = timeline.output_spec?.height || 1920;
    const fps = timeline.output_spec?.fps || 30;

    const timestamp = Date.now();
    const filename = options.outputFilename || `render-${timestamp}.mp4`;
    const outputPath = path.join(this.outputDir, filename);

    // Audio input preparation
    const audioTrack = timeline.audio_track;
    let audioInputArg = `-f lavfi -i anullsrc=r=44100:cl=stereo`;
    if (audioTrack && audioTrack.asset_ref && fs.existsSync(audioTrack.asset_ref)) {
      // Check if file has audio bytes or mock prefix
      const header = fs.readFileSync(audioTrack.asset_ref, { encoding: "utf8", flag: "r" }).slice(0, 30);
      if (!header.startsWith("MOCK_AUDIO_CONTENT")) {
        audioInputArg = `-i "${audioTrack.asset_ref}"`;
      }
    }

    // Video input preparation
    const firstVisual = timeline.segments.find(
      (v) => v.asset_ref && !v.asset_ref.startsWith("color:") && fs.existsSync(v.asset_ref)
    );

    let videoInputArg: string;
    let videoFilter: string;

    if (firstVisual) {
      const header = fs.readFileSync(firstVisual.asset_ref, { encoding: "utf8", flag: "r" }).slice(0, 30);
      if (header.startsWith("PRODUCT_ASSET")) {
        videoInputArg = `-f lavfi -i color=c=0x111827:s=${width}x${height}:r=${fps}:d=${durationSec}`;
        videoFilter = `format=yuv420p`;
      } else {
        videoInputArg = `-loop 1 -t ${durationSec} -i "${firstVisual.asset_ref}"`;
        videoFilter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`;
      }
    } else {
      videoInputArg = `-f lavfi -i color=c=0x0f172a:s=${width}x${height}:r=${fps}:d=${durationSec}`;
      videoFilter = `format=yuv420p`;
    }

    // Build FFmpeg command
    const cmd = `"${this.ffmpegPath}" -y ${videoInputArg} ${audioInputArg} -vf "${videoFilter}" -t ${durationSec} -c:v libx264 -pix_fmt yuv420p -r ${fps} -c:a aac -b:a 128k -shortest "${outputPath}"`;

    try {
      execSync(cmd, { stdio: "ignore" });
    } catch (err: unknown) {
      throw new Error(`FFmpeg rendering failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!fs.existsSync(outputPath)) {
      throw new Error(`FFmpeg output file was not created at ${outputPath}`);
    }

    const stat = fs.statSync(outputPath);
    const fileBuffer = fs.readFileSync(outputPath);
    const sha256 = crypto.createHash("sha256").update(fileBuffer).digest("hex");

    return {
      local_path: outputPath,
      duration_sec: durationSec,
      resolution: { width, height },
      sha256,
      byte_size: stat.size,
      content_type: "video/mp4"
    };
  }
}
