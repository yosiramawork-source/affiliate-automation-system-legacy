# Affiliate Automation System

This repository currently contains F1 (Repository and Delivery Baseline), F2 (Runtime
and Security Foundation), F3 (Database Foundation), F4 (Domain Data Foundation),
F5-F8 (application boundary through vertical-slice foundation), F9-F10 (control plane
and work orchestration), F11 (account-scoped research import and selection review), and
F12 (assisted content package and production metadata boundary). It provides a
TypeScript/Node.js project, Fastify runtime bootstrap, PostgreSQL connection and
migration boundaries, the v0.2 core data schema, transaction-safe domain commands,
durable work items, versioned workflow contracts, build/test tooling, Docker delivery
configuration, and GitHub Actions CI.

It deliberately does not contain repositories, external business integrations, seed
data, end-user authentication, authorization, or real credentials.

## Prerequisites

- Node.js 24 (see `.nvmrc`)
- npm 11
- Docker Desktop, when running the local PostgreSQL/runtime baseline

## Local use

```powershell
Copy-Item .env.example .env
npm ci
docker compose up postgres
npm run db:migrate
npm run dev
```

Before starting, replace the placeholder password in `.env` and keep
`DATABASE_URL` consistent with the local PostgreSQL credentials. The development script
loads `.env` through Node.js; `.env` remains ignored by Git.

The application verifies PostgreSQL connectivity before listening. Its narrow internal
routes require the bearer token in `INTERNAL_API_TOKEN`; they are not a public API.
Stop the process with `Ctrl+C`; Fastify and the PostgreSQL pool close gracefully.

## Verification

```powershell
npm run build
npm test
npm run check
```

## Container baseline

```powershell
docker compose up --build
```

Compose starts the application, local PostgreSQL 17, and n8n 2.38.6. It uses named local
volumes; schema changes are only applied by the explicit db:migrate command. n8n receives
only the internal Application API URL/token and never receives a database connection.

## Environment convention

