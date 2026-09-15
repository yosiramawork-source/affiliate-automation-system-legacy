# Affiliate Automation System

This repository currently contains only the **F1 — Repository & Delivery Baseline**.
It provides a TypeScript/Node.js project, a minimal Fastify bootstrap, build and test
tooling, Docker delivery configuration, and GitHub Actions CI.

It deliberately does **not** contain domain routes, a database connection, SQL
migrations, n8n workflows, business integrations, or any real credentials.

## Prerequisites

- Node.js 24 (see `.nvmrc`)
- npm 11
- Docker Desktop, only when running the containerized baseline

## Local use

```powershell
Copy-Item .env.example .env
npm ci
npm run dev
```

The development process starts a Fastify instance without application routes. Stop it
with `Ctrl+C`.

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

`compose.yaml` currently starts only the application container. PostgreSQL and n8n
services belong to the later local-runtime Foundation stage and are intentionally not
provisioned by F1.

## Environment convention

Copy `.env.example` to `.env` for local overrides. `.env` is ignored by Git. The
example file contains only non-sensitive runtime defaults and commented placeholders;
credentials must never be committed.

## Available commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the TypeScript development process with file watching. |
| `npm run build` | Compile `src/` into `dist/`. |
| `npm test` | Run the Vitest suite once. |
| `npm run typecheck` | Type-check without writing build output. |
| `npm run check` | Type-check and run tests. |
