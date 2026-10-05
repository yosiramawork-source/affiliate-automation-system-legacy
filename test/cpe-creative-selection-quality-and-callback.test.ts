import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { FullPromptBuilder } from "../cpe/src/flow/full-prompt-builder.js";
import { CreativeSelectionDelivery } from "../cpe/src/flow/creative-selection-delivery.js";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import { ProductTruthAssembler } from "../cpe/src/truth/product-truth-assembler.js";
import { ClaimValidator } from "../cpe/src/truth/claim-validator.js";
import { GeminiScriptAdapter } from "../cpe/src/adapters/script/gemini-script-adapter.js";
import type { IdempotencyStore, IdempotencyRecord, ScriptCandidate, StrategyInput, ProductTruth } from "../cpe/src/types.js";

class TestMemoryIdempotencyStore implements IdempotencyStore {
  private store = new Map<string, IdempotencyRecord>();
  has(key: string): boolean { return this.store.has(key); }
  get(key: string): IdempotencyRecord | undefined { return this.store.get(key); }
  record(key: string, data: IdempotencyRecord): void { this.store.set(key, data); }
}

describe("Telegram Creative Selection UX Quality & Connected Callback", () => {
  const testOutputDir = path.resolve("cpe/output/test-ux-quality-" + Date.now());
  const sampleMp4Path = path.join(testOutputDir, "mock-google-flow.mp4");

  const sampleTruth: ProductTruth = {
    product_name: "ULANZI MT-44",
    brand: "ULANZI",
    category: "Vlog Tripod & Monopod",
    pricing: {
      amount: 349000,
      currency: "IDR",
      formatted: "Rp349.000"
    },
    rating: 4.9,
    sales_signal: "10k+ terjual",
    seller_name: "ULANZI Official Store",
    verified_attributes: {
      "Model": "MT-44",
      "Tipe": "Extendable Vlog Tripod & Monopod 2-in-1",
      "Mounting": "Integrated Foldable Phone Clip + 1/4\" Screw",
      "Rentang Ketinggian": "32.5 cm hingga 146.5 cm",
      "Ball Head": "360° rotation (landscape & portrait 9:16)"
    },
    raw_factual_summary: "ULANZI MT-44 extendable vlog tripod 32.5cm to 146.5cm with 2-in-1 phone mount",
    source_attribution: {
      seller_verified: true,
      platform_verified: true,
      last_verified_at: new Date().toISOString()
    }
  };

  const sampleInput: StrategyInput = {
    product_name: "ULANZI MT-44",
    seller_name: "ULANZI Official Store",
    platform: "tiktok",
    price_amount: 349000,
    rating: 4.9,
    sales_signal: "10k+ terjual",
    product_truth: sampleTruth,
    brief_description: sampleTruth.raw_factual_summary,
    audience: { target: "Mobile Creators", locale: "id-ID" },
    angle: null,
    intended_format: "9:16",
    required_disclosures: ["#afiliasi"],
    content_constraints: {
      has_physical_product: true,
      avoid_unsubstantiated_performance_claims: true,
      max_duration_sec: 30,
      style_tags: ["vlog", "tripod"]
    }
  };

  beforeAll(() => {
    if (!fs.existsSync(testOutputDir)) {
      fs.mkdirSync(testOutputDir, { recursive: true });
    }
    try {
      execSync(
        `ffmpeg -y -f lavfi -i color=c=0x1e293b:s=1080x1920:r=30:d=4 -c:v libx264 -pix_fmt yuv420p "${sampleMp4Path}"`,
        { stdio: "ignore" }
      );
    } catch {
      fs.writeFileSync(sampleMp4Path, Buffer.from("dummy-video-content"));
    }
  });

  afterAll(() => {
    try {
      fs.rmSync(testOutputDir, { recursive: true, force: true });
    } catch {}
  });

  // 1. 10 angle benar-benar berbeda
  it("Requirement 1: 10 angles are creatively and functionally distinct", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(sampleInput);
    const candidates = await adapter.generateCandidates(strategy, sampleInput, 10);

    expect(candidates).toHaveLength(10);
    const angleCategories = new Set(candidates.map((c) => c.quality_signals.angle_category));
    expect(angleCategories.size).toBe(10);

    const angleNames = new Set(candidates.map((c) => c.creative_details?.angle_name));
    expect(angleNames.size).toBe(10);

    const coreProblems = new Set(candidates.map((c) => c.creative_details?.core_problem));
    expect(coreProblems.size).toBe(10);
  });

  // 2. angle memiliki creative idea yang substantif
  it("Requirement 2: each angle answers target, problem, creative idea, compelling reason, and presentation", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(sampleInput);
    const candidates = await adapter.generateCandidates(strategy, sampleInput, 10);

    candidates.forEach((cand, idx) => {
      const details = cand.creative_details;
      expect(details, `Candidate ${idx} must have creative_details`).toBeDefined();
      expect(details!.angle_name.length).toBeGreaterThan(5);
      expect(details!.target_audience.length).toBeGreaterThan(10);
      expect(details!.core_problem.length).toBeGreaterThan(15);
      expect(details!.creative_idea.length).toBeGreaterThan(20);
      expect(details!.why_compelling.length).toBeGreaterThan(20);
      expect(details!.product_presentation.length).toBeGreaterThan(15);
      expect(details!.recommended_cta.length).toBeGreaterThan(10);
    });
  });

  // 3. selected angle menghasilkan full prompt >500 karakter
  it("Requirement 3: selected angle produces full prompt >500 characters", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(sampleInput);
    const candidates = await adapter.generateCandidates(strategy, sampleInput, 10);

    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: candidates[1], // Problem Solution
      product_name: "ULANZI MT-44",
      product_truth: sampleTruth
    });

    expect(prompt.length).toBeGreaterThan(1000);
  });

  // 4. full prompt memiliki hook/body/demo/benefit/CTA
  it("Requirement 4: full prompt contains all 14 structured sections and timing breakdown", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(sampleInput);
    const candidates = await adapter.generateCandidates(strategy, sampleInput, 10);

    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate: candidates[1],
      product_name: "ULANZI MT-44",
      product_truth: sampleTruth
    });

    expect(prompt).toContain("[1. CREATIVE CONCEPT]");
    expect(prompt).toContain("[2. PRODUCT CONTEXT]");
    expect(prompt).toContain("[3. HOOK");
    expect(prompt).toContain("[4. DEVELOPMENT / BODY");
    expect(prompt).toContain("[5. PRODUCT DEMONSTRATION / ACTION");
    expect(prompt).toContain("[6. BENEFIT / PAYOFF");
    expect(prompt).toContain("[7. CALL TO ACTION");
    expect(prompt).toContain("[8. VISUAL DIRECTION]");
    expect(prompt).toContain("[9. CAMERA MOVEMENT]");
    expect(prompt).toContain("[10. LIGHTING / ENVIRONMENT]");
    expect(prompt).toContain("[11. PRODUCT CONSISTENCY]");
    expect(prompt).toContain("[12. PACING / TIMING]");
    expect(prompt).toContain("[13. AUDIO / NARRATION (FULL SCRIPT)]");
    expect(prompt).toContain("[14. DISCLOSURE & COMPLIANCE]");

    expect(prompt).toContain("Tujuan Scene:");
    expect(prompt).toContain("Camera Movement:");
    expect(prompt).toContain("Visual Direction:");
    expect(prompt).toContain("Narration:");
    expect(prompt).toContain("Durasi:");
  });

  // 5. prompt grounded pada ProductTruth
  it("Requirement 5: prompt is grounded on ProductTruth verified specifications", () => {
    const truthAssembler = new ProductTruthAssembler();
    const assembledTruth = truthAssembler.assemble({
      productName: "ULANZI MT-44",
      sellerName: "ULANZI Official Store"
    });

    expect(assembledTruth.brand).toBe("ULANZI");
    expect(assembledTruth.verified_attributes).toBeDefined();
    expect(assembledTruth.verified_attributes!["Model"]).toBe("MT-44");

    const candidate: ScriptCandidate = {
      candidate_id: "test-cand-1",
      script_text: "ULANZI MT-44 dilengkapi kaki karet anti-slip dan tiang aluminium telescopic hingga 146.5 cm.",
      hook_line: "Cari tripod yang stabil untuk HP dan kamera?",
      cta_text: "Cek detail spesifikasi di tautan toko resmi.",
      estimated_duration_sec: 24,
      disclosure_text: "#afiliasi",
      quality_signals: {
        hook_strength: 90,
        information_density: 88,
        disclosure_compliance: true,
        no_false_claims: true,
        angle_category: "problem_solution"
      }
    };

    const prompt = FullPromptBuilder.buildFullPrompt({
      candidate,
      product_name: "ULANZI MT-44",
      product_truth: assembledTruth
    });

    expect(prompt).toContain("ULANZI");
    expect(prompt).toContain("146.5 cm");
    expect(prompt).toContain("32.5 cm");
  });

  // 6. tidak ada fabricated claim
  it("Requirement 6: scripts strictly pass ClaimValidator with no false claims", async () => {
    const adapter = new GeminiScriptAdapter();
    const strategy = await adapter.generateStrategy(sampleInput);
    const candidates = await adapter.generateCandidates(strategy, sampleInput, 10);
    const validator = new ClaimValidator();

    candidates.forEach((cand, idx) => {
      const validation = validator.validate(cand, sampleTruth);

      expect(validation.passed, `Candidate ${idx} must pass claim validation`).toBe(true);
      expect(validation.score).toBeGreaterThanOrEqual(9.0);
      expect(validation.forbidden_claims_detected).toHaveLength(0);
    });
  });

  // 7. prepare hanya menghasilkan 1 Telegram message
  it("Requirement 7: runPrepare sends exactly 1 Telegram message without photos or audio", async () => {
    const telegramCalls: Array<{ url: string; body: any }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      telegramCalls.push({ url: urlStr, body });

      if (urlStr.includes("/sendMessage")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, result: { message_id: 101 } })
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    const pipeline = new ProductionPipeline({
      outputBaseDir: testOutputDir,
      telegramBotToken: "mock-token",
      reviewerChatId: "123456",
      fetchFn: mockFetch as any
    });

    const result = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "00000000-0000-4000-8000-000000000002",
      contentVersionId: crypto.randomUUID(),
      productName: "ULANZI MT-44",
      notifyTelegram: true
    });

    expect(result.identity.status).toBe("awaiting_angle_selection");
    expect(result.angle_picker?.delivered).toBe(true);

    const sendMessages = telegramCalls.filter((c) => c.url.includes("/sendMessage"));
    const sendPhotos = telegramCalls.filter((c) => c.url.includes("/sendPhoto"));
    const sendAudios = telegramCalls.filter((c) => c.url.includes("/sendAudio"));

    expect(sendMessages).toHaveLength(1);
    expect(sendPhotos).toHaveLength(0);
    expect(sendAudios).toHaveLength(0);

    const messageText = sendMessages[0].body.text;
    expect(messageText).toContain("Pilih Creative Angle");
    expect(messageText).toContain("Solusi Solo Creator");
    expect(sendMessages[0].body.reply_markup?.inline_keyboard).toBeDefined();
    expect(sendMessages[0].body.reply_markup.inline_keyboard.flat()).toHaveLength(10);
  });

  // 8. klik callback angle memicu selection
  it("Requirement 8: button callback correctly triggers selection into runAngleSelected", async () => {
    let getUpdatesCalled = 0;
    const answeredCallbacks: string[] = [];

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (urlStr.includes("/getUpdates")) {
        getUpdatesCalled++;
        if (getUpdatesCalled === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              result: [
                {
                  update_id: 9991,
                  callback_query: {
                    id: "cb_query_123",
                    from: { id: 777, first_name: "Operator" },
                    data: "cpe:angle:job_test_cb_1:1"
                  }
                }
              ]
            })
          } as Response;
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) } as Response;
      }

      if (urlStr.includes("/answerCallbackQuery")) {
        answeredCallbacks.push(body.callback_query_id);
        return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) } as Response;
      }

      if (urlStr.includes("/sendMessage")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 202 } }) } as Response;
      }

      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    });

    const delivery = new CreativeSelectionDelivery({
      botToken: "mock-token",
      reviewerChatId: "123456",
      fetchFn: mockFetch as any
    });

    const callback = await delivery.listenForAngleCallback({
      jobId: "job_test_cb_1",
      timeoutMs: 5000
    });

    expect(callback).toBeDefined();
    expect(callback?.job_id).toBe("job_test_cb_1");
    expect(callback?.angle_index).toBe(1);
    expect(answeredCallbacks).toContain("cb_query_123");
  });

  // 9. selection menghasilkan package yang benar
  it("Requirement 9: selection generates valid package files on disk", async () => {
    const pipeline = new ProductionPipeline({
      outputBaseDir: testOutputDir,
      telegramBotToken: "mock-token",
      reviewerChatId: "123456",
      fetchFn: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 303 } })
      }) as any
    });

    const prepareResult = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "00000000-0000-4000-8000-000000000002",
      contentVersionId: crypto.randomUUID(),
      productName: "ULANZI MT-44",
      notifyTelegram: false
    });

    const jobId = prepareResult.identity.production_job_id;
    const angleResult = await pipeline.runAngleSelected({
      jobId,
      selectedAngleIndex: 1,
      notifyTelegram: false
    });

    expect(angleResult.identity.status).toBe("flow_package_ready");
    expect(angleResult.flow_package).toBeDefined();

    const packageDir = angleResult.identity.output_artifacts?.package_dir as string;
    expect(fs.existsSync(path.join(packageDir, "flow-production-package.json"))).toBe(true);
    expect(fs.existsSync(path.join(packageDir, "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(packageDir, "prompt.txt"))).toBe(true);
  });

  // 10. tidak ada audio/tutorial/message tambahan di Tahap 2
  it("Requirement 10: Tahap 2 sends only real images and 1 prompt message, no audio sent to chat", async () => {
    const telegramCalls: Array<{ url: string; body: any }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      telegramCalls.push({ url: urlStr, body });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 404 } }) } as Response;
    });

    const sampleImagePath = path.join(testOutputDir, "real-sample.jpg");
    fs.writeFileSync(sampleImagePath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));

    const pipeline = new ProductionPipeline({
      outputBaseDir: testOutputDir,
      telegramBotToken: "mock-token",
      reviewerChatId: "123456",
      fetchFn: mockFetch as any
    });

    const prepareResult = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "00000000-0000-4000-8000-000000000002",
      contentVersionId: crypto.randomUUID(),
      productName: "ULANZI MT-44",
      imageUrls: [sampleImagePath],
      notifyTelegram: false
    });

    telegramCalls.length = 0; // Clear calls before angle selection

    const jobId = prepareResult.identity.production_job_id;
    await pipeline.runAngleSelected({
      jobId,
      selectedAngleIndex: 1,
      notifyTelegram: true
    });

    const sendAudios = telegramCalls.filter((c) => c.url.includes("/sendAudio"));
    const sendPhotos = telegramCalls.filter((c) => c.url.includes("/sendPhoto"));
    const sendMessages = telegramCalls.filter((c) => c.url.includes("/sendMessage"));

    expect(sendAudios).toHaveLength(0); // Voiceover NOT sent to chat
    expect(sendPhotos.length).toBeGreaterThanOrEqual(1); // Real photo sent
    expect(sendMessages).toHaveLength(1); // Exactly 1 prompt message sent
    expect(sendMessages[0].body.text).toContain("<code>");
  });

  // 11. duplicate callback tidak menjalankan proses dua kali
  it("Requirement 11: duplicate callback is idempotent and returns cached result", async () => {
    const memoryStore = new TestMemoryIdempotencyStore();
    const pipeline = new ProductionPipeline({
      outputBaseDir: testOutputDir,
      telegramBotToken: "mock-token",
      reviewerChatId: "123456",
      idempotencyStore: memoryStore,
      fetchFn: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 505 } })
      }) as any
    });

    const prepareResult = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "00000000-0000-4000-8000-000000000002",
      contentVersionId: crypto.randomUUID(),
      productName: "ULANZI MT-44",
      notifyTelegram: false
    });

    const jobId = prepareResult.identity.production_job_id;

    // First call
    const firstResult = await pipeline.runAngleSelected({
      jobId,
      selectedAngleIndex: 1,
      notifyTelegram: false
    });
    expect(firstResult.identity.status).toBe("flow_package_ready");

    // Second call (duplicate callback)
    const secondResult = await pipeline.runAngleSelected({
      jobId,
      selectedAngleIndex: 1,
      notifyTelegram: false
    });
    expect(secondResult.identity.status).toBe("flow_package_ready");
    expect(secondResult.identity.production_job_id).toBe(firstResult.identity.production_job_id);

    // Call with conflicting angle should fail idempotency
    await expect(
      pipeline.runAngleSelected({
        jobId,
        selectedAngleIndex: 2,
        notifyTelegram: false
      })
    ).rejects.toThrow(/Idempotency violation/);
  });

  // 12. existing finalize tetap bekerja
  it("Requirement 12: finalize executes cleanly with audio sync and QC gates", async () => {
    const pipeline = new ProductionPipeline({
      outputBaseDir: testOutputDir,
      fetchFn: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 606 } })
      }) as any
    });

    const finalizeResult = await pipeline.runFinalize({
      accountId: "acc_test_fin_01",
      contentId: "cnt_test_fin_01",
      contentVersionId: crypto.randomUUID(),
      productName: "ULANZI MT-44",
      externalVideoPath: sampleMp4Path,
      notifyTelegram: false,
      autoApproveQCForTesting: true
    });

    expect(finalizeResult.identity.status).toBe("done");
    expect(finalizeResult.auto_qc?.passed).toBe(true);
    expect(finalizeResult.manifest).toBeDefined();
    expect(finalizeResult.rendered_video).toBeDefined();
  });
});
