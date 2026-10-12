import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { dirname, join } from "node:path";

export interface OAuthStateMetadata {
  accountId?: string;
  createdAt: number;
  expiresAt: number;
  redirectUrl?: string;
}

export interface LockMetadata {
  createdAt: number;
  heartbeatAt: number;
  ownerId: string;
  pid: number;
}

export interface LockContext {
  createdAt: number;
  heartbeat: () => void;
  ownerId: string;
  stopHeartbeat: () => void;
}

export interface OAuthStateStoreOptions {
  acquireTimeoutMs?: number;
  staleThresholdMs?: number;
}

/**
 * OAuthStateStore manages CSRF state tokens on the local filesystem.
 *
 * ARCHITECTURAL DESIGN & DEPLOYMENT BOUNDARIES (Pilihan A):
 * - Target Deployment: Strictly Single-Instance Node.js application process (MVP architecture).
 * - Kernel-Enforced Mutual Exclusion:
 *   Employs atomic exclusive lockfiles (.lock via openSync with O_CREAT | O_EXCL) to serialize the entire
 *   read-modify-write cycle across concurrent async requests and worker threads.
 * - Filesystem Primitive Realities & TOCTOU Defense:
 *   Filesystem syscalls (readFileSync + renameSync) do not provide a hardware atomic compare-and-swap.
 *   Safety is achieved primarily by guaranteeing that an active worker's exclusive lock is NEVER preempted
 *   or reclaimed during normal operations (heartbeat updates keep elapsed time << stale threshold).
 *   As a defense-in-depth fail-closed measure, ownership assertions and SHA-256 generation hash checks are
 *   enforced at the entry of atomicRename to abort mutations if a lock was abnormally revoked.
 * - Stale Lock Safety & Crash Recovery:
 *   * Locks contain ownerId and PID metadata.
 *   * If an OS process crashes abruptly, the orphan lock is safely reclaimed once process termination is verified.
 *   * To prioritize consistency over availability, active living processes are not aggressively preempted.
 * - Single-Use Semantics:
 *   State tokens are removed immediately upon consumption. If persistence of the token deletion fails,
 *   consumeState fails closed and reports valid: false to prevent replay attacks.
 * - Multi-Node / Multi-Instance Migration Path (Pilihan C):
 *   Local filesystem locking cannot guarantee distributed linearizability across independent containers
 *   or multi-node clusters. When scaling horizontally, OAuth state storage should be migrated to the existing
 *   PostgreSQL database using atomic row-level conditional updates (UPDATE ... WHERE consumed_at IS NULL RETURNING *).
 */
export class OAuthStateStore {
  private readonly filePath: string;
  private readonly lockPath: string;
  private readonly ttlMs: number;
  private readonly staleThresholdMs: number;
  private readonly acquireTimeoutMs: number;

  constructor(
    ttlMinutes = 30,
    filePath?: string,
    options?: OAuthStateStoreOptions
  ) {
    this.ttlMs = ttlMinutes * 60 * 1000;
    this.filePath = filePath ?? join(process.cwd(), "storage", "oauth_states.json");
    this.lockPath = `${this.filePath}.lock`;
    this.staleThresholdMs = options?.staleThresholdMs ?? 15000;
    this.acquireTimeoutMs = options?.acquireTimeoutMs ?? 10000;
    mkdirSync(dirname(this.filePath), { mode: 0o700, recursive: true });
    if (process.platform !== "win32") {
      try {
        chmodSync(dirname(this.filePath), 0o700);
      } catch {
        // Best-effort chmod on non-POSIX filesystems
      }
    }
  }

