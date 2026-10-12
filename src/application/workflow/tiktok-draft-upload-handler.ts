import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { createDurableWorkItem } from "../operations/durable-work-item.js";
import { TokenVault } from "../../infrastructure/security/token-vault.js";
import { TikTokOAuthService } from "../../infrastructure/tiktok/tiktok-oauth-service.js";
import {
  type PublishStatusResult,
  TikTokContentPostingService
} from "../../infrastructure/tiktok/tiktok-content-posting-service.js";

export type TikTokUploadStage =
  | "not_initiated"
  | "init_completed"
  | "init_persisted"
  | "binary_upload_in_progress"
  | "binary_upload_completed"
  | "reconciliation_in_progress"
  | "inbox_delivered"
  | "failed_terminal";

export interface ExecuteTikTokDraftUploadInput {
  accountId: string;
  context: CommandContext;
  expectedState?: "publishing";
  expectedVersion: number;
  publicationId: string;
  videoFilePath: string;
}

export interface TikTokDraftUploadResult {
  outcome: "success" | "retry_scheduled" | "outcome_unknown" | "failed_terminal";
  publishId?: string;
  reason?: string;
}

export interface TikTokDraftUploadHandlerOptions {
  allowedAssetRoots?: string[];
  maxPollAttempts?: number;
  pollIntervalMs?: number;
}

interface ClaimWorkItemResult {
  fencingToken: string;
  isCompleted?: boolean;
  leaseVersion: number;
  recoveredPayload?: Record<string, unknown>;
  stage: TikTokUploadStage;
  workItemId: string;
}

export class TikTokDraftUploadHandler {
  private readonly database: ApplicationDatabase;
  private readonly vault: TokenVault;
  private readonly oauthService: TikTokOAuthService;
  private readonly postingService: TikTokContentPostingService;
  private readonly maxPollAttempts: number;
  private readonly pollIntervalMs: number;
  private readonly allowedAssetRoots?: string[];

  constructor(
    database: ApplicationDatabase,
    vault: TokenVault,
    oauthService: TikTokOAuthService,
    postingService: TikTokContentPostingService,
    options: TikTokDraftUploadHandlerOptions = {}
  ) {
    this.database = database;
    this.vault = vault;
    this.oauthService = oauthService;
    this.postingService = postingService;
    this.maxPollAttempts = options.maxPollAttempts ?? 3;
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.allowedAssetRoots = options.allowedAssetRoots;
  }

  /**
   * Validates asset path containment, verifying:
   * 1. File exists and is regular file.
   * 2. Path is an MP4.
   * 3. Canonical path (after symlink resolution) and resolved path stay strictly inside allowed roots.
   * 4. Directory traversal attempts are rejected.
   */
  private async validateAssetPath(
    videoFilePath: string
  ): Promise<{ canonicalPath: string; size: number }> {
    if (!videoFilePath || typeof videoFilePath !== "string") {
      throw applicationError("validation_error", "videoFilePath is required.");
    }
    if (!videoFilePath.toLowerCase().endsWith(".mp4")) {
      throw applicationError("validation_error", "The video file must be an MP4.");
    }

    const resolved = resolve(videoFilePath);

    if (!existsSync(resolved)) {
      throw applicationError("validation_error", `The video file does not exist: ${resolved}`);
    }

    let canonicalPath: string;
    try {
      canonicalPath = await realpath(resolved);
    } catch {
      throw applicationError("validation_error", "Failed to resolve real path of video file.");
    }

    const roots = (
      this.allowedAssetRoots && this.allowedAssetRoots.length > 0
        ? this.allowedAssetRoots
        : [
            resolve(process.cwd(), "artifacts"),
            resolve(process.cwd(), "assets"),
            resolve(process.cwd(), "cpe/output"),
            resolve(process.cwd(), "storage")
          ]
    ).map((r) => resolve(r));

    const isInsideRoot = (target: string) => {
      return roots.some((root) => {
        const rootWithSep = root.endsWith(sep) ? root : root + sep;
        return target === root || target.startsWith(rootWithSep);
      });
    };

    if (!isInsideRoot(resolved) || !isInsideRoot(canonicalPath)) {
      throw applicationError(
        "validation_error",
        "The video file path is outside the allowed asset directory."
      );
    }

    const fileStat = await stat(canonicalPath);
    if (!fileStat.isFile()) {
      throw applicationError("validation_error", "The video file is not a regular file.");
    }

    const val = await this.postingService.validateMp4File(canonicalPath);
    return { canonicalPath, size: val.size };
  }

