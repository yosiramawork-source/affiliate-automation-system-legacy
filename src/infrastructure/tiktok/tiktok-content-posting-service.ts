import { open, stat } from "node:fs/promises";

export interface InitiateDraftUploadResult {
  publishId: string;
  uploadUrl: string;
}

export interface PublishStatusResult {
  failReason?: string;
  status: "PROCESSING_DOWNLOAD" | "PROCESSING_UPLOAD" | "SUCCESS" | "FAILED" | "SEND_TO_USER_INBOX";
}

export class TikTokContentPostingService {
  private readonly apiBaseUrl: string;

  constructor(apiBaseUrl = "https://open.tiktokapis.com") {
    this.apiBaseUrl = apiBaseUrl;
  }

  /**
   * Validates local MP4 video file existence, size, and header.
   */
  async validateMp4File(filePath: string): Promise<{ size: number }> {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) {
      throw new Error(`Path is not a regular file: ${filePath}`);
    }

    if (fileStat.size === 0) {
      throw new Error(`Video file is empty (0 bytes): ${filePath}`);
    }

    // Minimum valid MP4 is typically > 100 bytes. Check for 'ftyp' box in first 32 bytes
    const handle = await open(filePath, "r");
    try {
      const buffer = Buffer.alloc(32);
      await handle.read(buffer, 0, 32, 0);
      const isMp4 = buffer.includes(Buffer.from("ftyp")) || buffer.includes(Buffer.from("moov"));
      if (!isMp4) {
        throw new Error(`File does not appear to be a valid MP4 container: ${filePath}`);
      }
    } finally {
      await handle.close();
    }

    return { size: fileStat.size };
  }

  /**
   * Initiates video upload for draft workflow (Upload to TikTok inbox).
   */
  async initiateDraftUpload(
    accessToken: string,
    videoSizeBytes: number
  ): Promise<InitiateDraftUploadResult> {
    const endpoint = `${this.apiBaseUrl}/v2/post/publish/inbox/video/init/`;

    const body = {
      source_info: {
        chunk_size: videoSizeBytes,
        source: "FILE_UPLOAD",
        total_chunk_count: 1,
        video_size: videoSizeBytes
      }
    };

    const response = await fetch(endpoint, {
      body: JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      method: "POST"
    });

    if (!response.ok) {
      throw new Error(`TikTok initiate draft upload HTTP error: ${response.status} ${response.statusText}`);
    }

    const payload = (await response.json()) as {
      data?: { publish_id?: string; upload_url?: string };
      error?: { code: string; message: string };
    };

    if (payload.error?.code && payload.error.code !== "ok" && payload.error.code !== "0") {
      throw new Error(`TikTok initiate draft upload error: ${payload.error.code} - ${payload.error.message}`);
    }

    if (!payload.data?.publish_id || !payload.data?.upload_url) {
      throw new Error("TikTok initiate draft upload returned empty publish_id or upload_url");
    }

    return {
      publishId: payload.data.publish_id,
      uploadUrl: payload.data.upload_url
    };
  }

  /**
   * Uploads binary video file to TikTok upload URL via PUT request.
   */
  async uploadVideoBinary(uploadUrl: string, videoBuffer: Buffer): Promise<void> {
    const totalSize = videoBuffer.length;
    const contentRange = `bytes 0-${totalSize - 1}/${totalSize}`;

    const response = await fetch(uploadUrl, {
      body: videoBuffer,
      headers: {
        "Content-Range": contentRange,
        "Content-Type": "video/mp4"
      },
      method: "PUT"
    });

    if (!response.ok) {
      throw new Error(`TikTok upload video binary HTTP error: ${response.status} ${response.statusText}`);
    }
  }

  /**
   * Checks publishing/processing status of the uploaded video.
   */
  async fetchPublishStatus(accessToken: string, publishId: string): Promise<PublishStatusResult> {
    const endpoint = `${this.apiBaseUrl}/v2/post/publish/status/fetch/`;

    const response = await fetch(endpoint, {
      body: JSON.stringify({ publish_id: publishId }),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8"
      },
      method: "POST"
    });

    if (!response.ok) {
      throw new Error(`TikTok fetch publish status HTTP error: ${response.status} ${response.statusText}`);
    }

    const payload = (await response.json()) as {
      data?: { fail_reason?: string; status?: PublishStatusResult["status"] };
      error?: { code: string; message: string };
    };

    if (payload.error?.code && payload.error.code !== "ok" && payload.error.code !== "0") {
      throw new Error(`TikTok fetch publish status error: ${payload.error.code} - ${payload.error.message}`);
    }

    return {
      failReason: payload.data?.fail_reason,
      status: payload.data?.status ?? "PROCESSING_UPLOAD"
    };
  }
}
