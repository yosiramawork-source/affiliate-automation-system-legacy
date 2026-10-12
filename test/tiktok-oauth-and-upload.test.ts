import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";
import { OAuthStateStore } from "../src/infrastructure/security/oauth-state-store.js";
import { TokenVault } from "../src/infrastructure/security/token-vault.js";
import { TikTokContentPostingService } from "../src/infrastructure/tiktok/tiktok-content-posting-service.js";
import { TikTokOAuthService } from "../src/infrastructure/tiktok/tiktok-oauth-service.js";
import { TikTokDraftUploadHandler } from "../src/application/workflow/tiktok-draft-upload-handler.js";
import { registerTikTokAuthRoutes } from "../src/interfaces/http/tiktok-auth-routes.js";
import { publicationTransitions } from "../src/application/operations/publication-commands.js";
import { linkTikTokAccount } from "../src/application/operations/tiktok-account-commands.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../src/application/database/application-transaction.js";

const testVaultDir = join(process.cwd(), "storage", "test-vault");
const testSecretKey = "unit-test-encryption-key-32chars-min";
const testVideoFile = join(testVaultDir, "mock-test-video.mp4");

describe("TikTok Integration: Security & OAuth", () => {
  describe("TokenVault (AES-256-GCM)", () => {
    it("refuses operation without encryption secret", () => {
      const origSecret = process.env.ENCRYPTION_SECRET;
      delete process.env.ENCRYPTION_SECRET;
      try {
        expect(() => new TokenVault({ storageDir: testVaultDir })).toThrow("ENCRYPTION_SECRET");
      } finally {
        if (origSecret !== undefined) {
          process.env.ENCRYPTION_SECRET = origSecret;
        }
      }
    });

    it("stores and retrieves credentials encrypted at rest with explicit key", async () => {
      const vault = new TokenVault({ encryptionKey: testSecretKey, storageDir: testVaultDir });
      const tokens = {
        accessToken: "act.test_secret_token_12345",
        accessTokenExpiresAt: Date.now() + 86400 * 1000,
        openId: "open_id_test_123",
        platform: "tiktok" as const,
        refreshExpiresAt: Date.now() + 86400 * 30 * 1000,
        refreshToken: "rft.test_secret_refresh_12345",
        scope: "user.info.basic,video.upload",
        tokenType: "Bearer",
        updatedAt: new Date().toISOString()
      };

      const ref = await vault.storeTikTokCredential(tokens);
      expect(ref).toBe("vault://tiktok/open_id_test_123");

      const retrieved = await vault.getTikTokCredential(ref);
      expect(retrieved).not.toBeNull();
      expect(retrieved?.accessToken).toBe("act.test_secret_token_12345");
      expect(retrieved?.refreshToken).toBe("rft.test_secret_refresh_12345");
      expect(retrieved?.openId).toBe("open_id_test_123");

      // Verify token expiry check
      expect(vault.isTokenExpired(tokens)).toBe(false);

      const expiredTokens = { ...tokens, accessTokenExpiresAt: Date.now() - 1000 };
      expect(vault.isTokenExpired(expiredTokens)).toBe(true);
    });

    it("returns null for non-existent credential reference", async () => {
      const vault = new TokenVault({ encryptionKey: testSecretKey, storageDir: testVaultDir });
      const retrieved = await vault.getTikTokCredential("vault://tiktok/non_existent");
      expect(retrieved).toBeNull();
    });

    it("handles persistence failure and cleans up temporary staging file", async () => {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(testVaultDir, { recursive: true });
      const blockedFile = join(testVaultDir, "blocked_file.txt");
      writeFileSync(blockedFile, "block");
      const vault = new TokenVault({
        encryptionKey: testSecretKey,
        storageDir: join(blockedFile, "sub")
      });
      const tokens = {
        accessToken: "act.test",
        accessTokenExpiresAt: Date.now() + 100000,
        openId: "user_fail",
        platform: "tiktok" as const,
        refreshExpiresAt: Date.now() + 100000,
        refreshToken: "rft.test",
        scope: "user.info.basic",
        tokenType: "Bearer",
        updatedAt: new Date().toISOString()
      };
      await expect(vault.storeTikTokCredential(tokens)).rejects.toThrow(
        "Failed to persist encrypted credential"
      );
    });
  });

  describe("OAuthStateStore (CSRF Defense)", () => {
    it("creates, validates, and consumes one-time state token", () => {
      const store = new OAuthStateStore(10);
      const state = store.createState({ accountId: "acc-123", redirectUrl: "/dashboard" });

      expect(state).toHaveLength(64); // 32 bytes in hex

      // First consumption is valid
      const result1 = store.consumeState(state);
      expect(result1.valid).toBe(true);
      expect(result1.metadata?.accountId).toBe("acc-123");
      expect(result1.metadata?.redirectUrl).toBe("/dashboard");

      // Replay attempt fails immediately
      const result2 = store.consumeState(state);
      expect(result2.valid).toBe(false);
    });

    it("rejects invalid state token", () => {
      const store = new OAuthStateStore(10);
      const result = store.consumeState("completely_invalid_state_token");
      expect(result.valid).toBe(false);
    });

    it("rejects state token when expired past TTL", () => {
      // 0 minutes TTL means expires immediately
      const store = new OAuthStateStore(0);
      const state = store.createState({ accountId: "acc-exp" });
      const result = store.consumeState(state);
      expect(result.valid).toBe(false);
    });

    it("fails closed on persistence failure during createState", async () => {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(testVaultDir, { recursive: true });
      const blockedFile = join(testVaultDir, "blocked_oauth_file.txt");
      writeFileSync(blockedFile, "block");
      const invalidPath = join(blockedFile, "states.json");
      expect(() => {
        const store = new OAuthStateStore(10, invalidPath);
        store.createState({ accountId: "acc-fail" });
      }).toThrow();
    });

    it("handles corrupted state file gracefully without crashing", () => {
      const corruptPath = join(process.cwd(), "storage", "test_corrupt_oauth.json");
      writeFileSync(corruptPath, "BROKEN_JSON_DATA_123{", "utf8");
      try {
        const store = new OAuthStateStore(10, corruptPath);
        const result = store.consumeState("some_token");
        expect(result.valid).toBe(false);
      } finally {
        if (existsSync(corruptPath)) {
          unlinkSync(corruptPath);
        }
        const dir = dirname(corruptPath);
        for (const file of readdirSync(dir)) {
          if (file.startsWith("test_corrupt_oauth.json")) {
            unlinkSync(join(dir, file));
          }
        }
      }
    });

    it("concurrent createState operations do not lose updates across parallel workers", async () => {
      const stateFile = join(testVaultDir, "concurrent_create_states.json");
      const workerScript = `
import { parentPort, workerData } from 'node:worker_threads';
import { OAuthStateStore } from './src/infrastructure/security/oauth-state-store.js';

const store = new OAuthStateStore(10, workerData.stateFile);
const token = store.createState({ accountId: 'acc-' + workerData.workerId });
parentPort?.postMessage({ token, workerId: workerData.workerId });
`;

      const numWorkers = 6;
      const promises: Array<Promise<{ token: string; workerId: number }>> = [];
      for (let i = 0; i < numWorkers; i++) {
        promises.push(
          new Promise((res, rej) => {
            const w = new Worker(workerScript, {
              eval: true,
              execArgv: ["--import", "tsx"],
              workerData: { stateFile, workerId: i }
            });
            w.on("message", res);
            w.on("error", rej);
          })
        );
      }

      const results = await Promise.all(promises);
      expect(results).toHaveLength(numWorkers);

      // Verify all tokens exist in the saved file
      const raw = JSON.parse(readFileSync(stateFile, "utf8"));
      const savedTokens = Object.keys(raw);
      expect(savedTokens).toHaveLength(numWorkers);
      for (const res of results) {
        expect(savedTokens).toContain(res.token);
      }
    });

    it("concurrent consumeState operations using the same state token: only one succeeds", async () => {
      const stateFile = join(testVaultDir, "concurrent_consume_states.json");
      const initStore = new OAuthStateStore(10, stateFile);
      const targetToken = initStore.createState({ accountId: "acc-concurrent-target" });

      const workerScript = `
import { parentPort, workerData } from 'node:worker_threads';
import { OAuthStateStore } from './src/infrastructure/security/oauth-state-store.js';

const store = new OAuthStateStore(10, workerData.stateFile);
const res = store.consumeState(workerData.targetToken);
parentPort?.postMessage({ valid: res.valid, workerId: workerData.workerId });
`;

      const numWorkers = 5;
      const promises: Array<Promise<{ valid: boolean; workerId: number }>> = [];
      for (let i = 0; i < numWorkers; i++) {
        promises.push(
          new Promise((res, rej) => {
            const w = new Worker(workerScript, {
              eval: true,
              execArgv: ["--import", "tsx"],
              workerData: { stateFile, targetToken, workerId: i }
            });
            w.on("message", res);
            w.on("error", rej);
          })
        );
      }

      const results = await Promise.all(promises);
      const validCount = results.filter((r) => r.valid).length;
      const invalidCount = results.filter((r) => !r.valid).length;

      expect(validCount).toBe(1);
      expect(invalidCount).toBe(numWorkers - 1);
    });

    it("concurrent create, consume, and expiry-cleanup operations serialize without silent overwrite", async () => {
      const stateFile = join(testVaultDir, "concurrent_mix_states.json");
      const initStore = new OAuthStateStore(10, stateFile);
      const tokenToConsume = initStore.createState({ accountId: "to-consume" });

      // Inject an expired state
      const current = JSON.parse(readFileSync(stateFile, "utf8"));
      current["expired_token_raw"] = { accountId: "expired", createdAt: Date.now() - 100000, expiresAt: Date.now() - 50000 };
      writeFileSync(stateFile, JSON.stringify(current), "utf8");

      const workerScript = `
import { parentPort, workerData } from 'node:worker_threads';
import { OAuthStateStore } from './src/infrastructure/security/oauth-state-store.js';

const store = new OAuthStateStore(10, workerData.stateFile);
if (workerData.action === 'create') {
  const token = store.createState({ accountId: 'new-' + workerData.id });
  parentPort?.postMessage({ action: 'create', token });
} else if (workerData.action === 'consume') {
  const res = store.consumeState(workerData.targetToken);
  parentPort?.postMessage({ action: 'consume', valid: res.valid });
} else if (workerData.action === 'cleanup') {
  const count = store.cleanupExpiredStates();
  parentPort?.postMessage({ action: 'cleanup', count });
}
`;

      const promises = [
        new Promise<{ action: string; token: string }>((res, rej) => {
          const w = new Worker(workerScript, { eval: true, execArgv: ["--import", "tsx"], workerData: { stateFile, action: "create", id: 1 } });
          w.on("message", res); w.on("error", rej);
        }),
        new Promise<{ action: string; valid: boolean }>((res, rej) => {
          const w = new Worker(workerScript, { eval: true, execArgv: ["--import", "tsx"], workerData: { stateFile, action: "consume", targetToken: tokenToConsume } });
          w.on("message", res); w.on("error", rej);
        }),
        new Promise<{ action: string; count: number }>((res, rej) => {
          const w = new Worker(workerScript, { eval: true, execArgv: ["--import", "tsx"], workerData: { stateFile, action: "cleanup" } });
          w.on("message", res); w.on("error", rej);
        }),
        new Promise<{ action: string; token: string }>((res, rej) => {
          const w = new Worker(workerScript, { eval: true, execArgv: ["--import", "tsx"], workerData: { stateFile, action: "create", id: 2 } });
          w.on("message", res); w.on("error", rej);
        })
      ];

      const results = await Promise.all(promises);
      const consumeResult = results.find((r) => r.action === "consume") as { valid: boolean };
      expect(consumeResult.valid).toBe(true);

      const finalState = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(finalState[tokenToConsume]).toBeUndefined();
      expect(finalState["expired_token_raw"]).toBeUndefined();

      const createdTokens = results.filter((r) => r.action === "create").map((r) => (r as { token: string }).token);
      for (const t of createdTokens) {
        expect(finalState[t]).toBeDefined();
      }
    });

    it("fails closed and returns valid: false when persistence fails during consumeState", () => {
      const stateFile = join(testVaultDir, "fail_consume_states.json");
      const store = new OAuthStateStore(10, stateFile);
      const token = store.createState({ accountId: "acc-fail-consume" });

      // Mock writeStates to throw an error
      const origWrite = (store as unknown as { writeStates: (states: unknown) => void }).writeStates;
      (store as unknown as { writeStates: (states: unknown) => void }).writeStates = () => {
        throw new Error("Disk full while persisting consumption");
      };

      try {
        const result = store.consumeState(token);
        expect(result.valid).toBe(false);
      } finally {
        (store as unknown as { writeStates: (states: unknown) => void }).writeStates = origWrite;
      }
    });

    it("active lock holder retains ownership past stale threshold and blocks second worker from critical section", async () => {
      const stateFile = join(testVaultDir, "active_holder_stale_thresh.json");
      // Use short stale threshold of 200ms
      const store1 = new OAuthStateStore(10, stateFile, { staleThresholdMs: 200, acquireTimeoutMs: 3000 });
      const store2 = new OAuthStateStore(10, stateFile, { staleThresholdMs: 200, acquireTimeoutMs: 3000 });

      const events: Array<{ event: string; time: number; worker: string }> = [];

      // Worker 1 holds lock for 350ms (well past 200ms threshold) while renewing heartbeat
      const worker1Promise = new Promise<void>((resolve, reject) => {
        setTimeout(() => {
          try {
            store1.executeUnderLock((context) => {
              events.push({ event: "enter", time: Date.now(), worker: "w1" });
              const start = Date.now();
              const sleepBuf = new SharedArrayBuffer(4);
              const sleepArr = new Int32Array(sleepBuf);
              while (Date.now() - start < 350) {
                context.heartbeat();
                Atomics.wait(sleepArr, 0, 0, 20);
              }
              // Confirm ownership is still intact
              store1.assertLockHeld(context);
              events.push({ event: "exit", time: Date.now(), worker: "w1" });
            });
            resolve();
          } catch (e) {
            reject(e);
          }
        }, 10);
      });

      // Worker 2 attempts to acquire lock at 150ms and tries to enter critical section
      const worker2Promise = new Promise<void>((resolve, reject) => {
        setTimeout(() => {
          try {
            events.push({ event: "try_enter", time: Date.now(), worker: "w2" });
            store2.executeUnderLock((context) => {
              events.push({ event: "enter", time: Date.now(), worker: "w2" });
              store2.assertLockHeld(context);
              events.push({ event: "exit", time: Date.now(), worker: "w2" });
            });
            resolve();
          } catch (e) {
            reject(e);
          }
        }, 150);
      });

      await Promise.all([worker1Promise, worker2Promise]);

      const w1Enter = events.find((e) => e.event === "enter" && e.worker === "w1")!.time;
      const w1Exit = events.find((e) => e.event === "exit" && e.worker === "w1")!.time;
      const w2Enter = events.find((e) => e.event === "enter" && e.worker === "w2")!.time;
      const w2Exit = events.find((e) => e.event === "exit" && e.worker === "w2")!.time;

      // w1 stayed in critical section for >= 300ms
      expect(w1Exit - w1Enter).toBeGreaterThanOrEqual(300);
      // w2 entered ONLY after w1 exited!
      expect(w2Enter).toBeGreaterThanOrEqual(w1Exit - 10); // Allow 10ms timer fuzz
      expect(w2Exit).toBeGreaterThanOrEqual(w2Enter);
    });

    it("cleanup from old worker does not delete new worker's lock", () => {
      const stateFile = join(testVaultDir, "stale_cleanup_safe.json");
      const store = new OAuthStateStore(10, stateFile);
      const lockPath = `${stateFile}.lock`;

      // Simulate Worker B acquiring a new lockfile
      const newOwnerMeta = {
        createdAt: Date.now(),
        heartbeatAt: Date.now(),
        ownerId: "new-owner-worker-b-12345",
        pid: process.pid
      };
      writeFileSync(lockPath, JSON.stringify(newOwnerMeta), "utf8");

      // Worker A attempts to release lock using its old ownerId
      const oldContext = {
        createdAt: Date.now() - 20000,
        heartbeat: () => {},
        ownerId: "old-owner-worker-a-99999",
        stopHeartbeat: () => {}
      };

      store.releaseLock(oldContext);

      // Verify the lockfile STILL exists and STILL contains Worker B's ownerId!
      expect(existsSync(lockPath)).toBe(true);
      const onDisk = JSON.parse(readFileSync(lockPath, "utf8"));
      expect(onDisk.ownerId).toBe("new-owner-worker-b-12345");

      // Clean up test lockfile
      unlinkSync(lockPath);
    });

    it("safe crash recovery: reclaims orphaned lock when lock holder crashes abruptly", async () => {
      const stateFile = join(testVaultDir, "crash_recovery_states.json");
      const lockPath = `${stateFile}.lock`;

      // Worker thread that acquires lock and hangs until terminated
      const workerScript = `
import { parentPort, workerData } from 'node:worker_threads';
import { OAuthStateStore } from './src/infrastructure/security/oauth-state-store.js';

const store = new OAuthStateStore(10, workerData.stateFile, { staleThresholdMs: 150 });
store.executeUnderLock((context) => {
  parentPort?.postMessage({ status: 'locked', ownerId: context.ownerId });
  // Hold thread indefinitely so parent can abruptly terminate
  const sleepBuf = new SharedArrayBuffer(4);
  const sleepArr = new Int32Array(sleepBuf);
  Atomics.wait(sleepArr, 0, 0, 60000);
});
`;

      const worker = new Worker(workerScript, {
        eval: true,
        execArgv: ["--import", "tsx"],
        workerData: { stateFile }
      });

      // Wait for worker to acquire lock
      await new Promise<void>((resolve) => {
        worker.on("message", (msg) => {
          if (msg.status === "locked") resolve();
        });
      });

      // Verify lockfile exists
      expect(existsSync(lockPath)).toBe(true);

      // Abruptly terminate worker (simulates unhandled crash / SIGKILL / process death)
      await worker.terminate();

      // Now create a new store instance with short stale threshold of 150ms
      const recoveryStore = new OAuthStateStore(10, stateFile, { staleThresholdMs: 150, acquireTimeoutMs: 2000 });

      // Creating a state should safely detect the orphan/stale lock and succeed
      const token = recoveryStore.createState({ accountId: "acc-post-crash" });
      expect(typeof token).toBe("string");
      expect(token).toHaveLength(64);

      // Verify state was persisted successfully
      const raw = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(raw[token]).toBeDefined();
      expect(raw[token].accountId).toBe("acc-post-crash");
    });

    it("fencing guard: worker with lost/preempted lock is blocked from mutating state file", () => {
      const stateFile = join(testVaultDir, "fencing_lost_lock.json");
      const store = new OAuthStateStore(10, stateFile);
      const lockPath = `${stateFile}.lock`;

      // Prepare an initial state
      writeFileSync(stateFile, JSON.stringify({ initial: { createdAt: 1, expiresAt: 9999999999999 } }), "utf8");

      expect(() => {
        store.executeUnderLock((context) => {
          // Preempt the lockfile behind the worker's back
          const preemptingMeta = {
            createdAt: Date.now(),
            heartbeatAt: Date.now(),
            ownerId: "preempting-owner-67890",
            pid: process.pid
          };
          writeFileSync(lockPath, JSON.stringify(preemptingMeta), "utf8");

          // Worker tries to mutate state store
          store.writeStates({ mutated: { createdAt: 2, expiresAt: 9999999999999 } }, context);
        });
      }).toThrow(/Lock ownership lost/);

      // Verify state file was NOT overwritten with mutated state!
      const content = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(content.initial).toBeDefined();
      expect(content.mutated).toBeUndefined();

      // Clean up
      try { unlinkSync(lockPath); } catch {}
    });

    it("TOCTOU barrier case 1: ownership lost before checks aborts mutation fail-closed", () => {
      const stateFile = join(testVaultDir, "toctou_case1_states.json");
      const lockPath = `${stateFile}.lock`;

      writeFileSync(stateFile, JSON.stringify({ initial: { accountId: "init", createdAt: 1, expiresAt: 9999999999999 } }), "utf8");

      const storeA = new OAuthStateStore(10, stateFile);
      const storeB = new OAuthStateStore(10, stateFile);

      let storeBCommitted = false;

      // Barrier before checks
      storeA.onBeforeFileMutation = () => {
        unlinkSync(lockPath);
        storeB.executeUnderLock((ctxB) => {
          const current = JSON.parse(readFileSync(stateFile, "utf8"));
          current["worker_b_token"] = { accountId: "acc-worker-b", createdAt: Date.now(), expiresAt: Date.now() + 100000 };
          storeB.writeStates(current, ctxB);
        });
        storeBCommitted = true;
      };

      expect(() => {
        storeA.createState({ accountId: "acc-worker-a" });
      }).toThrow(/Lock ownership lost/);

      expect(storeBCommitted).toBe(true);
      const finalDiskData = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(finalDiskData.worker_b_token).toBeDefined();
      expect(finalDiskData.worker_b_token.accountId).toBe("acc-worker-b");

      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}
    });

    it("TOCTOU barrier case 2: concurrent content hash change before last check aborts mutation fail-closed", () => {
      const stateFile = join(testVaultDir, "toctou_case2_states.json");
      const lockPath = `${stateFile}.lock`;

      writeFileSync(stateFile, JSON.stringify({ initial: { accountId: "init", createdAt: 1, expiresAt: 9999999999999 } }), "utf8");

      const store = new OAuthStateStore(10, stateFile);

      // Barrier before checks: simulate concurrent external modification of the state file
      store.onBeforeFileMutation = () => {
        const modified = JSON.parse(readFileSync(stateFile, "utf8"));
        modified["concurrent_external_token"] = { accountId: "acc-external", createdAt: Date.now(), expiresAt: Date.now() + 100000 };
        writeFileSync(stateFile, JSON.stringify(modified), "utf8");
      };

      expect(() => {
        store.createState({ accountId: "acc-worker-a" });
      }).toThrow(/TOCTOU collision detected/);

      const finalDiskData = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(finalDiskData.concurrent_external_token).toBeDefined();

      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}
    });

    it("TOCTOU barrier case 3: ownership lost at exact rename boundary (after last checks) aborts mutation and preserves new owner data", () => {
      const stateFile = join(testVaultDir, "toctou_case3_states.json");
      const lockPath = `${stateFile}.lock`;

      writeFileSync(stateFile, JSON.stringify({ initial: { accountId: "init", createdAt: 1, expiresAt: 9999999999999 } }), "utf8");

      const storeA = new OAuthStateStore(10, stateFile);
      const storeB = new OAuthStateStore(10, stateFile);

      let storeBCommitted = false;

      // Synchronization barrier at the EXACT boundary between last checks and atomicRename:
      // Worker A has already verified lock ownership AND verified file hash.
      storeA.onBeforeRename = () => {
        // While Worker A is held, lock ownership changes and Worker B commits new state
        unlinkSync(lockPath);
        storeB.executeUnderLock((ctxB) => {
          const current = JSON.parse(readFileSync(stateFile, "utf8"));
          current["worker_b_boundary_token"] = { accountId: "acc-worker-b-boundary", createdAt: Date.now(), expiresAt: Date.now() + 100000 };
          storeB.writeStates(current, ctxB);
        });
        storeBCommitted = true;
      };

      // Worker A resumes from the barrier into atomicRename
      expect(() => {
        storeA.createState({ accountId: "acc-worker-a" });
      }).toThrow(/Lock ownership lost|TOCTOU collision detected at rename boundary/);

      expect(storeBCommitted).toBe(true);

      // Verify Worker A could NOT overwrite Worker B's changes at the rename boundary
      const finalDiskData = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(finalDiskData.initial).toBeDefined();
      expect(finalDiskData.worker_b_boundary_token).toBeDefined();
      expect(finalDiskData.worker_b_boundary_token.accountId).toBe("acc-worker-b-boundary");

      // Verify no temporary files remain
      const dir = dirname(stateFile);
      for (const f of readdirSync(dir)) {
        if (f.startsWith("toctou_case3_states.json.") && f.endsWith(".tmp")) {
          throw new Error(`Orphan temp file remained: ${f}`);
        }
      }

      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}
    });

    it("heartbeat stall: delayed heartbeat beyond threshold allows safe recovery while preventing stalled worker from mutating", async () => {
      const stateFile = join(testVaultDir, "delayed_heartbeat_stall.json");
      const lockPath = `${stateFile}.lock`;
      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}

      // Worker A runs in an isolated worker thread
      const workerScript = `
import { parentPort, workerData } from 'node:worker_threads';
import { OAuthStateStore } from './src/infrastructure/security/oauth-state-store.js';

const store = new OAuthStateStore(10, workerData.stateFile, { staleThresholdMs: 150 });
try {
  store.executeUnderLock((ctx) => {
    ctx.stopHeartbeat();
    parentPort?.postMessage({ status: 'locked' });
    const buf = new SharedArrayBuffer(4);
    const arr = new Int32Array(buf);
    Atomics.wait(arr, 0, 0, 260);
    try {
      store.writeStates({ worker_a_stale: { createdAt: 1, expiresAt: 9999999 } }, ctx);
      parentPort?.postMessage({ status: 'mutated' });
    } catch (e) {
      parentPort?.postMessage({ status: 'failed_closed', error: e instanceof Error ? e.message : String(e) });
    }
  });
} catch (e) {
  parentPort?.postMessage({ status: 'failed_closed', error: e instanceof Error ? e.message : String(e) });
}
`;

      const workerA = new Worker(workerScript, {
        eval: true,
        execArgv: ["--import", "tsx"],
        workerData: { stateFile }
      });

      // Wait for Worker A to acquire lock and signal 'locked'
      await new Promise<void>((resolve) => {
        workerA.on("message", (msg) => {
          if (msg.status === "locked") resolve();
        });
      });

      // Wait 170ms (heartbeat expired at 150ms)
      await new Promise((r) => setTimeout(r, 170));

      // Worker B reclaims lock and commits state
      const storeB = new OAuthStateStore(10, stateFile, { staleThresholdMs: 150, acquireTimeoutMs: 3000 });
      let workerBCommitted = false;
      storeB.executeUnderLock((ctxB) => {
        storeB.writeStates({ worker_b_reclaimed: { createdAt: 2, expiresAt: 9999999 } }, ctxB);
        workerBCommitted = true;
      });

      // Wait for Worker A thread to wake up and report outcome
      const workerAMsg = await new Promise<{ status: string; error?: string }>((resolve) => {
        workerA.on("message", (msg) => {
          if (msg.status !== "locked") resolve(msg);
        });
      });

      await workerA.terminate();

      expect(workerBCommitted).toBe(true);
      expect(workerAMsg.status).toBe("failed_closed");
      expect(workerAMsg.error).toMatch(/Lock ownership lost|TOCTOU collision/);

      // Verify that Worker A's stale write was prevented and Worker B's data is intact
      const content = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(content.worker_b_reclaimed).toBeDefined();
      expect(content.worker_a_stale).toBeUndefined();

      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}
    });

    it("safe crash recovery: reclaims orphaned lock when OS process exits/crashes abruptly", async () => {
      const stateFile = join(testVaultDir, "child_process_crash_recovery.json");
      const lockPath = `${stateFile}.lock`;
      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}

      // Spawn real OS child process that acquires lock and holds it
      const child = spawn(process.execPath, [
        "--import", "tsx",
        "-e",
        `
        import { OAuthStateStore } from './src/infrastructure/security/oauth-state-store.js';
        const store = new OAuthStateStore(10, process.argv[1]);
        store.executeUnderLock((ctx) => {
          console.log('LOCKED:' + process.pid);
          const buf = new SharedArrayBuffer(4);
          const arr = new Int32Array(buf);
          Atomics.wait(arr, 0, 0, 60000);
        });
        `,
        stateFile
      ]);

      const childPid = await new Promise<number>((resolve, reject) => {
        child.stdout.on("data", (d) => {
          const msg = d.toString().trim();
          if (msg.startsWith("LOCKED:")) {
            resolve(parseInt(msg.split(":")[1], 10));
          }
        });
        child.on("error", reject);
      });

      // Verify lockfile on disk has child process PID
      expect(existsSync(lockPath)).toBe(true);
      const lockData = JSON.parse(readFileSync(lockPath, "utf8"));
      expect(lockData.pid).toBe(childPid);

      // Verify child process is alive in the OS
      let isAlive = false;
      try { process.kill(childPid, 0); isAlive = true; } catch { isAlive = false; }
      expect(isAlive).toBe(true);

      // Abruptly kill the OS child process with SIGKILL (real process death)
      child.kill("SIGKILL");

      // Wait a moment for OS to clean up process table
      await new Promise<void>((r) => setTimeout(r, 80));

      let isAliveAfterKill = false;
      try { process.kill(childPid, 0); isAliveAfterKill = true; } catch { isAliveAfterKill = false; }
      expect(isAliveAfterKill).toBe(false);

      // Now parent process attempts to acquire lock and create state
      const parentStore = new OAuthStateStore(10, stateFile);
      const token = parentStore.createState({ accountId: "acc-parent-recovered" });

      expect(typeof token).toBe("string");
      expect(token).toHaveLength(64);

      // Verify state was persisted successfully
      const raw = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(raw[token]).toBeDefined();
      expect(raw[token].accountId).toBe("acc-parent-recovered");

      // Cleanup
      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(lockPath); } catch {}
    });

    it("active lock retention: legitimate lock is not reclaimed during long operation with periodic heartbeat", async () => {
      const stateFile = join(testVaultDir, "active_lock_retention.json");
      const store1 = new OAuthStateStore(10, stateFile, { staleThresholdMs: 250, acquireTimeoutMs: 3000 });
      const store2 = new OAuthStateStore(10, stateFile, { staleThresholdMs: 250, acquireTimeoutMs: 3000 });

      let worker1Finished = false;
      let worker2AcquiredTime = 0;
      let worker1ExitTime = 0;

      // Worker 1 runs a long operation (400ms > 250ms threshold)
      const p1 = new Promise<void>((resolve, reject) => {
        setTimeout(() => {
          try {
            store1.executeUnderLock((ctx) => {
              const start = Date.now();
              const sleepBuf = new SharedArrayBuffer(4);
              const sleepArr = new Int32Array(sleepBuf);
              while (Date.now() - start < 400) {
                ctx.heartbeat();
                Atomics.wait(sleepArr, 0, 0, 30);
              }
              worker1ExitTime = Date.now();
              worker1Finished = true;
            });
            resolve();
          } catch (e) {
            reject(e);
          }
        }, 10);
      });

      // Worker 2 attempts to acquire at 180ms
      const p2 = new Promise<void>((resolve, reject) => {
        setTimeout(() => {
          try {
            store2.executeUnderLock(() => {
              worker2AcquiredTime = Date.now();
            });
            resolve();
          } catch (e) {
            reject(e);
          }
        }, 180);
      });

      await Promise.all([p1, p2]);

      expect(worker1Finished).toBe(true);
      // Worker 2 only acquired AFTER Worker 1 exited!
      expect(worker2AcquiredTime).toBeGreaterThanOrEqual(worker1ExitTime - 10);

      // Cleanup
      try { unlinkSync(stateFile); } catch {}
      try { unlinkSync(`${stateFile}.lock`); } catch {}
    });
  });

  describe("TikTokOAuthService", () => {
    const oauthService = new TikTokOAuthService({
      apiBaseUrl: "https://mock-api.tiktok.com",
      authBaseUrl: "https://www.tiktok.com/v2/auth/authorize/",
      clientKey: "sb_mock_client_key",
      clientSecret: "mock_client_secret",
      redirectUri: "https://resent-mahogany-colony.ngrok-free.dev/v1/auth/tiktok/callback"
    });

    it("constructs compliant authorize URL with Login Kit and video.upload scopes", () => {
      const url = oauthService.buildAuthorizeUrl("test-csrf-state");
      const parsed = new URL(url);

      expect(parsed.origin).toBe("https://www.tiktok.com");
      expect(parsed.pathname).toBe("/v2/auth/authorize/");
      expect(parsed.searchParams.get("client_key")).toBe("sb_mock_client_key");
      expect(parsed.searchParams.get("scope")).toBe("user.info.basic,video.upload");
      expect(parsed.searchParams.get("response_type")).toBe("code");
      expect(parsed.searchParams.get("redirect_uri")).toBe(
        "https://resent-mahogany-colony.ngrok-free.dev/v1/auth/tiktok/callback"
      );
      expect(parsed.searchParams.get("state")).toBe("test-csrf-state");
    });

    it("exchanges code for tokens using POST /v2/oauth/token/", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        json: async () => ({
          data: {
            access_token: "mock_act",
            expires_in: 86400,
            open_id: "mock_open_id",
            refresh_expires_in: 2592000,
            refresh_token: "mock_rft",
            scope: "user.info.basic,video.upload",
            token_type: "Bearer"
          },
          error: { code: "ok", message: "" }
        }),
        ok: true
      });
      vi.stubGlobal("fetch", mockFetch);

      const tokens = await oauthService.exchangeCode("test_auth_code");
      expect(tokens.access_token).toBe("mock_act");
      expect(tokens.open_id).toBe("mock_open_id");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://mock-api.tiktok.com/v2/oauth/token/",
        expect.objectContaining({
          method: "POST"
        })
      );
      vi.unstubAllGlobals();
    });
  });

  describe("TikTokContentPostingService", () => {
    const postingService = new TikTokContentPostingService("https://mock-api.tiktok.com");

    it("initiates draft upload via POST /v2/post/publish/inbox/video/init/", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        json: async () => ({
          data: {
            publish_id: "v_inbox_file~mock123",
            upload_url: "https://open-upload.tiktokapis.com/video/?upload_id=123"
          },
          error: { code: "ok", message: "" }
        }),
        ok: true
      });
      vi.stubGlobal("fetch", mockFetch);

      const res = await postingService.initiateDraftUpload("mock_token", 1024000);
      expect(res.publishId).toBe("v_inbox_file~mock123");
      expect(res.uploadUrl).toContain("https://open-upload.tiktokapis.com");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://mock-api.tiktok.com/v2/post/publish/inbox/video/init/",
        expect.objectContaining({
          body: JSON.stringify({
            source_info: {
              chunk_size: 1024000,
              source: "FILE_UPLOAD",
              total_chunk_count: 1,
              video_size: 1024000
            }
          }),
          method: "POST"
        })
      );
      vi.unstubAllGlobals();
    });

    it("fetches publish status via POST /v2/post/publish/status/fetch/", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        json: async () => ({
          data: {
            status: "SEND_TO_USER_INBOX"
          },
          error: { code: "ok", message: "" }
        }),
        ok: true
      });
      vi.stubGlobal("fetch", mockFetch);

      const res = await postingService.fetchPublishStatus("mock_token", "v_inbox_file~mock123");
      expect(res.status).toBe("SEND_TO_USER_INBOX");
      vi.unstubAllGlobals();
    });
  });

  describe("TikTokDraftUploadHandler (Workflow & Concurrency)", () => {
    const testAccountId = "11111111-1111-4111-8111-111111111111";
    const testPublicationId = "22222222-2222-4222-8222-222222222222";
    const baseInput = {
      accountId: testAccountId,
      context: {
        accountId: testAccountId,
        actorType: "system",
        correlationId: "33333333-3333-4333-8333-333333333333",
        idempotencyKey: "test-idemp-1",
        policyVersion: "v1",
        requestId: "req-1"
      },
      expectedState: "publishing",
      expectedVersion: 1,
      publicationId: testPublicationId,
      videoFilePath: testVideoFile
    };

    beforeAll(async () => {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(testVaultDir, { recursive: true });
      writeFileSync(testVideoFile, Buffer.from("mock video binary content"));
    });

    afterAll(() => {
      if (existsSync(testVideoFile)) {
        unlinkSync(testVideoFile);
      }
      if (existsSync(testVaultDir)) {
        rmSync(testVaultDir, { force: true, recursive: true });
      }
    });

    function setupMocks(initialWorkItemState?: any) {
      const executedQueries: Array<{ query: string; params: unknown[] }> = [];

      const workItems = new Map<string, any>();
      if (initialWorkItemState) {
        workItems.set(initialWorkItemState.work_item_id ?? "mock_work_item_123", initialWorkItemState);
      }

      const handleQuery = (query: string, params: unknown[]) => {
        executedQueries.push({ query, params });
        if (query.includes("FROM publication")) {
          return { rows: [{ platform: "tiktok", state: "publishing", state_version: "1" }] };
        }
        if (query.includes("UPDATE publication")) {
          return { rows: [{ state_version: "2" }] };
        }
        if (query.includes("FROM account WHERE account_id = $1")) {
          return { rows: [{ credential_reference: "vault://tiktok/user_1" }] };
        }
        if (query.includes("INSERT INTO work_item")) {
          const workItemId = String(params[0] ?? "mock_work_item_123");
          // check idempotency key
          const idempotencyKey = String(params[3] ?? params[6] ?? "");
          for (const item of workItems.values()) {
            if (item.idempotency_key === idempotencyKey && idempotencyKey !== "") {
              return { rows: [] }; // conflict
            }
          }
          const payloadObj = typeof params[4] === "string" && params[4].startsWith("{")
            ? JSON.parse(params[4] as string)
            : (params[4] ?? {});
          const newItem = {
            account_id: String(params[1] ?? ""),
            aggregate_id: String(params[2] ?? ""),
            consumer_or_operation: String(params[5] ?? "publication.tiktok_draft_upload"),
            idempotency_key: idempotencyKey,
            lease_expires_at: new Date(Date.now() + 300000).toISOString(),
            payload: payloadObj,
            state: "leased",
            state_version: "1",
            work_item_id: workItemId
          };
          workItems.set(workItemId, newItem);
          return { rows: [{ state_version: "1", work_item_id: workItemId }] };
        }
        if (query.includes("FROM work_item")) {
          if (query.includes("idempotency_key = $1")) {
            const key = String(params[0]);
            for (const item of workItems.values()) {
              if (item.idempotency_key === key) {
                return { rows: [item] };
              }
            }
            return { rows: [] };
          }
          if (query.includes("work_item_id = $1")) {
            const id = String(params[0]);
            const item = workItems.get(id);
            if (item) {
              return { rows: [item] };
            }
          }
          // Default fallback
          const first = workItems.values().next().value;
          if (first) {
            return { rows: [first] };
          }
          return { rows: [] };
        }
        if (query.includes("UPDATE work_item")) {
          const id = String(params[query.includes("WHERE work_item_id = $2") ? 1 : 0]);
          const item = workItems.get(id) ?? workItems.values().next().value;
          if (item) {
            const nextVer = String(Number(item.state_version) + 1);
            item.state_version = nextVer;
            if (query.includes("state = 'completed'")) {
              item.state = "completed";
            }
            if (query.includes("state = 'exception'")) {
              item.state = "exception";
            }
            if (query.includes("state = 'retry_scheduled'")) {
              item.state = "retry_scheduled";
            }
            if (
              query.includes("state = 'leased'") ||
              query.includes("lease_expires_at = CURRENT_TIMESTAMP + INTERVAL '5 minutes'")
            ) {
              item.state = "leased";
              item.lease_expires_at = new Date(Date.now() + 300000).toISOString();
            }
            if (params && params[0] && typeof params[0] === "string" && params[0].startsWith("{")) {
              try {
                const patch = JSON.parse(params[0]);
                item.payload = { ...item.payload, ...patch };
              } catch {}
            }
            return { rows: [{ state_version: nextVer, work_item_id: item.work_item_id }] };
          }
          return { rows: [{ state_version: "2", work_item_id: "mock_work_item_123" }] };
        }
        return { rows: [] };
      };

      const mockDb = {
        query: vi.fn(async (query: string, params: unknown[]) => handleQuery(query, params)),
        withTransaction: vi.fn(async (callback: (tx: ApplicationTransaction) => Promise<unknown>) => {
          const mockTx: ApplicationTransaction = {
            query: vi.fn(async (query: string, params: unknown[]) => handleQuery(query, params))
          };
          return callback(mockTx);
        })
      } as unknown as ApplicationDatabase;

      const mockVault = {
        getTikTokCredential: vi.fn().mockResolvedValue({
          accessToken: "mock_act",
          accessTokenExpiresAt: Date.now() + 100000,
          openId: "user_1",
          refreshToken: "mock_rft"
        }),
        isTokenExpired: vi.fn().mockReturnValue(false),
        storeTikTokCredential: vi.fn().mockResolvedValue("vault://tiktok/user_1")
      } as unknown as TokenVault;

      const mockOauthService = {
        refreshToken: vi.fn()
      } as unknown as TikTokOAuthService;

      const mockPostingService = {
        fetchPublishStatus: vi.fn().mockResolvedValue({ status: "SEND_TO_USER_INBOX" }),
        initiateDraftUpload: vi.fn().mockResolvedValue({
          publishId: "v_pub_123",
          uploadUrl: "https://upload.tiktok.com/file"
        }),
        uploadVideoBinary: vi.fn().mockResolvedValue(undefined),
        validateMp4File: vi.fn().mockResolvedValue({ size: 102400 })
      } as unknown as TikTokContentPostingService;

      return { executedQueries, mockDb, mockOauthService, mockPostingService, mockVault };
    }

    it("transitions publication to awaiting_human_action upon SEND_TO_USER_INBOX without setting published_at", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockPostingService.fetchPublishStatus).mockResolvedValue({ status: "SEND_TO_USER_INBOX" });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("success");
      expect(result.publishId).toBe("v_pub_123");

      // Verify UPDATE SQL: state is 'awaiting_human_action', NO published_at set
      const updateQuery = executedQueries.find((q) => q.query.includes("UPDATE publication"));
      expect(updateQuery).toBeDefined();
      expect(updateQuery?.query).toContain("state = 'awaiting_human_action'");
      expect(updateQuery?.query).not.toContain("published_at");

      // Verify no PostPublished workflow handoff was executed
      const handoffQuery = executedQueries.find((q) => q.query.includes("PostPublished"));
      expect(handoffQuery).toBeUndefined();
    });

    it("transitions publication to failed_terminal when TikTok status is FAILED", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockPostingService.fetchPublishStatus).mockResolvedValue({
        failReason: "Video aspect ratio invalid",
        status: "FAILED"
      });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("failed_terminal");
      expect(result.reason).toBe("Video aspect ratio invalid");

      const updateQuery = executedQueries.find((q) => q.query.includes("state = 'failed_terminal'"));
      expect(updateQuery).toBeDefined();
      expect(updateQuery?.params).toContain("Video aspect ratio invalid");
    });

    it("transitions publication to outcome_unknown with reconciliation item on polling timeout", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockPostingService.fetchPublishStatus).mockResolvedValue({
        status: "PROCESSING_UPLOAD"
      });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 2, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("outcome_unknown");
      expect(result.publishId).toBe("v_pub_123");

      const updateQuery = executedQueries.find((q) => q.query.includes("state = 'outcome_unknown'"));
      expect(updateQuery).toBeDefined();

      const reconcileWorkItemQuery = executedQueries.find(
        (q) => q.query.includes("INSERT INTO work_item") && q.params.includes("workflow.reconciliation")
      );
      expect(reconcileWorkItemQuery).toBeDefined();
    });

    it("rejects with concurrency_conflict when concurrent modification occurs", async () => {
      const { mockVault, mockOauthService, mockPostingService } = setupMocks();

      const mockDb = {
        query: vi.fn().mockImplementation(async (query: string) => {
          if (query.includes("FROM account WHERE account_id = $1")) {
            return { rows: [{ credential_reference: "vault://tiktok/user_1" }] };
          }
          return { rows: [] };
        }),
        withTransaction: vi.fn(async (callback: (tx: ApplicationTransaction) => Promise<unknown>) => {
          const mockTx: ApplicationTransaction = {
            query: vi.fn().mockImplementation(async (query: string) => {
              if (query.includes("FROM publication")) {
                return { rows: [{ platform: "tiktok", state: "publishing", state_version: "1" }] };
              }
              if (query.includes("INSERT INTO work_item")) {
                return { rows: [{ work_item_id: "mock_work_item_123" }] };
              }
              if (query.includes("UPDATE publication")) {
                // Return 0 rows to simulate concurrent modification on final transition
                return { rows: [] };
              }
              return { rows: [] };
            })
          };
          return callback(mockTx);
        })
      } as unknown as ApplicationDatabase;

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      await expect(handler.execute(baseInput)).rejects.toMatchObject({
        code: "concurrency_conflict"
      });
    });

    it("rejects with state_conflict when publication is not in expected publishing state", async () => {
      const { mockVault, mockOauthService, mockPostingService } = setupMocks();
      const mockDb = {
        query: vi.fn(),
        withTransaction: vi.fn(async (callback: (tx: ApplicationTransaction) => Promise<unknown>) => {
          const mockTx: ApplicationTransaction = {
            query: vi.fn().mockImplementation(async (query: string) => {
              if (query.includes("FROM publication")) {
                return { rows: [{ platform: "tiktok", state: "planned", state_version: "1" }] };
              }
              return { rows: [] };
            })
          };
          return callback(mockTx);
        })
      } as unknown as ApplicationDatabase;

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      await expect(handler.execute(baseInput)).rejects.toMatchObject({
        code: "state_conflict"
      });
    });

    it("prevents duplicate external upload when draft upload is already in progress", async () => {
      const { mockVault, mockOauthService, mockPostingService } = setupMocks();
      const mockDb = {
        query: vi.fn(),
        withTransaction: vi.fn(async (callback: (tx: ApplicationTransaction) => Promise<unknown>) => {
          const mockTx: ApplicationTransaction = {
            query: vi.fn().mockImplementation(async (query: string) => {
              if (query.includes("FROM publication")) {
                return { rows: [{ platform: "tiktok", state: "publishing", state_version: "1" }] };
              }
              if (query.includes("INSERT INTO work_item")) {
                // Return 0 rows to simulate conflict on unique constraint
                return { rows: [] };
              }
              if (query.includes("FROM work_item")) {
                // Return active leased item with unexpired lease
                return {
                  rows: [{
                    lease_expires_at: new Date(Date.now() + 60000).toISOString(),
                    payload: {},
                    state: "leased",
                    work_item_id: "active_leased_item_1"
                  }]
                };
              }
              return { rows: [] };
            })
          };
          return callback(mockTx);
        })
      } as unknown as ApplicationDatabase;

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      await expect(handler.execute(baseInput)).rejects.toMatchObject({
        code: "concurrency_conflict"
      });
      // Confirm external upload was NEVER called
      expect(mockPostingService.initiateDraftUpload).not.toHaveBeenCalled();
    });

    it("transitions publication to outcome_unknown on status fetch network failure", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockPostingService.fetchPublishStatus).mockRejectedValue(new Error("Network timeout contacting TikTok"));

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("outcome_unknown");
      expect(result.publishId).toBe("v_pub_123");

      const updateQuery = executedQueries.find((q) => q.query.includes("state = 'outcome_unknown'"));
      expect(updateQuery).toBeDefined();

      const reconcileWorkItemQuery = executedQueries.find(
        (q) => q.query.includes("INSERT INTO work_item") && q.params.includes("workflow.reconciliation")
      );
      expect(reconcileWorkItemQuery).toBeDefined();
    });

    it("classifies permanent token refresh rejection as failed_terminal with tiktok_auth_revoked", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockVault.isTokenExpired).mockReturnValue(true);
      vi.mocked(mockOauthService.refreshToken).mockRejectedValue(
        new Error("TikTok token refresh error: invalid_grant - Refresh token is expired or revoked")
      );

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("failed_terminal");

      const failedQuery = executedQueries.find((q) => q.query.includes("state = 'failed_terminal'"));
      expect(failedQuery).toBeDefined();
    });

    it("classifies transient token refresh network error as retry_scheduled", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      vi.mocked(mockVault.isTokenExpired).mockReturnValue(true);
      vi.mocked(mockOauthService.refreshToken).mockRejectedValue(
        new Error("fetch failed: ECONNRESET")
      );

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("retry_scheduled");
    });

    it("R1/R3: prevents duplicate external upload when two requests arrive with same publication/version (call count verification)", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      // First execution succeeds
      const res1 = await handler.execute(baseInput);
      expect(res1.outcome).toBe("success");
      expect(mockPostingService.initiateDraftUpload).toHaveBeenCalledTimes(1);
      expect(mockPostingService.uploadVideoBinary).toHaveBeenCalledTimes(1);

      // Second execution for the same publication and version arrives
      // In the mock, the work item is now marked completed, so second execution returns success without new upload
      const res2 = await handler.execute(baseInput);
      expect(res2.outcome).toBe("success");
      // External calls must NOT have been called a second time
      expect(mockPostingService.initiateDraftUpload).toHaveBeenCalledTimes(1);
      expect(mockPostingService.uploadVideoBinary).toHaveBeenCalledTimes(1);
    });

    it("R1/R3: worker loses ownership after lease expiry and worker 2 takes over", async () => {
      const pastLease = new Date(Date.now() - 60000).toISOString();
      const expiredItem = {
        account_id: baseInput.accountId,
        aggregate_id: baseInput.publicationId,
        consumer_or_operation: "publication.tiktok_draft_upload",
        idempotency_key: `${baseInput.publicationId}:v${baseInput.expectedVersion}`,
        lease_expires_at: pastLease,
        payload: { fencing_token: "worker-1-fence", upload_stage: "not_initiated" },
        state: "leased",
        state_version: "1",
        work_item_id: "expired_item_1"
      };

      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks(expiredItem);

      const worker2Handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      // Worker 2 takes over
      const result = await worker2Handler.execute(baseInput);
      expect(result.outcome).toBe("success");
      expect(mockPostingService.initiateDraftUpload).toHaveBeenCalledTimes(1);
    });

    it("R1/R3: recovered work item at stage 'init_persisted' skips init and proceeds to binary upload without duplicating init", async () => {
      const recoveredItem = {
        account_id: baseInput.accountId,
        aggregate_id: baseInput.publicationId,
        consumer_or_operation: "publication.tiktok_draft_upload",
        idempotency_key: `${baseInput.publicationId}:v${baseInput.expectedVersion}`,
        lease_expires_at: new Date(Date.now() - 10000).toISOString(),
        payload: {
          fencing_token: "old-fence",
          publish_id: "persisted_pub_99",
          upload_stage: "init_persisted",
          upload_url: "https://upload.tiktok.com/file99"
        },
        state: "leased",
        state_version: "1",
        work_item_id: "recovered_init_persisted_item"
      };

      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks(recoveredItem);

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("success");
      expect(result.publishId).toBe("persisted_pub_99");
      // CRITICAL: initiateDraftUpload MUST NOT be called because stage was already init_persisted!
      expect(mockPostingService.initiateDraftUpload).toHaveBeenCalledTimes(0);
      // Binary upload MUST be called
      expect(mockPostingService.uploadVideoBinary).toHaveBeenCalledTimes(1);
    });

    it("R1/R3: recovered work item at stage 'binary_upload_in_progress' verifies status and DOES NOT blindly re-upload binary", async () => {
      const inProgressItem = {
        account_id: baseInput.accountId,
        aggregate_id: baseInput.publicationId,
        consumer_or_operation: "publication.tiktok_draft_upload",
        idempotency_key: `${baseInput.publicationId}:v${baseInput.expectedVersion}`,
        lease_expires_at: new Date(Date.now() - 10000).toISOString(),
        payload: {
          fencing_token: "old-fence",
          publish_id: "in_progress_pub_1",
          upload_stage: "binary_upload_in_progress",
          upload_url: "https://upload.tiktok.com/file1"
        },
        state: "leased",
        state_version: "1",
        work_item_id: "recovered_in_progress_item"
      };

      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks(inProgressItem);
      vi.mocked(mockPostingService.fetchPublishStatus).mockResolvedValue({ status: "SEND_TO_USER_INBOX" });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("success");
      expect(result.publishId).toBe("in_progress_pub_1");
      // INVARIANT E: initiateDraftUpload and uploadVideoBinary MUST NOT be called!
      expect(mockPostingService.initiateDraftUpload).toHaveBeenCalledTimes(0);
      expect(mockPostingService.uploadVideoBinary).toHaveBeenCalledTimes(0);
    });

    it("R1/R3: recovered work item at stage 'binary_upload_in_progress' with unresolved status marks outcome_unknown", async () => {
      const inProgressItem = {
        account_id: baseInput.accountId,
        aggregate_id: baseInput.publicationId,
        consumer_or_operation: "publication.tiktok_draft_upload",
        idempotency_key: `${baseInput.publicationId}:v${baseInput.expectedVersion}`,
        lease_expires_at: new Date(Date.now() - 10000).toISOString(),
        payload: {
          fencing_token: "old-fence",
          publish_id: "in_progress_pub_unresolved",
          upload_stage: "binary_upload_in_progress",
          upload_url: "https://upload.tiktok.com/file1"
        },
        state: "leased",
        state_version: "1",
        work_item_id: "recovered_in_progress_unresolved"
      };

      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks(inProgressItem);
      vi.mocked(mockPostingService.fetchPublishStatus).mockResolvedValue({ status: "PROCESSING_UPLOAD" });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("outcome_unknown");
      expect(result.publishId).toBe("in_progress_pub_unresolved");
      // INVARIANT E: Do not blindly re-upload
      expect(mockPostingService.uploadVideoBinary).toHaveBeenCalledTimes(0);
    });

    it("R1: invariant A & B: binary upload never starts if persisting publishId fails, and error is not swallowed", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      const origQuery = mockDb.query;
      mockDb.query = vi.fn(async (query: string, params: unknown[]) => {
        if (query.includes("UPDATE work_item") && params && JSON.stringify(params).includes("init_persisted")) {
          throw new Error("Database connection dropped while persisting publishId");
        }
        return origQuery(query, params);
      });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      // Must throw/reject and NOT swallow
      await expect(handler.execute(baseInput)).rejects.toThrow("Database connection dropped");
      // INVARIANT A: binary upload must NEVER have been called
      expect(mockPostingService.uploadVideoBinary).toHaveBeenCalledTimes(0);
    });

    it("R2: vault write failure after successful token refresh is classified as outcome_unknown, NOT network error", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockVault.isTokenExpired).mockReturnValue(true);
      vi.mocked(mockOauthService.refreshToken).mockResolvedValue({
        access_token: "new_act_123",
        expires_in: 86400,
        refresh_expires_in: 31536000,
        refresh_token: "new_rft_456"
      });
      // Simulate vault write failure
      vi.mocked(mockVault.storeTikTokCredential).mockRejectedValue(
        new Error("Disk I/O error writing encrypted vault")
      );

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("outcome_unknown");
      expect(result.reason).toContain("Vault persistence failed");

      // Verify work item was NOT released for retry with stale refresh token
      const retryQuery = executedQueries.find((q) => q.query.includes("state = 'retry_scheduled'"));
      expect(retryQuery).toBeUndefined();
    });

    it("R2: credentials and sensitive secrets are never leaked into execution results or activity log", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService, executedQueries } = setupMocks();
      vi.mocked(mockVault.getTikTokCredential).mockResolvedValue({
        accessToken: "super_secret_access_token_never_leak",
        accessTokenExpiresAt: Date.now() + 100000,
        openId: "user_secret",
        refreshToken: "super_secret_refresh_token_never_leak"
      });

      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const result = await handler.execute(baseInput);
      expect(result.outcome).toBe("success");

      // Verify executed queries (activity log / state transitions) do not leak secrets
      for (const eq of executedQueries) {
        const serialized = JSON.stringify(eq);
        expect(serialized).not.toContain("super_secret_access_token_never_leak");
        expect(serialized).not.toContain("super_secret_refresh_token_never_leak");
      }
    });

    it("R4: asset path containment - accepts valid path within allowedAssetRoots", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { allowedAssetRoots: [testVaultDir], maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const res = await handler.execute({ ...baseInput, videoFilePath: testVideoFile });
      expect(res.outcome).toBe("success");
    });

    it("R4: asset path containment - rejects directory traversal attempt with validation_error", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { allowedAssetRoots: [testVaultDir], maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      await expect(
        handler.execute({ ...baseInput, videoFilePath: join(testVaultDir, "..", "..", "evil.mp4") })
      ).rejects.toMatchObject({ code: "validation_error" });
    });

    it("R4: asset path containment - rejects absolute path outside allowedAssetRoots with validation_error", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { allowedAssetRoots: [testVaultDir], maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      await expect(
        handler.execute({ ...baseInput, videoFilePath: resolve(process.cwd(), "package.json") })
      ).rejects.toMatchObject({ code: "validation_error" });
    });

    it("R4: asset path containment - rejects non-existent file with validation_error", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { allowedAssetRoots: [testVaultDir], maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      await expect(
        handler.execute({ ...baseInput, videoFilePath: join(testVaultDir, "non-existent-video.mp4") })
      ).rejects.toMatchObject({ code: "validation_error" });
    });

    it("R4: asset path containment - rejects non-mp4 file with validation_error", async () => {
      const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
      const handler = new TikTokDraftUploadHandler(
        mockDb,
        mockVault,
        mockOauthService,
        mockPostingService,
        { allowedAssetRoots: [testVaultDir], maxPollAttempts: 1, pollIntervalMs: 0 }
      );

      const txtFile = join(testVaultDir, "test-doc.txt");
      writeFileSync(txtFile, "plain text");
      try {
        await expect(
          handler.execute({ ...baseInput, videoFilePath: txtFile })
        ).rejects.toMatchObject({ code: "validation_error" });
      } finally {
        if (existsSync(txtFile)) unlinkSync(txtFile);
      }
    });

    it("R4: asset path containment - safely handles symlink pointing outside allowed root", async () => {
      const outsideFile = resolve(process.cwd(), "package.json");
      const symlinkPath = join(testVaultDir, "symlink-outside.mp4");
      try {
        symlinkSync(outsideFile, symlinkPath);
      } catch {
        // If unprivileged on Windows, skip symlink test
        return;
      }

      try {
        const { mockDb, mockVault, mockOauthService, mockPostingService } = setupMocks();
        const handler = new TikTokDraftUploadHandler(
          mockDb,
          mockVault,
          mockOauthService,
          mockPostingService,
          { allowedAssetRoots: [testVaultDir], maxPollAttempts: 1, pollIntervalMs: 0 }
        );

        await expect(
          handler.execute({ ...baseInput, videoFilePath: symlinkPath })
        ).rejects.toMatchObject({ code: "validation_error" });
      } finally {
        if (existsSync(symlinkPath)) unlinkSync(symlinkPath);
      }
    });

    it("R5: TokenVault creates storage directory and encrypted files with private permissions", async () => {
      const permVaultDir = join(testVaultDir, "perm-vault");
      const vault = new TokenVault({ encryptionKey: testSecretKey, storageDir: permVaultDir });
      const ref = await vault.storeTikTokCredential({
        accessToken: "act_perm",
        accessTokenExpiresAt: Date.now() + 1000,
        openId: "user_perm",
        refreshToken: "rft_perm"
      });

      expect(ref).toBe("vault://tiktok/user_perm");
      const files = readdirSync(permVaultDir);
      expect(files.length).toBe(1);
      const filePath = join(permVaultDir, files[0]);
      expect(existsSync(filePath)).toBe(true);

      if (process.platform !== "win32") {
        const dirStat = statSync(permVaultDir);
        expect(dirStat.mode & 0o777).toBe(0o700);
        const fileStat = statSync(filePath);
        expect(fileStat.mode & 0o777).toBe(0o600);
      }
    });

    it("R5: OAuthStateStore creates directory and state file with private permissions", () => {
      const stateFilePath = join(testVaultDir, "oauth_perm", "states.json");
      const store = new OAuthStateStore(5, stateFilePath);
      const state = store.createState();
      expect(state).toBeDefined();

      if (process.platform !== "win32") {
        const dirStat = statSync(dirname(stateFilePath));
        expect(dirStat.mode & 0o777).toBe(0o700);
        const fileStat = statSync(stateFilePath);
        expect(fileStat.mode & 0o777).toBe(0o600);
      }
    });
  });

  describe("Fastify TikTok HTTP Routes", () => {
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    const oauthService = new TikTokOAuthService({
      apiBaseUrl: "https://mock-api.tiktok.com",
      clientKey: "mock_key",
      clientSecret: "mock_secret",
      redirectUri: "https://resent-mahogany-colony.ngrok-free.dev/v1/auth/tiktok/callback"
    });
    const stateStore = new OAuthStateStore();
    const vault = new TokenVault({ encryptionKey: testSecretKey, storageDir: testVaultDir });
    const mockDatabase = {
      query: vi.fn(),
      withTransaction: vi.fn(async (cb) => cb({ query: vi.fn().mockResolvedValue({ rows: [] }) }))
    } as unknown as ApplicationDatabase;

    const mockUploadHandler = {
      execute: vi.fn().mockResolvedValue({ outcome: "success", publishId: "pub_1" })
    } as unknown as TikTokDraftUploadHandler;

    beforeAll(() => {
      registerTikTokAuthRoutes(app, {
        access: { internalApiToken: "valid_secret_bearer_token" },
        database: mockDatabase,
        oauthService,
        stateStore,
        uploadHandler: mockUploadHandler,
        vault
      });
    });

    it("serves /terms and /privacy HTML successfully", async () => {
      const termsRes = await app.inject({ method: "GET", url: "/terms" });
      expect(termsRes.statusCode).toBe(200);
      expect(termsRes.body).toContain("Terms of Service");

      const privRes = await app.inject({ method: "GET", url: "/privacy" });
      expect(privRes.statusCode).toBe(200);
      expect(privRes.body).toContain("Privacy Policy");
    });

    it("redirects /v1/auth/tiktok/authorize with generated state", async () => {
      const res = await app.inject({ method: "GET", url: "/v1/auth/tiktok/authorize" });
      expect(res.statusCode).toBe(302);
      const location = res.headers.location;
      expect(location).toContain("https://www.tiktok.com/v2/auth/authorize/");
      expect(location).toContain("client_key=mock_key");
      expect(location).toContain("state=");
    });

    it("rejects /v1/auth/tiktok/callback with invalid or missing state", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/auth/tiktok/callback?code=mock_code&state=invalid_state"
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain("State Validation Failed");
    });

    it("rejects draft upload command without valid bearer token with 401", async () => {
      const res = await app.inject({
        headers: {},
        method: "POST",
        payload: {
          context: {
            accountId: "11111111-1111-4111-8111-111111111111",
            actorType: "system",
            correlationId: "22222222-2222-4222-8222-222222222222",
            idempotencyKey: "key-1",
            policyVersion: "v1",
            requestId: "req-1"
          },
          expectedVersion: 1,
          videoFilePath: "mock.mp4"
        },
        url: "/v1/commands/accounts/11111111-1111-4111-8111-111111111111/publications/33333333-3333-4333-8333-333333333333/tiktok-draft-upload"
      });

      expect(res.statusCode).toBe(401);
    });

    it("rejects draft upload command with missing required fields with 400", async () => {
      const res = await app.inject({
        headers: {
          authorization: "Bearer valid_secret_bearer_token"
        },
        method: "POST",
        payload: {
          // missing context and expectedVersion
          videoFilePath: "mock.mp4"
        },
        url: "/v1/commands/accounts/11111111-1111-4111-8111-111111111111/publications/33333333-3333-4333-8333-333333333333/tiktok-draft-upload"
      });

      expect(res.statusCode).toBe(400);
    });

    it("rejects draft upload command with unsupported expectedState with 400", async () => {
      const res = await app.inject({
        headers: {
          authorization: "Bearer valid_secret_bearer_token"
        },
        method: "POST",
        payload: {
          context: {
            accountId: "11111111-1111-4111-8111-111111111111",
            actorType: "system",
            correlationId: "22222222-2222-4222-8222-222222222222",
            idempotencyKey: "key-1",
            policyVersion: "v1",
            requestId: "req-1"
          },
          expectedState: "published", // unsupported: must be "publishing"
          expectedVersion: 1,
          videoFilePath: "mock.mp4"
        },
        url: "/v1/commands/accounts/11111111-1111-4111-8111-111111111111/publications/33333333-3333-4333-8333-333333333333/tiktok-draft-upload"
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toContain("body.expectedState must be 'publishing'");
    });

    it("accepts draft upload command with valid bearer token and dispatches to handler", async () => {
      const res = await app.inject({
        headers: {
          authorization: "Bearer valid_secret_bearer_token"
        },
        method: "POST",
        payload: {
          context: {
            accountId: "11111111-1111-4111-8111-111111111111",
            actorType: "system",
            correlationId: "22222222-2222-4222-8222-222222222222",
            idempotencyKey: "key-1",
            policyVersion: "v1",
            requestId: "req-1"
          },
          expectedState: "publishing",
          expectedVersion: 1,
          videoFilePath: "mock.mp4"
        },
        url: "/v1/commands/accounts/11111111-1111-4111-8111-111111111111/publications/33333333-3333-4333-8333-333333333333/tiktok-draft-upload"
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: "success", publishId: "pub_1" });
      expect(mockUploadHandler.execute).toHaveBeenCalled();
    });
  });

  describe("Publication State Transitions (Domain Machine)", () => {
    it("allows publishing -> awaiting_human_action and other valid transitions", () => {
      expect(publicationTransitions.publishing).toContain("awaiting_human_action");
      expect(publicationTransitions.publishing).toContain("published");
      expect(publicationTransitions.publishing).toContain("failed_terminal");
      expect(publicationTransitions.publishing).toContain("outcome_unknown");
      expect(publicationTransitions.outcome_unknown).toContain("awaiting_human_action");
    });

    it("disallows invalid state transitions from publishing and awaiting_human_action", () => {
      expect(publicationTransitions.publishing).not.toContain("planned");
      expect(publicationTransitions.publishing).not.toContain("ready_to_publish");
      expect(publicationTransitions.awaiting_human_action).not.toContain("publishing");
      expect(publicationTransitions.awaiting_human_action).not.toContain("published");
    });
  });

  describe("linkTikTokAccount (Account Linking Security & Invariants)", () => {
    function createMockDbForAccountLinking() {
      const accounts: Map<string, { account_id: string; external_account_reference: string; credential_reference: string; state_version: number }> = new Map();
      const receipts: Map<string, { aggregate_id: string; aggregate_type: string; payload: unknown }> = new Map();

      const mockTx: ApplicationTransaction = {
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          if (sql.includes("INSERT INTO work_item") && sql.includes("command_receipt")) {
            const key = String(params?.[5]);
            if (receipts.has(key)) {
              return { rows: [] };
            }
            receipts.set(key, {
              aggregate_id: String(params?.[3]),
              aggregate_type: String(params?.[2]),
              payload: params?.[6]
            });
            return { rows: [{ work_item_id: "receipt-1" }] };
          }
          if (sql.includes("SELECT aggregate_id::text AS aggregate_id") && sql.includes("command_receipt")) {
            const key = String(params?.[1]);
            const r = receipts.get(key);
            return { rows: r ? [r] : [] };
          }
          if (sql.includes("SELECT account_id::text AS account_id") && sql.includes("FROM account")) {
            const openId = String(params?.[1]);
            for (const acc of accounts.values()) {
              if (acc.external_account_reference === openId) {
                return { rows: [{ account_id: acc.account_id, state_version: String(acc.state_version) }] };
              }
            }
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO account")) {
            const accId = String(params?.[0]);
            const openId = String(params?.[2]);
            const credRef = String(params?.[7]);
            accounts.set(accId, {
              account_id: accId,
              credential_reference: credRef,
              external_account_reference: openId,
              state_version: 1
            });
            return { rows: [] };
          }
          if (sql.includes("UPDATE account SET credential_reference")) {
            const credRef = String(params?.[0]);
            const accId = String(params?.[3]);
            const acc = accounts.get(accId);
            if (acc) {
              acc.credential_reference = credRef;
              acc.state_version += 1;
            }
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO activity_log")) {
            return { rows: [] };
          }
          if (sql.includes("UPDATE work_item SET state = 'completed'")) {
            return { rows: [] };
          }
          return { rows: [] };
        })
      };

      const mockDb: ApplicationDatabase = {
        query: mockTx.query,
        withTransaction: async <T>(callback: (tx: ApplicationTransaction) => Promise<T>): Promise<T> => {
          return callback(mockTx);
        }
      };

      return { accounts, mockDb };
    }

    it("creates a new account when openId has not been linked before", async () => {
      const { mockDb, accounts } = createMockDbForAccountLinking();

      const result = await linkTikTokAccount(mockDb, {
        context: {
          accountId: "11111111-1111-4111-8111-111111111111",
          actorReference: "tiktok:open_id_new",
          actorType: "system",
          correlationId: "corr-1",
          idempotencyKey: "link-open_id_new-1",
          policyVersion: "v1",
          requestId: "req-1"
        },
        credentialReference: "vault://tiktok/open_id_new",
        displayName: "New Creator",
        openId: "open_id_new"
      });

      expect(result.created).toBe(true);
      expect(result.openId).toBe("open_id_new");
      expect(typeof result.accountId).toBe("string");
      expect(accounts.has(result.accountId)).toBe(true);
    });

    it("reconnects and updates existing account when same openId re-authorizes, preserving existing accountId", async () => {
      const { mockDb, accounts } = createMockDbForAccountLinking();

      // Pre-populate existing account
      accounts.set("existing-acc-uuid", {
        account_id: "existing-acc-uuid",
        credential_reference: "vault://tiktok/open_id_existing_old",
        external_account_reference: "open_id_existing",
        state_version: 1
      });

      const result = await linkTikTokAccount(mockDb, {
        context: {
          accountId: "temporary-fresh-uuid",
          actorReference: "tiktok:open_id_existing",
          actorType: "system",
          correlationId: "corr-2",
          idempotencyKey: "link-open_id_existing-2",
          policyVersion: "v1",
          requestId: "req-2"
        },
        credentialReference: "vault://tiktok/open_id_existing_new",
        displayName: "Existing Creator Reconnected",
        openId: "open_id_existing"
      });

      // Crucial: Must return the EXISTING account ID, NOT the temporary fresh UUID!
      expect(result.created).toBe(false);
      expect(result.accountId).toBe("existing-acc-uuid");
      expect(result.credentialReference).toBe("vault://tiktok/open_id_existing_new");

      const acc = accounts.get("existing-acc-uuid");
      expect(acc?.credential_reference).toBe("vault://tiktok/open_id_existing_new");
      expect(acc?.state_version).toBe(2);
    });

    it("rejects with state_conflict when caller attempts to link an already-linked openId to a different account", async () => {
      const { mockDb, accounts } = createMockDbForAccountLinking();

      accounts.set("acc-original-owner", {
        account_id: "acc-original-owner",
        credential_reference: "vault://tiktok/open_id_locked",
        external_account_reference: "open_id_locked",
        state_version: 1
      });

      await expect(
        linkTikTokAccount(mockDb, {
          accountId: "acc-different-intruder",
          context: {
            accountId: "acc-different-intruder",
            actorReference: "tiktok:open_id_locked",
            actorType: "system",
            correlationId: "corr-3",
            idempotencyKey: "link-open_id_locked-3",
            policyVersion: "v1",
            requestId: "req-3"
          },
          credentialReference: "vault://tiktok/open_id_locked_new",
          openId: "open_id_locked"
        })
      ).rejects.toThrow(/already linked to account acc-original-owner/);
    });
  });
});