Copy `.env.example` to `.env` for local overrides. `.env` is ignored by Git. The
example file contains only non-sensitive defaults and placeholder values; credentials
must never be committed.

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production`; production requires `DATABASE_SSL=true`. |
| `HOST`, `PORT`, `LOG_LEVEL` | HTTP runtime settings. |
| `DATABASE_URL` | PostgreSQL URL for a host-run application. It is required and validated. |
| `DATABASE_SSL` | Enables TLS for PostgreSQL; required in production. |
| `DATABASE_POOL_MAX`, `DATABASE_CONNECT_TIMEOUT_MS` | Pool safety limits. |
| `POSTGRES_*` | Local Docker Compose PostgreSQL bootstrap values. |
| `INTERNAL_API_TOKEN` | Required bearer token for internal Application API callers, including n8n. |
| `N8N_*` | Local n8n encryption, port, and timezone settings. |
| `WORK_ITEM_*` | Lease, retry, and reclaim operational settings. |

## Runtime safety baseline

- Fastify assigns or validates an `x-request-id` and returns it in each response.
- Runtime logs redact common authorization, token, password, and database URL fields.
- Expected application errors have explicit status/code; unexpected errors return a
  generic `internal_error` response without stack traces or internal messages.
- The PostgreSQL pool is owned by one infrastructure module. Application runtime uses
  only verify/close; the migration runner has a separate migration-only transaction path.

## Database migrations

Run migrations explicitly; the application startup path never runs them automatically:

```powershell
npm run db:migrate
```

The command validates runtime configuration, verifies PostgreSQL connectivity, then
loads SQL files from `database/migrations/`. Files must use the deterministic format
`NNNN_descriptive_name.sql`. Each migration executes in its own transaction and is
recorded in the non-domain `schema_migrations` metadata table with a SHA-256 checksum.
An already-recorded migration is skipped; edited historical SQL fails integrity checks.

F4 adds 0001_create_domain_data_foundation.sql, which creates the 12 core tables from
Master Design v0.2 plus indexes and database-enforceable ownership constraints. It
contains no seed data, no application data access layer, and no workflow logic. For a
compiled production artifact, use npm run db:migrate:production; the Docker image
includes this directory.

## F4 domain data foundation

The schema keeps product and offer as shared catalog data. Account-scoped entities carry
account_id, and composite foreign keys preserve ownership through selection, content,
publication, and performance records. Historical observations and activity logs are
stored as records rather than mutable rollups; content versions are uniquely versioned
per content unit.

Database constraints cover structural ownership, referential integrity, required fields,
documented state values, idempotency keys, time windows, numeric bounds, and the minimum
reviewer/evidence requirement for a validated learning rule. State transition
authorization, optimistic-update behavior, append-only write policy, and business
decision rules remain application/domain responsibilities for later stages.

## F5-F8 application and workflow foundation

F5 establishes transaction-safe internal commands as the only implemented application
write boundary. Commands validate context, retain account scope, use expected
state/version for stateful publication and work-item changes, record activity, and
reserve idempotency keys atomically in PostgreSQL. The only HTTP routes are narrow
internal command surfaces for a publication transition and workflow-handoff
acknowledgement; they do not expose SQL or general CRUD access.

F6 uses work_item for durable command receipts, workflow handoffs, retries, exceptions,
and reconciliation. A retryable or partial failure needs a next action time.
Reconcile-first and outcome-unknown failures create a durable reconciliation work item
and do not retry an external effect blindly.

F7 defines a versioned handoff contract containing event, account, aggregate,
correlation, causation, idempotency, policy, context snapshot, and occurrence fields.
It is persisted as a work item before any orchestrator receives it. n8n remains an
unimplemented adapter behind this contract and is never a source of business state.

F8 provides a deterministic vertical-slice orchestration for one account, product,
offer, selection, content unit, content version, publication lifecycle, and performance
observation. The automated test uses an in-memory database adapter solely as a
deterministic integration boundary; it is not a production persistence adapter.

## F9-F10 control plane and orchestration

F9 adds a bearer-protected internal Application API. It provides account configuration
and lifecycle commands with optimistic versioning plus an account-scoped control-plane
snapshot of configuration, work items, and audit history. Configuration changes are
audited with before/after snapshots; credentials remain references only.

F10 adds account-scoped due-work discovery, atomic lease claim, expired-lease reclaim,
bounded retry with jitter, retry-cap exception handling, and internal routes for n8n to
claim, acknowledge, or report a classified failure. n8n is configured as an API-only
orchestrator. Its workflow remains intentionally unimported until Telegram credentials
and reviewer routing policy are configured; see `n8n/README.md`.

Migration 0002_add_work_item_state_version.sql adds the optimistic concurrency column
used by durable operational transitions. Apply migrations explicitly before running a
deployment that uses F5-F8.

## F11 research import and selection review

F11 makes research observations account-scoped through
`0003_scope_research_observations_to_account.sql`. The current MVP entry point is a
structured manual import command that records the source snapshot, freshness timestamp,
optional product/offer mapping, and mapping confidence. It does not scrape or connect to
an external research source.

An evaluated selection can create a durable `workflow.approval.SelectionReview` work
item. A reviewed transition to `selected` requires a reviewer reference, increments the
selection state version, writes immutable activity history, and emits a
`SelectionApproved` handoff. A direct accepted selection emits `SelectionAutoAccepted`.
Telegram remains an adapter boundary: no bot token, chat identifier, or live Telegram
workflow is stored in this repository.

The `opportunity-v1` policy evaluates broad-market candidates from structured evidence.
Demand and momentum are the primary signals (50% combined). Trend/persistence, quality,
economics, contentability, and inverse saturation contribute when evidence is available.
Quality combines rating with review volume, so a rating without material review volume is
not treated as equally strong. The score is freshness-adjusted, and unavailable optional
signals are omitted rather than converted to zero. Eligibility, risk status, demand, and
momentum are gates: an ineligible, unknown-risk, or critically incomplete candidate is
stored as `blocked` without fabricating a score.

`selection_decision.rubric_version` and its immutable evidence snapshot retain the full
policy, scorecard, freshness, factor, and research-observation references used by each
decision. A policy revision must create a new selection ID and cycle key; it never
rewrites a historical decision. An opportunity score is an evidence-based ranking aid,
not a calibrated sales probability. Every eligible candidate requires human approval in
the MVP, including high-scoring or high-risk candidates.

## F12 assisted content package and production metadata

F12 accepts a structured content package only for a `selected` decision in the same
account. The package persists its brief, account-scoped audience snapshot, policy
snapshot, script data, disclosure requirements, and assisted/human production mode as
an immutable content version with status `ready_for_production`. The command writes a
durable `ContentReadyForProduction` handoff and a production work item in the same
transaction.

Recording production produces a new immutable content version; it never overwrites the
script version. A validated asset manifest retains only object-storage metadata (key,
SHA-256, content type, byte size, source, and optional rights reference). It explicitly
rejects provider URLs, absolute paths, duplicate keys/checksums, and automated
production. F12 does not upload or retrieve binary assets, select an object-storage
provider, call an AI provider, or make a publication decision.

Because claim/disclosure policy is still an open business decision, a produced version
ends at `awaiting_publish_policy_review`; it does not emit `ContentPublishable`. A later
publishing-policy phase must evaluate that retained snapshot and require manual
confirmation before any TikTok action. The protected internal routes are
`POST /v1/commands/content-packages` and
`POST /v1/commands/content-versions/:contentVersionId/production-results`.

Both commands are operationally verified: a content package from a selected decision
produces an immutable script version (`ready_for_production`), and recording production
creates a second immutable version (`awaiting_publish_policy_review`) with a validated
asset manifest, audit trail, and durable handoff/work items.

## F13 human-gated assisted publishing

F13 adds a versioned, human review boundary between production and publishing. An
operator supplies the configured disclosure/claim review evidence and explicitly
approves or rejects the produced version. Only an approved version emits
`ContentPublishable`; F13 does not infer the policy decision, supply required claims,
or connect to a policy vendor.

An assisted publication records durable intent and a manual-confirmation work item. The
operator must then record evidence plus an external post ID or URL to confirm a
publication. External outcome uncertainty remains `outcome_unknown` and must be
reconciled with evidence before it can become published, terminal, or unavailable. The
MVP does not post to TikTok or invoke any platform API.

The protected internal commands are the publishing-policy review and assisted
publication endpoints under `/v1/commands/content-versions/...` and
`/v1/commands/assisted-publications/...`.

Operationally verified end-to-end: a produced content version can be reviewed and 
approved to `publishable`. An assisted publication can then transition through its full
lifecycle (`planned` → `ready_to_publish` → `awaiting_human_action` → `published` → 
`tracking`) using explicit commands and human confirmation evidence.

## F14 manual performance tracking

F14 adds a protected structured manual-import boundary for performance facts from a
published or tracking publication in the same account. Observed metrics are append-only,
retain the manual source snapshot, measurement window, revision, and attribution
quality, and emit `PerformanceWindowReady` for the learning boundary.

Unavailable data is deliberately not stored as zero and does not emit a learning
handoff. It records an immutable data-quality activity plus a durable review work item.
High attribution quality requires operator-provided attribution evidence; lower-quality
account-level evidence is retained as such rather than asserted as post-level causation.
No analytics or affiliate-report integration is configured in this phase. The protected
MVP endpoint is `POST /v1/commands/performance/manual-imports`.

Operationally verified end-to-end: observed metrics (e.g. views, clicks) are correctly
imported with attribution evidence and emit handoffs, while explicit unavailable metrics 
trigger a `data_quality` work item for operator review rather than logging zeros.

## A6 Telegram human-gated review

The Telegram reviewer adapter is active and verified end-to-end across two n8n
workflows under `n8n/workflows/`. The dispatcher workflow claims account-scoped
`workflow.approval.SelectionReview` work items and sends an interactive review message
with Approve/Reject actions. The callback workflow validates `TELEGRAM_REVIEWER_CHAT_ID`,
reloads the canonical work item via the Application API, applies the selection transition
with expected state/version validation, and acknowledges the leased work item to
`completed`. PostgreSQL remains the sole source of business state; Telegram and n8n
contain no approval rules. Automated tests and local end-to-end executions verify
dispatch, callback routing, conflict handling, and work-item completion (18/18 test files,
73/73 tests passing, TypeScript 0 errors). See `n8n/README.md` for runtime setup and
activation details.

## F15 human-reviewed learning

F15 implements a narrow, rule-based learning layer. A derived ratio is reproducible
only from two observed metrics in the same account, publication, and measurement window;
its confidence reports evidence completeness from attribution quality, not a prediction
of business outcome. The durable chain is derived metric -> descriptive pattern ->
unvalidated hypothesis -> descriptive recommendation. Pattern and recommendation are
explicitly non-causal; a hypothesis never establishes causation. None can alter
selection, content, publishing, or policy by itself.

Only a named human reviewer can approve a recommendation as a validated rule. Approval
requires review evidence and a future expiry date, is versioned/audited, and emits
`LearningApproved`; rejection emits no learning handoff. No ML model, optimizer, or
automatic business-policy change is included. The protected endpoints are under
`/v1/commands/learning/...`.

Operationally verified end-to-end: the learning chain successfully derives a metric from
performance observations, chains it through pattern and hypothesis, creates a 
recommendation, and requires human approval to become an `active` `validated_rule`. 
All evidence references are fully preserved.

## Available commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the TypeScript development process with file watching. |
| `npm run build` | Compile `src/` into `dist/`. |
| `npm run db:migrate` | Explicitly apply local SQL migrations. Requires PostgreSQL. |
| `npm run db:migrate:production` | Apply migrations from compiled `dist/`. Requires PostgreSQL. |
| `npm test` | Run the Vitest suite once. |
| `npm run typecheck` | Type-check without writing build output. |
| `npm run check` | Type-check and run tests. |