  /**
   * Asserts that current worker still owns the valid, unexpired lease with matching fencing token.
   * Prevents stale/orphaned workers from executing new external side effects.
   */
  private async assertOwnership(
    workItemId: string,
    expectedLeaseVersion: number,
    fencingToken: string
  ): Promise<void> {
    const res = await this.database.query(
      "SELECT state, state_version::text AS state_version, lease_expires_at, payload " +
        "FROM work_item WHERE work_item_id = $1",
      [workItemId]
    );

    const row = res.rows[0];
    if (!row) {
      throw applicationError("concurrency_conflict", "Work item was not found.");
    }

    if (row.state !== "leased") {
      throw applicationError("concurrency_conflict", "Worker lease is no longer in leased state.");
    }

    const leaseExpires = row.lease_expires_at
      ? new Date(row.lease_expires_at as string | number | Date).getTime()
      : 0;
    if (leaseExpires <= Date.now()) {
      throw applicationError("concurrency_conflict", "Worker lease has expired.");
    }

    if (Number(row.state_version) !== expectedLeaseVersion) {
      throw applicationError(
        "concurrency_conflict",
        "Worker lease version mismatch (another worker took over)."
      );
    }

    const payload =
      typeof row.payload === "string" ? JSON.parse(row.payload) : (row.payload as Record<string, unknown> | undefined);
    if (payload?.fencing_token !== fencingToken) {
      throw applicationError(
        "concurrency_conflict",
        "Worker fencing token mismatch (ownership lost)."
      );
    }
  }

  /**
   * Persists upload stage transition into work_item payload with optimistic concurrency guard.
   * Throws deterministically if lease ownership or version has changed.
   */
  private async persistStage(
    workItemId: string,
    currentLeaseVersion: number,
    fencingToken: string,
    stage: TikTokUploadStage,
    extraPayload: Record<string, unknown> = {}
  ): Promise<number> {
    const res = await this.database.query(
      "UPDATE work_item SET " +
        "payload = payload || $1::jsonb, " +
        "state_version = state_version + 1, " +
        "updated_at = CURRENT_TIMESTAMP " +
        "WHERE work_item_id = $2 AND state_version = $3 AND state = 'leased' AND payload->>'fencing_token' = $4 " +
        "RETURNING state_version::text AS state_version",
      [
        JSON.stringify({ upload_stage: stage, ...extraPayload }),
        workItemId,
        currentLeaseVersion,
        fencingToken
      ]
    );

    if (res.rows.length === 0) {
      throw applicationError(
        "concurrency_conflict",
        `Failed to persist upload stage '${stage}': lease ownership was lost or version changed.`
      );
    }

    return Number(res.rows[0].state_version);
  }

