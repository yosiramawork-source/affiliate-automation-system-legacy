import * as fs from "node:fs";
import * as path from "node:path";
import type {
  FlowProductionPackage,
  FlowPackageDeliveryResult
} from "../types.js";
import type { SavedPackageFiles } from "./flow-package-builder.js";

export interface FlowPackageDeliveryOptions {
  botToken?: string;
  reviewerChatId?: string;
  fetchFn?: typeof fetch;
}

export class FlowPackageDelivery {
  private botToken: string | null;
  private reviewerChatId: string | null;
  private fetchFn: typeof fetch;

  constructor(options: FlowPackageDeliveryOptions = {}) {
    this.botToken = options.botToken || process.env.TELEGRAM_BOT_TOKEN || null;
    this.reviewerChatId =
      options.reviewerChatId ||
      process.env.TELEGRAM_REVIEWER_CHAT_ID ||
      process.env.REVIEWER_TELEGRAM_CHAT_ID ||
      null;
    this.fetchFn = options.fetchFn || globalThis.fetch;
  }

  /**
   * Delivers the Flow Production Package to the Telegram operator.
   * Fail-safe: Any failure or unconfigured state returns a structured result without throwing.
   */
  async sendPackage(
    pkg: FlowProductionPackage,
    savedFiles: SavedPackageFiles
  ): Promise<FlowPackageDeliveryResult> {
    if (!this.botToken || !this.reviewerChatId) {
      return {
        delivered: false,
        reason: "telegram_unconfigured"
      };
    }

    try {
      // 1. Send Summary & Instructions message
      const summaryText = this.formatSummaryMessage(pkg);
      const summaryRes = await this.sendMessage(summaryText);
      const summaryMessageId = summaryRes?.result?.message_id
        ? String(summaryRes.result.message_id)
        : `msg_summary_${Date.now()}`;

      // 2. Send Prompt message (formatted cleanly inside <code> tags for one-tap copy)
      const promptText = this.formatPromptMessage(pkg);
      const promptRes = await this.sendMessage(promptText);
      const promptMessageId = promptRes?.result?.message_id
        ? String(promptRes.result.message_id)
        : `msg_prompt_${Date.now()}`;

      // 3. Send Voiceover Audio
      let audioSent = false;
      const audioPath = path.isAbsolute(pkg.voice_audio_path)
        ? pkg.voice_audio_path
        : path.resolve(savedFiles.baseDir, pkg.voice_audio_path);

      if (fs.existsSync(audioPath)) {
        try {
          await this.sendAudio(
            audioPath,
            `🎙 <b>Voiceover Audio (${pkg.champion_script.estimated_duration_sec || 15}s)</b>\n` +
            `Hook: "${pkg.champion_script.hook_line}"`
          );
          audioSent = true;
        } catch (audioErr) {
          console.warn(
            `[CPE][PackageDelivery] Failed to send voiceover audio to Telegram: ${audioErr instanceof Error ? audioErr.message : String(audioErr)}`
          );
        }
      }

      // 4. Send Reference Assets (Photos) - only send real assets, never placeholders
      let assetsSentCount = 0;
      for (let i = 0; i < pkg.asset_requirements.length; i++) {
        const asset = pkg.asset_requirements[i];
        const isPlaceholder =
          asset.source_reference?.startsWith("placeholder://") ||
          asset.source_reference?.includes("placeholder");

        if (isPlaceholder) {
          continue;
        }

        const assetPath = path.isAbsolute(asset.local_path)
          ? asset.local_path
          : path.resolve(savedFiles.baseDir, asset.local_path);

        if (fs.existsSync(assetPath)) {
          try {
            await this.sendPhoto(
              assetPath,
              `🖼 <b>Asset ${assetsSentCount + 1} (${asset.asset_id})</b> [${asset.provenance.source_type}]:\n` +
              `<code>${asset.source_reference || asset.local_path}</code>`
            );
            assetsSentCount++;
          } catch (photoErr) {
            console.warn(
              `[CPE][PackageDelivery] Failed to send asset photo ${asset.asset_id} to Telegram: ${photoErr instanceof Error ? photoErr.message : String(photoErr)}`
            );
          }
        }
      }

      return {
        delivered: true,
        summary_message_id: summaryMessageId,
        prompt_message_id: promptMessageId,
        audio_sent: audioSent,
        assets_sent_count: assetsSentCount
      };
    } catch (err) {
      console.warn(
        `[CPE][PackageDelivery] Telegram package delivery failed, continuing pipeline: ${err instanceof Error ? err.message : String(err)}`
      );
      return {
        delivered: false,
        reason: "delivery_failed",
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  formatSummaryMessage(pkg: FlowProductionPackage): string {
    const realAssets = (pkg.asset_requirements || []).filter(
      (a) =>
        !a.source_reference?.startsWith("placeholder://") &&
        !a.source_reference?.includes("placeholder")
    );
    const assetStatusText =
      realAssets.length > 0
        ? `${realAssets.length} foto produk terlampir`
        : `Tidak tersedia (Panduan visual mengikuti prompt)`;

    const lines = [
      `📦 <b>Google Flow Production Package Ready</b>`,
      ``,
      `<b>Job ID:</b> <code>${pkg.production_job_id}</code>`,
      `<b>Product:</b> ${pkg.product_name}`,
      `<b>Content Version:</b> <code>${pkg.content_version_id}</code>`,
      `<b>Aspect Ratio:</b> ${pkg.aspect_ratio} (Target: ${pkg.target_resolution})`,
      `<b>Est. Duration:</b> ~${pkg.champion_script.estimated_duration_sec || 15}s`,
      `<b>Reference Images:</b> ${assetStatusText}`,
      `<b>Candidates Evaluated:</b> ${pkg.candidates_generated ?? 15}`,
      ``,
      `📋 <b>Operator Instructions:</b>`,
      `1. Buka Google Flow: https://labs.google/flow`,
      `2. Set aspek rasio ke 9:16 portrait (~${pkg.champion_script.estimated_duration_sec || 15}s).`,
      `3. Salin prompt pada pesan berikutnya ke kolom prompt Flow.`,
      `4. (Opsional) Masukkan gambar referensi jika tersedia.`,
      `5. Generate, download MP4, dan jalankan <code>npm run cpe:finalize</code>.`
    ];
    return lines.join("\n");
  }

  formatPromptMessage(pkg: FlowProductionPackage): string {
    return [
      `📝 <b>Flow Generation Prompt (Salin teks di bawah):</b>`,
      ``,
      `<code>${this.escapeHtml(pkg.flow_generation_prompt)}</code>`
    ].join("\n");
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  private async sendMessage(text: string): Promise<any> {
    const res = await this.fetchFn(
      `https://api.telegram.org/bot${this.botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: this.reviewerChatId,
          text,
          parse_mode: "HTML"
        })
      }
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Telegram sendMessage HTTP ${res.status}: ${errBody}`);
    }
    return res.json().catch(() => ({ ok: true }));
  }

  private async sendAudio(filePath: string, caption?: string): Promise<any> {
    const fileBuffer = fs.readFileSync(filePath);
    const formData = new FormData();
    formData.append("chat_id", this.reviewerChatId!);
    if (caption) {
      formData.append("caption", caption);
      formData.append("parse_mode", "HTML");
    }
    const ext = path.extname(filePath) || ".mp3";
    formData.append(
      "audio",
      new Blob([fileBuffer], { type: "audio/mpeg" }),
      `voiceover${ext}`
    );

    const res = await this.fetchFn(
      `https://api.telegram.org/bot${this.botToken}/sendAudio`,
      {
        method: "POST",
        body: formData
      }
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Telegram sendAudio HTTP ${res.status}: ${errBody}`);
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
