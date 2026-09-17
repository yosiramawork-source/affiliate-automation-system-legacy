import { describe, expect, it } from "vitest";

import { createApplicationCommands } from "../src/application/application-commands.js";
import type { CommandContext } from "../src/application/commands/command-context.js";
import { validateCommandContext } from "../src/application/commands/command-context.js";
import type {
  ApplicationDatabase,
  ApplicationTransaction
} from "../src/application/database/application-transaction.js";
import { createWorkflowHandoff } from "../src/application/workflow/workflow-handoff.js";
import { createWorkflowContract, workflowSchemaVersion } from "../src/application/workflow/workflow-contract.js";
import { runVerticalSlice } from "../src/application/vertical-slice/vertical-slice.js";

type StoredRecord = {
  accountId?: string;
  aggregateId: string;
  aggregateType: string;
  attempts: number;
  consumerOperation?: string;
  idempotencyKey?: string;
  payload?: unknown;
  platform?: string;
  state?: string;
  stateVersion?: number;
};

class TestDatabase implements ApplicationDatabase {
  readonly accounts = new Map<string, { platform: string; status: string }>();
  readonly activities: Array<Record<string, unknown>> = [];
  readonly contentUnits = new Map<string, StoredRecord>();
  readonly contentVersions = new Map<string, StoredRecord>();
  readonly offers = new Set<string>();
  readonly performance = new Map<string, StoredRecord>();
  readonly products = new Set<string>();
  readonly publications = new Map<string, StoredRecord>();
  readonly selections = new Map<string, StoredRecord>();
  readonly workItems = new Map<string, StoredRecord>();
  readonly workItemKeys = new Map<string, string>();

  addAccount(accountId: string, platform = "platform-a", status = "active"): void {
    this.accounts.set(accountId, { platform, status });
  }

  addOffer(offerId: string): void {
    this.offers.add(offerId);
  }

  async withTransaction<T>(operation: (executor: ApplicationTransaction) => Promise<T>): Promise<T> {
    const snapshot = structuredClone({
      activities: this.activities,
      contentUnits: [...this.contentUnits],
      contentVersions: [...this.contentVersions],
      performance: [...this.performance],
      products: [...this.products],
      publications: [...this.publications],
      selections: [...this.selections],
      workItems: [...this.workItems],
      workItemKeys: [...this.workItemKeys]
    });

    try {
      return await operation(this);
    } catch (error) {
      this.activities.splice(0, this.activities.length, ...snapshot.activities);
      this.restore(this.contentUnits, snapshot.contentUnits);
      this.restore(this.contentVersions, snapshot.contentVersions);
      this.restore(this.performance, snapshot.performance);
      this.products.clear();
      for (const productId of snapshot.products) {
        this.products.add(productId);
      }
      this.restore(this.publications, snapshot.publications);
      this.restore(this.selections, snapshot.selections);
      this.restore(this.workItems, snapshot.workItems);
      this.restore(this.workItemKeys, snapshot.workItemKeys);
      throw error;
    }
  }

  private restore<T>(target: Map<string, T>, values: Array<[string, T]>): void {
    target.clear();
    for (const [key, value] of values) {
      target.set(key, value);
    }
  }

  private postgres(code: string): Error & { code: string } {
    return Object.assign(new Error("test database constraint"), { code });
  }

  private workItemKey(operation: unknown, idempotencyKey: unknown): string {
    return String(operation) + ":" + String(idempotencyKey);
  }