  /**
   * Executes the end-to-end draft upload process for a publication with:
   * 1. Concurrency leasing to prevent duplicate external uploads.
   * 2. Short database transactions (no network calls inside DB transactions).
   * 3. Work-item durability & recovery if interrupted after publish init.
   * 4. Strict state machine alignment (awaiting_human_action).
   */
  async execute(input: ExecuteTikTokDraftUploadInput): Promise<TikTokDraftUploadResult> {
    if (input.expectedState !== undefined && input.expectedState !== "publishing") {
      throw applicationError(
        "validation_error",
        "The expected state for TikTok draft upload must be 'publishing'."
      );
    }
    const expectedState = "publishing";

    // Asset path containment validation (R4)
    const { canonicalPath: canonicalVideoPath, size: videoSize } = await this.validateAssetPath(
      input.videoFilePath
    );

    // Phase 1: Short DB transaction to validate publication & lease upload work item (R1/R3)
    const leaseResult = (await this.database.withTransaction(async (tx: ApplicationTransaction): Promise<ClaimWorkItemResult> => {
      // Concurrency & state validation guard
      const pubCheck = await tx.query(
        "SELECT state, state_version::text AS state_version, platform FROM publication " +
          "WHERE publication_id = $1 AND account_id = $2 FOR UPDATE",
        [input.publicationId, input.accountId]
      );

      if (pubCheck.rows.length === 0) {
        throw applicationError("not_found", "The publication was not found.");
      }

      const currentPub = pubCheck.rows[0];
      if (currentPub.state !== expectedState) {
        throw applicationError("state_conflict", "The publication is not in the expected state.");
      }

      if (Number(currentPub.state_version) !== input.expectedVersion) {
        throw applicationError(
          "concurrency_conflict",
          "The publication version does not match the expected version."
        );
      }

      if (currentPub.platform !== "tiktok") {
        throw applicationError("business_blocked", "The publication platform is not tiktok.");
      }

      // Durable work item lease to prevent duplicate external uploads
      const workItemId = randomUUID();
      const fencingToken = randomUUID();
      const idempotencyKey = `${input.publicationId}:v${input.expectedVersion}`;
      const payload: Record<string, unknown> = {
        expected_version: input.expectedVersion,
        fencing_token: fencingToken,
        publication_id: input.publicationId,
        upload_stage: "not_initiated",
        video_file_path: canonicalVideoPath
      };

      const insertResult = await tx.query(
        "INSERT INTO work_item (" +
          "work_item_id, account_id, item_type, aggregate_type, aggregate_id, " +
          "consumer_or_operation, idempotency_key, state, priority, attempts, " +
          "next_action_at, lease_expires_at, payload, payload_schema_version, " +
          "policy_version, correlation_id, causation_id" +
          ") VALUES ($1, $2, 'tiktok_draft_upload', 'publication', $3, " +
          "'publication.tiktok_draft_upload', $4, 'leased', 100, 1, " +
          "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '5 minutes', " +
          "$5::jsonb, 1, $6, $7, $8) " +
          "ON CONFLICT (consumer_or_operation, idempotency_key) DO NOTHING " +
          "RETURNING work_item_id::text AS work_item_id, state_version::text AS state_version",
        [
          workItemId,
          input.accountId,
          input.publicationId,
          idempotencyKey,
          JSON.stringify(payload),
          input.context.policyVersion ?? null,
          input.context.correlationId,
          input.context.causationId ?? null
        ]
      );

      if (insertResult.rows.length > 0) {
        const leaseVer = Number(insertResult.rows[0].state_version ?? 1);
        return {
          fencingToken,
          isCompleted: false,
          leaseVersion: leaseVer,
          stage: "not_initiated",
          workItemId
        };
      }

      // An upload work item already exists for this publication version
      const existing = await tx.query(
        "SELECT work_item_id::text AS work_item_id, state, state_version::text AS state_version, lease_expires_at, payload " +
          "FROM work_item WHERE consumer_or_operation = 'publication.tiktok_draft_upload' " +
          "AND idempotency_key = $1 FOR UPDATE",
        [idempotencyKey]
      );

      const existingRow = existing.rows[0];
      if (!existingRow) {
        throw applicationError("concurrency_conflict", "Unable to lease upload work item.");
      }

      const storedPayload =
        typeof existingRow.payload === "string"
          ? JSON.parse(existingRow.payload)
          : (existingRow.payload as Record<string, unknown> | undefined);

      if (existingRow.state === "completed") {
        return {
          fencingToken: "",
          isCompleted: true,
          leaseVersion: Number(existingRow.state_version),
          recoveredPayload: storedPayload,
          stage: "inbox_delivered",
          workItemId: String(existingRow.work_item_id)
        };
      }

      const leaseExpiresAt = existingRow.lease_expires_at
        ? new Date(existingRow.lease_expires_at as string | number | Date).getTime()
        : 0;
      if (existingRow.state === "leased" && leaseExpiresAt > Date.now()) {
        throw applicationError(
          "concurrency_conflict",
          "A draft upload for this publication version is currently in progress."
        );
      }

      // Re-claim / take over after lease expiry or recovery from interrupted attempt
      const newFencingToken = randomUUID();
      const updatedPayload = {
        ...storedPayload,
        fencing_token: newFencingToken
      };

      const updateResult = await tx.query(
        "UPDATE work_item SET state = 'leased', attempts = attempts + 1, " +
          "lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '5 minutes', " +
          "state_version = state_version + 1, payload = $1::jsonb, updated_at = CURRENT_TIMESTAMP " +
          "WHERE work_item_id = $2 RETURNING state_version::text AS state_version",
        [JSON.stringify(updatedPayload), String(existingRow.work_item_id)]
      );

      const newLeaseVer = Number(updateResult.rows[0].state_version);
      const stage = (storedPayload?.upload_stage as TikTokUploadStage) ?? "not_initiated";

      return {
        fencingToken: newFencingToken,
        isCompleted: false,
        leaseVersion: newLeaseVer,
        recoveredPayload: storedPayload,
        stage,
        workItemId: String(existingRow.work_item_id)
      };
    })) as ClaimWorkItemResult;

    if (leaseResult.isCompleted) {
      return {
        outcome: "success",
        publishId: (leaseResult.recoveredPayload?.publish_id as string | undefined) ?? (leaseResult.recoveredPayload?.publishId as string | undefined)
      };
    }

    const { workItemId, fencingToken } = leaseResult;
    let leaseVersion = leaseResult.leaseVersion;
    let stage = leaseResult.stage;
    const recoveredPayload = leaseResult.recoveredPayload;

    // Phase 2: Outside DB transaction - validate credentials & handle token rotation (R2)
    const accountInfo = await this.database.query(
      "SELECT credential_reference FROM account WHERE account_id = $1",
      [input.accountId]
    );

    const credentialRef = accountInfo.rows[0]?.credential_reference as string | undefined;
    if (!credentialRef) {
      const msg = "Account has no associated TikTok credential reference";
      await this.markTerminalFailure(input, workItemId, leaseVersion, fencingToken, msg);
      return { outcome: "failed_terminal", reason: msg };
    }

    const tokens = await this.vault.getTikTokCredential(credentialRef);
    if (!tokens) {
      const msg = `Credential not found in token vault for reference: ${credentialRef}`;
      await this.markTerminalFailure(input, workItemId, leaseVersion, fencingToken, msg);
      return { outcome: "failed_terminal", reason: msg };
    }

    let accessToken = tokens.accessToken;
    if (this.vault.isTokenExpired(tokens)) {
      // Step 1: Refresh token via TikTok with strict failure classification
      let refreshed: {
        access_token: string;
        expires_in?: number;
        refresh_expires_in?: number;
        refresh_token: string;
      };
      try {
        refreshed = await this.oauthService.refreshToken(tokens.refreshToken);
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const isAuthRevoked =
          errMsg.includes("invalid_grant") ||
          errMsg.includes("400") ||
          errMsg.includes("401") ||
          errMsg.includes("expired") ||
          errMsg.includes("revoked");

        if (isAuthRevoked) {
          const msg = `Token refresh rejected by TikTok (re-authorization required): ${errMsg}`;
          await this.markTerminalFailure(input, workItemId, leaseVersion, fencingToken, msg, "tiktok_auth_revoked");
          return { outcome: "failed_terminal", reason: msg };
        }

        // Transient network error on refresh: release work item for retry
        const msg = `Token refresh network error: ${errMsg}`;
        await this.releaseWorkItemOnRetryableFailure(workItemId, leaseVersion, fencingToken, msg);
        return { outcome: "retry_scheduled", reason: msg };
      }

      // Step 2: Validate refreshed tokens
      if (!refreshed.access_token || !refreshed.refresh_token) {
        const msg = "Invalid token response structure received from TikTok refresh";
        await this.markTerminalFailure(input, workItemId, leaseVersion, fencingToken, msg, "tiktok_invalid_token_response");
        return { outcome: "failed_terminal", reason: msg };
      }

      tokens.accessToken = refreshed.access_token;
      tokens.accessTokenExpiresAt = Date.now() + (refreshed.expires_in ?? 86400) * 1000;
      tokens.refreshToken = refreshed.refresh_token;
      tokens.refreshExpiresAt = Date.now() + (refreshed.refresh_expires_in ?? 31536000) * 1000;
      tokens.updatedAt = new Date().toISOString();

      // Step 3: Persist refreshed credentials to vault
      let vaultPersistSucceeded = false;
      let lastVaultError: Error | undefined;
      for (let persistAttempt = 1; persistAttempt <= 3; persistAttempt++) {
        try {
          await this.vault.storeTikTokCredential(tokens);
          vaultPersistSucceeded = true;
          break;
        } catch (vErr: unknown) {
          lastVaultError = vErr instanceof Error ? vErr : new Error(String(vErr));
          if (persistAttempt < 3) {
            await new Promise((r) => setTimeout(r, 100));
          }
        }
      }

      if (!vaultPersistSucceeded) {
        // Step 4: Vault write failure handling
        // CRITICAL: DO NOT classify as network error or retry with old refresh token!
        // TikTok has already rotated the refresh token. The old refresh token is now dead.
        const vaultErrMsg = `Vault persistence failed after successful token refresh: ${lastVaultError?.message}`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, vaultErrMsg);
        return { outcome: "outcome_unknown", reason: vaultErrMsg };
      }

      accessToken = tokens.accessToken;
    }