  /**
   * Checks whether a given process ID is actively running on the host OS.
   */
  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      return code !== "ESRCH";
    }
  }

  /**
   * Inspects existing lockfile to detect crashed/abandoned locks while protecting active owners.
   */
  private checkAndReclaimStaleLock(): void {
    if (!existsSync(this.lockPath)) {
      return;
    }

    let lockInfo: LockMetadata | null = null;
    let statMtime = 0;

    try {
      const stat = statSync(this.lockPath);
      statMtime = stat.mtimeMs;
      const raw = readFileSync(this.lockPath, "utf8");
      if (raw.trim()) {
        lockInfo = JSON.parse(raw) as LockMetadata;
      }
    } catch {
      // Lockfile is currently being created, updated, or unlinked
      return;
    }

    const now = Date.now();

    if (lockInfo && typeof lockInfo.pid === "number") {
      const isCurrentProcess = lockInfo.pid === process.pid;

      if (!isCurrentProcess) {
        // CASE 1: Lock was created by an external OS process (different PID).
        const processAlive = this.isProcessAlive(lockInfo.pid);
        if (!processAlive) {
          // The external OS process has definitively exited or crashed.
          // Because the process is dead, it can never resume execution or perform mutations.
          // Immediate reclamation of the orphaned lock is completely safe.
          try {
            unlinkSync(this.lockPath);
          } catch {}
          return;
        }

        // External process is still alive. Do NOT reclaim based on assumption;
        // only reclaim if its heartbeat has lapsed beyond the stale threshold.
        const lastActive = lockInfo.heartbeatAt ?? statMtime;
        const elapsed = now - lastActive;
        if (elapsed > this.staleThresholdMs) {
          try {
            unlinkSync(this.lockPath);
          } catch {}
          return;
        }
      } else {
        // CASE 2: Lock was created by the current OS process (e.g. Worker Thread or task).
        // In the same process, isProcessAlive(process.pid) is always true and provides no
        // indication of whether a specific worker thread is alive or terminated.
        // Therefore, liveness is verified strictly via active heartbeat updates.
        const lastActive = lockInfo.heartbeatAt ?? statMtime;
        const elapsed = now - lastActive;

        // If the thread terminated (e.g. worker.terminate()) or crashed, heartbeat ceased.
        // Once elapsed time exceeds stale threshold, it is reclaimed.
        if (elapsed > this.staleThresholdMs) {
          try {
            unlinkSync(this.lockPath);
          } catch {}
          return;
        }
      }
    } else {
      // Fallback for unparseable or legacy lockfiles: rely on filesystem mtime
      const elapsed = now - statMtime;
      if (elapsed > this.staleThresholdMs) {
        try {
          unlinkSync(this.lockPath);
        } catch {}
      }
    }
  }

  /**
   * Acquires exclusive lockfile to protect the read-modify-write cycle.
   */
  private acquireLock(timeoutMs?: number): LockContext {
    const effectiveTimeout = timeoutMs ?? this.acquireTimeoutMs;
    const start = Date.now();
    const sleepBuf = new SharedArrayBuffer(4);
    const sleepArr = new Int32Array(sleepBuf);
    const ownerId = randomBytes(16).toString("hex");

    while (true) {
      try {
        const fd = openSync(this.lockPath, "wx", 0o600);
        const now = Date.now();
        const meta: LockMetadata = {
          createdAt: now,
          heartbeatAt: now,
          ownerId,
          pid: process.pid
        };
        writeFileSync(fd, JSON.stringify(meta), { encoding: "utf8" });
        closeSync(fd);

        const touch = () => {
          try {
            if (existsSync(this.lockPath)) {
              const raw = readFileSync(this.lockPath, "utf8");
              const info = JSON.parse(raw) as LockMetadata;
              if (info.ownerId === ownerId) {
                info.heartbeatAt = Date.now();
                writeFileSync(this.lockPath, JSON.stringify(info), "utf8");
                const n = new Date();
                utimesSync(this.lockPath, n, n);
              }
            }
          } catch {
            // Best-effort heartbeat renewal
          }
        };

        const heartbeatIntervalMs = Math.max(25, Math.floor(this.staleThresholdMs / 4));
        const timer = setInterval(touch, heartbeatIntervalMs);
        timer.unref?.();

        return {
          createdAt: now,
          heartbeat: touch,
          ownerId,
          stopHeartbeat: () => clearInterval(timer)
        };
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EEXIST" || code === "EPERM" || code === "EBUSY") {
          this.checkAndReclaimStaleLock();

          if (Date.now() - start >= effectiveTimeout) {
            throw new Error(
              `[OAuthStateStore] Timed out waiting to acquire lock on ${this.lockPath} after ${effectiveTimeout}ms`
            );
          }

          Atomics.wait(sleepArr, 0, 0, 5);
          continue;
        }

        throw new Error(
          `[OAuthStateStore] Failed to acquire lock on ${this.lockPath}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }
  }

  /**
   * Asserts that the current worker still holds the lockfile before modifying state.
   */
  assertLockHeld(lockContext: LockContext): void {
    if (!existsSync(this.lockPath)) {
      throw new Error(
        `[OAuthStateStore] Lock ownership lost: lockfile ${this.lockPath} no longer exists (owner: ${lockContext.ownerId}).`
      );
    }

    try {
      const raw = readFileSync(this.lockPath, "utf8");
      const info = JSON.parse(raw) as LockMetadata;
      if (info.ownerId !== lockContext.ownerId) {
        throw new Error(
          `[OAuthStateStore] Lock ownership lost: lockfile was preempted by owner ${info.ownerId} (expected: ${lockContext.ownerId}).`
        );
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes("Lock ownership lost")) {
        throw err;
      }
      throw new Error(
        `[OAuthStateStore] Lock validation failed: unable to verify lockfile ownership (${
          err instanceof Error ? err.message : String(err)
        }).`
      );
    }
  }

  /**
   * Releases exclusive lockfile only if owned by the current worker.
   */
  releaseLock(lockContext: LockContext): void {
    try {
      if (existsSync(this.lockPath)) {
        const raw = readFileSync(this.lockPath, "utf8");
        const info = JSON.parse(raw) as LockMetadata;
        if (info.ownerId === lockContext.ownerId) {
          unlinkSync(this.lockPath);
        } else {
          console.warn(
            `[OAuthStateStore] Refusing to release lock: current owner ${info.ownerId} does not match expected owner ${lockContext.ownerId}.`
          );
        }
      }
    } catch {
      // Best-effort cleanup in finally
    }
  }

  /**
   * Executes an action inside an exclusive filesystem lock with ownership fencing and heartbeat.
   */
  private withLock<T>(action: (lockContext: LockContext) => T): T {
    const lockContext = this.acquireLock();
    try {
      return action(lockContext);
    } finally {
      lockContext.stopHeartbeat();
      this.releaseLock(lockContext);
    }
  }

  /**
   * Helper method to execute an arbitrary action within the store's exclusive lock.
   * Exposes lock context with heartbeat capability for testing and composite transactions.
   */
  executeUnderLock<T>(action: (lockContext: LockContext) => T): T {
    return this.withLock(action);
  }

  /**
   * Optional synchronization hook executed immediately prior to mutation checks,
   * used by deterministic tests to simulate stalls/preemption and verify TOCTOU defense.
   */
  public onBeforeFileMutation?: (lockContext?: LockContext) => void;

  /**
   * Optional synchronization hook executed at the exact boundary between last checks and atomicRename,
   * used to verify that no race condition can compromise state integrity even if preemption occurs
   * after the last verification check.
   */
  public onBeforeRename?: (lockContext?: LockContext) => void;

  private readStates(): { baseHash: string; states: Record<string, OAuthStateMetadata> } {
    if (!existsSync(this.filePath)) {
      return { baseHash: "empty", states: {} };
    }

    try {
      const raw = readFileSync(this.filePath, "utf8");
      const baseHash = createHash("sha256").update(raw).digest("hex");
      const states = JSON.parse(raw) as Record<string, OAuthStateMetadata>;

      // In-memory filtration of expired states
      const now = Date.now();
      const validStates: Record<string, OAuthStateMetadata> = {};

      for (const [token, meta] of Object.entries(states)) {
        if (meta && typeof meta.expiresAt === "number" && now <= meta.expiresAt) {
          validStates[token] = meta;
        }
      }

      return { baseHash, states: validStates };
    } catch (err: unknown) {
      console.error(
        `[OAuthStateStore] Failed to parse states file at ${this.filePath}. Preserving corrupt file:`,
        err instanceof Error ? err.message : String(err)
      );
      try {
        const corruptPath = `${this.filePath}.corrupt.${Date.now()}`;
        renameSync(this.filePath, corruptPath);
        if (process.platform !== "win32") {
          try {
            chmodSync(corruptPath, 0o600);
          } catch {
            // Ignore chmod error
          }
        }
      } catch {
        // If rename fails, continue returning empty state map safely
      }
      return { baseHash: "empty", states: {} };
    }
  }

  private atomicRename(
    source: string,
    target: string,
    lockContext?: LockContext,
    baseHash?: string,
    maxAttempts = 10
  ): void {
    // Exact boundary assertion: ensure lock is still held and file is not concurrently altered
    // right at the moment atomicRename is entered.
    if (lockContext) {
      this.assertLockHeld(lockContext);
    }
    if (baseHash !== undefined && existsSync(target)) {
      const currentRaw = readFileSync(target, "utf8");
      const currentHash = createHash("sha256").update(currentRaw).digest("hex");
      if (currentHash !== baseHash) {
        throw new Error(
          `[OAuthStateStore] TOCTOU collision detected at rename boundary: target state file ${target} was modified concurrently by another worker. Mutation aborted.`
        );
      }
    }

    const sleepBuf = new SharedArrayBuffer(4);
    const sleepArr = new Int32Array(sleepBuf);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        renameSync(source, target);
        return;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (
          (code === "EPERM" || code === "EBUSY" || code === "EACCES") &&
          attempt < maxAttempts
        ) {
          Atomics.wait(sleepArr, 0, 0, 10);
          continue;
        }
        throw err;
      }
    }
  }

  /**
   * Persists OAuth state mapping atomically, guarded by lock ownership and generation check.
   */
  writeStates(
    states: Record<string, OAuthStateMetadata>,
    lockContext?: LockContext,
    baseHash?: string
  ): void {
    if (lockContext) {
      this.assertLockHeld(lockContext);
    }

    const tempPath = `${this.filePath}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      writeFileSync(tempPath, JSON.stringify(states), { encoding: "utf8", mode: 0o600 });
      if (process.platform !== "win32") {
        try {
          chmodSync(tempPath, 0o600);
        } catch {
          // Ignore chmod error
        }
      }

      // 1. Execute synchronization hook right before mutation (barrier point for TOCTOU testing)
      if (this.onBeforeFileMutation) {
        this.onBeforeFileMutation(lockContext);
      }

      // 2. Strict Lock Ownership Assertion
      if (lockContext) {
        this.assertLockHeld(lockContext);
      }

      // 3. Optimistic Concurrency Control (OCC) generation check:
      // Verify target state file has not been concurrently updated by another worker
      if (baseHash !== undefined) {
        if (existsSync(this.filePath)) {
          const currentRaw = readFileSync(this.filePath, "utf8");
          const currentHash = createHash("sha256").update(currentRaw).digest("hex");
          if (currentHash !== baseHash) {
            throw new Error(
              `[OAuthStateStore] TOCTOU collision detected: target state file ${this.filePath} was modified concurrently by another worker. Mutation aborted.`
            );
          }
        } else if (baseHash !== "empty") {
          throw new Error(
            `[OAuthStateStore] TOCTOU collision detected: target state file ${this.filePath} was removed concurrently. Mutation aborted.`
          );
        }
      }

      // 4. Exact boundary barrier between last checks and atomic rename
      if (this.onBeforeRename) {
        this.onBeforeRename(lockContext);
      }

      this.atomicRename(tempPath, this.filePath, lockContext, baseHash);
      if (process.platform !== "win32") {
        try {
          chmodSync(this.filePath, 0o600);
        } catch {
          // Ignore chmod error
        }
      }
    } catch (err: unknown) {
      if (existsSync(tempPath)) {
        try {
          unlinkSync(tempPath);
        } catch {
          // Ignore temp file cleanup failure
        }
      }
      throw new Error(
        `[OAuthStateStore] Failed to atomically persist OAuth states to ${this.filePath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /**
   * Generates a new cryptographic random state token, stores metadata, and returns the token.
   * Serialized under exclusive lock with fencing. Fails-closed if state could not be persisted.
   */
  createState(metadata?: { accountId?: string; redirectUrl?: string }): string {
    return this.withLock((lockContext) => {
      const { baseHash, states } = this.readStates();
      const token = randomBytes(32).toString("hex");
      const now = Date.now();

      states[token] = {
        accountId: metadata?.accountId,
        createdAt: now,
        expiresAt: now + this.ttlMs,
        redirectUrl: metadata?.redirectUrl
      };

      this.writeStates(states, lockContext, baseHash);
      return token;
    });
  }

  /**
   * Consumes and verifies an incoming OAuth state token (one-time use).
   * Serialized under exclusive lock with fencing. Fails-closed if state deletion could not be persisted.
   */
  consumeState(token: string): { metadata?: OAuthStateMetadata; valid: boolean } {
    return this.withLock((lockContext) => {
      const { baseHash, states } = this.readStates();
      const data = states[token];

      if (!data) {
        return { valid: false };
      }

      if (Date.now() > data.expiresAt) {
        try {
          delete states[token];
          this.writeStates(states, lockContext, baseHash);
        } catch {
          // Ignore expiration cleanup write failure
        }
        return { valid: false };
      }

      // Always delete on consume (prevent replay). Must persist deletion or fail-closed.
      try {
        delete states[token];
        this.writeStates(states, lockContext, baseHash);
      } catch (err: unknown) {
        console.error(
          `[OAuthStateStore] Failed to persist consumption of state token ${token.slice(0, 8)}...:`,
          err instanceof Error ? err.message : String(err)
        );
        return { valid: false };
      }

      return { valid: true, metadata: data };
    });
  }

  /**
   * Explicitly purges expired states from disk under exclusive lock with fencing.
   */
  cleanupExpiredStates(): number {
    return this.withLock((lockContext) => {
      const { baseHash, states } = this.readStates();
      const now = Date.now();
      const validStates: Record<string, OAuthStateMetadata> = {};
      let expiredCount = 0;

      for (const [token, meta] of Object.entries(states)) {
        if (meta && typeof meta.expiresAt === "number" && now <= meta.expiresAt) {
          validStates[token] = meta;
        } else {
          expiredCount++;
        }
      }

      if (expiredCount > 0) {
        this.writeStates(validStates, lockContext, baseHash);
      }
      return expiredCount;
    });
  }
}
