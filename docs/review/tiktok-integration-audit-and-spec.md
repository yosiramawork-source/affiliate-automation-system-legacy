# TikTok Integration: Audit Report & Implementation Specification

Reviewer: Claude (automated code review)
Date: 2026-10-08
Scope: Post-E2E-success hardening audit
Target implementer: Gemini 3.8

---

## 1. Executive Verdict

**READY FOR IMPLEMENTATION HARDENING**

The TikTok integration has been proven end-to-end in Sandbox (OAuth, account
linking, real MP4 draft upload, `SEND_TO_USER_INBOX` confirmed). The code is
functional but has seven findings that must be resolved before the work is
commit-worthy. None are architectural blockers; all are hardening issues within
the existing architecture.

---

## 2. Findings

### F1. Publication State Semantic Error: `SEND_TO_USER_INBOX` mapped to `published`

Severity: **CRITICAL** (semantic correctness)

File: `src/application/workflow/tiktok-draft-upload-handler.ts:122-124,133-138`

Current behavior:
After a successful binary upload, `markSuccess()` sets publication state to
`published` and records `published_at`. The handler does NOT poll
`fetchPublishStatus()` at all -- it assumes binary PUT acceptance = success.

Expected behavior:
In the TikTok draft flow, `SEND_TO_USER_INBOX` means the video has been
delivered to the creator's TikTok inbox as a DRAFT. The creator has NOT
published it yet. The existing Affiliate Engine state machine defines:

    publishing -> [published, failed_retryable, failed_terminal, outcome_unknown]
    published  -> [tracking, removed_or_unavailable]

`published` means "live on the platform" (it triggers `PostPublished` workflow
handoff and starts performance tracking). A draft sitting in the creator's
inbox is NOT published.

The correct target state is `awaiting_human_action`, which the existing state
machine defines as the state where the system is waiting for a human to act
(the creator reviewing/publishing the draft in TikTok). The transition map
already supports `publishing -> awaiting_human_action`.

Architecture principle violated:
State machine semantic integrity. `published` triggers downstream workflows
(performance tracking, handoff to n8n) that are invalid for an unpublished draft.

Why it matters:
- Premature `PostPublished` workflow handoff fires, creating orphaned work items.
- Performance tracking may begin for content that doesn't exist publicly.
- The `published_at` timestamp is set to upload time, not actual publish time.
- `published -> tracking` transition is nonsensical for a draft.

### F2. Missing Optimistic Concurrency Guard in Upload Handler

Severity: **HIGH** (data integrity)

File: `src/application/workflow/tiktok-draft-upload-handler.ts:131-147,154-169,177-205`

Current behavior:
All three `mark*` methods (`markSuccess`, `markTerminalFailure`,
`markOutcomeUnknown`) update the publication with:
```sql
WHERE publication_id = $2 AND account_id = $3
```
The `expectedVersion` field exists on the input interface but is NEVER used in
any UPDATE query. No `state` or `state_version` guard is applied.

Expected behavior:
The existing pattern in `publication-commands.ts:122-140` and
`assisted-publication-commands.ts:207-227` ALWAYS includes:
```sql
WHERE publication_id = $6 AND account_id = $7 AND state = $4 AND state_version = $5
RETURNING state_version::text AS state_version
```
followed by a zero-row check that throws `concurrency_conflict`.

Architecture principle violated:
Optimistic concurrency control. The entire Affiliate Engine relies on
`expectedState` + `expectedVersion` guards for every state transition. The
TikTok handler bypasses this completely.

Why it matters:
A concurrent retry or reconciliation can silently overwrite a publication that
has already moved to a different state, causing lost updates and corrupted
state machine progression.

### F3. `fetchPublishStatus()` is Never Called in the Workflow

Severity: **HIGH** (correctness)

File: `src/application/workflow/tiktok-draft-upload-handler.ts:46-124`

