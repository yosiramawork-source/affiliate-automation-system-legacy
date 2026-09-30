import type {
  ProviderAdapter,
  ProviderAvailability,
  VideoGenInput,
  VideoArtifact
} from "../../types.js";

export interface PendingJob {
  status: "pending" | "processing";
  job_id: string;
  estimated_seconds_remaining?: number;
}

export interface FailureJob {
  status: "failed";
  job_id: string;
  error_code: string;
  error_message: string;
  retryable: boolean;
}

export interface VideoGenerationProvider extends ProviderAdapter {
  readonly capability: "video";
  readonly providerId: string;
  checkAvailability(): Promise<ProviderAvailability>;
  generate(input: VideoGenInput): Promise<VideoArtifact | PendingJob>;
  poll(jobId: string): Promise<VideoArtifact | PendingJob | FailureJob>;
}
