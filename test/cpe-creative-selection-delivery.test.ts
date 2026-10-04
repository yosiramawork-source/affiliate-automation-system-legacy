import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { CreativeSelectionDelivery } from "../cpe/src/flow/creative-selection-delivery.js";
import type { ScriptCandidate, AssetEntry } from "../cpe/src/types.js";

describe("CreativeSelectionDelivery", () => {
  const dummyCandidates: ScriptCandidate[] = [
    {
      candidate_id: "cand-1-problem-solution",
      hook_line: "Sering kesulitan menemukan tripod yang pas?",
      script_text: "Menjalankan aktivitas harian sering terkendala.",
      cta_text: "Cek detail di keranjang.",
      estimated_duration_sec: 25,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 90,
        information_density: 85,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "problem_solution"
      }
    },
    {
      candidate_id: "cand-2-social-proof",
      hook_line: "Ribuan kreator sudah pakai produk ini!",
      script_text: "Rating 4.9 membuktikan kualitas tinggi.",
      cta_text: "Lihat testimoni sekarang.",
      estimated_duration_sec: 24,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 88,
        information_density: 82,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "social_proof_curation"
      }
    },
    {
      candidate_id: "cand-3-feature-deepdive",
      hook_line: "Bedah detail material dan mekanisme.",
      script_text: "Material aluminium kokoh dan presisi.",
      cta_text: "Beli sekarang.",
      estimated_duration_sec: 22,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 85,
        information_density: 89,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "feature_deepdive"
      }
    }
  ];

  it("formats angle picker message with emojis and clean descriptions", () => {
    const delivery = new CreativeSelectionDelivery();
    const text = delivery.formatAnglePickerMessage("ULANZI MT-44", dummyCandidates);

    expect(text).toContain("ULANZI MT-44");
    expect(text).toContain("Pilih Creative Angle");
    expect(text).toContain("1. 🔍 <b>Problem Solution</b>");
    expect(text).toContain("Solusi praktis yang langsung terasa manfaatnya");
    expect(text).toContain("2. ⭐ <b>Social Proof</b>");
    expect(text).toContain("3. 🔬 <b>Feature Deep-Dive</b>");
  });

  it("builds inline keyboard with 2 buttons per row and proper callback_data", () => {
    const delivery = new CreativeSelectionDelivery();
    const keyboard = delivery.buildInlineKeyboard("job_123_att1", dummyCandidates);

    expect(keyboard).toHaveLength(2); // 3 items = row 1 (2 buttons), row 2 (1 button)
    expect(keyboard[0]).toHaveLength(2);
    expect(keyboard[1]).toHaveLength(1);

    expect(keyboard[0][0].text).toBe("1. Problem Solution");
    expect(keyboard[0][0].callback_data).toBe("cpe:angle:job_123_att1:0");
    expect(keyboard[0][1].text).toBe("2. Social Proof");
    expect(keyboard[0][1].callback_data).toBe("cpe:angle:job_123_att1:1");
    expect(keyboard[1][0].text).toBe("3. Feature Deep-Dive");
    expect(keyboard[1][0].callback_data).toBe("cpe:angle:job_123_att1:2");
  });

  it("parses valid and invalid angle callback data", () => {
    const delivery = new CreativeSelectionDelivery();

    const valid = delivery.handleAngleCallback("cpe:angle:job_abc_att1:4");
    expect(valid.valid).toBe(true);
    expect(valid.job_id).toBe("job_abc_att1");
    expect(valid.angle_index).toBe(4);

    const invalidPrefix = delivery.handleAngleCallback("cpe:qc:approve:job_abc");
    expect(invalidPrefix.valid).toBe(false);

    const invalidIndex = delivery.handleAngleCallback("cpe:angle:job_abc:notanumber");
    expect(invalidIndex.valid).toBe(false);
  });

  it("returns unconfigured result when Telegram credentials are missing", async () => {
    const delivery = new CreativeSelectionDelivery({
      botToken: "",
      reviewerChatId: ""
    });

    const pickerResult = await delivery.sendAnglePicker({
      jobId: "job_test",
      productName: "ULANZI MT-44",
      candidates: dummyCandidates
    });

    expect(pickerResult.delivered).toBe(false);
    expect(pickerResult.reason).toBe("telegram_unconfigured");

    const packageResult = await delivery.sendCreativePackage({
      jobId: "job_test",
      productName: "ULANZI MT-44",
      selectedCandidate: dummyCandidates[0],
      fullPrompt: "Mock Prompt Text"
    });

    expect(packageResult.delivered).toBe(false);
    expect(packageResult.reason).toBe("telegram_unconfigured");
  });

  it("delivers angle picker message to Telegram with mock fetch", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 101 } })
    });

    const delivery = new CreativeSelectionDelivery({
      botToken: "fake-token",
      reviewerChatId: "fake-chat",
      fetchFn: mockFetch as any
    });

    const result = await delivery.sendAnglePicker({
      jobId: "job_test",
      productName: "ULANZI MT-44",
      candidates: dummyCandidates
    });

    expect(result.delivered).toBe(true);
    expect(result.message_id).toBe("101");
    expect(result.angles_presented).toBe(3);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(callBody.chat_id).toBe("fake-chat");
    expect(callBody.reply_markup.inline_keyboard).toBeDefined();
  });

  it("sends real photo and full prompt, filtering out placeholders", async () => {
    const tempDir = path.resolve(process.cwd(), "artifacts/temp/test-creative-delivery");
    fs.mkdirSync(tempDir, { recursive: true });
    const realImgPath = path.join(tempDir, "real_test.jpg");
    fs.writeFileSync(realImgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 202 } })
    });

    const delivery = new CreativeSelectionDelivery({
      botToken: "fake-token",
      reviewerChatId: "fake-chat",
      fetchFn: mockFetch as any
    });

    const assets: AssetEntry[] = [
      {
        asset_ref: realImgPath,
        source_type: "platform_provided",
        source_reference: "artifacts/sample-assets/real_test.jpg",
        rights_status: "requires_review",
        sha256: "aaa",
        byte_size: 100,
        content_type: "image/jpeg"
      },
      {
        asset_ref: "C:/placeholder.jpg",
        source_type: "platform_provided",
        source_reference: "placeholder://no-product-image/test",
        rights_status: "requires_review",
        sha256: "bbb",
        byte_size: 100,
        content_type: "image/jpeg"
      }
    ];

    const result = await delivery.sendCreativePackage({
      jobId: "job_real_test",
      productName: "ULANZI MT-44",
      selectedCandidate: dummyCandidates[0],
      fullPrompt: "Vertical 9:16 portrait video for ULANZI MT-44...\nHOOK (0-5s): ...",
      assets
    });

    expect(result.delivered).toBe(true);
    expect(result.photo_count).toBe(1); // placeholder filtered out!
    expect(mockFetch).toHaveBeenCalledTimes(2); // 1 photo + 1 prompt message

    const lastCallBody = JSON.parse(mockFetch.mock.calls[1][1].body);
    expect(lastCallBody.text).toContain("<code>Vertical 9:16 portrait video");
    expect(lastCallBody.text).toContain("Problem Solution");
  });

  it("handles HTTP errors gracefully without throwing", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "Internal Server Error"
    });

    const delivery = new CreativeSelectionDelivery({
      botToken: "fake-token",
      reviewerChatId: "fake-chat",
      fetchFn: mockFetch as any
    });

    const pickerResult = await delivery.sendAnglePicker({
      jobId: "job_err",
      productName: "ULANZI MT-44",
      candidates: dummyCandidates
    });

    expect(pickerResult.delivered).toBe(false);
    expect(pickerResult.reason).toBe("delivery_failed");
  });
});
