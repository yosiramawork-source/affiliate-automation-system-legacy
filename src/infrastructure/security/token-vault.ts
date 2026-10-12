import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface StoredTikTokTokens {
  accessToken: string;
  accessTokenExpiresAt: number; // Unix timestamp in ms
  accountId?: string;
  avatarUrl?: string;
  displayName?: string;
  openId: string;
  platform: "tiktok";
  refreshExpiresAt: number; // Unix timestamp in ms
  refreshToken: string;
  scope: string;
  tokenType: string;
  unionId?: string;
  updatedAt: string;
}

export interface TokenVaultConfig {
  encryptionKey?: string;
  storageDir?: string;
}

/**
 * TokenVault stores encrypted OAuth credentials on the local filesystem using AES-256-GCM.
 *
 * DEPLOYMENT BOUNDARY & LIMITATIONS:
 * - Designed strictly for single-node / single-process deployment.
 * - In a multi-node / multi-worker distributed architecture, filesystem storage is not synchronized;
 *   a centralized secret manager (e.g. HashiCorp Vault, AWS Secrets Manager, or PostgreSQL pgcrypto)
 *   must be used instead.
 * - File permissions are enforced with 0700 for directories and 0600 for credential files on POSIX platforms.
 */
export class TokenVault {
  private readonly storageDir: string;
  private readonly key: Buffer;

  constructor(config: TokenVaultConfig = {}) {
    this.storageDir = config.storageDir ?? join(process.cwd(), "storage", "vault");
    const secret = config.encryptionKey ?? process.env.ENCRYPTION_SECRET;
    if (!secret || secret.trim() === "") {
      throw new Error("ENCRYPTION_SECRET environment variable is required for token vault operation.");
    }
    // Derive 32-byte AES key using scrypt
    this.key = scryptSync(secret, "affiliate-salt-v1", 32);
  }

  private encrypt(plainText: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    // Format: iv:tag:ciphertext (base64)
    return `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  }

  private decrypt(cipherText: string): string {
    const parts = cipherText.split(":");
    if (parts.length !== 3) {
      throw new Error("Invalid encrypted format");
    }

    const [ivB64, tagB64, encB64] = parts;
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const encrypted = Buffer.from(encB64, "base64");

    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);

    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  }

  private getFilePath(reference: string): string {
    const sanitized = reference.replace(/[^a-zA-Z0-9_-]/g, "_");
    return join(this.storageDir, `${sanitized}.enc`);
  }

  /**
   * Stores TikTok credentials encrypted on disk with atomic write, strict private permissions,
   * and unique staging path.
   * Returns credential reference string (e.g. `vault://tiktok/<openId>`).
   */
  async storeTikTokCredential(tokens: StoredTikTokTokens): Promise<string> {
    const reference = `vault://tiktok/${tokens.openId}`;
    const filePath = this.getFilePath(reference);
    const tempPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;

    try {
      await mkdir(dirname(filePath), { mode: 0o700, recursive: true });
      if (process.platform !== "win32") {
        try {
          await chmod(dirname(filePath), 0o700);
        } catch {
          // Best-effort chmod if filesystem does not support POSIX permission bits
        }
      }

      const payload = JSON.stringify(tokens);
      const encrypted = this.encrypt(payload);

      await writeFile(tempPath, encrypted, { encoding: "utf8", mode: 0o600 });
      if (process.platform !== "win32") {
        try {
          await chmod(tempPath, 0o600);
        } catch {
          // Best-effort chmod
        }
      }

      await rename(tempPath, filePath);
      if (process.platform !== "win32") {
        try {
          await chmod(filePath, 0o600);
        } catch {
          // Best-effort chmod
        }
      }

      return reference;
    } catch (err: unknown) {
      if (existsSync(tempPath)) {
        try {
          await unlink(tempPath);
        } catch {
          // Ignore temp cleanup error
        }
      }
      throw new Error(
        `Failed to persist encrypted credential to ${filePath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /**
   * Retrieves decrypted TikTok credentials using reference string.
   */
  async getTikTokCredential(reference: string): Promise<StoredTikTokTokens | null> {
    const filePath = this.getFilePath(reference);
    try {
      const encrypted = await readFile(filePath, "utf8");
      const decrypted = this.decrypt(encrypted);
      return JSON.parse(decrypted) as StoredTikTokTokens;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  /**
   * Checks if an access token is expired or about to expire in the next 5 minutes.
   */
  isTokenExpired(tokens: StoredTikTokTokens, bufferSeconds = 300): boolean {
    return Date.now() >= tokens.accessTokenExpiresAt - bufferSeconds * 1000;
  }
}
