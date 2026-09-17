# Affiliate Automation System

This repository currently contains F1 (Repository and Delivery Baseline), F2 (Runtime
and Security Foundation), F3 (Database Foundation), F4 (Domain Data Foundation), and
F5-F8 (application boundary through vertical-slice foundation). It provides a
TypeScript/Node.js project, Fastify runtime bootstrap, PostgreSQL connection and
migration boundaries, the v0.2 core data schema, transaction-safe domain commands,
durable work items, versioned workflow contracts, build/test tooling, Docker delivery
configuration, and GitHub Actions CI.

It deliberately does not contain repositories, workers, n8n workflows, external
business integrations, seed data, authentication, authorization, or real credentials.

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

The application verifies PostgreSQL connectivity before listening. It has no application
routes yet. Stop the process with `Ctrl+C`; Fastify and the PostgreSQL pool close
gracefully.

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

Compose starts the application and a local PostgreSQL 17 container. It uses a named
local volume; schema changes are only applied by the explicit db:migrate command. n8n
remains deferred and does not need an orchestrator service yet.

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

Migration 0002_add_work_item_state_version.sql adds the optimistic concurrency column
used by durable operational transitions. Apply migrations explicitly before running a
deployment that uses F5-F8.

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