  async query(statement: string, values: unknown[] = []) {
    if (statement.startsWith("INSERT INTO account")) {
      const accountId = String(values[0]);
      if (this.accounts.has(accountId)) {
        throw this.postgres("23505");
      }
      this.accounts.set(accountId, { platform: String(values[1]), status: String(values[6]) });
      return { rows: [] };
    }

    if (statement.startsWith("SELECT status FROM account")) {
      const account = this.accounts.get(String(values[0]));
      return { rows: account === undefined ? [] : [{ status: account.status }] };
    }

    if (statement.startsWith("INSERT INTO work_item")) {
      const isReceipt = statement.includes("'command_receipt'");
      const offset = isReceipt ? 0 : 0;
      const workItemId = String(values[offset]);
      const accountId = values[offset + 1] === null ? undefined : String(values[offset + 1]);
      const aggregateType = String(values[offset + (isReceipt ? 2 : 3)]);
      const aggregateId = String(values[offset + (isReceipt ? 3 : 4)]);
      const consumerOperation = String(values[offset + (isReceipt ? 4 : 5)]);
      const idempotencyKey = String(values[offset + (isReceipt ? 5 : 6)]);
      const payload = values[offset + (isReceipt ? 6 : 7)];
      const key = this.workItemKey(consumerOperation, idempotencyKey);

      if (this.workItemKeys.has(key)) {
        return { rows: [] };
      }

      this.workItemKeys.set(key, workItemId);
      this.workItems.set(workItemId, {
        accountId,
        aggregateId,
        aggregateType,
        attempts: isReceipt ? 1 : 0,
        consumerOperation,
        idempotencyKey,
        payload,
        state: isReceipt ? "leased" : "pending",
        stateVersion: 0
      });
      return { rows: [{ work_item_id: workItemId }] };
    }

    if (statement.startsWith("SELECT aggregate_id::text")) {
      const workItemId = this.workItemKeys.get(this.workItemKey(values[0], values[1]));
      const item = workItemId === undefined ? undefined : this.workItems.get(workItemId);
      return {
        rows:
          item === undefined
            ? []
            : [{ aggregate_id: item.aggregateId, aggregate_type: item.aggregateType, payload: item.payload }]
      };
    }

    if (statement.startsWith("SELECT work_item_id::text AS work_item_id")) {
      const workItemId = this.workItemKeys.get(this.workItemKey(values[0], values[1]));
      const item = workItemId === undefined ? undefined : this.workItems.get(workItemId);
      return { rows: item === undefined ? [] : [{ work_item_id: workItemId, payload: item.payload }] };
    }

    if (statement.startsWith("SELECT account_id::text AS account_id")) {
      const records = statement.includes("FROM publication") ? this.publications : this.workItems;
      const item = records.get(String(values[0]));
      return {
        rows:
          item === undefined
            ? []
            : [{
                account_id: item.accountId,
                state: item.state,
                state_version: String(item.stateVersion)
              }]
      };
    }

    if (statement.startsWith("UPDATE work_item SET state = 'completed'")) {
      const item = this.workItems.get(String(values[0]));
      if (item !== undefined) {
        item.state = "completed";
        item.stateVersion = (item.stateVersion ?? 0) + 1;
      }
      return { rows: [] };
    }

    if (statement.startsWith("UPDATE work_item SET state = $1")) {
      const item = this.workItems.get(String(values[3]));
      if (
        item === undefined ||
        item.accountId !== values[4] ||
        item.state !== values[5] ||
        item.stateVersion !== values[6]
      ) {
        return { rows: [] };
      }
      item.state = String(values[0]);
      item.stateVersion = (item.stateVersion ?? 0) + 1;
      return { rows: [{ state_version: String(item.stateVersion) }] };
    }

    if (statement.startsWith("UPDATE work_item SET attempts")) {
      const item = this.workItems.get(String(values[0]));
      if (item !== undefined) {
        item.attempts += 1;
      }
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO activity_log")) {
      this.activities.push({
        accountId: values[1],
        aggregateId: values[3],
        activityType: values[4],
        causationId: values[15],
        correlationId: values[14],
        stateFrom: values[7],
        stateTo: values[8]
      });
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO selection_decision")) {
      if (!this.offers.has(String(values[2]))) {
        throw this.postgres("23503");
      }
      this.selections.set(String(values[0]), {
        accountId: String(values[1]),
        aggregateId: String(values[0]),
        aggregateType: "selection_decision",
        attempts: 0,
        state: String(values[8]),
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO product")) {
      this.products.add(String(values[0]));
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO offer")) {
      if (!this.products.has(String(values[1]))) {
        throw this.postgres("23503");
      }
      this.offers.add(String(values[0]));
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO content_unit")) {
      const selection = this.selections.get(String(values[1]));
      if (
        selection === undefined ||
        selection.accountId !== values[2] ||
        selection.aggregateType !== "selection_decision"
      ) {
        throw this.postgres("23503");
      }
      this.contentUnits.set(String(values[0]), {
        accountId: String(values[2]),
        aggregateId: String(values[0]),
        aggregateType: "content_unit",
        attempts: 0,
        state: String(values[7]),
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO content_version")) {
      const content = this.contentUnits.get(String(values[1]));
      if (content === undefined || content.accountId !== values[2]) {
        throw this.postgres("23503");
      }
      this.contentVersions.set(String(values[0]), {
        accountId: String(values[2]),
        aggregateId: String(values[0]),
        aggregateType: "content_version",
        attempts: 0,
        state: String(values[5]),
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO publication")) {
      const account = this.accounts.get(String(values[1]));
      const contentVersion = this.contentVersions.get(String(values[2]));
      if (
        account === undefined ||
        contentVersion === undefined ||
        contentVersion.accountId !== values[1] ||
        account.platform !== values[3]
      ) {
        throw this.postgres("23503");
      }
      this.publications.set(String(values[0]), {
        accountId: String(values[1]),
        aggregateId: String(values[0]),
        aggregateType: "publication",
        attempts: 0,
        platform: String(values[3]),
        state: String(values[6]),
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("UPDATE publication SET state")) {
      const publication = this.publications.get(String(values[1]));
      if (
        publication === undefined ||
        publication.accountId !== values[2] ||
        publication.state !== values[3] ||
        publication.stateVersion !== values[4]
      ) {
        return { rows: [] };
      }
      publication.state = String(values[0]);
      publication.stateVersion = (publication.stateVersion ?? 0) + 1;
      return { rows: [{ state_version: String(publication.stateVersion) }] };
    }

    if (statement.startsWith("INSERT INTO performance_observation")) {
      const publicationId = values[2] === null ? undefined : String(values[2]);
      const publication = publicationId === undefined ? undefined : this.publications.get(publicationId);
      if (publication !== undefined && publication.accountId !== values[1]) {
        throw this.postgres("23503");
      }
      this.performance.set(String(values[0]), {
        accountId: String(values[1]),
        aggregateId: String(values[0]),
        aggregateType: "performance_observation",
        attempts: 0
      });
      return { rows: [] };
    }

    throw new Error("Unexpected test query: " + statement);
  }
}

function uuid(value: number): string {
  return "00000000-0000-4000-8000-" + String(value).padStart(12, "0");
}

function context(accountId: string, idempotencyKey: string): CommandContext {
  return {
    accountId,
    actorReference: "operator-1",
    actorType: "human",
    causationId: uuid(91),
    correlationId: uuid(90),
    idempotencyKey,
    policyVersion: "policy-v1",
    requestId: "request_1234"
  };
}

function createFixture() {
  const database = new TestDatabase();
  const accountId = uuid(1);
  const offerId = uuid(2);
  database.addAccount(accountId);
  database.addOffer(offerId);
  return { accountId, commands: createApplicationCommands(database), database, offerId };
}

describe("F5-F8 application foundation", () => {
  it("makes selection writes transaction-safe and idempotent", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const input = {
      confidence: 0.9,
      context: context(accountId, "selection-1"),
      contextSnapshotReference: "snapshot://selection/1",
      offerId,
      rubricVersion: "rubric-v1",
      score: 10,
      selectionCycleKey: "cycle-1",
      selectionId: uuid(3),
      state: "selected"
    };

    expect(await commands.selection.create(input)).toMatchObject({ replayed: false });
    expect(
      await commands.selection.create({
        ...input,
        context: { ...input.context, requestId: "request_retry_5678" }
      })
    ).toMatchObject({ replayed: true });
    expect(database.selections).toHaveLength(1);
    expect(database.activities).toHaveLength(1);

    await expect(
      commands.selection.create({ ...input, score: 11 })
    ).rejects.toMatchObject({ code: "idempotency_conflict" });

    await expect(
      commands.selection.create({
        ...input,
        context: context(accountId, "selection-missing-offer"),
        offerId: uuid(44),
        selectionId: uuid(45)
      })
    ).rejects.toMatchObject({ code: "ownership_error" });
    expect(
      [...database.workItems.values()].some((item) => item.idempotencyKey === "selection-missing-offer")
    ).toBe(false);
  });

  it("enforces publication account ownership, expected state, and expected version", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const contentId = uuid(10);
    const versionId = uuid(11);
    const publicationId = uuid(12);
    const baseContext = context(accountId, "selection-content");

    await commands.selection.create({
      confidence: 1,
      context: baseContext,
      contextSnapshotReference: "snapshot://selection",
      offerId,
      rubricVersion: "v1",
      score: 1,
      selectionCycleKey: "cycle-content",
      selectionId: uuid(9),
      state: "selected"
    });
    await commands.content.createUnit({
      accountId,
      context: context(accountId, "content-unit"),
      contentId,
      lifecycleState: "planned",
      offerId,
      selectionId: uuid(9),
      variantKey: "primary"
    });
    await commands.content.createVersion({
      accountId,
      contentId,
      contentVersionId: versionId,
      context: context(accountId, "content-version"),
      contextSnapshotReference: "snapshot://content",
      productionMode: "assisted",
      stage: "script",
      status: "publishable",
      versionNumber: 1
    });
    await commands.publication.create({
      accountId,
      contentVersionId: versionId,
      context: context(accountId, "publication"),
      mode: "assisted",
      platform: "platform-a",
      publicationId,
      publishInstanceKey: "instance-1",
      state: "planned"
    });

    await commands.publication.transition({
      context: context(accountId, "publication-ready"),
      contextSnapshotReference: "snapshot://publication",
      expectedState: "planned",
      expectedVersion: 0,
      publicationId,
      targetState: "ready_to_publish"
    });
    expect(database.publications.get(publicationId)).toMatchObject({
      state: "ready_to_publish",
      stateVersion: 1
    });

    await expect(
      commands.publication.transition({
        context: context(uuid(99), "wrong-account"),
        contextSnapshotReference: "snapshot://publication",
        expectedState: "ready_to_publish",
        expectedVersion: 1,
        publicationId,
        targetState: "publishing"
      })
    ).rejects.toMatchObject({ code: "ownership_error" });
    await expect(
      commands.publication.transition({
        context: context(accountId, "wrong-state"),
        contextSnapshotReference: "snapshot://publication",
        expectedState: "planned",
        expectedVersion: 1,
        publicationId,
        targetState: "publishing"
      })
    ).rejects.toMatchObject({ code: "state_conflict" });
    await expect(
      commands.publication.transition({
        context: context(accountId, "wrong-version"),
        contextSnapshotReference: "snapshot://publication",
        expectedState: "ready_to_publish",
        expectedVersion: 0,
        publicationId,
        targetState: "publishing"
      })
    ).rejects.toMatchObject({ code: "concurrency_conflict" });
  });

  it("creates durable retry and reconciliation paths without blind retry", async () => {
    const { accountId, commands, database } = createFixture();
    let workItemId = "";
    await database.withTransaction(async (transaction) => {
      const result = await createWorkflowHandoff(transaction, {
        aggregateId: uuid(20),
        aggregateType: "publication",
        context: context(accountId, "handoff-create"),
        contextSnapshotReference: "snapshot://handoff",
        eventType: "PostPublished",
        idempotencyKey: "handoff-1"
      });
      workItemId = result.workItemId;
    });

    await commands.workItem.lease({
      context: context(accountId, "lease-1"),
      expectedState: "pending",
      expectedVersion: 0,
      workItemId
    });
    expect(database.workItems.get(workItemId)).toMatchObject({
      attempts: 1,
      state: "leased",
      stateVersion: 1
    });

    await commands.workItem.fail({
      context: context(accountId, "unknown-outcome"),
      expectedState: "leased",
      expectedVersion: 1,
      failureClass: "outcome_unknown",
      workItemId
    });
    expect(database.workItems.get(workItemId)).toMatchObject({
      state: "awaiting_human",
      stateVersion: 2
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.reconciliation"
      )
    ).toBe(true);

    await expect(
      commands.workItem.fail({
        context: context(accountId, "retry-without-time"),
        expectedState: "awaiting_human",
        expectedVersion: 2,
        failureClass: "retryable",
        workItemId
      })
    ).rejects.toMatchObject({ code: "validation_error" });
  });

  it("keeps workflow contracts versioned, scoped, and correlation-aware", async () => {
    const contract = createWorkflowContract({
      account_id: uuid(1),
      aggregate_id: uuid(2),
      aggregate_type: "publication",
      causation_id: uuid(3),
      context_snapshot_reference: "snapshot://publication/1",
      correlation_id: uuid(4),
      event_id: uuid(5),
      event_type: "PostPublished",
      idempotency_key: "event-1",
      occurred_at: "2026-09-17T00:00:00.000Z",
      policy_version: "policy-v1",
      schema_version: workflowSchemaVersion
    });
    expect(contract).toMatchObject({
      account_id: uuid(1),
      causation_id: uuid(3),
      correlation_id: uuid(4),
      schema_version: 1
    });

    expect(() =>
      createWorkflowContract({ ...contract, schema_version: workflowSchemaVersion + 1 })
    ).toThrow("The workflow schema version is not supported.");
    expect(() => validateCommandContext({})).toThrow("context.accountId must be a UUID.");
  });

  it("replays the first durable workflow contract for an identical handoff", async () => {
    const { accountId, database } = createFixture();
    const input = {
      aggregateId: uuid(61),
      aggregateType: "publication",
      context: context(accountId, "workflow-handoff-command"),
      contextSnapshotReference: "snapshot://workflow/61",
      eventType: "PostPublished",
      idempotencyKey: "workflow-handoff-61"
    };

    const first = await database.withTransaction((transaction) =>
      createWorkflowHandoff(transaction, input)
    );
    const replay = await database.withTransaction((transaction) =>
      createWorkflowHandoff(transaction, input)
    );

    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({
      replayed: true,
      workItemId: first.workItemId,
      contract: { event_id: first.contract.event_id, occurred_at: first.contract.occurred_at }
    });
  });

  it("runs the F8 vertical slice through persistence commands and audit handoffs", async () => {
    const database = new TestDatabase();
    const commands = createApplicationCommands(database);
    const accountId = uuid(29);
    const productId = uuid(28);
    const offerId = uuid(27);
    const selectionId = uuid(30);
    const contentId = uuid(31);
    const contentVersionId = uuid(32);
    const publicationId = uuid(33);
    const observationId = uuid(34);

    await runVerticalSlice(commands, {
      account: {
        automationMode: "assisted",
        context: context(accountId, "slice-account"),
        externalAccountReference: "slice-account-reference",
        maturity: "new",
        platform: "platform-a",
        policyVersion: "policy-v1",
        status: "active"
      },
      product: {
        context: context(accountId, "slice-product"),
        lifecycleState: "eligible",
        name: "Slice Product",
        productId
      },
      offer: {
        context: context(accountId, "slice-offer"),
        externalOfferId: "slice-offer",
        lifecycleState: "active",
        merchantOrProgram: "slice-program",
        offerId,
        productId
      },
      selection: {
        confidence: 0.8,
        context: context(accountId, "slice-selection"),
        contextSnapshotReference: "snapshot://selection/slice",
        offerId,
        rubricVersion: "rubric-v1",
        score: 5,
        selectionCycleKey: "slice-cycle",
        selectionId,
        state: "selected"
      },
      contentUnit: {
        accountId,
        context: context(accountId, "slice-content-unit"),
        contentId,
        lifecycleState: "planned",
        offerId,
        selectionId,
        variantKey: "slice"
      },
      contentVersion: {
        accountId,
        contentId,
        contentVersionId,
        context: context(accountId, "slice-content-version"),
        contextSnapshotReference: "snapshot://content/slice",
        productionMode: "assisted",
        stage: "script",
        status: "publishable",
        versionNumber: 1
      },
      publication: {
        accountId,
        contentVersionId,
        context: context(accountId, "slice-publication"),
        mode: "assisted",
        platform: "platform-a",
        publicationId,
        publishInstanceKey: "slice-instance",
        state: "planned"
      },
      publicationTransitions: [
        {
          context: context(accountId, "slice-transition-1"),
          contextSnapshotReference: "snapshot://publication/slice",
          expectedState: "planned",
          expectedVersion: 0,
          publicationId,
          targetState: "ready_to_publish"
        },
        {
          context: context(accountId, "slice-transition-2"),
          contextSnapshotReference: "snapshot://publication/slice",
          expectedState: "ready_to_publish",
          expectedVersion: 1,
          publicationId,
          targetState: "publishing"
        },
        {
          context: context(accountId, "slice-transition-3"),
          contextSnapshotReference: "snapshot://publication/slice",
          expectedState: "publishing",
          expectedVersion: 2,
          publicationId,
          targetState: "published"
        },
        {
          context: context(accountId, "slice-transition-4"),
          contextSnapshotReference: "snapshot://publication/slice",
          expectedState: "published",
          expectedVersion: 3,
          publicationId,
          targetState: "tracking"
        }
      ],
      performance: {
        accountId,
        attributionQuality: "medium",
        context: context(accountId, "slice-performance"),
        contextSnapshotReference: "snapshot://performance/slice",
        metricName: "views",
        metricObservationId: observationId,
        metricUnit: "count",
        metricValue: 100,
        observationSource: "test_adapter",
        observedAt: "2026-09-17T00:00:00.000Z",
        publicationId,
        revision: 1,
        subjectId: publicationId,
        subjectType: "publication",
        windowEndedAt: "2026-09-17T01:00:00.000Z",
        windowStartedAt: "2026-09-17T00:00:00.000Z"
      }
    });

    expect(database.accounts.has(accountId)).toBe(true);
    expect(database.products.has(productId)).toBe(true);
    expect(database.offers.has(offerId)).toBe(true);
    expect(database.publications.get(publicationId)).toMatchObject({
      state: "tracking",
      stateVersion: 4
    });
    expect(database.performance.has(observationId)).toBe(true);
    expect(database.activities.length).toBeGreaterThanOrEqual(8);
    expect(
      database.activities.every((activity) => activity.correlationId === uuid(90))
    ).toBe(true);
  });
});
