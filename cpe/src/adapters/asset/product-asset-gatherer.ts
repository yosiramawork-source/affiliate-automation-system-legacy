import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type {
  ProviderAvailability,
  AssetGatherInput,
  AssetEntry
} from "../../types.js";
import type { AssetProvider } from "./asset-provider.js";
import { createAssetEntry } from "../../models/asset-entry.js";

export interface ProductAssetGathererOptions {
  outputDir?: string;
  fetchFn?: typeof fetch;
  requireRealVisuals?: boolean;
}

// Minimal valid 1x1 binary JPEG buffer (125 bytes) containing correct JPEG headers (FF D8 FF E0...)
export const MINIMAL_VALID_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64"
);

/**
 * Validates whether a buffer contains legitimate image magic bytes (JPEG, PNG, WEBP).
 */
export function isValidImageBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 4) return false;
  // JPEG: FF D8 FF
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  // PNG: 89 50 4E 47
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  // WEBP: RIFF....WEBP
  const isWebp =
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP";
  // GIF: 47 49 46 38 (GIF87a or GIF89a)
  const isGif =
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38;

  return isJpeg || isPng || isWebp || isGif;
}

export class ProductAssetGatherer implements AssetProvider {
  readonly capability = "image" as const;
  readonly providerId: string = "product-asset-gatherer";
  private outputDir: string;
  private fetchFn: typeof fetch;
  private requireRealVisuals: boolean;

  constructor(options: ProductAssetGathererOptions = {}) {
    this.outputDir = options.outputDir || path.resolve(process.cwd(), "artifacts/assets");
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.requireRealVisuals = Boolean(options.requireRealVisuals);
  }

  async checkAvailability(): Promise<ProviderAvailability> {
    return {
      state: "available",
      quota_remaining: null,
      detail: "Product asset gatherer is ready"
    };
  }

  async gatherProductAssets(input: AssetGatherInput): Promise<AssetEntry[]> {
    if (!fs.existsSync(this.outputDir)) {
      fs.mkdirSync(this.outputDir, { recursive: true });
    }

    const assets: AssetEntry[] = [];
    const inputUrls = Array.isArray(input.image_urls) ? input.image_urls : [];
    const discoveredUrls = Array.isArray(input.discovered_image_urls) ? input.discovered_image_urls : [];
    const imageUrls = [...inputUrls];
    for (const du of discoveredUrls) {
      if (!imageUrls.includes(du)) {
        imageUrls.push(du);
      }
    }

    for (let i = 0; i < imageUrls.length; i++) {
      const url = imageUrls[i];
      try {
        let buffer: Buffer | null = null;

        if (url.startsWith("http://") || url.startsWith("https://")) {
          const response = await this.fetchFn(url);
          if (!response.ok) {
            continue;
          }
          const arrayBuf = await response.arrayBuffer();
          buffer = Buffer.from(arrayBuf);
        } else {
          // Local file path handling
          const cleanPath = url.startsWith("file://") ? fileURLToPath(url) : url;
          const resolvedPath = path.isAbsolute(cleanPath)
            ? cleanPath
            : path.resolve(process.cwd(), cleanPath);

          if (!fs.existsSync(resolvedPath)) {
            console.warn(`[CPE][AssetGatherer] Local asset file not found: ${resolvedPath}`);
            continue;
          }
          buffer = fs.readFileSync(resolvedPath);
        }

        // Visual validation: verify binary image integrity
        if (!buffer || !isValidImageBuffer(buffer)) {
          continue;
        }

        const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
        const isPng = buffer[0] === 0x89 && buffer[1] === 0x50;
        const isGif =
          buffer[0] === 0x47 &&
          buffer[1] === 0x49 &&
          buffer[2] === 0x46 &&
          buffer[3] === 0x38;
        const isWebp =
          buffer.length >= 12 &&
          buffer.toString("ascii", 0, 4) === "RIFF" &&
          buffer.toString("ascii", 8, 12) === "WEBP";
        const ext = isPng ? "png" : isGif ? "gif" : isWebp ? "webp" : "jpg";
        const localPath = path.join(this.outputDir, `asset-${sha256.slice(0, 16)}.${ext}`);

        fs.writeFileSync(localPath, buffer);

        // Guardrail: platform_provided assets default to requires_review (no automatic clearance!)
        assets.push(
          createAssetEntry({
            asset_ref: localPath,
            source_type: "platform_provided",
            source_reference: url,
            rights_status: "requires_review",
            buffer,
            content_type: isPng ? "image/png" : isGif ? "image/gif" : isWebp ? "image/webp" : "image/jpeg"
          })
        );
      } catch (err) {
        console.warn(
          `[CPE][AssetGatherer] Asset processing failure for ${url}: ${err instanceof Error ? err.message : String(err)}`
        );
        // Skip individual failure
        continue;
      }
    }

    // If real visuals are strictly required and none were gathered, fail hard
    const requireReal = input.require_real_visuals ?? this.requireRealVisuals;
    if (assets.length === 0 && requireReal) {
      throw new Error(
        `Failed to acquire verified real visual assets for "${input.product_name}". Strict visual requirement enabled.`
      );
    }

    // If no assets were fetched from URLs, generate valid graphic card placeholder assets
    if (assets.length === 0) {
      const fallbackImages = this.generateFallbackAssets(input.product_name);
      assets.push(...fallbackImages);
    }

    return assets;
  }

  /**
   * Deterministic fallback visual asset generation creating genuine, decodable binary JPEG files.
   * Generates standard calibration test card pattern to ensure placeholders are never mistaken for real products.
   */
  private generateFallbackAssets(productName: string): AssetEntry[] {
    const assets: AssetEntry[] = [];
    const labels = ["product-main", "product-detail", "product-lifestyle"];

    for (let idx = 0; idx < labels.length; idx++) {
      const label = labels[idx];
      const filename = `mock-product-${label}-${Date.now()}-${idx}.jpg`;
      const localPath = path.join(this.outputDir, filename);

      let imageBuffer: Buffer = MINIMAL_VALID_JPEG;

      // Render standard SMPTE test pattern instead of solid black, so it is unambiguously a calibration card
      try {
        execSync(
          `ffmpeg -y -f lavfi -i testsrc=size=1080x1080:rate=1 -frames:v 1 "${localPath}"`,
          { stdio: ["ignore", "ignore", "ignore"], timeout: 5000 }
        );
        if (fs.existsSync(localPath)) {
          imageBuffer = fs.readFileSync(localPath);
        }
      } catch (err) {
        console.warn(
          `[CPE][AssetGatherer] FFmpeg card generation failed, using minimal JPEG: ${err instanceof Error ? err.message : String(err)}`
        );
        // Fallback to pure Node.js binary JPEG buffer if FFmpeg command is unavailable
        fs.writeFileSync(localPath, MINIMAL_VALID_JPEG);
        imageBuffer = MINIMAL_VALID_JPEG;
      }

      assets.push(
        createAssetEntry({
          asset_ref: localPath,
          source_type: "platform_provided",
          source_reference: `placeholder://no-product-image/${productName}/${label}`,
          rights_status: "requires_review",
          buffer: imageBuffer,
          content_type: "image/jpeg"
        })
      );
    }

    return assets;
  }
}
