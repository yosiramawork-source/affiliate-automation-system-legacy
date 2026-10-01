import * as fs from "node:fs";
import type {
  ChampionScript,
  RenderedArtifact,
  AssetEntry,
  HumanQCDecision
} from "../types.js";

export interface HumanQCReviewInput {
  production_job_id: string;
  content_version_id: string;
  attempt: number;
  rendered_video: RenderedArtifact;
  champion_script: ChampionScript;
  video_preview_url: string;
  assets_requiring_review?: AssetEntry[];
}

export interface HumanQCNotificationResult {
  message_id: string;
  chat_id: string;
  video_sent: boolean;
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
  message_text: string;
}

export interface HumanQCOptions {
  botToken?: string;
  reviewerChatId?: string;
  fetchFn?: typeof fetch;
}

export class HumanQCManager {
  private botToken: string | null;
  private reviewerChatId: string | null;
  private fetchFn: typeof fetch;

  constructor(options: HumanQCOptions = {}) {
    this.botToken = options.botToken || process.env.TELEGRAM_BOT_TOKEN || null;
    this.reviewerChatId =
      options.reviewerChatId ||
      process.env.TELEGRAM_REVIEWER_CHAT_ID ||
      process.env.REVIEWER_TELEGRAM_CHAT_ID ||
      null;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  formatReviewMessage(input: HumanQCReviewInput): string {
    const lines = [
      `🎬 <b>Content Production QC Review</b>`,
      ``,
      `<b>Job ID:</b> <code>${input.production_job_id}</code>`,
      `<b>Content Version:</b> <code>${input.content_version_id}</code> (Attempt #${input.attempt})`,
      `<b>Duration:</b> ${input.rendered_video.duration_sec}s | <b>Size:</b> ${(input.rendered_video.byte_size / 1024 / 1024).toFixed(2)} MB`,
      `<b>Resolution:</b> ${input.rendered_video.resolution.width}x${input.rendered_video.resolution.height}`,
      `<b>SHA256:</b> <code>${input.rendered_video.sha256.slice(0, 16)}...</code>`,
      ``,
      `<b>Hook:</b> "${input.champion_script.hook_line}"`,
      `<b>Disclosure:</b> <code>${input.champion_script.disclosure_text}</code>`,
      `<b>Preview:</b> <a href="${input.video_preview_url}">Watch Video Stream</a>`
    ];

    if (input.assets_requiring_review && input.assets_requiring_review.length > 0) {
      lines.push(
        ``,
        `⚠️ <b>Assets Held for Operator Rights Clearance (${input.assets_requiring_review.length}):</b>`
      );
      input.assets_requiring_review.forEach((asset, idx) => {
        lines.push(`  ${idx + 1}. [${asset.source_type}] ${asset.source_reference || asset.asset_ref}`);
      });
      lines.push(`<i>Note: Approving this QC confirms rights clearance for publication.</i>`);
    }

    return lines.join("\n");
  }

  getInlineKeyboard(jobId: string, versionId: string, attempt: number) {
    return [
      [
        { text: "✅ Approve", callback_data: `cpe:qc:approve:${jobId}` },
        { text: "❌ Reject", callback_data: `cpe:qc:reject:${jobId}` }
      ],
      [
        { text: "🔄 Regenerate", callback_data: `cpe:qc:regenerate:${versionId}:${attempt}` }
      ]
    ];
  }

  async sendForReview(input: HumanQCReviewInput): Promise<HumanQCNotificationResult> {
    const messageText = this.formatReviewMessage(input);
    const keyboard = this.getInlineKeyboard(input.production_job_id, input.content_version_id, input.attempt);

    let videoSent = false;
    let messageId = `msg_${Date.now()}`;

    // If bot token and reviewer chat ID are present, send real telegram message and video
    if (this.botToken && this.reviewerChatId) {
      try {
        // Send video file directly to Telegram so reviewer can view/play it inside the app
        if (fs.existsSync(input.rendered_video.local_path)) {
          const videoFileBuffer = fs.readFileSync(input.rendered_video.local_path);
          const formData = new FormData();
          formData.append("chat_id", this.reviewerChatId);
          formData.append("caption", messageText);
          formData.append("parse_mode", "HTML");
          formData.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
          formData.append("video", new Blob([videoFileBuffer], { type: "video/mp4" }), "preview.mp4");

          const res = await this.fetchFn(`https://api.telegram.org/bot${this.botToken}/sendVideo`, {
            method: "POST",
            body: formData
          });

          if (res.ok) {
            const data = (await res.json()) as { ok: boolean; result?: { message_id: number } };
            if (data.ok && data.result) {
              messageId = String(data.result.message_id);
              videoSent = true;
            }
          }
        }
      } catch (err) {
        console.warn(
          `[CPE][HumanQC] Telegram video send failed, falling back to text message: ${err instanceof Error ? err.message : String(err)}`
        );
        // Fallback to text message if video upload fails
        try {
          const res = await this.fetchFn(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: this.reviewerChatId,
              text: messageText,
              parse_mode: "HTML",
              reply_markup: { inline_keyboard: keyboard }
            })
          });
          if (res.ok) {
            const data = (await res.json()) as { ok: boolean; result?: { message_id: number } };
            if (data.ok && data.result) {
              messageId = String(data.result.message_id);
            }
          }
        } catch (innerErr) {
          console.warn(
            `[CPE][HumanQC] Telegram text message send failed: ${innerErr instanceof Error ? innerErr.message : String(innerErr)}`
          );
          // Keep offline messageId for testing
        }
      }
    }

    return {
      message_id: messageId,
      chat_id: this.reviewerChatId || "offline_chat",
      video_sent: videoSent,
      inline_keyboard: keyboard,
      message_text: messageText
    };
  }

  handleCallback(callbackData: string, options: { reasonCode?: string; notes?: string } = {}): HumanQCDecision {
    const parts = callbackData.split(":");
    // Expect: cpe:qc:<action>:<jobIdOrVersionId>:<optAttempt>
    if (parts[0] !== "cpe" || parts[1] !== "qc") {
      throw new Error(`Invalid callback data prefix: ${callbackData}`);
    }

    const action = parts[2];

    if (action === "approve") {
      const jobId = parts[3];
      return {
        decision: "approved",
        action: "approve",
        job_id: jobId,
        timestamp: new Date().toISOString()
      };
    }

    if (action === "reject") {
      const jobId = parts[3];
      return {
        decision: "rejected",
        action: "reject",
        job_id: jobId,
        reason_code: options.reasonCode || "operator_rejected",
        notes: options.notes,
        timestamp: new Date().toISOString()
      };
    }

    if (action === "regenerate") {
      const versionId = parts[3];
      const prevAttempt = parseInt(parts[4] || "1", 10);
      const nextAttempt = prevAttempt + 1;
      const newJobId = `job_${versionId}_att${nextAttempt}`;

      return {
        decision: "regenerate",
        action: "regenerate",
        job_id: newJobId,
        content_version_id: versionId,
        next_attempt: nextAttempt,
        new_production_job_id: newJobId,
        timestamp: new Date().toISOString()
      };
    }

    throw new Error(`Unsupported Human QC action: ${action}`);
  }
}
