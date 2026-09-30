import type {
  ProviderAvailability,
  VideoGenInput,
  VideoArtifact
} from "../../types.js";
import type { VideoGenerationProvider, PendingJob, FailureJob } from "./video-provider.js";

export class DisabledVideoAdapter implements VideoGenerationProvider {
  readonly capability = "video" as const;
  readonly providerId = "disabled-video";

  async checkAvailability(): Promise<ProviderAvailability> {
    return {
      state: "disabled",
      quota_remaining: null,
      detail: "Video generation provider is disabled or not configured"
    };
  }

  async generate(_input: VideoGenInput): Promise<VideoArtifact | PendingJob> {
    throw new Error("Video generation is disabled. Router should fall back to assisted_ai mode.");
  }

  async poll(_jobId: string): Promise<VideoArtifact | PendingJob | FailureJob> {
    throw new Error("Cannot poll a disabled video provider.");
  }
}
