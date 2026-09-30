import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type { ProviderAvailability, StorageReceipt } from "../types.js";
import type { StorageProvider } from "./storage-provider.js";

export interface LocalFsStorageOptions {
  basePath?: string;
  baseUrl?: string;
}

export class LocalFsStorage implements StorageProvider {
  readonly capability = "storage" as const;
  readonly providerId: string = "local-fs";
  private basePath: string;
  private baseUrl: string;

  constructor(options: LocalFsStorageOptions = {}) {
    this.basePath = options.basePath || path.resolve(process.cwd(), "artifacts/storage");
    this.baseUrl = options.baseUrl || "http://localhost:3000/artifacts";
  }

  async checkAvailability(): Promise<ProviderAvailability> {
    try {
      if (!fs.existsSync(this.basePath)) {
        fs.mkdirSync(this.basePath, { recursive: true });
      }
      return {
        state: "available",
        quota_remaining: null,
        detail: `Local filesystem storage ready at ${this.basePath}`
      };
    } catch (err: unknown) {
      return {
        state: "unavailable",
        quota_remaining: null,
        detail: `Local storage unavailable: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  async store(localPath: string, keyPrefix: string): Promise<StorageReceipt> {
    if (!fs.existsSync(localPath)) {
      throw new Error(`Cannot store non-existent file: ${localPath}`);
    }

    const fileBuffer = fs.readFileSync(localPath);
    const sha256 = crypto.createHash("sha256").update(fileBuffer).digest("hex");
    const ext = path.extname(localPath) || ".bin";

    // Clean prefix: must not start with slash or contain protocol
    const cleanPrefix = keyPrefix.replace(/^\/+/, "").replace(/\/+$/, "");
    const storageKey = `${cleanPrefix}/${sha256.slice(0, 16)}${ext}`;

    const destPath = path.join(this.basePath, storageKey);
    const destDir = path.dirname(destPath);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    fs.copyFileSync(localPath, destPath);

    const contentType =
      ext === ".mp4"
        ? "video/mp4"
        : ext === ".mp3"
        ? "audio/mpeg"
        : ext === ".png"
        ? "image/png"
        : ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : "application/octet-stream";

    return {
      storage_key: storageKey,
      sha256,
      byte_size: fileBuffer.byteLength,
      content_type: contentType,
      url: `${this.baseUrl}/${storageKey}`,
      verified: true
    };
  }

  async getUrl(storageKey: string): Promise<string> {
    return `${this.baseUrl}/${storageKey}`;
  }
}
