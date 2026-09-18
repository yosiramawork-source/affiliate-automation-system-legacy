import { applicationError } from "../errors/application-errors.js";

export interface AssetManifestEntry {
  byteSize: number;
  contentType: string;
  rightsReference?: string;
  sha256: string;
  sourceType: "assisted_production" | "human_upload";
  storageKey: string;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw applicationError("validation_error", field + " is required.");
  }

  return value;
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw applicationError("validation_error", field + " must be a positive integer.");
  }

  return value;
}

function requireAssetSource(value: unknown, field: string): AssetManifestEntry["sourceType"] {
  if (value !== "human_upload" && value !== "assisted_production") {
    throw applicationError("validation_error", field + " is not supported.");
  }

  return value;
}

export function validateAssetManifest(value: unknown): AssetManifestEntry[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw applicationError("validation_error", "assetManifest must contain at least one asset.");
  }

  const manifest = value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw applicationError("validation_error", "assetManifest[" + index + "] must be an object.");
    }

    const asset = entry as Record<string, unknown>;
    const storageKey = requireNonEmptyString(asset.storageKey, "assetManifest[" + index + "].storageKey");
    if (storageKey.includes("://") || storageKey.includes("?") || storageKey.startsWith("/")) {
      throw applicationError(
        "validation_error",
        "assetManifest storageKey must be an object key, not a URL or absolute path."
      );
    }

    const sha256 = requireNonEmptyString(asset.sha256, "assetManifest[" + index + "].sha256");
    if (!/^[a-f0-9]{64}$/i.test(sha256)) {
      throw applicationError("validation_error", "assetManifest sha256 must be a SHA-256 hex digest.");
    }

    const rightsReference =
      asset.rightsReference === undefined
        ? undefined
        : requireNonEmptyString(asset.rightsReference, "assetManifest[" + index + "].rightsReference");

    return {
      byteSize: requirePositiveInteger(asset.byteSize, "assetManifest[" + index + "].byteSize"),
      contentType: requireNonEmptyString(asset.contentType, "assetManifest[" + index + "].contentType"),
      rightsReference,
      sha256: sha256.toLowerCase(),
      sourceType: requireAssetSource(asset.sourceType, "assetManifest[" + index + "].sourceType"),
      storageKey
    };
  });

  const storageKeys = new Set(manifest.map((asset) => asset.storageKey));
  const checksums = new Set(manifest.map((asset) => asset.sha256));
  if (storageKeys.size !== manifest.length || checksums.size !== manifest.length) {
    throw applicationError(
      "validation_error",
      "assetManifest must not repeat a storageKey or SHA-256 digest."
    );
  }

  return manifest;
}
