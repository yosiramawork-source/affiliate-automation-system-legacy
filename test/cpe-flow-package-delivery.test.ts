import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { FlowPackageDelivery } from "../cpe/src/flow/flow-package-delivery.js";
import { FlowPackageBuilder } from "../cpe/src/flow/flow-package-builder.js";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import type {
  FlowProductionPackage,
  ChampionScript,
  AudioArtifact,
  AssetEntry
} from "../cpe/src/types.js";

describe("CPE: FlowPackageDelivery", () => {
  const testDir = path.resolve(process.cwd(), "cpe/output/test-package-delivery");
  const testAudioPath = path.join(testDir, "test-voiceover.mp3");
  const testAsset1Path = path.join(testDir, "test-asset-1.jpg");
  const testAsset2Path = path.join(testDir, "test-asset-2.jpg");

  beforeAll(() => {
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(testAudioPath, Buffer.from("MOCK_AUDIO_DATA_FOR_TELEGRAM"));
    fs.writeFileSync(testAsset1Path, Buffer.from("MOCK_JPEG_IMAGE_1"));
    fs.writeFileSync(testAsset2Path, Buffer.from("MOCK_JPEG_IMAGE_2"));
  });

  afterAll(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  const mockScript: ChampionScript = {
    candidate_id: "cand-test-01",
    hook_line: "Pernah gak sih tripod kamu jatuh saat lagi live penting?",
    script_text: "Ulanzi MT-44 ini solusinya. Material kokoh, phone clamp 2-in-1, dan bisa dipanjangkan hingga 1.4 meter.",
    cta_text: "Klik keranjang kuning sekarang!",
    estimated_duration_sec: 18,
    disclosure_text: "#afiliasi",
    selection_rationale: "Top scored hook"
  };

  const mockAudio: AudioArtifact = {
    local_path: testAudioPath,
    duration_sec: 18,
    sha256: "abc123audiohash",
    byte_size: 1024,
    content_type: "audio/mpeg",
    source_type: "ai_generated",
    provider_id: "openai-tts",
    cost_estimate: 0.002
  };

  const mockAssets: AssetEntry[] = [
    {
      asset_ref: testAsset1Path,
      source_type: "platform_provided",
      source_reference: "platform://catalog/product-main",
      rights_status: "requires_review",
      sha256: "hash1",
      byte_size: 2048,
      content_type: "image/jpeg"
    },
    {
      asset_ref: testAsset2Path,
      source_type: "platform_provided",
      source_reference: "platform://catalog/product-detail",
      rights_status: "requires_review",
      sha256: "hash2",
      byte_size: 2048,
      content_type: "image/jpeg"
    }
  ];

  it("returns unconfigured when botToken or reviewerChatId is missing without throwing", async () => {
    const delivery = new FlowPackageDelivery({
      botToken: "",
      reviewerChatId: ""
    });

    const pkg = FlowPackageBuilder.build({
      production_job_id: "job_test_unconfigured",
      content_version_id: "ver_test_unconfigured",
      product_name: "ULANZI MT-44",
      champion_script: mockScript,
      voice_artifact: mockAudio,
      assets: mockAssets
    });
    const savedFiles = FlowPackageBuilder.saveToDisk(pkg, path.join(testDir, "pkg-unconfigured"));

    const result = await delivery.sendPackage(pkg, savedFiles);

    expect(result.delivered).toBe(false);
    expect(result.reason).toBe("telegram_unconfigured");
  });

  it("sends in exact sequence: summary/instructions -> prompt -> voiceover -> reference images", async () => {
    const callLog: Array<{ url: string; method: string; bodyType: string; payload?: any }> = [];

    const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof url === "string" ? url : url.toString();
      const method = init?.method || "GET";
      const body = init?.body;

      if (body instanceof FormData) {
        callLog.push({
          url: urlStr,
          method,
          bodyType: "FormData",
          payload: {
            chat_id: body.get("chat_id"),
            caption: body.get("caption"),
            hasAudio: body.has("audio"),
            hasPhoto: body.has("photo")
          }
        });
      } else {
        const parsedJson = body ? JSON.parse(String(body)) : null;
        callLog.push({
          url: urlStr,
          method,
          bodyType: "JSON",
          payload: parsedJson
        });
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: { message_id: Math.floor(Math.random() * 10000) + 1000 }
        }),
        text: async () => JSON.stringify({ ok: true })
      } as unknown as Response;
    };

    const delivery = new FlowPackageDelivery({
      botToken: "test_bot_token",
      reviewerChatId: "test_chat_id",
      fetchFn: mockFetch as typeof fetch
    });

    const pkg = FlowPackageBuilder.build({
      production_job_id: "job_test_seq",
      content_version_id: "ver_test_seq",
      product_name: "ULANZI MT-44",
      champion_script: mockScript,
      voice_artifact: mockAudio,
      assets: mockAssets
    });
    const savedFiles = FlowPackageBuilder.saveToDisk(pkg, path.join(testDir, "pkg-seq"));

    const result = await delivery.sendPackage(pkg, savedFiles);

    expect(result.delivered).toBe(true);
    expect(result.summary_message_id).toBeDefined();
    expect(result.prompt_message_id).toBeDefined();
    expect(result.audio_sent).toBe(true);
    expect(result.assets_sent_count).toBe(2);

    // Verify EXACT call sequence:
    // 1. sendMessage (Summary & Instructions)
    // 2. sendMessage (Prompt)
    // 3. sendAudio (Voiceover MP3)
    // 4. sendPhoto (Asset 1)
    // 5. sendPhoto (Asset 2)
    expect(callLog).toHaveLength(5);

    // Call 1: Summary / Instructions
    expect(callLog[0].url).toContain("/sendMessage");
    expect(callLog[0].payload.text).toContain("Google Flow Production Package Ready");
    expect(callLog[0].payload.text).toContain("ULANZI MT-44");
    expect(callLog[0].payload.text).toContain("Operator Instructions");

    // Call 2: Prompt
    expect(callLog[1].url).toContain("/sendMessage");
    expect(callLog[1].payload.text).toContain("Flow Generation Prompt");
    expect(callLog[1].payload.text).toContain("<code>");
    expect(callLog[1].payload.text).toContain(pkg.flow_generation_prompt.replace(/&/g, "&amp;"));

    // Call 3: Voiceover Audio
    expect(callLog[2].url).toContain("/sendAudio");
    expect(callLog[2].payload.hasAudio).toBe(true);
    expect(callLog[2].payload.caption).toContain("Voiceover Audio");

    // Call 4 & 5: Reference Images
    expect(callLog[3].url).toContain("/sendPhoto");
    expect(callLog[3].payload.hasPhoto).toBe(true);
    expect(callLog[3].payload.caption).toContain("Asset 1");

    expect(callLog[4].url).toContain("/sendPhoto");
    expect(callLog[4].payload.hasPhoto).toBe(true);
    expect(callLog[4].payload.caption).toContain("Asset 2");
  });

  it("is fail-safe: handles Telegram API HTTP errors gracefully without throwing", async () => {
    const errorFetch = async () => {
      return {
        ok: false,
        status: 500,
        text: async () => "Internal Server Error"
      } as unknown as Response;
    };

    const delivery = new FlowPackageDelivery({
      botToken: "test_bot_token",
      reviewerChatId: "test_chat_id",
      fetchFn: errorFetch as typeof fetch
    });

    const pkg = FlowPackageBuilder.build({
      production_job_id: "job_test_err",
      content_version_id: "ver_test_err",
      product_name: "ULANZI MT-44",
      champion_script: mockScript,
      voice_artifact: mockAudio,
      assets: mockAssets
    });
    const savedFiles = FlowPackageBuilder.saveToDisk(pkg, path.join(testDir, "pkg-err"));

    const result = await delivery.sendPackage(pkg, savedFiles);

    expect(result.delivered).toBe(false);
    expect(result.reason).toBe("delivery_failed");
    expect(result.error).toContain("HTTP 500");
  });

  it("integrates into ProductionPipeline.runPrepare() with Telegram package delivery", async () => {
    const telegramCalls: string[] = [];
    const mockPipelineFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof url === "string" ? url : url.toString();

      if (urlStr.includes("api.telegram.org")) {
        telegramCalls.push(urlStr);
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, result: { message_id: 9999 } }),
          text: async () => JSON.stringify({ ok: true })
        } as unknown as Response;
      }

      if (urlStr.includes("generativelanguage.googleapis.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        {
                          candidate_id: "cand-pipe-1",
                          script_text: "ULANZI MT-44 praktis dan kokoh. Cek keranjang sekarang! #afiliasi",
                          hook_line: "Cari tripod all-in-one buat ngonten?",
                          cta_text: "Cek keranjang sekarang!",
                          estimated_duration_sec: 18,
                          disclosure_text: "#afiliasi",
                          quality_signals: {
                            hook_strength: 90,
                            information_density: 85,
                            disclosure_compliance: true,
                            no_false_claims: true,
                            angle_category: "practical_utility"
                          }
                        }
                      ])
                    }
                  ]
                }
              }
            ]
          })
        } as unknown as Response;
      }

      if (urlStr.includes("example.com/product.jpg")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array(Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64")).buffer
        } as unknown as Response;
      }

      if (urlStr.includes("api.openai.com")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(4096)
        } as unknown as Response;
      }

      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    };

    const pipeline = new ProductionPipeline({
      geminiApiKey: "mock_gemini_key",
      openaiApiKey: "mock_openai_key",
      telegramBotToken: "mock_bot_token",
      reviewerChatId: "mock_chat_id",
      fetchFn: mockPipelineFetch as typeof fetch
    });

    const prepResult = await pipeline.runPrepare({
      accountId: "acc-pipe-001",
      contentId: "cnt-pipe-001",
      contentVersionId: "ver-pipe-delivery-001",
      productName: "ULANZI MT-44",
      imageUrls: ["https://example.com/product.jpg"],
      notifyTelegram: true
    });

    expect(prepResult.identity.status).toBe("awaiting_angle_selection");
    expect(prepResult.angle_picker).toBeDefined();
    expect(prepResult.angle_picker?.delivered).toBe(true);
    expect(telegramCalls.some((u) => u.includes("/sendMessage"))).toBe(true);

    const result = await pipeline.runAngleSelected({
      jobId: prepResult.identity.production_job_id,
      contentVersionId: "ver-pipe-delivery-001",
      selectedAngleIndex: 0,
      notifyTelegram: true
    });

    expect(result.identity.status).toBe("flow_package_ready");
    expect(result.creative_package).toBeDefined();
    expect(result.creative_package?.delivered).toBe(true);
    expect(result.creative_package?.photo_count).toBeGreaterThanOrEqual(1);

    expect(telegramCalls.some((u) => u.includes("/sendPhoto"))).toBe(true);
  }, 15000);

  it("safely handles no-asset scenario without sending placeholder photos to Telegram", async () => {
    const telegramCalls: Array<{ url: string; payload?: any }> = [];
    const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof url === "string" ? url : url.toString();
      const body = init?.body;
      const parsedJson = typeof body === "string" ? JSON.parse(body) : null;
      telegramCalls.push({ url: urlStr, payload: parsedJson });

      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 12345 } }),
        text: async () => JSON.stringify({ ok: true })
      } as unknown as Response;
    };

    const delivery = new FlowPackageDelivery({
      botToken: "test_bot_token",
      reviewerChatId: "test_chat_id",
      fetchFn: mockFetch as typeof fetch
    });

    const placeholderAssets: AssetEntry[] = [
      {
        asset_ref: testAsset1Path,
        source_type: "platform_provided",
        source_reference: "placeholder://no-product-image/ULANZI MT-44/product-main",
        rights_status: "requires_review",
        sha256: "hash1",
        byte_size: 2048,
        content_type: "image/jpeg"
      }
    ];

    const pkg = FlowPackageBuilder.build({
      production_job_id: "job_test_no_asset",
      content_version_id: "ver_test_no_asset",
      product_name: "ULANZI MT-44",
      champion_script: mockScript,
      voice_artifact: mockAudio,
      assets: placeholderAssets
    });
    const savedFiles = FlowPackageBuilder.saveToDisk(pkg, path.join(testDir, "pkg-no-asset"));

    const result = await delivery.sendPackage(pkg, savedFiles);

    expect(result.delivered).toBe(true);
    expect(result.assets_sent_count).toBe(0);

    // Verify photos were NOT sent
    expect(telegramCalls.some((c) => c.url.includes("/sendPhoto"))).toBe(false);

    // Verify summary indicates no reference images
    const summaryCall = telegramCalls.find((c) => c.url.includes("/sendMessage"));
    expect(summaryCall?.payload.text).toContain("Reference Images:");
    expect(summaryCall?.payload.text).toContain("Tidak tersedia");
  });
});