Current behavior:
The `execute()` method performs: validate MP4 -> get credentials -> refresh if
needed -> initiate upload -> PUT binary -> `markSuccess()`. It NEVER calls
`fetchPublishStatus()`. The `TikTokContentPostingService.fetchPublishStatus()`
method exists but is completely dead code within the workflow.

Expected behavior:
After binary upload, the handler should poll `fetchPublishStatus()` to
determine the actual outcome:
- `PROCESSING_UPLOAD` / `PROCESSING_DOWNLOAD`: still processing -> outcome_unknown or retry
- `SEND_TO_USER_INBOX`: draft delivered -> awaiting_human_action
- `FAILED`: terminal failure
- `SUCCESS`: (Direct Post only, not used in draft flow)

Without polling, the handler assumes binary PUT acceptance = delivery, which
is not guaranteed by TikTok's async processing pipeline.

Architecture principle violated:
External outcome verification. The existing pattern creates reconciliation work
items for `outcome_unknown` precisely because external system acceptance !=
external system completion.

Why it matters:
If TikTok's async processing fails after accepting the binary, the publication
is marked `published` (or `awaiting_human_action` after F1 fix) but the draft
never actually arrives in the creator's inbox. There is no mechanism to detect
or recover from this.

### F4. Hardcoded Fallback Encryption Key in Token Vault

Severity: **HIGH** (security)

File: `src/infrastructure/security/token-vault.ts:32`

Current behavior:
```typescript
const secret = config.encryptionKey ?? process.env.ENCRYPTION_SECRET ?? "affiliate-automation-token-vault-key-2026";
```
If `ENCRYPTION_SECRET` is not set in `.env`, the vault silently falls back to a
publicly visible hardcoded string. The scrypt salt is also hardcoded:
`"affiliate-salt-v1"`.

Expected behavior:
The vault MUST refuse to operate without an explicit encryption secret. The
constructor should throw if no secret is configured. The salt should ideally be
randomized per-install or at minimum not be a static string, though the hardcoded
salt is acceptable for MVP if the secret itself is strong and unique.

Architecture principle violated:
Defense in depth. A hardcoded key means anyone with access to the source code
(which is in a Git repository) can decrypt all stored tokens.

Why it matters:
In production, if `ENCRYPTION_SECRET` is accidentally omitted from `.env`, the
vault silently uses a known key, making all stored tokens effectively plaintext
to anyone who reads the source.

### F5. Non-Atomic Writes and Silent Failure in OAuthStateStore

Severity: **MEDIUM** (reliability)

File: `src/infrastructure/security/oauth-state-store.ts:34-39,22-31,64-81`

Current behavior:
- `writeStates()` catches and silently ignores ALL write errors (line 38:
  `catch { // ignore disk write errors }`).
- `readStates()` silently returns `{}` on any parse error, effectively
  discarding all existing states.
- Write is not atomic: a crash during `writeFileSync` can leave a truncated
  JSON file that will be parsed as empty on next read, destroying all pending
  OAuth sessions.
- No file locking: concurrent requests can race on read-modify-write.

Expected behavior:
- Write errors should be logged (not necessarily fatal, but observable).
- Writes should be atomic (write to temp file + rename).
- Corrupted file should be logged and the corrupted file preserved for
  diagnosis, not silently replaced with `{}`.
- For MVP: concurrent access is acceptable risk given single-process Fastify
  and low OAuth volume, but the silent failure path must be fixed.

Architecture principle violated:
Observability and fail-safe defaults. Silent error swallowing violates the
project's pattern of structured logging for all error paths.

Why it matters:
A disk write failure during `consumeState` could delete the state from the
in-memory map but fail to persist the deletion, allowing replay attacks. A
corrupt file silently wipes all pending states.

### F6. Handler Not Wired to Work Item Dispatcher

Severity: **HIGH** (integration gap)

File: `src/main.ts`, `src/application/application-commands.ts`

Current behavior:
`TikTokDraftUploadHandler` is a standalone class that is:
- Not instantiated in `main.ts`
- Not registered in `createApplicationCommands()`
- Not connected to the orchestration routes or work item dispatch system
- Not callable by n8n or any external consumer

