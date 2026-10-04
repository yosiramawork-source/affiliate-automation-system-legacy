import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ScriptCandidate,
  AssetEntry,
  AnglePickerResult,
  CreativePackageResult
} from "../types.js";

export interface CreativeSelectionDeliveryOptions {
  botToken?: string;
  reviewerChatId?: string;
  fetchFn?: typeof fetch;
}

export interface AnglePickerSendInput {
  jobId: string;
  productName: string;
  candidates: ScriptCandidate[];
}

export interface CreativePackageSendInput {
  jobId: string;
  productName: string;
  selectedCandidate: ScriptCandidate;
  fullPrompt: string;
  assets?: AssetEntry[];
  savedAssetsDir?: string;
}

export interface AngleCallbackData {
  job_id: string;
  angle_index: number;
  valid: boolean;
}

export interface AngleDisplayMeta {
  emoji: string;
  name: string;
  shortLabel: string;
  summary: string;
}

export const ANGLE_DISPLAY_MAP: Record<string, AngleDisplayMeta> = {
  problem_solution: {
    emoji: "🔍",
    name: "Problem Solution",
    shortLabel: "Problem Solution",
    summary: "Solusi praktis yang langsung terasa manfaatnya"
  },
  social_proof_curation: {
    emoji: "⭐",
    name: "Social Proof",
    shortLabel: "Social Proof",
    summary: "Data kepuasan ribuan pembeli sebagai bukti kualitas"
  },
  feature_deepdive: {
    emoji: "🔬",
    name: "Feature Deep-Dive",
    shortLabel: "Feature Deep-Dive",
    summary: "Bedah detail material dan keunggulan teknis"
  },
  comparison_alternative: {
    emoji: "⚖️",
    name: "Comparison",
    shortLabel: "Comparison",
    summary: "Nilai tambah dibanding opsi konvensional lainnya"
  },
  beginner_guide: {
    emoji: "🎓",
    name: "Beginner Guide",
    shortLabel: "Beginner Guide",
    summary: "Panduan pemula yang langsung bisa digunakan"
  },
  expert_workflow: {
    emoji: "🛠️",
    name: "Expert Workflow",
    shortLabel: "Expert Workflow",
    summary: "Tingkatkan produktivitas ke level berikutnya"
  },
  portability_lifestyle: {
    emoji: "🎒",
    name: "Portability & Lifestyle",
    shortLabel: "Portability",
    summary: "Desain ringkas untuk gaya hidup aktif dan mobile"
  },
  value_roi: {
    emoji: "💰",
    name: "Value & ROI",
    shortLabel: "Value & ROI",
    summary: "Rasio harga dan manfaat terbaik di kelasnya"
  },
  objection_handling: {
    emoji: "🤔",
    name: "Objection Handling",
    shortLabel: "Objection",
    summary: "Jawaban fakta untuk keraguan umum pembeli"
  },
  curiosity_hook: {
    emoji: "🧲",
    name: "Curiosity Hook",
    shortLabel: "Curiosity",
    summary: "Rahasia di balik popularitas produk ini"
  }
};

export class CreativeSelectionDelivery {
  private botToken: string | null;
  private reviewerChatId: string | null;
  private fetchFn: typeof fetch;

