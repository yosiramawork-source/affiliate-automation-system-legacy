import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import { FileIdempotencyStore } from "../cpe/src/pipeline/idempotency-store.js";
import type { PrepareJobState, FlowProductionPackage } from "../cpe/src/types.js";

describe("Creative Selection E2E Integration (Prepare -> Select Angle -> Finalize)", () => {
  const testBaseDir = path.resolve(process.cwd(), "artifacts/temp/e2e-creative-selection");
  const sampleMp4 = path.join(testBaseDir, "google_flow_output.mp4");
  const testRealImg = path.join(testBaseDir, "real_product.jpg");

  const telegramCalls: Array<{ url: string; body?: any }> = [];

  const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === "string" ? url : url.toString();
    const bodyStr = typeof init?.body === "string" ? init.body : undefined;
    const parsedBody = bodyStr ? JSON.parse(bodyStr) : undefined;

    if (urlStr.includes("api.telegram.org")) {
      telegramCalls.push({ url: urlStr, body: parsedBody });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: Math.floor(Math.random() * 10000) } }),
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
                parts: [{ text: JSON.stringify({ strategy: "e2e_test" }) }]
              }
            }
          ]
        })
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

  const createPipeline = (idemPath?: string) =>
    new ProductionPipeline({
      geminiApiKey: "mock_gemini",
      openaiApiKey: "mock_openai",
      telegramBotToken: "mock_bot_token",
      reviewerChatId: "mock_chat_id",
      fetchFn: mockFetch as typeof fetch,
      idempotencyStore: new FileIdempotencyStore(
        idemPath || path.join(testBaseDir, ".idempotency-e2e.json")
      )
    });

  beforeAll(() => {
    fs.mkdirSync(testBaseDir, { recursive: true });
    // Generate valid 4-second vertical MP4 for finalize
    execSync(
      `ffmpeg -y -f lavfi -i color=c=0x1e293b:s=1080x1920:r=30:d=4 -c:v libx264 -pix_fmt yuv420p "${sampleMp4}"`,
      { stdio: "ignore" }
    );
    // Generate real JPEG file
    fs.writeFileSync(testRealImg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));
  });

  beforeEach(() => {
    telegramCalls.length = 0;
  });

  it("1. runPrepare: sends 1 Telegram message with 10 angles & inline buttons, no voiceover, no package", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_e2e_prep_${Date.now()}`;

    const prepResult = await pipeline.runPrepare({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      imageUrls: [testRealImg],
      notifyTelegram: true
    });

    expect(prepResult.identity.status).toBe("awaiting_angle_selection");
    expect(prepResult.voice_artifact).toBeUndefined();
    expect(prepResult.flow_package).toBeUndefined();

    // Verify Telegram received exactly 1 message
    expect(telegramCalls).toHaveLength(1);
    expect(telegramCalls[0].url).toContain("/sendMessage");
    expect(telegramCalls[0].body.text).toContain("Pilih Creative Angle");
    expect(telegramCalls[0].body.reply_markup.inline_keyboard).toBeDefined();

    // Verify 10 angles present in message and keyboard
    const text = telegramCalls[0].body.text;
    expect(text).toContain("Problem Solution");
    expect(text).toContain("Social Proof");
    expect(text).toContain("Feature Deep-Dive");
    expect(text).toContain("Comparison");
    expect(text).toContain("Curiosity Hook");

    const keyboard = telegramCalls[0].body.reply_markup.inline_keyboard;
    const totalButtons = keyboard.reduce((acc: number, row: any[]) => acc + row.length, 0);
    expect(totalButtons).toBe(10);
  });

  it("2. runAngleSelected: delivers real photo and full prompt, transitions to flow_package_ready", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_e2e_select_${Date.now()}`;

    const prepResult = await pipeline.runPrepare({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      imageUrls: [testRealImg],
      notifyTelegram: true
    });

    telegramCalls.length = 0;

    // Operator selects angle index 3 (Comparison)
    const selectResult = await pipeline.runAngleSelected({
      jobId: prepResult.identity.production_job_id,
      contentVersionId,
      selectedAngleIndex: 3,
      notifyTelegram: true
    });

    expect(selectResult.identity.status).toBe("flow_package_ready");
    expect(selectResult.champion_script).toBeDefined();
    expect(selectResult.voice_artifact).toBeDefined();
    expect(selectResult.flow_package).toBeDefined();

    // Verify creative package was delivered: 1 photo + 1 prompt message
    expect(selectResult.creative_package?.delivered).toBe(true);
    expect(selectResult.creative_package?.photo_count).toBe(1);
    expect(selectResult.creative_package?.selected_angle).toBe("Comparison");

    expect(telegramCalls.some((c) => c.url.includes("/sendPhoto"))).toBe(true);
    const promptMsg = telegramCalls.find((c) => c.url.includes("/sendMessage"));
    expect(promptMsg).toBeDefined();
    expect(promptMsg?.body.text).toContain("Creative Package");
    expect(promptMsg?.body.text).toContain("Comparison");
    expect(promptMsg?.body.text).toContain("<code>Vertical 9:16 portrait video");
    expect(promptMsg?.body.text).toContain("HOOK (0-");
    expect(promptMsg?.body.text).toContain("DEVELOPMENT / BODY");
    expect(promptMsg?.body.text).toContain("DEMONSTRATION / ACTION");
    expect(promptMsg?.body.text).toContain("CALL TO ACTION");
    expect(promptMsg?.body.text).toContain("#afiliasi");
  });

  it("3. runAngleSelected duplicate: replaying same angle returns cached, different angle throws error", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_e2e_idem_${Date.now()}`;

    const prepResult = await pipeline.runPrepare({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: false
    });

    const jobId = prepResult.identity.production_job_id;

    // First selection: index 2
    const firstSel = await pipeline.runAngleSelected({
      jobId,
      contentVersionId,
      selectedAngleIndex: 2,
      notifyTelegram: false
    });
    expect(firstSel.identity.status).toBe("flow_package_ready");

    // Replay same angle index: returns cached
    const replaySel = await pipeline.runAngleSelected({
      jobId,
      contentVersionId,
      selectedAngleIndex: 2,
      notifyTelegram: false
    });
    expect(replaySel.identity.status).toBe("flow_package_ready");

    // Different angle index: throws idempotency violation
    await expect(
      pipeline.runAngleSelected({
        jobId,
        contentVersionId,
        selectedAngleIndex: 4,
        notifyTelegram: false
      })
    ).rejects.toThrow(/Idempotency violation: angle already selected/);
  });

  it("4. runPrepare without Telegram: safely falls back to offline state without errors", async () => {
    const offlinePipeline = new ProductionPipeline({
      geminiApiKey: "mock_gemini",
      openaiApiKey: "mock_openai",
      telegramBotToken: "",
      reviewerChatId: "",
      fetchFn: mockFetch as typeof fetch
    });

    const contentVersionId = `ver_e2e_offline_${Date.now()}`;
    const result = await offlinePipeline.runPrepare({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: true
    });

    expect(result.identity.status).toBe("awaiting_angle_selection");
    expect(result.angle_picker?.delivered).toBe(false);
    expect(result.angle_picker?.reason).toBe("telegram_unconfigured");
  });

  it("5. Full lifecycle E2E: runPrepare -> runAngleSelected -> runFinalize", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_e2e_full_${Date.now()}`;

    // Step A: Prepare
    const prepResult = await pipeline.run({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      phase: "prepare",
      notifyTelegram: false
    });
    expect(prepResult.identity.status).toBe("awaiting_angle_selection");

    // Step B: Select Angle
    const selectResult = await pipeline.run({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      phase: "select-angle",
      selectedAngleIndex: 0,
      notifyTelegram: false
    });
    expect(selectResult.identity.status).toBe("flow_package_ready");
    expect(selectResult.flow_package).toBeDefined();

    // Step C: Finalize with Google Flow MP4
    const packageDir = selectResult.identity.output_artifacts?.package_dir as string;
    const finalizeResult = await pipeline.run({
      accountId: "acc_e2e",
      contentId: "cnt_e2e",
      contentVersionId,
      productName: "ULANZI MT-44",
      phase: "finalize",
      externalVideoPath: sampleMp4,
      preparedPackagePath: packageDir,
      autoApproveQCForTesting: true,
      notifyTelegram: false
    });

    expect(finalizeResult.identity.status).toBe("done");
    expect(finalizeResult.rendered_video).toBeDefined();
    expect(finalizeResult.auto_qc?.passed).toBe(true);
    expect(finalizeResult.manifest).toBeDefined();
    expect(finalizeResult.manifest?.length).toBeGreaterThanOrEqual(1);
    expect(finalizeResult.production_validation?.human_qc.decision).toBe("approved");
  }, 45000);
});