The class exists but is completely disconnected from the runtime.

Expected behavior:
The handler should either:
(a) Be registered as a consumer in the work item dispatch system
    (`consumerOrOperation: "workflow.tiktok.DraftUpload"`), callable via the
    existing orchestration routes, OR
(b) Be exposed through a dedicated HTTP route that n8n can invoke, following
    the pattern of existing publication command routes.

The existing pattern is that n8n orchestrates via HTTP calls to the Affiliate
Engine API. The handler should be invocable through a route like:
`POST /v1/commands/accounts/:accountId/publications/:publicationId/tiktok-draft-upload`

Architecture principle violated:
Integration completeness. A handler that exists as a class but is not wired
to any entry point is dead code in production.

Why it matters:
The TikTok draft upload cannot actually be triggered by the production
workflow. The E2E test was run as a standalone script, not through the
application's command/orchestration layer.

### F7. Token Vault Refresh Does Not Persist Atomically

Severity: **MEDIUM** (reliability)

File: `src/application/workflow/tiktok-draft-upload-handler.ts:81-89`
File: `src/infrastructure/security/token-vault.ts:82`

Current behavior:
Token refresh mutates the `tokens` object in-place and then calls
`vault.storeTikTokCredential(tokens)`. The store method uses
`writeFile(filePath, encrypted, { encoding: "utf8" })` which is NOT atomic.
If the process crashes between the TikTok API refresh call succeeding and the
file write completing:
- The old refresh token is invalidated by TikTok (refresh tokens are one-time-use)
- The new tokens are lost
- The credential is permanently unrecoverable without re-OAuth

Expected behavior:
Write to a temporary file in the same directory, then rename (atomic on most
filesystems). This is a standard pattern for credential file updates.

Architecture principle violated:
Durability of external state changes. When an external system (TikTok) changes
state (invalidates old refresh token), the local record of the new state must
be durably persisted before proceeding.

Why it matters:
Token loss requires the user to re-authenticate via OAuth, which is a manual
process. In production with multiple accounts, this could cause cascading
failures.

---

## 3. Required Implementation Changes

### C1. Fix Publication State Semantic (addresses F1)

File: `src/application/workflow/tiktok-draft-upload-handler.ts`
Target: `markSuccess()` method and `execute()` method

Logic changes:
1. Rename `markSuccess` to `markDraftDelivered`.
2. Change target state from `'published'` to `'awaiting_human_action'`.
3. Remove `published_at = CURRENT_TIMESTAMP` from the UPDATE (draft is not published).
4. Change activity type from `publication.tiktok_draft_uploaded` to
   `publication.tiktok_draft_delivered`.
5. Change `stateTo` in activity log from `'published'` to `'awaiting_human_action'`.
6. Remove the `PostPublished` workflow handoff trigger (this should only fire
   when the creator actually publishes, which is a future reconciliation step).
7. The UPDATE SQL must include the concurrency guard (see C2).

Invariants to preserve:
- `external_post_id` must still be set to the TikTok `publishId`.
- Activity log must still record the `publishId` in `inputReference`.
- The publication must transition from `publishing` to `awaiting_human_action`
  (this transition is already allowed by the state machine).

Tests to add/modify:
- Test that after successful upload, publication state is `awaiting_human_action`, NOT `published`.
- Test that `published_at` is NOT set after draft delivery.
- Test that no `PostPublished` handoff is created.

### C2. Add Optimistic Concurrency Guards (addresses F2)

File: `src/application/workflow/tiktok-draft-upload-handler.ts`
Target: `markDraftDelivered()`, `markTerminalFailure()`, `markOutcomeUnknown()`

Logic changes:
All three methods must add `state` and `state_version` guards to their UPDATE queries,
matching the pattern in `publication-commands.ts:122-132`:

```sql
UPDATE publication SET state = $1, ...
WHERE publication_id = $N AND account_id = $N AND state = $N AND state_version = $N
RETURNING state_version::text AS state_version
```