  constructor(options: CreativeSelectionDeliveryOptions = {}) {
    this.botToken = options.botToken || process.env.TELEGRAM_BOT_TOKEN || null;
    this.reviewerChatId =
      options.reviewerChatId ||
      process.env.TELEGRAM_REVIEWER_CHAT_ID ||
      process.env.REVIEWER_TELEGRAM_CHAT_ID ||
      null;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  /**
   * Resolves display metadata for any angle category with reliable fallback.
   */
  public static getAngleMeta(angleCategory?: string): AngleDisplayMeta {
    const key = (angleCategory || "").toLowerCase().trim();
    if (key && ANGLE_DISPLAY_MAP[key]) {
      return ANGLE_DISPLAY_MAP[key];
    }
    for (const [k, meta] of Object.entries(ANGLE_DISPLAY_MAP)) {
      if (key.includes(k) || k.includes(key)) {
        return meta;
      }
    }
    return {
      emoji: "💡",
      name: angleCategory ? angleCategory.replace(/_/g, " ").toUpperCase() : "Creative Angle",
      shortLabel: angleCategory ? angleCategory.replace(/_/g, " ") : "Angle",
      summary: "Konsep creative yang menonjolkan keunggulan produk"
    };
  }

  /**
   * Formats the single Telegram message listing the top angles with concise differentiators.
   */
  public formatAnglePickerMessage(productName: string, candidates: ScriptCandidate[]): string {
    const lines: string[] = [
      `📦 <b>${this.escapeHtml(productName)}</b> — Pilih Creative Angle`,
      ``
    ];

    candidates.forEach((cand, idx) => {
      const meta = CreativeSelectionDelivery.getAngleMeta(cand.quality_signals.angle_category);
      lines.push(
        `${idx + 1}. ${meta.emoji} <b>${this.escapeHtml(meta.name)}</b>`,
        `   <i>${this.escapeHtml(meta.summary)}</i>`,
        ``
      );
    });

    lines.push(`<i>Pilih salah satu tombol di bawah untuk menghasilkan video prompt:</i>`);
    return lines.join("\n");
  }

  /**
   * Builds the inline keyboard grid (2 buttons per row) for angle selection.
   */
  public buildInlineKeyboard(
    jobId: string,
    candidates: ScriptCandidate[]
  ): Array<Array<{ text: string; callback_data: string }>> {
    const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
    let currentRow: Array<{ text: string; callback_data: string }> = [];

    candidates.forEach((cand, idx) => {
      const meta = CreativeSelectionDelivery.getAngleMeta(cand.quality_signals.angle_category);
      const button = {
        text: `${idx + 1}. ${meta.shortLabel}`,
        callback_data: `cpe:angle:${jobId}:${idx}`
      };
      currentRow.push(button);
      if (currentRow.length === 2) {
        keyboard.push(currentRow);
        currentRow = [];
      }
    });

    if (currentRow.length > 0) {
      keyboard.push(currentRow);
    }

    return keyboard;
  }

  /**
   * Parses and validates callback data from Telegram inline button.
   */
  public handleAngleCallback(callbackData: string): AngleCallbackData {
    const parts = callbackData.split(":");
    // Expect: cpe:angle:<jobId>:<angleIndex>
    if (parts.length === 4 && parts[0] === "cpe" && parts[1] === "angle") {
      const jobId = parts[2].trim();
      const angleIndex = parseInt(parts[3], 10);
      if (jobId.length > 0 && !isNaN(angleIndex) && angleIndex >= 0) {
        return {
          job_id: jobId,
          angle_index: angleIndex,
          valid: true
        };
      }
    }
    return {
      job_id: "",
      angle_index: -1,
      valid: false
    };
  }

  /**
   * Sends the Angle Selection picker to Telegram (Tahap 1).
   * Fail-safe: Returns structured result if Telegram is unconfigured or offline.
   */
  async sendAnglePicker(input: AnglePickerSendInput): Promise<AnglePickerResult> {
    const topCandidates = input.candidates.slice(0, 10);
    if (!this.botToken || !this.reviewerChatId) {
      return {
        delivered: false,
        job_id: input.jobId,
        angles_presented: topCandidates.length,
        reason: "telegram_unconfigured"
      };
    }

    try {
      const text = this.formatAnglePickerMessage(input.productName, topCandidates);
      const keyboard = this.buildInlineKeyboard(input.jobId, topCandidates);

      const res = await this.sendMessage(text, { inline_keyboard: keyboard });
      const messageId = res?.result?.message_id ? String(res.result.message_id) : `msg_${Date.now()}`;

      return {
        delivered: true,
        message_id: messageId,
        job_id: input.jobId,
        angles_presented: topCandidates.length
      };
    } catch (err) {
      console.warn(
        `[CPE][CreativeSelection] Failed to send angle picker to Telegram: ${err instanceof Error ? err.message : String(err)}`
      );
      return {
        delivered: false,
        job_id: input.jobId,
        angles_presented: topCandidates.length,
        reason: "delivery_failed",
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  /**
   * Formats the final creative package prompt message (Tahap 2).
   */
  public formatCreativePackageMessage(
    productName: string,
    jobId: string,
    candidate: ScriptCandidate,
    fullPrompt: string,
    realAssetCount: number
  ): string {
    const meta = CreativeSelectionDelivery.getAngleMeta(candidate.quality_signals.angle_category);
    const assetStatus =
      realAssetCount > 0
        ? `${realAssetCount} foto produk nyata terlampir di atas`
        : `Tidak tersedia (Panduan visual mengikuti prompt)`;

    const lines: string[] = [
      `🎬 <b>${this.escapeHtml(productName)} — Creative Package</b>`,
      `<b>Angle:</b> ${meta.emoji} ${this.escapeHtml(meta.name)}`,
      ``,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      `<b>Google Flow Prompt (Salin seluruh teks di bawah):</b>`,
      ``,
      `<code>${this.escapeHtml(fullPrompt)}</code>`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `📋 <b>Job:</b> <code>${this.escapeHtml(jobId)}</code>`,
      `📷 <b>Reference Images:</b> ${assetStatus}`,
      `🏷️ <b>Disclosure:</b> <code>${this.escapeHtml(candidate.disclosure_text || "#afiliasi")}</code>`
    ];

    return lines.join("\n");
  }

  /**
   * Sends the chosen creative package to Telegram (Tahap 2):
   * 1. Only real reference photos (zero placeholders)
   * 2. Exactly one comprehensive, high-quality prompt message
   */
  async sendCreativePackage(input: CreativePackageSendInput): Promise<CreativePackageResult> {
    const meta = CreativeSelectionDelivery.getAngleMeta(input.selectedCandidate.quality_signals.angle_category);

    if (!this.botToken || !this.reviewerChatId) {
      return {
        delivered: false,
        photo_count: 0,
        selected_angle: meta.name,
        selected_candidate_id: input.selectedCandidate.candidate_id,
        reason: "telegram_unconfigured"
      };
    }

    try {
      // 1. Send Reference Images - ONLY real photos, strictly exclude placeholders
      let photosSent = 0;
      const rawAssets = input.assets || [];
      const realAssets = rawAssets.filter(
        (a) =>
          !a.source_reference?.startsWith("placeholder://") &&
          !a.source_reference?.includes("placeholder")
      );

      for (let i = 0; i < realAssets.length; i++) {
        const asset = realAssets[i];
        let assetPath = asset.asset_ref;
        if (input.savedAssetsDir && !fs.existsSync(assetPath)) {
          const candidatePath = path.resolve(input.savedAssetsDir, path.basename(assetPath));
          if (fs.existsSync(candidatePath)) {
            assetPath = candidatePath;
          }
        }

        if (fs.existsSync(assetPath)) {
          try {
            await this.sendPhoto(
              assetPath,
              `🖼 <b>Reference ${photosSent + 1} (${input.productName})</b>:\n` +
              `<code>${this.escapeHtml(asset.source_reference || path.basename(assetPath))}</code>`
            );
            photosSent++;
          } catch (photoErr) {
            console.warn(
              `[CPE][CreativeSelection] Failed to send photo ${assetPath}: ${photoErr instanceof Error ? photoErr.message : String(photoErr)}`
            );
          }
        }
      }

      // 2. Send the single high-quality Flow Prompt message
      const promptText = this.formatCreativePackageMessage(
        input.productName,
        input.jobId,
        input.selectedCandidate,
        input.fullPrompt,
        photosSent
      );

      const promptRes = await this.sendMessage(promptText);
      const promptMessageId = promptRes?.result?.message_id
        ? String(promptRes.result.message_id)
        : `msg_prompt_${Date.now()}`;

      return {
        delivered: true,
        photo_count: photosSent,
        prompt_message_id: promptMessageId,
        selected_angle: meta.name,
        selected_candidate_id: input.selectedCandidate.candidate_id
      };
    } catch (err) {
      console.warn(
        `[CPE][CreativeSelection] Failed to deliver creative package: ${err instanceof Error ? err.message : String(err)}`
      );
      return {
        delivered: false,
        photo_count: 0,
        selected_angle: meta.name,
        selected_candidate_id: input.selectedCandidate.candidate_id,
        reason: "delivery_failed",
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  private async sendMessage(text: string, replyMarkup?: Record<string, unknown>): Promise<any> {
    const payload: Record<string, unknown> = {
      chat_id: this.reviewerChatId,
      text,
      parse_mode: "HTML"
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    const res = await this.fetchFn(
      `https://api.telegram.org/bot${this.botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }
    );

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Telegram sendMessage HTTP ${res.status}: ${errBody}`);
    }
    return res.json().catch(() => ({ ok: true }));
  }

  private async sendPhoto(filePath: string, caption?: string): Promise<any> {
    const fileBuffer = fs.readFileSync(filePath);
    const formData = new FormData();
    formData.append("chat_id", this.reviewerChatId!);
    if (caption) {
      formData.append("caption", caption);
      formData.append("parse_mode", "HTML");
    }
    const ext = path.extname(filePath) || ".jpg";
    formData.append(
      "photo",
      new Blob([fileBuffer], { type: "image/jpeg" }),
      `asset${ext}`
    );

    const res = await this.fetchFn(
      `https://api.telegram.org/bot${this.botToken}/sendPhoto`,
      {
        method: "POST",
        body: formData
      }
    );

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Telegram sendPhoto HTTP ${res.status}: ${errBody}`);
    }
    return res.json().catch(() => ({ ok: true }));
  }
}
