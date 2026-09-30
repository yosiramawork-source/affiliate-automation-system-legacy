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
      const fileBuf = fs.readFileSync(audioTrack.asset_ref, { flag: "r" }).subarray(0, 12);
      const isRiff = fileBuf.subarray(0, 4).toString("ascii") === "RIFF";
      const isId3 = fileBuf.subarray(0, 3).toString("ascii") === "ID3";
      const isMp3Sync = fileBuf[0] === 0xff && (fileBuf[1] & 0xe0) === 0xe0;
      if (isRiff || isId3 || isMp3Sync) {
        audioInputArg = `-i "${audioTrack.asset_ref}"`;
      } else {
        audioInputArg = `-f lavfi -i anullsrc=r=44100:cl=stereo`;
      }
    }

    // Video input preparation
    const firstVisual = timeline.segments.find(
      (v) => v.asset_ref && !v.asset_ref.startsWith("color:") && fs.existsSync(v.asset_ref)
    );

    let videoInputArg = `-f lavfi -i color=c=0x0f172a:s=${width}x${height}:r=${fps}:d=${durationSec}`;
    const filterChain: string[] = [];

    if (firstVisual && fs.existsSync(firstVisual.asset_ref)) {
      const fileBuf = fs.readFileSync(firstVisual.asset_ref, { flag: "r" }).subarray(0, 8);
      const isJpg = fileBuf[0] === 0xff && fileBuf[1] === 0xd8 && fileBuf[2] === 0xff;
      const isPng = fileBuf.subarray(1, 4).toString("ascii") === "PNG";
      const isMp4 =
        firstVisual.asset_ref.endsWith(".mp4") ||
        fileBuf.subarray(4, 8).toString("ascii") === "ftyp";

      if (isJpg || isPng) {
        videoInputArg = `-loop 1 -t ${durationSec} -i "${firstVisual.asset_ref}"`;
        filterChain.push(
          `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
        );
      } else if (isMp4) {
        videoInputArg = `-t ${durationSec} -i "${firstVisual.asset_ref}"`;
        filterChain.push(
          `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
        );
      } else {
        videoInputArg = `-f lavfi -i color=c=0x111827:s=${width}x${height}:r=${fps}:d=${durationSec}`;
      }
    }

    // Burn disclosure overlay into video pixels via drawtext filter
    const overlay = timeline.disclosure_overlay;
    if (overlay && overlay.text && overlay.text.trim()) {
      const escapedText = overlay.text
        .replace(/\\/g, "\\\\")
        .replace(/'/g, "'\\''")
        .replace(/:/g, "\\:")
        .replace(/%/g, "\\%");
      const startSec = overlay.start_sec ?? 0;
      const dur = overlay.duration_sec ?? durationSec;
      const endSec = startSec + dur;
      filterChain.push(
        `drawtext=text='${escapedText}':fontsize=28:fontcolor=white:borderw=2:bordercolor=black:x=(w-text_w)/2:y=h-th-40:enable='between(t\\,${startSec}\\,${endSec})'`
      );
    }

    filterChain.push(`format=yuv420p`);
    const videoFilter = filterChain.join(",");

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
