import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import { OpenAITTSAdapter } from "../cpe/src/adapters/voice/openai-tts-adapter.js";
import { ProductAssetGatherer } from "../cpe/src/adapters/asset/product-asset-gatherer.js";
import {
  createAssetEntry,
  validateAssetProvenance
} from "../cpe/src/models/asset-entry.js";

describe("CPE Phase 2: Asset Provenance Guardrails", () => {
  it("forces unknown source_type to requires_review", () => {
    const entry = createAssetEntry({
      asset_ref: "/tmp/sample.jpg",
      source_type: "unknown",
      source_reference: "https://unknown.com/img.jpg",
      buffer: Buffer.from("test-unknown-image")
    });

    expect(entry.rights_status).toBe("requires_review");
    expect(entry.sha256).toHaveLength(64);
  });

  it("defaults platform_provided assets to requires_review (no automatic clearance)", () => {
    const entry = createAssetEntry({
      asset_ref: "/tmp/shopee-img.jpg",
      source_type: "platform_provided",
      source_reference: "https://shopee.co.id/ulanzi-mt44.jpg",
      buffer: Buffer.from("test-shopee-image")
    });

    // Verification of mandatory design correction: no automatic fair_use_affiliate!
    expect(entry.rights_status).toBe("requires_review");
  });

  it("categorizes assets into approved, held, and rejected according to rights_status", () => {
    const assets = [
      createAssetEntry({
        asset_ref: "/tmp/cleared.jpg",
        source_type: "creator_owned",
        source_reference: "camera://local/img1",
        rights_status: "cleared",
        buffer: Buffer.from("img-1")
      }),
      createAssetEntry({
        asset_ref: "/tmp/needs-review.jpg",
        source_type: "platform_provided",
        source_reference: "shopee://img2",
        rights_status: "requires_review",
        buffer: Buffer.from("img-2")
      }),
      createAssetEntry({
        asset_ref: "/tmp/restricted.jpg",
        source_type: "licensed",
        source_reference: "shutterstock://restricted",
        rights_status: "restricted",
        buffer: Buffer.from("img-3")
      })
    ];

    const validation = validateAssetProvenance(assets);
    expect(validation.approved_for_render).toHaveLength(1);
    expect(validation.approved_for_render[0].asset_ref).toBe("/tmp/cleared.jpg");

    expect(validation.held_for_review).toHaveLength(1);
    expect(validation.held_for_review[0].asset_ref).toBe("/tmp/needs-review.jpg");

    expect(validation.rejected_restricted).toHaveLength(1);
    expect(validation.rejected_restricted[0].asset_ref).toBe("/tmp/restricted.jpg");
  });
});

describe("CPE Phase 2: OpenAI TTS Adapter", () => {
  it("reports unavailable if OPENAI_API_KEY is not set", async () => {
    const adapter = new OpenAITTSAdapter({ apiKey: "" });
    const avail = await adapter.checkAvailability();
    expect(avail.state).toBe("unavailable");
  });

  it("synthesizes audio with duration, sha256 and content_type", async () => {
    const adapter = new OpenAITTSAdapter();
    const result = await adapter.synthesize({
      script_text: "ULANZI MT-44 adalah tripod multifungsi yang cocok untuk vlogging harian Anda.",
      voice_config: { voice_id: "coral", speed: 1.0 },
      output_format: "mp3"
    });

    expect(result.duration_sec).toBeGreaterThan(0);
    expect(result.sha256).toHaveLength(64);
    expect(result.content_type).toBe("audio/mpeg");
    expect(result.source_type).toBe("ai_generated");
    expect(fs.existsSync(result.local_path)).toBe(true);
  });
});

describe("CPE Phase 2: Product Asset Gatherer", () => {
  it("gathers product assets with sha256 checksum and requires_review status", async () => {
    const gatherer = new ProductAssetGatherer();
    const assets = await gatherer.gatherProductAssets({
      product_name: "ULANZI MT-44",
      image_urls: []
    });

    expect(assets.length).toBeGreaterThanOrEqual(1);
    for (const asset of assets) {
      expect(asset.source_type).toBe("platform_provided");
      expect(asset.rights_status).toBe("requires_review");
      expect(asset.sha256).toHaveLength(64);
      expect(asset.byte_size).toBeGreaterThan(0);
      expect(fs.existsSync(asset.asset_ref)).toBe(true);
    }
  });
});