The `expectedState` should be `'publishing'` (the state the publication must be in
when the handler runs). Use `input.expectedVersion` for the version guard.

After the UPDATE, check `rows.length === 0` and throw `concurrency_conflict`.

Invariants to preserve:
- The handler's input interface already has `expectedVersion: number` -- use it.
- Add `expectedState: string` to the input interface (default: `'publishing'`).

Tests to add:
- Test that concurrent handler execution on the same publication is rejected
  with `concurrency_conflict`.
- Test that handler rejects if publication is not in `publishing` state.

### C3. Add Post-Upload Status Polling (addresses F3)

File: `src/application/workflow/tiktok-draft-upload-handler.ts`
Target: `execute()` method, between Step 5 (binary upload) and Step 6

Logic changes:
After successful binary upload, add a polling loop:
1. Call `fetchPublishStatus(accessToken, publishId)`.
2. If status is `SEND_TO_USER_INBOX`: proceed to `markDraftDelivered()`.
3. If status is `FAILED`: proceed to `markTerminalFailure()` with the fail_reason.
4. If status is `PROCESSING_UPLOAD` or `PROCESSING_DOWNLOAD`: wait briefly
   (1-2 seconds), retry up to 3 times, then fall through to `markOutcomeUnknown()`
   with a reconciliation work item.
5. Any fetch error: `markOutcomeUnknown()`.

The polling must NOT be infinite. Use a bounded retry (max 3 attempts, 2s
interval) and fall back to `outcome_unknown` with reconciliation.

Invariants to preserve:
- The existing `markOutcomeUnknown()` already creates a reconciliation durable
  work item -- keep that behavior.
- Do not add unbounded delays or blocking loops.

Tests to add:
- Test that `SEND_TO_USER_INBOX` status leads to `awaiting_human_action`.
- Test that `FAILED` status leads to `failed_terminal`.
- Test that `PROCESSING_UPLOAD` after max retries leads to `outcome_unknown`.
- Test that fetch error leads to `outcome_unknown`.

### C4. Remove Hardcoded Fallback Encryption Key (addresses F4)

File: `src/infrastructure/security/token-vault.ts`
Target: constructor (line 32)

Logic changes:
1. Remove the hardcoded fallback `"affiliate-automation-token-vault-key-2026"`.
2. If `config.encryptionKey` and `process.env.ENCRYPTION_SECRET` are both
   undefined or empty, throw:
   `new Error("ENCRYPTION_SECRET environment variable is required for token vault operation.")`
3. Add `ENCRYPTION_SECRET` to `.env.example` with a placeholder value and a
   comment explaining it must be set.

Invariants to preserve:
- The `config.encryptionKey` parameter must still be accepted (used in tests).
- Existing tests that pass `{ storageDir: testVaultDir }` must also pass an
  explicit encryption key OR set `ENCRYPTION_SECRET` in the test environment.
- The scrypt salt `"affiliate-salt-v1"` is acceptable for MVP.

Tests to modify:
- Update `TokenVault` test instantiation to pass an explicit encryption key.
- Add test that constructor throws when no secret is provided.

### C5. Fix OAuthStateStore Write Safety (addresses F5)

File: `src/infrastructure/security/oauth-state-store.ts`
Target: `writeStates()`, `readStates()`

Logic changes:
1. In `writeStates()`: write to `this.filePath + ".tmp"`, then rename to
   `this.filePath`. Log errors to stderr instead of silently swallowing.
2. In `readStates()`: on JSON parse failure, log the error to stderr and
   rename the corrupt file to `this.filePath + ".corrupt." + Date.now()`
   before returning `{}`.
3. Remove the empty `cleanExpired()` stub (or implement lazy cleanup in
   `readStates()` by filtering out entries where `Date.now() > expiresAt`).

Invariants to preserve:
- `consumeState()` must remain single-use (delete-then-write on every consume).
- File path convention must not change.
- Constructor behavior must not change.

Tests to add:
- Test that corrupted state file does not crash the application.
- Test that expired states are cleaned up on read.

