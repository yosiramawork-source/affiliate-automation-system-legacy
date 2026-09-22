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

The A6 MVP is split into two imported workflows:

- `workflows/a6-telegram-selection-review-dispatch.json` runs every minute, scopes
  dispatch to `TELEGRAM_REVIEW_ACCOUNT_ID`, reclaims expired leases, claims one item,
  and sends a selection review message with Approve/Reject buttons.
- `workflows/a6-telegram-selection-review-callback.json` receives Telegram callback
  updates, checks `TELEGRAM_REVIEWER_CHAT_ID`, reloads the leased work item through the
  account-scoped Application API route, and calls the existing selection transition and
  work-item acknowledgement routes. It never writes PostgreSQL.

The callback data contains only a compact work-item reference and decision. The account,
expected state/version, correlation ID, causation ID, and context snapshot are reloaded
from the Application API. Duplicate Telegram updates therefore reuse an idempotency key;
state/version conflicts are reported to the reviewer instead of being retried blindly.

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
   references with those two credentials, save, and activate both workflows. The
   Telegram Trigger uses polling through the n8n Telegram credential, so no public URL
   or ngrok is required for the local MVP.

The workflow files intentionally contain no token, chat secret, or database credential.
The n8n credential store and `.env` remain the only secret configuration locations.
