import * as fs from "node:fs";
import * as path from "node:path";

export interface IdempotencyRecord {
  status: string;
  timestamp: string;
  payload_summary?: Record<string, unknown>;
}

export interface IdempotencyStore {
  has(key: string): boolean;
  get(key: string): IdempotencyRecord | null;
  record(key: string, record: IdempotencyRecord): void;
  clear?(): void;
}

export class FileIdempotencyStore implements IdempotencyStore {
  private storePath: string;

  constructor(storePath?: string) {
    this.storePath =
      storePath ||
      path.resolve(process.cwd(), "cpe/output/.idempotency-store.json");
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private readStore(): Record<string, IdempotencyRecord> {
    if (!fs.existsSync(this.storePath)) {
      return {};
    }
    try {
      const data = fs.readFileSync(this.storePath, "utf-8");
      return JSON.parse(data) as Record<string, IdempotencyRecord>;
    } catch (err) {
      console.warn(
        `[CPE][IdempotencyStore] Failed to parse store at ${this.storePath}: ${err instanceof Error ? err.message : String(err)}`
      );
      return {};
    }
  }

  private writeStore(data: Record<string, IdempotencyRecord>): void {
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.storePath, JSON.stringify(data, null, 2), "utf-8");
  }

  has(key: string): boolean {
    const store = this.readStore();
    return Boolean(store[key]);
  }

  get(key: string): IdempotencyRecord | null {
    const store = this.readStore();
    return store[key] || null;
  }

  record(key: string, record: IdempotencyRecord): void {
    const store = this.readStore();
    store[key] = record;
    this.writeStore(store);
  }

  clear(): void {
    if (fs.existsSync(this.storePath)) {
      fs.unlinkSync(this.storePath);
    }
  }
}