### C6. Wire Handler to Application Runtime (addresses F6)

File: `src/interfaces/http/tiktok-auth-routes.ts` (or new file
`src/interfaces/http/tiktok-upload-routes.ts`)
File: `src/main.ts`

Logic changes:
Add an HTTP route for triggering draft upload, following the existing pattern
in `publishing-command-routes.ts`:

```
POST /v1/commands/accounts/:accountId/publications/:publicationId/tiktok-draft-upload
```

Request body (CQRS context pattern):
```json
{
  "context": { ... standard CommandContext ... },
  "expectedState": "publishing",
  "expectedVersion": 1,
  "videoFilePath": "/path/to/video.mp4"
}
```

The route handler should:
1. Validate input using existing `requireUuid`, `validateCommandContext`, etc.
2. `requireInternalAccess` (bearer token guard, same as other command routes).
3. Instantiate/use `TikTokDraftUploadHandler` and call `execute()`.
4. Return the result.

In `main.ts`, instantiate the handler components inside the `if (tiktokConfig)`
block and register the route.

Invariants to preserve:
- Follow the exact same auth pattern (`requireInternalAccess`) as other
  command routes.
- The route must be behind the `INTERNAL_API_TOKEN` guard.
- The handler's database dependency must be the same `database.commands`
  used by other commands.

Tests to add:
- Test that the route exists and returns 401 without bearer token.
- Test that the route validates required fields.

### C7. Make Token Vault Writes Atomic (addresses F7)

File: `src/infrastructure/security/token-vault.ts`
Target: `storeTikTokCredential()` method

Logic changes:
1. Write encrypted content to `filePath + ".tmp"`.
2. Use `rename(filePath + ".tmp", filePath)` to atomically replace.
3. Import `rename` from `node:fs/promises`.

Invariants to preserve:
- Return value (credential reference string) must not change.
- Error handling for directory creation must remain.
- File naming convention must not change.

Tests to add:
- Test that credential file is not corrupted if write is interrupted (simulated
  by checking temp file cleanup).

---

## 4. Do NOT Change

The following components are correct and must not be refactored:

1. **`TikTokOAuthService`** (`tiktok-oauth-service.ts`): Token exchange and
   refresh logic works correctly. The dual root/nested response parsing is
   robust and matches observed TikTok v2 behavior. Do not change.

2. **`TikTokContentPostingService`** (`tiktok-content-posting-service.ts`):
   API interaction layer is correct. The `SEND_TO_USER_INBOX` status type
   has been added. MP4 validation, chunk upload, and status fetch work. Do not
   change (except adding `SEND_TO_USER_INBOX` which is already done).

3. **`linkTikTokAccount`** (`tiktok-account-commands.ts`): CQRS account
   linking with idempotency, `receiptAccountId: null`, `FOR UPDATE` locking,
   and activity logging follows existing patterns correctly. Do not change.

4. **OAuth callback route** (`tiktok-auth-routes.ts`): The OAuth flow,
   state validation, token exchange, user info fetch, vault storage, and
   account linking chain is correct. CSRF protection works. Do not change.

5. **`loadTikTokConfig`** (`runtime.ts`): Graceful degradation when TikTok
   env vars are missing. Do not change.

6. **Main.ts TikTok wiring**: Conditional registration of auth routes when
   config exists. Do not change (but extend for upload route).

7. **Terms and Privacy pages**: Functional and correctly served. Do not change.

8. **Publication state machine** (`publicationTransitions` in
   `publication-commands.ts`): The existing transition map already supports
   the correct flow. Do not modify the transitions.

9. **Existing idempotency patterns** (`executeIdempotentCommand`,
   `createDurableWorkItem`): These are the canonical patterns. The TikTok
   handler should USE them, not reimplement them.

---

## 5. Test Specification

After Gemini implements the changes, the following tests must pass:

### 5.1 Existing tests (must not regress)
```
npm run test
```
All existing tests in `test/` must continue to pass.

