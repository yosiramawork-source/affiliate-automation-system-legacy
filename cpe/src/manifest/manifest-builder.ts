import type {
  ProductionMode,
  StorageReceipt,
  ManifestItem,
  ArtifactManifest
} from "../types.js";

export class ManifestBuilder {
  /**
   * Constructs a validated manifest meeting Affiliate Engine's validateAssetManifest contract.
   */
  build(
    receipts: StorageReceipt[],
    mode: ProductionMode,
    rightsReferences: Record<string, string> = {}
  ): ArtifactManifest {
    if (!receipts || receipts.length === 0) {
      throw new Error("Cannot build manifest from empty storage receipts");
    }

    const sourceType: "assisted_production" | "human_upload" =
      mode === "human" ? "human_upload" : "assisted_production";

    const entries: ManifestItem[] = [];
    const seenStorageKeys = new Set<string>();
    const seenSha256 = new Set<string>();

    for (const receipt of receipts) {
      // Validate storageKey format
      const storageKey = receipt.storage_key.trim();
      if (
        storageKey.startsWith("/") ||
        storageKey.includes("://") ||
        storageKey.includes("?")
      ) {
        throw new Error(
          `Invalid storageKey "${storageKey}": must not start with / or contain :// or ?`
        );
      }

      // Check for duplicates
      if (seenStorageKeys.has(storageKey)) {
        throw new Error(`Duplicate storageKey detected: ${storageKey}`);
      }
      if (seenSha256.has(receipt.sha256)) {
        throw new Error(`Duplicate sha256 detected: ${receipt.sha256}`);
      }

      seenStorageKeys.add(storageKey);
      seenSha256.add(receipt.sha256);

      const rightsRef = rightsReferences[storageKey] || rightsReferences[receipt.sha256];

      entries.push({
        storageKey,
        sha256: receipt.sha256.toLowerCase(),
        byteSize: Math.floor(receipt.byte_size),
        contentType: receipt.content_type || "video/mp4",
        sourceType,
        ...(rightsRef ? { rightsReference: rightsRef } : {})
      });
    }

    return entries;
  }
}