    // Phase 3: Stage-Aware External Upload Execution (R1/R3)
    let publishId =
      (recoveredPayload?.publish_id as string | undefined) ??
      (recoveredPayload?.publishId as string | undefined);
    let uploadUrl = recoveredPayload?.upload_url as string | undefined;

    // Invariant E: If binary upload was in progress when worker crashed, verify status first!
    if (stage === "binary_upload_in_progress" && publishId) {
      await this.assertOwnership(workItemId, leaseVersion, fencingToken);
      try {
        const checkStatus = await this.postingService.fetchPublishStatus(accessToken, publishId);
        if (checkStatus.status === "SEND_TO_USER_INBOX") {
          await this.markDraftDelivered(input, workItemId, leaseVersion, fencingToken, publishId);
          return { outcome: "success", publishId };
        }
        if (checkStatus.status === "FAILED") {
          const reason = checkStatus.failReason ?? "TikTok video processing failed";
          await this.markTerminalFailure(input, workItemId, leaseVersion, fencingToken, reason, "tiktok_processing_failed", publishId);
          return { outcome: "failed_terminal", publishId, reason };
        }
        // Still processing or unknown: do NOT blindly repeat binary upload
        const msg = `Binary upload was in progress when process interrupted; current TikTok status is ${checkStatus.status}`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg, publishId);
        return { outcome: "outcome_unknown", publishId, reason: msg };
      } catch (err: unknown) {
        const msg = `Status verification failed during recovery of in-progress upload: ${err instanceof Error ? err.message : String(err)}`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg, publishId);
        return { outcome: "outcome_unknown", publishId, reason: msg };
      }
    }

    // If upload has not been initiated:
    if (!publishId || stage === "not_initiated") {
      await this.assertOwnership(workItemId, leaseVersion, fencingToken);

      try {
        const initResult = await this.postingService.initiateDraftUpload(accessToken, videoSize);
        publishId = initResult.publishId;
        uploadUrl = initResult.uploadUrl;
      } catch (err: unknown) {
        const msg = `Initiate draft upload failed: ${err instanceof Error ? err.message : String(err)}`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg);
        return { outcome: "outcome_unknown", reason: msg };
      }

      // INVARIANT A & B: Persist publishId BEFORE binary upload starts!
      // Persistence failure throws and halts execution.
      leaseVersion = await this.persistStage(workItemId, leaseVersion, fencingToken, "init_persisted", {
        publish_id: publishId,
        upload_url: uploadUrl
      });
      stage = "init_persisted";
    }

    // Binary upload execution
    if (stage === "init_persisted") {
      if (!uploadUrl) {
        const msg = `Upload URL missing for persisted publishId ${publishId}; cannot proceed with binary upload`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg, publishId);
        return { outcome: "outcome_unknown", publishId, reason: msg };
      }

      // Advance stage to binary_upload_in_progress before sending binary data
      leaseVersion = await this.persistStage(workItemId, leaseVersion, fencingToken, "binary_upload_in_progress", {
        publish_id: publishId,
        upload_url: uploadUrl
      });
      stage = "binary_upload_in_progress";

      await this.assertOwnership(workItemId, leaseVersion, fencingToken);

      try {
        const videoBuffer = await readFile(canonicalVideoPath);
        await this.postingService.uploadVideoBinary(uploadUrl, videoBuffer);
      } catch (err: unknown) {
        const msg = `Binary video upload failed: ${err instanceof Error ? err.message : String(err)}`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg, publishId);
        return { outcome: "outcome_unknown", publishId, reason: msg };
      }

      // Confirm binary upload completed
      leaseVersion = await this.persistStage(workItemId, leaseVersion, fencingToken, "binary_upload_completed", {
        publish_id: publishId
      });
      stage = "binary_upload_completed";
    }

    // Phase 4: Bounded Status Polling & Inbox Verification
    let finalStatus: PublishStatusResult | undefined;
    for (let attempt = 1; attempt <= this.maxPollAttempts; attempt++) {
      await this.assertOwnership(workItemId, leaseVersion, fencingToken);
      try {
        finalStatus = await this.postingService.fetchPublishStatus(accessToken, publishId);
        if (finalStatus.status === "SEND_TO_USER_INBOX" || finalStatus.status === "FAILED") {
          break;
        }
        if (attempt < this.maxPollAttempts && this.pollIntervalMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
        }
      } catch (err: unknown) {
        const msg = `Fetch publish status network failure: ${err instanceof Error ? err.message : String(err)}`;
        await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg, publishId);
        return { outcome: "outcome_unknown", publishId, reason: msg };
      }
    }

    if (
      !finalStatus ||
      finalStatus.status === "PROCESSING_UPLOAD" ||
      finalStatus.status === "PROCESSING_DOWNLOAD"
    ) {
      const msg = `Publish status polling timeout in state: ${finalStatus?.status ?? "unknown"}`;
      await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, msg, publishId);
      return { outcome: "outcome_unknown", publishId, reason: msg };
    }

    if (finalStatus.status === "FAILED") {
      const reason = finalStatus.failReason ?? "TikTok video processing failed";
      await this.markTerminalFailure(input, workItemId, leaseVersion, fencingToken, reason, "tiktok_processing_failed", publishId);
      return { outcome: "failed_terminal", publishId, reason };
    }

    if (finalStatus.status === "SEND_TO_USER_INBOX") {
      await this.markDraftDelivered(input, workItemId, leaseVersion, fencingToken, publishId);
      return { outcome: "success", publishId };
    }

    const unexpectedMsg = `Unhandled publish status: ${finalStatus.status}`;
    await this.markOutcomeUnknown(input, workItemId, leaseVersion, fencingToken, unexpectedMsg, publishId);
    return { outcome: "outcome_unknown", publishId, reason: unexpectedMsg };
  }

  private async assertAndUpdatePublication(
    tx: ApplicationTransaction,
    input: ExecuteTikTokDraftUploadInput,
    query: string,
    params: unknown[]
  ): Promise<void> {
    const expectedState = input.expectedState ?? "publishing";
    const updateResult = await tx.query(query, params);

    if (updateResult.rows.length === 0) {
      const check = await tx.query(
        "SELECT state, state_version::text AS state_version FROM publication WHERE publication_id = $1 AND account_id = $2",
        [input.publicationId, input.accountId]
      );
      if (check.rows.length === 0) {
        throw applicationError("not_found", "The publication was not found.");
      }
      const row = check.rows[0];
      if (row.state !== expectedState) {
        throw applicationError("state_conflict", "The publication is not in the expected state.");
      }
      throw applicationError(
        "concurrency_conflict",
        "The publication changed before the transition could be applied."
      );
    }
  }

  private async markDraftDelivered(
    input: ExecuteTikTokDraftUploadInput,
    workItemId: string,
    leaseVersion: number,
    fencingToken: string,
    publishId: string
  ): Promise<void> {
    await this.database.withTransaction(async (tx: ApplicationTransaction) => {
      await this.assertAndUpdatePublication(
        tx,
        input,
        "UPDATE publication SET state = 'awaiting_human_action', external_post_id = $1, " +
          "state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE publication_id = $2 AND account_id = $3 AND state = 'publishing' AND state_version = $4 " +
          "RETURNING state_version::text AS state_version",
        [publishId, input.publicationId, input.accountId, input.expectedVersion]
      );

      const workItemRes = await tx.query(
        "UPDATE work_item SET state = 'completed', lease_expires_at = NULL, " +
          "state_version = state_version + 1, " +
          "payload = payload || '{\"upload_stage\": \"inbox_delivered\"}'::jsonb, " +
          "updated_at = CURRENT_TIMESTAMP " +
          "WHERE work_item_id = $1 AND state_version = $2 AND payload->>'fencing_token' = $3 " +
          "RETURNING work_item_id",
        [workItemId, leaseVersion, fencingToken]
      );

      if (workItemRes.rows.length === 0) {
        throw applicationError("concurrency_conflict", "Work item lease ownership lost before marking completed.");
      }

      await recordActivity(tx, input.context, {
        activityType: "publication.tiktok_draft_delivered",
        aggregateId: input.publicationId,
        aggregateType: "publication",
        inputReference: {
          expected_state: "publishing",
          expected_version: input.expectedVersion,
          publishId
        },
        outputReference: { state: "awaiting_human_action" },
        stateFrom: "publishing",
        stateTo: "awaiting_human_action"
      });
    });
  }

  private async markTerminalFailure(
    input: ExecuteTikTokDraftUploadInput,
    workItemId: string,
    leaseVersion: number,
    fencingToken: string,
    reason: string,
    reasonCode = "tiktok_processing_failed",
    publishId?: string
  ): Promise<void> {
    await this.database.withTransaction(async (tx: ApplicationTransaction) => {
      await this.assertAndUpdatePublication(
        tx,
        input,
        "UPDATE publication SET state = 'failed_terminal', outcome_reason = $1, " +
          "external_post_id = COALESCE($2, external_post_id), " +
          "state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE publication_id = $3 AND account_id = $4 AND state = 'publishing' AND state_version = $5 " +
          "RETURNING state_version::text AS state_version",
        [reason, publishId ?? null, input.publicationId, input.accountId, input.expectedVersion]
      );

      await tx.query(
        "UPDATE work_item SET state = 'exception', last_error_class = 'terminal', " +
          "lease_expires_at = NULL, state_version = state_version + 1, " +
          "payload = payload || '{\"upload_stage\": \"failed_terminal\"}'::jsonb, " +
          "updated_at = CURRENT_TIMESTAMP " +
          "WHERE work_item_id = $1 AND state_version = $2 AND payload->>'fencing_token' = $3",
        [workItemId, leaseVersion, fencingToken]
      );

      await recordActivity(tx, input.context, {
        activityType: "publication.tiktok_draft_failed",
        aggregateId: input.publicationId,
        aggregateType: "publication",
        inputReference: {
          expected_state: "publishing",
          expected_version: input.expectedVersion
        },
        outputReference: { reason, state: "failed_terminal" },
        reasonCode,
        stateFrom: "publishing",
        stateTo: "failed_terminal"
      });
    });
  }

  private async markOutcomeUnknown(
    input: ExecuteTikTokDraftUploadInput,
    workItemId: string,
    leaseVersion: number,
    fencingToken: string,
    reason: string,
    publishId?: string
  ): Promise<void> {
    await this.database.withTransaction(async (tx: ApplicationTransaction) => {
      await this.assertAndUpdatePublication(
        tx,
        input,
        "UPDATE publication SET state = 'outcome_unknown', external_post_id = COALESCE($1, external_post_id), " +
          "outcome_reason = $2, state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE publication_id = $3 AND account_id = $4 AND state = 'publishing' AND state_version = $5 " +
          "RETURNING state_version::text AS state_version",
        [publishId ?? null, reason, input.publicationId, input.accountId, input.expectedVersion]
      );

      await tx.query(
        "UPDATE work_item SET state = 'awaiting_human', last_error_class = 'outcome_unknown', " +
          "lease_expires_at = NULL, state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE work_item_id = $1 AND state_version = $2 AND payload->>'fencing_token' = $3",
        [workItemId, leaseVersion, fencingToken]
      );

      await createDurableWorkItem(tx, {
        accountId: input.accountId,
        aggregateId: input.publicationId,
        aggregateType: "publication",
        causationId: input.context.causationId,
        consumerOrOperation: "workflow.reconciliation",
        correlationId: input.context.correlationId,
        idempotencyKey: `${input.context.idempotencyKey}:tiktok_reconciliation`,
        itemType: "reconciliation",
        payload: {
          publication_id: input.publicationId,
          publish_id: publishId,
          reason,
          state: "outcome_unknown"
        },
        policyVersion: input.context.policyVersion
      });

      await recordActivity(tx, input.context, {
        activityType: "publication.tiktok_draft_unknown",
        aggregateId: input.publicationId,
        aggregateType: "publication",
        inputReference: {
          expected_state: "publishing",
          expected_version: input.expectedVersion
        },
        outputReference: { publishId, reason, state: "outcome_unknown" },
        reasonCode: reason,
        stateFrom: "publishing",
        stateTo: "outcome_unknown"
      });
    });
  }

  private async releaseWorkItemOnRetryableFailure(
    workItemId: string,
    leaseVersion: number,
    fencingToken: string,
    reason: string
  ): Promise<void> {
    try {
      await this.database.query(
        "UPDATE work_item SET state = 'retry_scheduled', lease_expires_at = NULL, " +
          "last_error_class = 'retryable', next_action_at = CURRENT_TIMESTAMP + INTERVAL '1 minute', " +
          "state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE work_item_id = $1 AND state_version = $2 AND payload->>'fencing_token' = $3",
        [workItemId, leaseVersion, fencingToken]
      );
    } catch {
      // Best-effort release
    }
  }
}