### 5.2 Updated TikTok tests (`test/tiktok-oauth-and-upload.test.ts`)

Modify existing + add:

1. **TokenVault: refuses operation without encryption secret**
   - Construct `TokenVault` with no config and no `ENCRYPTION_SECRET` env var.
   - Assert constructor throws with message containing `ENCRYPTION_SECRET`.

2. **TokenVault: stores and retrieves with explicit key** (modify existing)
   - Pass `{ storageDir: testVaultDir, encryptionKey: "test-key-32chars" }`.

3. **Draft upload handler: SEND_TO_USER_INBOX -> awaiting_human_action**
   - Mock `fetchPublishStatus` to return `SEND_TO_USER_INBOX`.
   - Assert publication state is `awaiting_human_action`.
   - Assert `published_at` is NULL.
   - Assert no `PostPublished` handoff work item exists.

4. **Draft upload handler: FAILED status -> failed_terminal**
   - Mock `fetchPublishStatus` to return `FAILED` with a `fail_reason`.
   - Assert publication state is `failed_terminal`.
   - Assert `outcome_reason` contains the fail_reason.

5. **Draft upload handler: PROCESSING_UPLOAD timeout -> outcome_unknown**
   - Mock `fetchPublishStatus` to always return `PROCESSING_UPLOAD`.
   - Assert publication state is `outcome_unknown`.
   - Assert a reconciliation work item is created.

6. **Draft upload handler: concurrent execution rejected**
   - Mock database to return `rows.length === 0` from UPDATE RETURNING.
   - Assert `concurrency_conflict` error is thrown.

7. **Draft upload handler: rejects if publication not in `publishing` state**
   - Set up publication in `planned` state.
   - Assert handler rejects with `state_conflict`.

8. **OAuthStateStore: handles corrupted state file**
   - Write invalid JSON to the state file.
   - Assert `consumeState` returns `{ valid: false }` without crashing.

9. **Route wiring: POST tiktok-draft-upload route exists**
   - Assert route returns 401 without bearer token.
   - Assert route returns 400 with missing required fields.

### 5.3 Verification commands
```
npm run typecheck       # 0 errors
npm run build           # 0 errors
npm run test            # all pass
npm run check           # if lint is configured
```

---

## 6. Security Requirements

1. **ENCRYPTION_SECRET must be set in `.env`** for token vault to operate.
   Add to `.env.example` with a placeholder. The actual value must be a
   cryptographically random string (min 32 characters). It must NEVER be
   committed to Git.

2. **Token vault files** (`storage/vault/*.enc`) must remain in `.gitignore`.
   Verify `.gitignore` contains `storage/`.

3. **OAuth state file** (`storage/oauth_states.json`) must remain in
   `.gitignore`.

4. **No credential logging**: Verify that no `console.log`, `app.log`, or
   `request.log` call anywhere in the TikTok modules logs `accessToken`,
   `refreshToken`, `clientSecret`, or vault file contents. Error messages
   must not include token values.

5. **Bearer token guard**: The draft upload route must be behind
   `requireInternalAccess` (same as all command routes).

6. **No plaintext tokens in database**: The `credential_reference` column
   must only contain `vault://` URIs, never raw tokens.

---

## 7. Commit Gate

The following conditions must ALL be met before the implementation is eligible
for commit review:

1. `npm run typecheck` exits 0.
2. `npm run build` exits 0.
3. `npm run test` (full suite) exits 0 with 0 failures.
4. All nine test scenarios in Section 5.2 exist and pass.
5. `git diff` shows NO changes to files listed in Section 4 ("Do NOT Change")
   except where explicitly permitted (e.g., adding route registration in main.ts).
6. `git diff` shows NO credential values, tokens, or secrets anywhere.
7. `.env.example` contains `ENCRYPTION_SECRET=replace-with-random-secret`.
8. `storage/` is in `.gitignore`.
9. No `console.log` calls added in production code paths.
10. The draft upload handler is callable via HTTP through the registered route
    (verified by integration test or manual curl with bearer token).
