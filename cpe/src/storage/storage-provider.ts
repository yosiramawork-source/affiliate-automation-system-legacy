import type { ProviderAdapter, StorageReceipt } from "../types.js";

export interface StorageProvider extends ProviderAdapter {
  store(localPath: string, keyPrefix: string): Promise<StorageReceipt>;
  getUrl(storageKey: string): Promise<string>;
}
