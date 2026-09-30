import * as crypto from "node:crypto";
import type {
  AssetEntry,
  AssetSourceType,
  AssetRightsStatus
} from "../types.js";

export function createAssetEntry(params: {
  asset_ref: string;
  source_type: AssetSourceType;
  source_reference: string;
  rights_status?: AssetRightsStatus;
  sha256?: string;
  byte_size?: number;
  content_type?: string;
  buffer?: Buffer;
}): AssetEntry {
  let sha256 = params.sha256;
  let byteSize = params.byte_size;

  if (params.buffer) {
    sha256 = crypto.createHash("sha256").update(params.buffer).digest("hex");
    byteSize = params.buffer.byteLength;
  }

  if (!sha256) {
    throw new Error(`Asset entry for ${params.asset_ref} must have a valid sha256 checksum`);
  }

  // Guardrail: unknown source_type always forces rights_status to requires_review
  let rightsStatus = params.rights_status;
  if (params.source_type === "unknown") {
    rightsStatus = "requires_review";
  } else if (params.source_type === "platform_provided" && !rightsStatus) {
    // Platform / marketplace assets must not be automatically assumed cleared
    rightsStatus = "requires_review";
  } else if (!rightsStatus) {
    rightsStatus = "requires_review";
  }

  return {
    asset_ref: params.asset_ref,
    source_type: params.source_type,
    source_reference: params.source_reference,
    rights_status: rightsStatus,
    sha256,
    byte_size: byteSize || 0,
    content_type: params.content_type || "image/jpeg"
  };
}

export function validateAssetProvenance(assets: AssetEntry[]): {
  approved_for_render: AssetEntry[];
  held_for_review: AssetEntry[];
  rejected_restricted: AssetEntry[];
} {
  const approved_for_render: AssetEntry[] = [];
  const held_for_review: AssetEntry[] = [];
  const rejected_restricted: AssetEntry[] = [];

  for (const asset of assets) {
    if (asset.rights_status === "restricted") {
      rejected_restricted.push(asset);
    } else if (asset.rights_status === "requires_review") {
      held_for_review.push(asset);
    } else {
      approved_for_render.push(asset);
    }
  }

  return {
    approved_for_render,
    held_for_review,
    rejected_restricted
  };
}
