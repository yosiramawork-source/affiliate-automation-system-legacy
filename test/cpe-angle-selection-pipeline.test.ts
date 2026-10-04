import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";
import type { IdempotencyStore, IdempotencyRecord, PrepareJobState, FlowProductionPackage } from "../cpe/src/types.js";

class TestMemoryStore implements IdempotencyStore {
  private map = new Map<string, IdempotencyRecord>();
  has(key: string): boolean {
    return this.map.has(key);
  }
  get(key: string): IdempotencyRecord | null {
    return this.map.get(key) || null;
  }
  record(key: string, record: IdempotencyRecord): void {
    this.map.set(key, record);
  }
  clear(): void {
    this.map.clear();
  }
}

describe("Creative Angle Selection Pipeline (runPrepare & runAngleSelected)", () => {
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
        json: async () => ({ ok: true, result: { message_id: 8888 } }),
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
                parts: [{ text: JSON.stringify({ strategy: "offline" }) }]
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
        arrayBuffer: async () => new ArrayBuffer(2048)
      } as unknown as Response;
    }

    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  };

  const createPipeline = () =>
    new ProductionPipeline({
      geminiApiKey: "mock_gemini",
      openaiApiKey: "mock_openai",
      telegramBotToken: "mock_bot_token",
      reviewerChatId: "mock_chat_id",
      fetchFn: mockFetch as typeof fetch,
      idempotencyStore: new TestMemoryStore()
    });

  beforeEach(() => {
    telegramCalls.length = 0;
  });

  it("runPrepare: generates prepare-state, stops before voice, and delivers Angle Picker to Telegram", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_prep_${Date.now()}`;

    const result = await pipeline.runPrepare({
      accountId: "acc_test",
      contentId: "cnt_test",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: true
    });

    // 1. Status is awaiting_angle_selection
    expect(result.identity.status).toBe("awaiting_angle_selection");
    expect(result.identity.idempotency_key).toContain("flow_prepare");

    // 2. No voice artifact produced at this stage
    expect(result.voice_artifact).toBeUndefined();
    expect(result.flow_package).toBeUndefined();

    // 3. Angle picker was delivered
    expect(result.angle_picker).toBeDefined();
    expect(result.angle_picker?.delivered).toBe(true);
    expect(result.angle_picker?.angles_presented).toBeGreaterThanOrEqual(10);

    // 4. Verify Telegram received exactly 1 message with inline buttons
    expect(telegramCalls).toHaveLength(1);
    expect(telegramCalls[0].url).toContain("/sendMessage");
    expect(telegramCalls[0].body.text).toContain("Pilih Creative Angle");
    expect(telegramCalls[0].body.reply_markup.inline_keyboard).toBeDefined();
    expect(telegramCalls[0].body.reply_markup.inline_keyboard.length).toBeGreaterThanOrEqual(5);

    // 5. Verify prepare-state.json saved to disk
    const packageDir = path.resolve(process.cwd(), "cpe/output/flow-packages", result.identity.production_job_id);
    const prepareStateFile = path.join(packageDir, "prepare-state.json");
    expect(fs.existsSync(prepareStateFile)).toBe(true);

    const savedState: PrepareJobState = JSON.parse(fs.readFileSync(prepareStateFile, "utf-8"));
    expect(savedState.status).toBe("awaiting_angle_selection");
    expect(savedState.ranked_candidates.length).toBeGreaterThanOrEqual(10);
    expect(savedState.product_truth.product_name).toBe("ULANZI MT-44");
  });

  it("runAngleSelected: promotes candidate, synthesizes voice, builds full prompt and package", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_select_${Date.now()}`;

    // Step 1: Run prepare
    const prepResult = await pipeline.runPrepare({
      accountId: "acc_test",
      contentId: "cnt_test",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: true
    });

    telegramCalls.length = 0; // reset calls for selection step

    // Step 2: Operator selects angle index 1 (Social Proof)
    const selectResult = await pipeline.runAngleSelected({
      jobId: prepResult.identity.production_job_id,
      contentVersionId,
      selectedAngleIndex: 1,
      notifyTelegram: true
    });

    // 1. Status is flow_package_ready
    expect(selectResult.identity.status).toBe("flow_package_ready");
    expect(selectResult.identity.idempotency_key).toContain("angle_select");

    // 2. Champion script promoted
    expect(selectResult.champion_script).toBeDefined();
    expect(selectResult.champion_script?.selection_rationale).toContain("Angle index 1");

    // 3. Voice synthesized
    expect(selectResult.voice_artifact).toBeDefined();
    expect(selectResult.voice_artifact?.local_path).toBeDefined();

    // 4. Flow Production Package built with detailed prompt
    expect(selectResult.flow_package).toBeDefined();
    const prompt = selectResult.flow_package?.flow_generation_prompt || "";
    expect(prompt).toContain("HOOK (0-");
    expect(prompt).toContain("DEVELOPMENT / BODY");
    expect(prompt).toContain("DEMONSTRATION / ACTION");
    expect(prompt).toContain("CALL TO ACTION");
    expect(prompt.length).toBeGreaterThan(500);

    // 5. Telegram delivery received prompt message
    expect(selectResult.creative_package).toBeDefined();
    expect(selectResult.creative_package?.delivered).toBe(true);
    expect(selectResult.creative_package?.selected_candidate_id).toBeDefined();
    expect(telegramCalls.some((c) => c.url.includes("/sendMessage"))).toBe(true);

    // 6. Output files exist on disk
    const packageDir = path.resolve(process.cwd(), "cpe/output/flow-packages", prepResult.identity.production_job_id);
    expect(fs.existsSync(path.join(packageDir, "flow-production-package.json"))).toBe(true);
    expect(fs.existsSync(path.join(packageDir, "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(packageDir, "prompt.txt"))).toBe(true);

    const savedPromptText = fs.readFileSync(path.join(packageDir, "prompt.txt"), "utf-8");
    expect(savedPromptText).toBe(prompt.trim());

    // 7. Verify prepare-state.json was updated with flow_package_ready
    const updatedState: PrepareJobState = JSON.parse(
      fs.readFileSync(path.join(packageDir, "prepare-state.json"), "utf-8")
    );
    expect(updatedState.status).toBe("flow_package_ready");
    expect(updatedState.selected_angle_index).toBe(1);
    expect(updatedState.champion_script?.candidate_id).toBe(selectResult.champion_script?.candidate_id);
  });

  it("handles idempotency: replaying same angle returns cached, different angle throws", async () => {
    const pipeline = createPipeline();
    const contentVersionId = `ver_idem_${Date.now()}`;

    const prepResult = await pipeline.runPrepare({
      accountId: "acc_test",
      contentId: "cnt_test",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: false
    });

    const jobId = prepResult.identity.production_job_id;

    // First selection
    const res1 = await pipeline.runAngleSelected({
      jobId,
      contentVersionId,
      selectedAngleIndex: 2,
      notifyTelegram: false
    });
    expect(res1.identity.status).toBe("flow_package_ready");

    // Second selection with same angle index: returns cached without error
    const res2 = await pipeline.runAngleSelected({
      jobId,
      contentVersionId,
      selectedAngleIndex: 2,
      notifyTelegram: false
    });
    expect(res2.identity.status).toBe("flow_package_ready");

    // Second selection with DIFFERENT angle index: throws idempotency violation
    await expect(
      pipeline.runAngleSelected({
        jobId,
        contentVersionId,
        selectedAngleIndex: 5,
        notifyTelegram: false
      })
    ).rejects.toThrow(/Idempotency violation: angle already selected/);
  });

  it("validates angle index bounds and missing prepare state", async () => {
    const pipeline = createPipeline();

    // Missing state file
    await expect(
      pipeline.runAngleSelected({
        jobId: "job_non_existent",
        contentVersionId: "non_existent",
        selectedAngleIndex: 0
      })
    ).rejects.toThrow(/prepare-state.json not found/);

    // Out of bounds index
    const prepResult = await pipeline.runPrepare({
      accountId: "acc_test",
      contentId: "cnt_test",
      contentVersionId: `ver_oob_${Date.now()}`,
      productName: "ULANZI MT-44",
      notifyTelegram: false
    });

    await expect(
      pipeline.runAngleSelected({
        jobId: prepResult.identity.production_job_id,
        contentVersionId: prepResult.identity.content_version_id,
        selectedAngleIndex: 999,
        notifyTelegram: false
      })
    ).rejects.toThrow(/Invalid angle index/);
  });
});
