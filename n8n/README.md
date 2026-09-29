# n8n orchestration boundary

n8n is an orchestration client of the internal Application API. It must never connect to
PostgreSQL or write domain tables directly.

F10 provides authenticated routes for:

- listing active accounts with due work;
- reclaiming expired leases;
- atomically claiming one account-scoped work item;
- acknowledging a completed handoff;
- reporting a classified work-item failure.

The Compose service receives `INTERNAL_API_BASE_URL` and `INTERNAL_API_TOKEN` only for
these routes. It does not receive `DATABASE_URL`.

F11 now provides the first business consumer, `workflow.approval.SelectionReview`, but no
workflow is imported or enabled until Telegram credentials and the reviewer routing policy
are configured. The first shared workflow must:

1. list dispatchable accounts;
2. reclaim expired leases per account;
3. claim one item at a time;
4. route by `consumer_or_operation`;
5. acknowledge or report a classified failure through the Application API.

The workflow stays shared and parameterized by `account_id`; it must not be copied per
account.

The selection-review work item payload already includes the product and offer identity,
opportunity score, main positive and negative factors, evidence freshness, risk and
eligibility status, and the reason for review. The Telegram adapter must display this
payload and send the reviewer decision back only through the protected selection
transition route. It must not write PostgreSQL or decide approval itself.

## A6 Telegram human-gated review

The A6 Telegram reviewer integration is active and verified end-to-end across two
imported workflows:

- `workflows/a6-telegram-selection-review-dispatch.json` runs on a scheduled trigger,
  scopes dispatch to `TELEGRAM_REVIEW_ACCOUNT_ID`, reclaims expired leases, claims one
  `workflow.approval.SelectionReview` work item atomically, and sends a review message
  with interactive Approve/Reject buttons.
- `workflows/a6-telegram-selection-review-callback.json` receives Telegram callback
  updates, verifies `TELEGRAM_REVIEWER_CHAT_ID`, reloads the leased work item via the
  account-scoped Application API, applies the selection transition (`evaluated` ->
  `selected` or `rejected`) with expected version validation, acknowledges the leased
  work item to `completed`, and confirms the decision back to Telegram.

The callback data carries only a compact work-item reference and decision. The account,
expected state/version, correlation ID, causation ID, and context snapshot are reloaded
from the Application API. Duplicate Telegram updates reuse the idempotency key, while
state/version conflicts are classified and reported to the reviewer rather than retried.
The implementation is verified via the automated test suite (18/18 files, 73/73 tests
passing, TypeScript 0 errors) and end-to-end against live PostgreSQL.

### Local activation

1. Copy `.env.example` to `.env`, set `TELEGRAM_REVIEW_ACCOUNT_ID` to the pilot account
   UUID and `TELEGRAM_REVIEWER_CHAT_ID` to the allowlisted chat ID. Do not put the bot
   token or internal API token in workflow JSON.
2. Start PostgreSQL, the Affiliate Engine, and n8n with `docker compose up -d`.
3. Run `npm run db:migrate` once before creating work items.
4. In n8n, create a Telegram credential named `Affiliate Telegram Bot` and enter the
   bot token there. Create an HTTP Header Auth credential named `Affiliate Engine
   Internal API` with header `Authorization` and value `Bearer <INTERNAL_API_TOKEN>`.
5. Import both JSON files from `n8n/workflows/`. Replace the imported credential
   references with those two credentials, save, and activate both workflows.
6. The callback workflow uses the Telegram Trigger webhook. For local development
   with ngrok, set the following values in `.env` using the current ngrok hostname:

   ```dotenv
   N8N_HOST=localhost
   N8N_PROTOCOL=http
   N8N_WEBHOOK_URL=https://resent-mahogany-colony.ngrok-free.dev/
   N8N_PROXY_HOPS=1
   N8N_EDITOR_BASE_URL=http://localhost:5678
   ```

   Recreate n8n so the new environment is applied:

   ```powershell
   docker compose up -d --force-recreate n8n
   docker compose exec n8n printenv N8N_HOST N8N_PROTOCOL N8N_WEBHOOK_URL N8N_PROXY_HOPS
   ```

   Telegram accepts only the public HTTPS URL for this webhook. Do not use a stale
   or changed ngrok hostname. The dispatcher workflow remains an internal scheduled
   workflow and does not require a Telegram webhook.

The workflow files intentionally contain no token, chat secret, or database credential.
The n8n credential store and `.env` remain the only secret configuration locations.
