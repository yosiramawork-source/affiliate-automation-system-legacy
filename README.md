# Affiliate Automation System

This repository currently contains F1 (Repository and Delivery Baseline) and F2
(Runtime and Security Foundation). It provides a TypeScript/Node.js project, Fastify
runtime bootstrap, a PostgreSQL connection lifecycle boundary, build/test tooling,
Docker delivery configuration, and GitHub Actions CI.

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
- The PostgreSQL pool is owned by one infrastructure module and exposes only verify/
  close lifecycle methods at this stage; no business query or transaction is present.

## Available commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the TypeScript development process with file watching. |
| `npm run build` | Compile `src/` into `dist/`. |
| `npm test` | Run the Vitest suite once. |
| `npm run typecheck` | Type-check without writing build output. |
| `npm run check` | Type-check and run tests. |
