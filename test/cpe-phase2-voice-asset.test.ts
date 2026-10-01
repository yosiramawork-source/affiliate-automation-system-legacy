import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { OpenAITTSAdapter } from "../cpe/src/adapters/voice/openai-tts-adapter.js";
import {
  ProductAssetGatherer,
  isValidImageBuffer
} from "../cpe/src/adapters/asset/product-asset-gatherer.js";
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
      expect(asset.byte_size).toBeGreaterThan(100);
      expect(fs.existsSync(asset.asset_ref)).toBe(true);

      // Verify that generated assets have genuine, valid binary JPEG magic bytes
      const fileBytes = fs.readFileSync(asset.asset_ref);
      expect(isValidImageBuffer(fileBytes)).toBe(true);
      expect(fileBytes[0]).toBe(0xff);
      expect(fileBytes[1]).toBe(0xd8);
      expect(fileBytes[2]).toBe(0xff);
    }
  });

  it("throws descriptive error when require_real_visuals is enabled and no valid URLs are provided", async () => {
    const gatherer = new ProductAssetGatherer({ requireRealVisuals: true });
    await expect(
      gatherer.gatherProductAssets({
        product_name: "ULANZI MT-44",
        image_urls: []
      })
    ).rejects.toThrow(/Failed to acquire verified real visual assets/);
  });

  it("filters out corrupt non-image network responses", async () => {
    const corruptBuffer = Buffer.from("Corrupt HTML error response 404");
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array(corruptBuffer).buffer
    });

    const gatherer = new ProductAssetGatherer({
      fetchFn: fakeFetch as unknown as typeof fetch
    });

    const assets = await gatherer.gatherProductAssets({
      product_name: "ULANZI MT-44",
      image_urls: ["https://example.com/fake-corrupt.jpg"]
    });

    // Since the network asset was corrupt, gatherer falls back to valid graphic cards
    expect(assets.length).toBe(3);
    for (const asset of assets) {
      const fileBytes = fs.readFileSync(asset.asset_ref);
      expect(isValidImageBuffer(fileBytes)).toBe(true);
    }
  });

  it("accepts valid binary PNG and JPEG from network fetch", async () => {
    // Valid 1x1 PNG
    const validPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );

    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array(validPng).buffer
    });

    const gatherer = new ProductAssetGatherer({
      fetchFn: fakeFetch as unknown as typeof fetch
    });

    const assets = await gatherer.gatherProductAssets({
      product_name: "ULANZI MT-44",
      image_urls: ["https://example.com/product.png"]
    });

    expect(assets.length).toBe(1);
    expect(assets[0].content_type).toBe("image/png");
    expect(isValidImageBuffer(fs.readFileSync(assets[0].asset_ref))).toBe(true);
  });

  it("recognizes and validates GIF magic bytes buffer and processes GIF network asset", async () => {
    // Valid 1x1 transparent GIF89a: 47 49 46 38 39 61 ...
    const validGif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
    expect(isValidImageBuffer(validGif)).toBe(true);
    expect(validGif[0]).toBe(0x47);
    expect(validGif[1]).toBe(0x49);
    expect(validGif[2]).toBe(0x46);
    expect(validGif[3]).toBe(0x38);

    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array(validGif).buffer
    });

    const gatherer = new ProductAssetGatherer({
      fetchFn: fakeFetch as unknown as typeof fetch
    });

    const assets = await gatherer.gatherProductAssets({
      product_name: "ULANZI MT-44",
      image_urls: ["https://example.com/product.gif"]
    });

    expect(assets.length).toBe(1);
    expect(assets[0].content_type).toBe("image/gif");
    expect(isValidImageBuffer(fs.readFileSync(assets[0].asset_ref))).toBe(true);
  });

  it("ingests valid binary image from local file path", async () => {
    const tempDir = path.resolve(process.cwd(), "artifacts/temp-test-local-asset");
    fs.mkdirSync(tempDir, { recursive: true });
    const localImgPath = path.join(tempDir, "sample-local.jpg");
    // Minimal valid JPEG
    const validJpeg = Buffer.from(
      "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
      "base64"
    );
    fs.writeFileSync(localImgPath, validJpeg);

    const gatherer = new ProductAssetGatherer();
    const assets = await gatherer.gatherProductAssets({
      product_name: "ULANZI MT-44",
      image_urls: [localImgPath]
    });

    expect(assets.length).toBe(1);
    expect(assets[0].source_reference).toBe(localImgPath);
    expect(assets[0].content_type).toBe("image/jpeg");
    expect(isValidImageBuffer(fs.readFileSync(assets[0].asset_ref))).toBe(true);

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("filters out invalid/non-image local file path gracefully", async () => {
    const tempDir = path.resolve(process.cwd(), "artifacts/temp-test-invalid-local");
    fs.mkdirSync(tempDir, { recursive: true });
    const localTxtPath = path.join(tempDir, "not-an-image.txt");
    fs.writeFileSync(localTxtPath, "Plain text file content, not an image");

    const gatherer = new ProductAssetGatherer();
    const assets = await gatherer.gatherProductAssets({
      product_name: "ULANZI MT-44",
      image_urls: [localTxtPath]
    });

    // Invalid local file filtered out, falls back to calibration card
    expect(assets.length).toBe(3);
    for (const asset of assets) {
      expect(asset.source_reference).toContain("placeholder://no-product-image");
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  });
});
