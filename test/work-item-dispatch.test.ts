import { describe, expect, it, vi } from "vitest";

import type {
  ApplicationDatabase,
  ApplicationTransaction
} from "../src/application/database/application-transaction.js";
import {
  claimNextWorkItem,
  listDispatchableAccounts,
  reclaimExpiredWorkItems
} from "../src/application/workflow/work-item-dispatch.js";

const accountId = "00000000-0000-4000-8000-000000000001";
const workItemId = "00000000-0000-4000-8000-000000000002";

class DispatchDatabase implements ApplicationDatabase {
  readonly activities: Array<Record<string, unknown>> = [];
  readonly item = {
    aggregateId: "00000000-0000-4000-8000-000000000003",
    aggregateType: "publication",
    attempts: 0,
    consumerOrOperation: "workflow.handoff.PostPublished",
    itemType: "workflow_handoff",
    payload: { body: { contract: { event_type: "PostPublished" } } },
    state: "pending",
    stateVersion: 0
  };

  async withTransaction<T>(operation: (executor: ApplicationTransaction) => Promise<T>): Promise<T> {
    return operation(this);
  }

  async query(statement: string, values: unknown[] = []) {
    if (statement.startsWith("SELECT status FROM account")) {
      return { rows: [{ status: "active" }] };
    }

    if (statement.startsWith("SELECT account_id::text AS account_id FROM account")) {
      return {
        rows:
          this.item.state === "pending" || this.item.state === "retry_scheduled"
            ? [{ account_id: accountId }]
            : []
      };
    }

    if (statement.startsWith("SELECT work_item_id::text AS work_item_id, aggregate_id")) {
      return {
        rows:
          this.item.state === "pending" || this.item.state === "retry_scheduled"
            ? [{
                aggregate_id: this.item.aggregateId,
                aggregate_type: this.item.aggregateType,
                attempts: this.item.attempts,
                consumer_or_operation: this.item.consumerOrOperation,
                item_type: this.item.itemType,
                payload: this.item.payload,
                state: this.item.state,
                state_version: String(this.item.stateVersion),
                work_item_id: workItemId
              }]
            : []
      };
    }

    if (statement.startsWith("UPDATE work_item SET state = 'leased'")) {
      if (this.item.stateVersion !== values[2]) {
        return { rows: [] };
      }
      this.item.state = "leased";
      this.item.stateVersion += 1;
      this.item.attempts += 1;
      return { rows: [{ attempts: this.item.attempts, state_version: String(this.item.stateVersion) }] };
    }

    if (statement.startsWith("SELECT work_item_id::text AS work_item_id, attempts")) {
      return {
        rows:
          this.item.state === "leased"
            ? [{
                attempts: this.item.attempts,
                state_version: String(this.item.stateVersion),
                work_item_id: workItemId
              }]
            : []
      };
    }

    if (statement.startsWith("UPDATE work_item SET state = $1")) {
      if (this.item.state !== "leased" || this.item.stateVersion !== values[4]) {
        return { rows: [] };
      }
      this.item.state = String(values[0]);
      this.item.stateVersion += 1;
      return { rows: [{ work_item_id: workItemId }] };
    }

    if (statement.startsWith("INSERT INTO activity_log")) {
      this.activities.push({ stateFrom: values[7], stateTo: values[8] });
      return { rows: [] };
    }

    throw new Error("Unexpected test query: " + statement);
  }
}

const context = {
  accountId,
  actorReference: "n8n",
  actorType: "automation",
  causationId: "00000000-0000-4000-8000-000000000004",
  correlationId: "00000000-0000-4000-8000-000000000005",
  idempotencyKey: "dispatch-test",
  policyVersion: "policy-v1",
  requestId: "dispatch_request"
};

const policy = { leaseDurationSeconds: 300, maxAttempts: 2, reclaimBatchSize: 25 };

describe("work-item dispatch", () => {
  it("claims one due item atomically and exposes only the durable payload", async () => {
    const database = new DispatchDatabase();

    expect(await listDispatchableAccounts(database, 20)).toEqual([{ accountId }]);
    expect(await claimNextWorkItem(database, context, policy)).toMatchObject({
      workItemId,
      attempts: 1,
      stateVersion: 1,
      payload: { body: { contract: { event_type: "PostPublished" } } }
    });
    expect(await claimNextWorkItem(database, context, policy)).toBeUndefined();
    expect(database.activities).toContainEqual({ stateFrom: "pending", stateTo: "leased" });
  });

  it("reclaims an expired lease and moves a retry-capped item to exception", async () => {
    const database = new DispatchDatabase();
    database.item.state = "leased";
    database.item.stateVersion = 1;
    database.item.attempts = 1;

    expect(await reclaimExpiredWorkItems(database, context, policy)).toEqual({
      reclaimed: 1,
      exhausted: 0
    });
    expect(database.item).toMatchObject({ state: "retry_scheduled", stateVersion: 2 });

    database.item.state = "leased";
    database.item.stateVersion = 3;
    database.item.attempts = 2;
    expect(await reclaimExpiredWorkItems(database, context, policy)).toEqual({
      reclaimed: 0,
      exhausted: 1
    });
    expect(database.item).toMatchObject({ state: "exception", stateVersion: 4 });
  });

  it("passes an optional consumer filter into the atomic candidate query", async () => {
    const database = new DispatchDatabase();
    const query = vi.spyOn(database, "query");

    await claimNextWorkItem(database, context, policy, "workflow.approval.SelectionReview");

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("consumer_or_operation = $2"),
      [accountId, "workflow.approval.SelectionReview"]
    );
  });
});
