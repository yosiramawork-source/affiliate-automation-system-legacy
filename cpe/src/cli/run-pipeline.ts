import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { ProductionPipeline, type RunPipelineInput } from "../pipeline/production-pipeline.js";

function parseArgs(args: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const stripped = arg.slice(2);
      const eqIdx = stripped.indexOf("=");
      if (eqIdx !== -1) {
        const key = stripped.slice(0, eqIdx);
        const value = stripped.slice(eqIdx + 1);
        result[key] = value;
      } else {
        const key = stripped;
        const next = args[i + 1];
        if (next && !next.startsWith("--")) {
          result[key] = next;
          i++;
        } else {
          result[key] = "true";
        }
      }
    }
  }
  return result;
}

export async function main() {
  const args = parseArgs(process.argv.slice(2));

  let inputFileData: Record<string, any> = {};
  if (args["input"] && fs.existsSync(args["input"])) {
    try {
      inputFileData = JSON.parse(fs.readFileSync(args["input"], "utf-8"));
    } catch (e) {
      console.error(`Failed to parse input file: ${args["input"]}`);
    }
  }

  // Ergonomic package inspection: auto-detect package metadata if --package or --job-id is supplied
  let packageData: Record<string, any> = {};
  const packageArg = args["package"] || args["pkg"] || inputFileData.package;
  const jobIdArg = args["job-id"] || args["job"] || inputFileData.job_id;
  let preparedPackagePath: string | undefined = undefined;

  let pkgDirCandidate = packageArg;
  if (!pkgDirCandidate && jobIdArg) {
    const defaultJobDir = path.resolve(process.cwd(), "cpe/output/flow-packages", jobIdArg);
    if (fs.existsSync(defaultJobDir)) {
      pkgDirCandidate = defaultJobDir;
    }
  }

  if (pkgDirCandidate && fs.existsSync(pkgDirCandidate)) {
    const pkgDir = fs.statSync(pkgDirCandidate).isDirectory()
      ? pkgDirCandidate
      : path.dirname(pkgDirCandidate);
    preparedPackagePath = pkgDir;

    // Check prepare-state.json
    const prepFile = path.join(pkgDir, "prepare-state.json");
    if (fs.existsSync(prepFile)) {
      try {
        const prepData = JSON.parse(fs.readFileSync(prepFile, "utf-8"));
        Object.assign(packageData, prepData);
      } catch (e) {
        console.error(`Failed to parse prepare state file: ${prepFile}`);
      }
    }

    // Check flow-production-package.json or manifest.json
    const pkgFile = fs.existsSync(path.join(pkgDir, "flow-production-package.json"))
      ? path.join(pkgDir, "flow-production-package.json")
      : path.join(pkgDir, "manifest.json");
    if (fs.existsSync(pkgFile)) {
      try {
        const fullPkgData = JSON.parse(fs.readFileSync(pkgFile, "utf-8"));
        Object.assign(packageData, fullPkgData);
      } catch (e) {
        console.error(`Failed to parse package file: ${pkgFile}`);
      }
    }
  }

  const contentVersionId =
    args["content-version-id"] ||
    packageData.content_version_id ||
    inputFileData.content_version_id ||
    inputFileData.aggregateId ||
    process.env.CPE_CONTENT_VERSION_ID;

  const contentId =
    args["content-id"] ||
    packageData.content_id ||
    inputFileData.content_id ||
    inputFileData.payload?.content_id ||
    process.env.CPE_CONTENT_ID ||
    contentVersionId;

  const accountId =
    args["account-id"] ||
    packageData.account_id ||
    inputFileData.account_id ||
    inputFileData.accountId ||
    process.env.CPE_ACCOUNT_ID ||
    "00000000-0000-4000-8000-000000000001";

  const productName =
    args["product-name"] ||
    packageData.product_name ||
    inputFileData.brief?.product_name ||
    inputFileData.product_name ||
    process.env.CPE_PRODUCT_NAME;

  if (!productName) {
    console.error(
      JSON.stringify({
        error: "Missing required parameter: --product-name (or via --input / --package / CPE_PRODUCT_NAME env)"
      })
    );
    process.exit(1);
  }

  const submitToEngine =
    args["submit"] === "true" ||
    inputFileData.submit === true ||
    process.env.CPE_SUBMIT_TO_ENGINE === "true";

  const autoApprove =
    args["auto-approve"] === "true" ||
    inputFileData.auto_approve === true;

  const imageUrlsRaw =
    args["image-urls"] ||
    args["images"] ||
    args["image"] ||
    inputFileData.image_urls ||
    inputFileData.images ||
    inputFileData.imageUrls;

  const imageUrls: string[] | undefined = imageUrlsRaw
    ? (Array.isArray(imageUrlsRaw)
        ? imageUrlsRaw
        : String(imageUrlsRaw)
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0))
    : undefined;

  const notifyTelegram =
    args["notify-telegram"] !== undefined
      ? args["notify-telegram"] === "true"
      : inputFileData.notify_telegram !== undefined
        ? inputFileData.notify_telegram === true
        : undefined;

  const engineBaseUrl =
    args["engine-url"] ||
    process.env.AFFILIATE_ENGINE_URL ||
    "http://localhost:3000";

  const internalToken =
    args["internal-token"] ||
    process.env.INTERNAL_API_TOKEN ||
    "local-dev-token";

  const externalVideoPath =
    args["video-path"] ||
    args["video"] ||
    inputFileData.video_path ||
    inputFileData.external_video_path;

  const selectedAngleRaw =
    args["angle"] !== undefined
      ? args["angle"]
      : (args["selected-angle"] !== undefined
          ? args["selected-angle"]
          : (args["angle-index"] !== undefined
              ? args["angle-index"]
              : (inputFileData.angle !== undefined ? inputFileData.angle : inputFileData.selectedAngleIndex)));

  const selectedAngleIndex =
    selectedAngleRaw !== undefined ? parseInt(String(selectedAngleRaw), 10) : undefined;

  const merchantUrl =
    args["merchant-url"] ||
    args["url"] ||
    inputFileData.merchant_url ||
    inputFileData.merchantUrl;

  const enableEnrichment =
    args["enrich"] !== undefined
      ? args["enrich"] !== "false"
      : inputFileData.enrich !== undefined
        ? inputFileData.enrich !== false
        : true;

  const enrichmentTimeoutMs = args["enrichment-timeout"]
    ? parseInt(args["enrichment-timeout"], 10)
    : undefined;

  const phase = (args["phase"] ||
    inputFileData.phase ||
    (selectedAngleIndex !== undefined
      ? "select-angle"
      : (externalVideoPath || packageArg ? "finalize" : undefined))) as
    | "prepare"
    | "select-angle"
    | "finalize"
    | "full"
    | "listen"
    | undefined;

  const modePreference = (args["mode"] ||
    inputFileData.mode ||
    (externalVideoPath || phase === "prepare" || phase === "select-angle" || packageArg ? "flow_manual" : undefined)) as any;

  if (phase === "listen") {
    const pipeline = new ProductionPipeline();
    console.log("[CPE][Telegram] Memulai listener Telegram callback query untuk angle selection...");
    await pipeline.listenAndProcessCallbacks({ timeoutMs: 3600000 });
    return;
  }

  if (!contentVersionId || !contentId || !accountId) {
    console.error(
      JSON.stringify({
        error: "Missing required parameters: --content-version-id, --content-id, --account-id (or via --input / --package)"
      })
    );
    process.exit(1);
  }

  const pipeline = new ProductionPipeline({
    baseUrl: `${engineBaseUrl}/artifacts`
  });

  const input: RunPipelineInput = {
    accountId,
    contentId,
    contentVersionId,
    productName,
    imageUrls,
    hasPhysicalProduct: false,
    autoApproveQCForTesting: autoApprove,
    phase,
    externalVideoPath,
    preparedPackagePath,
    modePreference,
    notifyTelegram,
    jobId: jobIdArg || packageData.job_id || packageData.production_job_id,
    selectedAngleIndex,
    merchantUrl,
    enableEnrichment,
    enrichmentTimeoutMs
  };

  try {
    let result = await pipeline.run(input);

    if (phase === "prepare" && args["wait"] === "true" && result.angle_picker?.delivered) {
      console.log(`[CPE][Telegram] 10 Creative Angles terkirim ke Telegram.`);
      console.log(`[CPE][Telegram] Menunggu Anda menekan salah satu inline button di Telegram...`);
      const selectedResult = await pipeline.waitForAngleSelection(result.identity.production_job_id, {
        timeoutMs: 120000
      });
      if (selectedResult) {
        result = selectedResult;
      } else {
        console.log(
          `[CPE][Telegram] Waktu tunggu habis. Anda dapat memilih via: npm run cpe:select-angle -- --job-id=${result.identity.production_job_id} --angle=N`
        );
      }
    }

    let engineSubmissionResult: any = null;
    if (submitToEngine && result.manifest) {
      const newVersionId = crypto.randomUUID();
      const payload = {
        contentId,
        actorType: "system",
        actorReference: "cpe-production-pipeline",
        rawOutput: result.manifest,
        visualCharacteristics: {
          asset_count: result.manifest.length
        },
        context: {
          accountId,
          actorType: "system",
          actorReference: "cpe-production-pipeline",
          correlationId: result.identity.correlation_id,
          idempotencyKey: `cpe:prod:${contentVersionId}:att${result.identity.attempt}`,
          policyVersion: "content-v1"
        }
      };

      const resp = await fetch(
        `${engineBaseUrl}/v1/commands/content-versions/${newVersionId}/production-results`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${internalToken}`
          },
          body: JSON.stringify(payload)
        }
      );

      const respJson = await resp.json();
      engineSubmissionResult = {
        statusCode: resp.status,
        response: respJson
      };
    }

    const outputPayload = {
      status: "success",
      pipeline_result: result,
      engine_submission: engineSubmissionResult
    };

    if (args["output"]) {
      const outputDir = path.dirname(path.resolve(args["output"]));
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
      fs.writeFileSync(args["output"], JSON.stringify(outputPayload, null, 2), "utf-8");
    }

    console.log(JSON.stringify(outputPayload, null, 2));
  } catch (err) {
    const errorPayload = {
      status: "error",
      error: err instanceof Error ? err.message : String(err)
    };
    if (args["output"]) {
      try {
        fs.writeFileSync(args["output"], JSON.stringify(errorPayload, null, 2), "utf-8");
      } catch (writeErr) {
        console.warn(
          `[CPE][CLI] Failed to write error payload to ${args["output"]}: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`
        );
      }
    }
    console.error(JSON.stringify(errorPayload));
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
