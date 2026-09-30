import type {
  ChampionScript,
  AudioArtifact,
  AssetEntry,
  TimelineSpec,
  TimelineSegment
} from "../types.js";

export interface TimelineAssemblyInput {
  script: ChampionScript;
  voice_artifact: AudioArtifact;
  assets: AssetEntry[];
  disclosure_text?: string;
  target_duration_sec?: number;
}

export class TimelineAssembler {
  /**
   * Assembles a deterministic 9:16 vertical short timeline spec (1080x1920, 30fps).
   */
  assemble(input: TimelineAssemblyInput): TimelineSpec {
    const rawDuration = Math.max(
      input.target_duration_sec || 0,
      input.voice_artifact.duration_sec || 15
    );
    // Enforce short-form duration bounds (minimum 15s, maximum 60s)
    const durationSec = Math.min(60, Math.max(15, rawDuration));

    // Distribute visual assets across the duration
    const usableAssets = input.assets.filter(
      (a) => a.rights_status !== "restricted"
    );
    const segments: TimelineSegment[] = [];

    if (usableAssets.length === 0) {
      // Color card fallback if no visual assets
      segments.push({
        type: "title_card",
        asset_ref: "color:black",
        start_sec: 0,
        duration_sec: durationSec,
        effect: "fade"
      });
    } else {
      const segmentDuration = durationSec / usableAssets.length;
      usableAssets.forEach((asset, idx) => {
        const isVideo =
          asset.content_type?.startsWith("video") ||
          asset.asset_ref.endsWith(".mp4");
        segments.push({
          type: isVideo ? "video" : "image",
          asset_ref: asset.asset_ref,
          start_sec: Number((idx * segmentDuration).toFixed(2)),
          duration_sec: Number(segmentDuration.toFixed(2)),
          effect: idx % 2 === 0 ? "ken_burns" : "fade"
        });
      });
    }

    const disclosureText =
      input.disclosure_text ||
      input.script.disclosure_text ||
      "#afiliasi Komisi diperoleh";

    return {
      segments,
      audio_track: {
        asset_ref: input.voice_artifact.local_path,
        start_sec: 0
      },
      subtitles: {
        srt_path: ""
      },
      disclosure_overlay: {
        text: disclosureText,
        position: "bottom",
        start_sec: 0,
        duration_sec: durationSec
      },
      output_spec: {
        width: 1080,
        height: 1920,
        codec: "h264",
        audio_codec: "aac",
        format: "mp4",
        fps: 30
      }
    };
  }
}
