# Affiliate Automation System

This repository currently contains F1 (Repository and Delivery Baseline), F2 (Runtime
and Security Foundation), and F3 (Database Foundation). It provides a TypeScript/Node.js
project, Fastify runtime bootstrap, PostgreSQL connection and migration boundaries,
build/test tooling, Docker delivery configuration, and GitHub Actions CI.

It deliberately does not contain domain routes, SQL migrations, n8n workflows, business
integrations, or real credentials.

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

Compose starts the application and a local PostgreSQL 17 container, with no schema or
migrations. It uses a named local volume, `postgres-data`. n8n remains deferred: F2
creates no workflow and does not need an orchestrator service yet.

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

F3 intentionally contains no domain migration file. The `database/migrations/`
directory is ready for later approved schema work. For a compiled production artifact,
use `npm run db:migrate:production`; the Docker image includes this directory.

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
