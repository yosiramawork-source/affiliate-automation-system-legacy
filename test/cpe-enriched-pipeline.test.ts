import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { ProductionPipeline } from "../cpe/src/pipeline/production-pipeline.js";

describe("CPE Phase 6: Integrated Enriched Pipeline", () => {
  const testOutputDir = path.resolve(process.cwd(), "cpe/output/test-enriched-pipeline");

  beforeEach(() => {
    fs.mkdirSync(testOutputDir, { recursive: true });
  });

  afterEach(() => {
    if (fs.existsSync(testOutputDir)) {
      fs.rmSync(testOutputDir, { recursive: true, force: true });
    }
  });

  it("runs prepare with product enrichment enabled and generates top 10 enriched angles", async () => {
    const pipeline = new ProductionPipeline();

    const contentVersionId = "11111111-2222-3333-4444-555555555555";
    const result = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "content-test-1",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: false,
      enableEnrichment: true
    });

    expect(result.identity.production_job_id).toContain(contentVersionId);

    // Verify prepare-state on disk
    const packageDir = path.resolve(process.cwd(), "cpe/output/flow-packages", result.identity.production_job_id);
    const prepareStateFile = path.join(packageDir, "prepare-state.json");
    expect(fs.existsSync(prepareStateFile)).toBe(true);

    const prepareState = JSON.parse(fs.readFileSync(prepareStateFile, "utf-8"));
    expect(prepareState.ranked_candidates.length).toBe(10);

    // Verify all candidates have creative_details
    for (const cand of prepareState.ranked_candidates) {
      expect(cand.creative_details).toBeDefined();
      expect(cand.creative_details.angle_name.length).toBeGreaterThan(5);
      expect(cand.creative_details.creative_idea.length).toBeGreaterThan(15);
      expect(cand.creative_details.core_problem.length).toBeGreaterThan(10);
      expect(cand.creative_details.why_compelling.length).toBeGreaterThan(10);
    }

    // Verify product_truth has verified attributes
    expect(prepareState.product_truth.verified_attributes["Tinggi Maksimal"]).toContain("146.5 cm");
  });

  it("runs angle-selected on enriched candidate and generates full 14-section prompt", async () => {
    const pipeline = new ProductionPipeline();

    const contentVersionId = "22222222-3333-4444-5555-666666666666";
    const prepResult = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "content-test-2",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: false,
      enableEnrichment: true
    });

    const jobId = prepResult.identity.production_job_id;

    // Run angle selection
    const selResult = await pipeline.runAngleSelected({
      jobId,
      selectedAngleIndex: 0,
      notifyTelegram: false
    });
    expect(selResult.identity.production_job_id).toBe(jobId);

    // Verify flow package prompt.txt
    const packageDir = path.resolve(process.cwd(), "cpe/output/flow-packages", jobId);
    const promptPath = path.join(packageDir, "prompt.txt");
    expect(fs.existsSync(promptPath)).toBe(true);

    const promptText = fs.readFileSync(promptPath, "utf-8");
    expect(promptText).toContain("[1. CREATIVE CONCEPT]");
    expect(promptText).toContain("[2. PRODUCT CONTEXT]");
    expect(promptText).toContain("146.5 cm");
    expect(promptText).toContain("[14. DISCLOSURE & COMPLIANCE]");
  });

  it("supports running prepare with enrichment disabled (graceful fallback)", async () => {
    const pipeline = new ProductionPipeline();

    const contentVersionId = "33333333-4444-5555-6666-777777777777";
    const result = await pipeline.runPrepare({
      accountId: "00000000-0000-4000-8000-000000000001",
      contentId: "content-test-3",
      contentVersionId,
      productName: "ULANZI MT-44",
      notifyTelegram: false,
      enableEnrichment: false
    });

    expect(result.identity.production_job_id).toContain(contentVersionId);
  });
});
