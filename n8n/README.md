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
