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
  assetManifest?: unknown;
  attempts: number;
  confidence?: number;
  contentId?: string;
  attributionQuality?: string;
  metricName?: string;
  metricValue?: number;
  publicationId?: string;
  recordType?: string;
  revision?: number;
  windowEndedAt?: string;
  windowStartedAt?: string;
  consumerOperation?: string;
  idempotencyKey?: string;
  mode?: string;
  payload?: unknown;
  platform?: string;
  score?: number;
  state?: string;
  stateVersion?: number;
};

class TestDatabase implements ApplicationDatabase {
  readonly accounts = new Map<string, { platform: string; status: string }>();
  readonly activities: Array<Record<string, unknown>> = [];
  readonly contentUnits = new Map<string, StoredRecord>();
  readonly contentVersions = new Map<string, StoredRecord>();
  readonly offers = new Set<string>();
  readonly offerSubjects = new Map<
    string,
    { externalOfferId: string | null; merchantOrProgram: string; productId: string; productName: string }
  >();
  readonly performance = new Map<string, StoredRecord>();
  readonly learningRecords = new Map<string, StoredRecord>();
  readonly products = new Set<string>();
  readonly publications = new Map<string, StoredRecord>();
  readonly researchObservations = new Map<string, StoredRecord>();
  readonly selections = new Map<string, StoredRecord>();
  readonly workItems = new Map<string, StoredRecord>();
  readonly workItemKeys = new Map<string, string>();

  addAccount(accountId: string, platform = "platform-a", status = "active"): void {
    this.accounts.set(accountId, { platform, status });
  }

  addOffer(offerId: string): void {
    this.offers.add(offerId);
    this.offerSubjects.set(offerId, {
      externalOfferId: "manual-offer-" + offerId.slice(-4),
      merchantOrProgram: "manual-program",
      productId: uuid(80),
      productName: "Manual Product"
    });
  }

  addPerformanceObservation(input: {
    accountId: string;
    attributionQuality: "unknown" | "low" | "medium" | "high";
    metricName: string;
    metricObservationId: string;
    metricValue: number;
    publicationId: string;
    revision: number;
    windowEndedAt: string;
    windowStartedAt: string;
  }): void {
    this.performance.set(input.metricObservationId, {
      accountId: input.accountId,
      aggregateId: input.metricObservationId,
      aggregateType: "performance_observation",
      attempts: 0,
      attributionQuality: input.attributionQuality,
      metricName: input.metricName,
      metricValue: input.metricValue,
      publicationId: input.publicationId,
      revision: input.revision,
      windowEndedAt: input.windowEndedAt,
      windowStartedAt: input.windowStartedAt
    });
  }

  async withTransaction<T>(operation: (executor: ApplicationTransaction) => Promise<T>): Promise<T> {
    const snapshot = structuredClone({
      activities: this.activities,
      contentUnits: [...this.contentUnits],
      contentVersions: [...this.contentVersions],
      learningRecords: [...this.learningRecords],
      offerSubjects: [...this.offerSubjects],
      performance: [...this.performance],
      products: [...this.products],
      publications: [...this.publications],
      researchObservations: [...this.researchObservations],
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
      this.restore(this.learningRecords, snapshot.learningRecords);
      this.restore(this.offerSubjects, snapshot.offerSubjects);
      this.restore(this.performance, snapshot.performance);
      this.products.clear();
      for (const productId of snapshot.products) {
        this.products.add(productId);
      }
      this.restore(this.publications, snapshot.publications);
      this.restore(this.researchObservations, snapshot.researchObservations);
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

    if (statement.startsWith("SELECT p.product_id::text AS product_id")) {
      const subject = this.offerSubjects.get(String(values[0]));
      return {
        rows:
          subject === undefined
            ? []
            : [{
                external_offer_id: subject.externalOfferId,
                merchant_or_program: subject.merchantOrProgram,
                offer_id: String(values[0]),
                product_id: subject.productId,
                product_name: subject.productName
              }]
      };
    }

    if (statement.startsWith("SELECT observation_id::text AS observation_id FROM research_observation")) {
      const observationIds = values[1] as string[];
      return {
        rows: observationIds
          .filter((observationId) => this.researchObservations.get(observationId)?.accountId === values[0])
          .map((observationId) => ({ observation_id: observationId }))
      };
    }

    if (statement.startsWith("SELECT content_id::text AS content_id, status FROM content_version")) {
      const version = this.contentVersions.get(String(values[0]));
      return {
        rows:
          version === undefined || version.accountId !== values[1]
            ? []
            : [{ content_id: version.contentId, status: version.state }]
      };
    }

    if (statement.startsWith("SELECT account_id::text AS account_id, status, state_version::text AS state_version FROM content_version")) {
      const version = this.contentVersions.get(String(values[0]));
      return {
        rows:
          version === undefined
            ? []
            : [{ account_id: version.accountId, status: version.state, state_version: String(version.stateVersion) }]
      };
    }

    if (statement.startsWith("SELECT cv.account_id::text AS account_id, cv.status, cv.asset_manifest, a.platform")) {
      const version = this.contentVersions.get(String(values[0]));
      const account = version === undefined ? undefined : this.accounts.get(String(version.accountId));
      return {
        rows:
          version === undefined || account === undefined
            ? []
            : [{
                account_id: version.accountId,
                asset_manifest: version.assetManifest ?? "[]",
                platform: account.platform,
                status: version.state
              }]
      };
    }

    if (statement.startsWith("SELECT account_id::text AS account_id, mode, state, state_version::text AS state_version FROM publication")) {
      const publication = this.publications.get(String(values[0]));
      return {
        rows:
          publication === undefined
            ? []
            : [{
                account_id: publication.accountId,
                mode: publication.mode,
                state: publication.state,
                state_version: String(publication.stateVersion)
              }]
      };
    }

    if (statement.startsWith("SELECT account_id::text AS account_id, state FROM publication")) {
      const publication = this.publications.get(String(values[0]));
      return {
        rows:
          publication === undefined
            ? []
            : [{ account_id: publication.accountId, state: publication.state }]
      };
    }

    if (statement.startsWith("SELECT metric_observation_id::text AS metric_observation_id")) {
      const observationIds = values[0] as string[];
      return {
        rows: observationIds
          .map((observationId) => this.performance.get(observationId))
          .filter((observation): observation is StoredRecord => observation?.accountId === values[1])
          .map((observation) => ({
            attribution_quality: observation.attributionQuality,
            metric_name: observation.metricName,
            metric_observation_id: observation.aggregateId,
            metric_value: String(observation.metricValue),
            publication_id: observation.publicationId,
            revision: observation.revision,
            window_ended_at: observation.windowEndedAt,
            window_started_at: observation.windowStartedAt
          }))
      };
    }

    if (statement.startsWith("SELECT learning_id::text AS learning_id, record_type, confidence::text AS confidence")) {
      const learningIds = values[0] as string[];
      return {
        rows: learningIds
          .map((learningId) => this.learningRecords.get(learningId))
          .filter((record): record is StoredRecord => record?.accountId === values[1])
          .map((record) => ({
            confidence: String(record.confidence),
            learning_id: record.aggregateId,
            record_type: record.recordType
          }))
      };
    }

    if (statement.startsWith("SELECT account_id::text AS account_id, record_type, status, state_version::text AS state_version FROM learning_record")) {
      const learning = this.learningRecords.get(String(values[0]));
      return {
        rows:
          learning === undefined
            ? []
            : [{
                account_id: learning.accountId,
                record_type: learning.recordType,
                state: learning.state,
                state_version: String(learning.stateVersion),
                status: learning.state
              }]
      };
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
      const records = statement.includes("FROM publication")
        ? this.publications
        : statement.includes("FROM selection_decision")
          ? this.selections
          : this.workItems;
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

    if (statement.startsWith("SELECT attempts FROM work_item")) {
      const item = this.workItems.get(String(values[0]));
      return {
        rows:
          item === undefined || item.accountId !== values[1]
            ? []
            : [{ attempts: item.attempts }]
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
        confidence: values[11],
        correlationId: values[14],
        inputReference: values[12],
        outputReference: values[13],
        policyVersion: values[10],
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
        confidence: values[7] === null ? undefined : Number(values[7]),
        payload: values[6],
        score: values[4] === null ? undefined : Number(values[4]),
        state: String(values[8]),
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("INSERT INTO research_observation")) {
      this.researchObservations.set(String(values[0]), {
        accountId: String(values[1]),
        aggregateId: String(values[0]),
        aggregateType: "research_observation",
        attempts: 0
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
      this.offerSubjects.set(String(values[0]), {
        externalOfferId: values[3] === null ? null : String(values[3]),
        merchantOrProgram: String(values[2]),
        productId: String(values[1]),
        productName: "Product " + String(values[1]).slice(-4)
      });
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
        state: statement.includes("'script_ready'") ? "script_ready" : String(values[7]),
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
        assetManifest: statement.includes("'awaiting_publish_policy_review'") ? values[6] : values[7],
        contentId: String(values[1]),
        state: statement.includes("'ready_for_production'")
          ? "ready_for_production"
          : statement.includes("'awaiting_publish_policy_review'")
            ? "awaiting_publish_policy_review"
            : String(values[5]),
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
        mode: statement.includes("'assisted'") ? "assisted" : String(values[5]),
        platform: String(values[3]),
        state: statement.includes("'planned'") ? "planned" : String(values[6]),
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("UPDATE content_version SET status = $1")) {
      const version = this.contentVersions.get(String(values[1]));
      if (
        version === undefined ||
        version.accountId !== values[2] ||
        version.state !== values[3] ||
        version.stateVersion !== values[4]
      ) {
        return { rows: [] };
      }
      version.state = String(values[0]);
      version.stateVersion = (version.stateVersion ?? 0) + 1;
      return { rows: [{ state_version: String(version.stateVersion) }] };
    }

    if (statement.startsWith("UPDATE publication SET state = $1, external_post_id")) {
      const publication = this.publications.get(String(values[5]));
      if (
        publication === undefined ||
        publication.accountId !== values[6] ||
        publication.state !== values[7] ||
        publication.stateVersion !== values[8]
      ) {
        return { rows: [] };
      }
      publication.state = String(values[0]);
      publication.stateVersion = (publication.stateVersion ?? 0) + 1;
      return { rows: [{ state_version: String(publication.stateVersion) }] };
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

    if (statement.startsWith("UPDATE selection_decision SET state")) {
      const selection = this.selections.get(String(values[3]));
      if (
        selection === undefined ||
        selection.accountId !== values[4] ||
        selection.state !== values[5] ||
        selection.stateVersion !== values[6]
      ) {
        return { rows: [] };
      }
      selection.state = String(values[0]);
      selection.stateVersion = (selection.stateVersion ?? 0) + 1;
      return { rows: [{ state_version: String(selection.stateVersion) }] };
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

    if (statement.startsWith("INSERT INTO learning_record")) {
      const recordType = statement.includes("'derived_metric'")
        ? "derived_metric"
        : statement.includes("'pattern'")
          ? "pattern"
          : statement.includes("'hypothesis'")
            ? "hypothesis"
            : "recommendation";
      const state = recordType === "derived_metric"
        ? "derived"
        : recordType === "pattern"
          ? "descriptive"
          : recordType === "hypothesis"
            ? "proposed"
            : "awaiting_human_review";
      this.learningRecords.set(String(values[0]), {
        accountId: String(values[1]),
        aggregateId: String(values[0]),
        aggregateType: "learning_record",
        attempts: 0,
        confidence: Number(values[5]),
        payload: values[2],
        recordType,
        state,
        stateVersion: 0
      });
      return { rows: [] };
    }

    if (statement.startsWith("UPDATE learning_record SET record_type = CASE")) {
      const learning = this.learningRecords.get(String(values[4]));
      if (
        learning === undefined ||
        learning.accountId !== values[5] ||
        learning.recordType !== "recommendation" ||
        learning.state !== values[6] ||
        learning.stateVersion !== values[7]
      ) {
        return { rows: [] };
      }
      if (values[0] === true) {
        learning.recordType = "validated_rule";
      }
      learning.state = String(values[1]);
      learning.stateVersion = (learning.stateVersion ?? 0) + 1;
      return { rows: [{ state_version: String(learning.stateVersion) }] };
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

  it("records a structured manual research observation in account scope", async () => {
    const { accountId, commands, database } = createFixture();
    const input = {
      accountId,
      context: context(accountId, "research-observation-1"),
      externalReference: "manual-row-1",
      mappingConfidence: 0.75,
      observationId: uuid(70),
      observedAt: "2026-09-18T00:00:00.000Z",
      rawReference: { imported_by: "operator" },
      sourceType: "manual_import"
    };

    expect(await commands.research.recordObservation(input)).toMatchObject({ replayed: false });
    expect(
      await commands.research.recordObservation({
        ...input,
        context: { ...input.context, requestId: "manual-import-retry" }
      })
    ).toMatchObject({ replayed: true });
    expect(database.researchObservations.get(input.observationId)).toMatchObject({
      accountId,
      aggregateType: "research_observation"
    });

    await expect(
      commands.research.recordObservation({
        ...input,
        context: context(accountId, "research-observation-invalid"),
        observationId: uuid(71),
        mappingConfidence: 2
      })
    ).rejects.toMatchObject({ code: "validation_error" });
  });

  it("persists a reproducible opportunity scorecard and accepts only one concurrent review", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const selectionId = uuid(73);
    await commands.research.recordObservation({
      accountId,
      context: context(accountId, "opportunity-research-1"),
      externalReference: "manual-market-row-73",
      observationId: uuid(70),
      observedAt: "2026-09-18T00:00:00.000Z",
      rawReference: { imported_by: "operator" },
      sourceType: "manual_import"
    });
    const input = {
      context: context(accountId, "opportunity-evaluation-1"),
      contextSnapshotReference: "snapshot://research/73",
      evidence: {
        contentabilityScore: 80,
        demandScore: 90,
        economicsScore: 70,
        eligibility: "eligible" as const,
        evidenceReferences: [{ observationId: uuid(70), source_type: "manual_import" }],
        momentumScore: 80,
        observedAt: new Date().toISOString(),
        persistenceScore: 90,
        rating: 4.5,
        reviewCount: 100,
        riskLevel: "high" as const,
        saturationScore: 20,
        trendScore: 70
      },
      offerId,
      selectionCycleKey: "opportunity-cycle-1",
      selectionId
    };

    expect(await commands.selection.evaluateCandidate(input)).toMatchObject({ replayed: false });
    expect(
      await commands.selection.evaluateCandidate({
        ...input,
        context: { ...input.context, requestId: "evaluation-retry" }
      })
    ).toMatchObject({ replayed: true });
    expect(database.selections.get(selectionId)).toMatchObject({
      accountId,
      confidence: 1,
      score: 82.9,
      state: "evaluated",
      stateVersion: 0
    });

    const storedScorecard = JSON.parse(String(database.selections.get(selectionId)?.payload));
    expect(storedScorecard[0]).toMatchObject({
      policy: { version: "opportunity-v1" },
      type: "opportunity_selection_scorecard"
    });
    const approvalItem = [...database.workItems.values()].find(
      (item) => item.consumerOperation === "workflow.approval.SelectionReview"
    );
    const approvalPayload = JSON.parse(String(approvalItem?.payload));
    expect(approvalPayload.body.approval).toMatchObject({
      product: { name: "Manual Product" },
      risk_and_eligibility: { eligibility: "eligible", riskLevel: "high" },
      selection_state_version: 0,
      selection_score: 82.9
    });
    const creationAudit = database.activities.find(
      (activity) => activity.activityType === "selection.created"
    );
    expect(JSON.parse(String(creationAudit?.inputReference))).toMatchObject({
      rubric_version: "opportunity-v1"
    });

    await commands.selection.transition({
      context: context(accountId, "opportunity-approval-1"),
      contextSnapshotReference: "snapshot://research/73",
      expectedState: "evaluated",
      expectedVersion: 0,
      reviewerReference: "telegram:operator-1",
      selectionId,
      targetState: "selected"
    });
    expect(database.selections.get(selectionId)).toMatchObject({ state: "selected", stateVersion: 1 });

    await expect(
      commands.selection.transition({
        context: context(accountId, "opportunity-approval-concurrent"),
        contextSnapshotReference: "snapshot://research/73",
        expectedState: "evaluated",
        expectedVersion: 0,
        reviewerReference: "telegram:operator-2",
        selectionId,
        targetState: "selected"
      })
    ).rejects.toMatchObject({ code: "state_conflict" });
    await expect(
      commands.selection.transition({
        context: context(uuid(99), "opportunity-approval-wrong-account"),
        contextSnapshotReference: "snapshot://research/73",
        expectedState: "selected",
        expectedVersion: 1,
        reviewerReference: "telegram:operator-2",
        selectionId,
        targetState: "consumed"
      })
    ).rejects.toMatchObject({ code: "ownership_error" });

    await commands.selection.evaluateCandidate({
      ...input,
      context: context(accountId, "opportunity-evaluation-blocked"),
      evidence: { ...input.evidence, eligibility: "ineligible" },
      selectionCycleKey: "opportunity-cycle-blocked",
      selectionId: uuid(74)
    });
    expect(database.selections.get(uuid(74))).toMatchObject({
      confidence: undefined,
      score: undefined,
      state: "blocked"
    });

    await commands.selection.evaluateCandidate({
      ...input,
      context: context(accountId, "opportunity-evaluation-revision"),
      selectionCycleKey: "opportunity-cycle-revision",
      selectionId: uuid(75)
    });
    expect(database.selections).toHaveLength(3);
  });

  it("routes evaluated selections through durable human review before handoff", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const selectionId = uuid(72);

    await commands.selection.create({
      confidence: 0.6,
      context: context(accountId, "selection-review-create"),
      contextSnapshotReference: "snapshot://selection/72",
      offerId,
      requiresHumanReview: true,
      rubricVersion: "rubric-v1",
      score: 7,
      selectionCycleKey: "cycle-review",
      selectionId,
      state: "evaluated"
    });

    expect(database.selections.get(selectionId)).toMatchObject({
      accountId,
      state: "evaluated",
      stateVersion: 0
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.approval.SelectionReview" && item.accountId === accountId
      )
    ).toBe(true);

    await commands.selection.transition({
      context: context(accountId, "selection-review-approve"),
      contextSnapshotReference: "snapshot://selection/72",
      expectedState: "evaluated",
      expectedVersion: 0,
      reviewerReference: "operator-1",
      selectionId,
      targetState: "selected"
    });

    expect(database.selections.get(selectionId)).toMatchObject({
      state: "selected",
      stateVersion: 1
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.SelectionApproved" && item.accountId === accountId
      )
    ).toBe(true);

    await expect(
      commands.selection.transition({
        context: context(uuid(99), "selection-review-wrong-account"),
        contextSnapshotReference: "snapshot://selection/72",
        expectedState: "selected",
        expectedVersion: 1,
        reviewerReference: "operator-2",
        selectionId,
        targetState: "consumed"
      })
    ).rejects.toMatchObject({ code: "ownership_error" });
  });

  it("keeps an assisted content package immutable, scoped, and awaiting policy review", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const selectionId = uuid(76);
    const contentId = uuid(77);
    const packageVersionId = uuid(78);
    const producedVersionId = uuid(79);
    await commands.selection.create({
      confidence: 0.9,
      context: context(accountId, "content-package-selection"),
      contextSnapshotReference: "snapshot://selection/content-package",
      offerId,
      rubricVersion: "opportunity-v1",
      score: 80,
      selectionCycleKey: "content-package-cycle",
      selectionId,
      state: "selected"
    });

    const packageInput = {
      accountId,
      approvalResult: "human_approved",
      audienceSnapshot: { scope: "account" },
      brief: { objective: "assisted draft" },
      contentFeatures: { angle: "problem-solution", intendedFormat: "short_video" },
      contentId,
      contentVersionId: packageVersionId,
      context: context(accountId, "content-package-create"),
      contextSnapshotReference: "snapshot://content-package/1",
      offerId,
      policySnapshot: { version: "draft-policy" },
      productionMode: "assisted" as const,
      requiredDisclosures: [],
      scriptData: { body: "structured manual draft" },
      selectionId,
      variantKey: "primary",
      versionNumber: 1
    };

    expect(await commands.content.createPackage(packageInput)).toMatchObject({ replayed: false });
    expect(
      await commands.content.createPackage({
        ...packageInput,
        context: { ...packageInput.context, requestId: "content-package-retry" }
      })
    ).toMatchObject({ replayed: true });
    expect(database.contentUnits.get(contentId)).toMatchObject({ accountId, state: "script_ready" });
    expect(database.contentVersions.get(packageVersionId)).toMatchObject({
      accountId,
      contentId,
      state: "ready_for_production"
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.ContentReadyForProduction"
      )
    ).toBe(true);
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.production.ContentProduction" && item.accountId === accountId
      )
    ).toBe(true);

    const productionInput = {
      accountId,
      approvalResult: "operator_recorded",
      assetManifest: [{
        byteSize: 1024,
        contentType: "video/mp4",
        rightsReference: "operator-record:1",
        sha256: "a".repeat(64),
        sourceType: "assisted_production" as const,
        storageKey: "accounts/1/content/77/final.mp4"
      }],
      contentId,
      contentVersionId: producedVersionId,
      context: context(accountId, "content-production-record"),
      contextSnapshotReference: "snapshot://production/1",
      productionMode: "assisted" as const,
      productionValidation: { asset_checksum_verified: true },
      sourceContentVersionId: packageVersionId,
      versionNumber: 2
    };
    expect(await commands.content.recordProduction(productionInput)).toMatchObject({ replayed: false });
    expect(database.contentVersions.get(producedVersionId)).toMatchObject({
      accountId,
      contentId,
      state: "awaiting_publish_policy_review"
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.ContentPublishable"
      )
    ).toBe(false);

    await expect(
      commands.content.recordProduction({
        ...productionInput,
        contentVersionId: packageVersionId,
        context: context(accountId, "content-production-overwrite")
      })
    ).rejects.toMatchObject({ code: "validation_error" });
    await expect(
      commands.content.recordProduction({
        ...productionInput,
        assetManifest: [{ ...productionInput.assetManifest[0], storageKey: "https://storage.example/final.mp4" }],
        contentVersionId: uuid(82),
        context: context(accountId, "content-production-url")
      })
    ).rejects.toMatchObject({ code: "validation_error" });

    const otherAccountId = uuid(83);
    database.addAccount(otherAccountId);
    await expect(
      commands.content.recordProduction({
        ...productionInput,
        accountId: otherAccountId,
        contentVersionId: uuid(84),
        context: context(otherAccountId, "content-production-wrong-account")
      })
    ).rejects.toMatchObject({ code: "ownership_error" });
  });

  it("requires human publishing review, assisted confirmation, and reconciliation before post handoff", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const selectionId = uuid(85);
    const contentId = uuid(86);
    const scriptVersionId = uuid(87);
    const producedVersionId = uuid(88);
    const publicationId = uuid(89);
    const reconciledPublicationId = uuid(90);

    await commands.selection.create({
      confidence: 0.9,
      context: context(accountId, "f13-selection"),
      contextSnapshotReference: "snapshot://f13/selection",
      offerId,
      rubricVersion: "opportunity-v1",
      score: 85,
      selectionCycleKey: "f13-selection-cycle",
      selectionId,
      state: "selected"
    });
    await commands.content.createPackage({
      accountId,
      approvalResult: "human_approved",
      audienceSnapshot: { scope: "account" },
      brief: { objective: "publishing verification" },
      contentId,
      contentVersionId: scriptVersionId,
      context: context(accountId, "f13-package"),
      contextSnapshotReference: "snapshot://f13/package",
      offerId,
      policySnapshot: { version: "unfinalized-policy" },
      productionMode: "assisted",
      requiredDisclosures: [],
      scriptData: { body: "operator-authored" },
      selectionId,
      variantKey: "primary",
      versionNumber: 1
    });
    await commands.content.recordProduction({
      accountId,
      approvalResult: "operator_recorded",
      assetManifest: [{
        byteSize: 2048,
        contentType: "video/mp4",
        sha256: "c".repeat(64),
        sourceType: "assisted_production",
        storageKey: "accounts/1/content/f13/output.mp4"
      }],
      contentId,
      contentVersionId: producedVersionId,
      context: context(accountId, "f13-production"),
      contextSnapshotReference: "snapshot://f13/production",
      productionMode: "assisted",
      productionValidation: { checksum_verified: true },
      sourceContentVersionId: scriptVersionId,
      versionNumber: 2
    });

    await expect(
      commands.publication.createAssisted({
        accountId,
        contentVersionId: producedVersionId,
        context: context(accountId, "f13-before-review"),
        contextSnapshotReference: "snapshot://f13/publish",
        platform: "platform-a",
        publicationId,
        publishInstanceKey: "f13-before-review"
      })
    ).rejects.toMatchObject({ code: "business_blocked" });

    await commands.content.reviewForPublishing({
      accountId,
      context: { ...context(accountId, "f13-policy-review"), actorReference: "telegram:operator-1" },
      contentVersionId: producedVersionId,
      contextSnapshotReference: "snapshot://f13/policy",
      decision: "approved",
      expectedStatus: "awaiting_publish_policy_review",
      expectedVersion: 0,
      reviewEvidence: { checklist_version: "operator-provided" },
      reviewerReference: "telegram:operator-1"
    });
    expect(database.contentVersions.get(producedVersionId)).toMatchObject({
      state: "publishable",
      stateVersion: 1
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.ContentPublishable"
      )
    ).toBe(true);

    await commands.publication.createAssisted({
      accountId,
      contentVersionId: producedVersionId,
      context: context(accountId, "f13-publication-intent"),
      contextSnapshotReference: "snapshot://f13/publish",
      platform: "platform-a",
      publicationId,
      publishInstanceKey: "f13-primary"
    });
    expect(database.publications.get(publicationId)).toMatchObject({
      mode: "assisted",
      state: "planned",
      stateVersion: 0
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.publishing.AssistedManualConfirmation"
      )
    ).toBe(true);
    await commands.publication.transition({
      context: context(accountId, "f13-publication-ready"),
      contextSnapshotReference: "snapshot://f13/publish",
      expectedState: "planned",
      expectedVersion: 0,
      publicationId,
      targetState: "ready_to_publish"
    });
    await commands.publication.transition({
      context: context(accountId, "f13-publication-awaiting"),
      contextSnapshotReference: "snapshot://f13/publish",
      expectedState: "ready_to_publish",
      expectedVersion: 1,
      publicationId,
      targetState: "awaiting_human_action"
    });
    await commands.publication.confirmAssisted({
      accountId,
      confirmationEvidence: { manually_confirmed: true },
      context: { ...context(accountId, "f13-publication-confirm"), actorReference: "telegram:operator-1" },
      contextSnapshotReference: "snapshot://f13/publish",
      expectedState: "awaiting_human_action",
      expectedVersion: 2,
      externalPostId: "manual-post-1",
      publicationId,
      publishedAt: "2026-09-18T12:00:00.000Z",
      reviewerReference: "telegram:operator-1"
    });
    expect(database.publications.get(publicationId)).toMatchObject({ state: "published", stateVersion: 3 });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.PostPublished" && item.aggregateId === publicationId
      )
    ).toBe(true);

    await commands.publication.createAssisted({
      accountId,
      contentVersionId: producedVersionId,
      context: context(accountId, "f13-reconcile-intent"),
      contextSnapshotReference: "snapshot://f13/reconcile",
      platform: "platform-a",
      publicationId: reconciledPublicationId,
      publishInstanceKey: "f13-reconcile"
    });
    await commands.publication.transition({
      context: context(accountId, "f13-reconcile-ready"),
      contextSnapshotReference: "snapshot://f13/reconcile",
      expectedState: "planned",
      expectedVersion: 0,
      publicationId: reconciledPublicationId,
      targetState: "ready_to_publish"
    });
    await commands.publication.transition({
      context: context(accountId, "f13-reconcile-publishing"),
      contextSnapshotReference: "snapshot://f13/reconcile",
      expectedState: "ready_to_publish",
      expectedVersion: 1,
      publicationId: reconciledPublicationId,
      targetState: "publishing"
    });
    await commands.publication.transition({
      context: context(accountId, "f13-reconcile-unknown"),
      contextSnapshotReference: "snapshot://f13/reconcile",
      expectedState: "publishing",
      expectedVersion: 2,
      publicationId: reconciledPublicationId,
      targetState: "outcome_unknown"
    });
    await expect(
      commands.publication.transition({
        context: context(accountId, "f13-reconcile-blind-retry"),
        contextSnapshotReference: "snapshot://f13/reconcile",
        expectedState: "outcome_unknown",
        expectedVersion: 3,
        publicationId: reconciledPublicationId,
        targetState: "publishing"
      })
    ).rejects.toMatchObject({ code: "reconcile_required" });
    await commands.publication.reconcileAssisted({
      accountId,
      context: { ...context(accountId, "f13-reconcile-confirm"), actorReference: "telegram:operator-1" },
      contextSnapshotReference: "snapshot://f13/reconcile",
      expectedState: "outcome_unknown",
      expectedVersion: 3,
      externalPostId: "reconciled-post-1",
      publicationId: reconciledPublicationId,
      reconciliationEvidence: { external_lookup: "matched" },
      reviewerReference: "telegram:operator-1",
      targetState: "published",
      verifiedAt: "2026-09-18T12:05:00.000Z"
    });
    expect(database.publications.get(reconciledPublicationId)).toMatchObject({
      state: "published",
      stateVersion: 4
    });
  });

  it("imports observed manual metrics without fabricating unavailable values", async () => {
    const { accountId, commands, database, offerId } = createFixture();
    const selectionId = uuid(92);
    const contentId = uuid(93);
    const contentVersionId = uuid(94);
    const publicationId = uuid(95);
    const observationId = uuid(96);
    await commands.selection.create({
      confidence: 0.8,
      context: context(accountId, "f14-selection"),
      contextSnapshotReference: "snapshot://f14/selection",
      offerId,
      rubricVersion: "opportunity-v1",
      score: 80,
      selectionCycleKey: "f14-selection-cycle",
      selectionId,
      state: "selected"
    });
    await commands.content.createUnit({
      accountId,
      context: context(accountId, "f14-content"),
      contentId,
      lifecycleState: "publishable",
      offerId,
      selectionId,
      variantKey: "primary"
    });
    await commands.content.createVersion({
      accountId,
      contentId,
      contentVersionId,
      context: context(accountId, "f14-content-version"),
      contextSnapshotReference: "snapshot://f14/content",
      productionMode: "assisted",
      stage: "production",
      status: "publishable",
      versionNumber: 1
    });
    await commands.publication.create({
      accountId,
      contentVersionId,
      context: context(accountId, "f14-publication"),
      mode: "assisted",
      platform: "platform-a",
      publicationId,
      publishInstanceKey: "f14-published",
      state: "published"
    });

    const observedInput = {
      accountId,
      attributionQuality: "medium" as const,
      availability: "observed" as const,
      context: context(accountId, "f14-observed"),
      contextSnapshotReference: "snapshot://f14/performance",
      metricName: "views",
      metricObservationId: observationId,
      metricUnit: "count",
      metricValue: 100,
      observedAt: "2026-09-18T12:10:00.000Z",
      publicationId,
      rawReference: { imported_by: "operator", source_row: "1" },
      revision: 1,
      windowEndedAt: "2026-09-18T12:00:00.000Z",
      windowStartedAt: "2026-09-18T11:00:00.000Z"
    };
    expect(await commands.performance.importManual(observedInput)).toMatchObject({ replayed: false });
    expect(
      await commands.performance.importManual({
        ...observedInput,
        context: { ...observedInput.context, requestId: "f14-observed-retry" }
      })
    ).toMatchObject({ replayed: true });
    expect(database.performance.get(observationId)).toMatchObject({ accountId });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.PerformanceWindowReady"
      )
    ).toBe(true);

    const unavailableId = uuid(97);
    await commands.performance.importManual({
      ...observedInput,
      availability: "unavailable",
      context: context(accountId, "f14-unavailable"),
      metricObservationId: unavailableId,
      metricValue: undefined
    });
    expect(database.performance.has(unavailableId)).toBe(false);
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.performance.DataQualityReview" && item.accountId === accountId
      )
    ).toBe(true);

    await expect(
      commands.performance.importManual({
        ...observedInput,
        attributionQuality: "high",
        context: context(accountId, "f14-high-without-evidence"),
        metricObservationId: uuid(98)
      })
    ).rejects.toMatchObject({ code: "validation_error" });
    const otherAccountId = uuid(99);
    database.addAccount(otherAccountId);
    await expect(
      commands.performance.importManual({
        ...observedInput,
        accountId: otherAccountId,
        context: context(otherAccountId, "f14-wrong-account"),
        metricObservationId: uuid(100)
      })
    ).rejects.toMatchObject({ code: "ownership_error" });
  });

  it("keeps rule-based learning descriptive until a human approves an expiring rule", async () => {
    const { accountId, commands, database } = createFixture();
    const publicationId = uuid(101);
    const numeratorId = uuid(102);
    const denominatorId = uuid(103);
    const derivedMetricId = uuid(104);
    const patternId = uuid(105);
    const hypothesisId = uuid(106);
    const recommendationId = uuid(107);
    database.addPerformanceObservation({
      accountId,
      attributionQuality: "medium",
      metricName: "clicks",
      metricObservationId: numeratorId,
      metricValue: 12,
      publicationId,
      revision: 1,
      windowEndedAt: "2026-09-18T12:00:00.000Z",
      windowStartedAt: "2026-09-18T11:00:00.000Z"
    });
    database.addPerformanceObservation({
      accountId,
      attributionQuality: "medium",
      metricName: "views",
      metricObservationId: denominatorId,
      metricValue: 100,
      publicationId,
      revision: 1,
      windowEndedAt: "2026-09-18T12:00:00.000Z",
      windowStartedAt: "2026-09-18T11:00:00.000Z"
    });
    const derivedInput = {
      accountId,
      context: context(accountId, "f15-derived"),
      contextSnapshotReference: "snapshot://f15/derived",
      denominatorObservationId: denominatorId,
      derivedMetricId,
      formulaVersion: "ratio-v1",
      metricName: "click_through_rate",
      metricUnit: "ratio",
      numeratorObservationId: numeratorId,
      ownerReference: "operator-1"
    };
    expect(await commands.learning.createDerivedRatio(derivedInput)).toMatchObject({ replayed: false });
    expect(
      await commands.learning.createDerivedRatio({
        ...derivedInput,
        context: { ...derivedInput.context, requestId: "f15-derived-retry" }
      })
    ).toMatchObject({ replayed: true });
    expect(database.learningRecords.get(derivedMetricId)).toMatchObject({
      accountId,
      confidence: 0.75,
      recordType: "derived_metric",
      state: "derived"
    });

    await commands.learning.createPattern({
      accountId,
      context: context(accountId, "f15-pattern"),
      contextSnapshotReference: "snapshot://f15/pattern",
      derivedMetricIds: [derivedMetricId],
      ownerReference: "operator-1",
      pattern: { observation: "clicks relative to views in one measured window" },
      patternId,
      patternVersion: "pattern-v1"
    });
    expect(database.learningRecords.get(patternId)).toMatchObject({
      recordType: "pattern",
      state: "descriptive"
    });
    expect(JSON.parse(String(database.learningRecords.get(patternId)?.payload))).toEqual([
      { pattern: expect.objectContaining({ claim_type: "descriptive_non_causal" }) }
    ]);

    await commands.learning.createHypothesis({
      accountId,
      context: context(accountId, "f15-hypothesis"),
      contextSnapshotReference: "snapshot://f15/hypothesis",
      hypothesis: { proposal: "test the descriptive pattern with a future cohort" },
      hypothesisId,
      hypothesisVersion: "hypothesis-v1",
      ownerReference: "operator-1",
      patternIds: [patternId]
    });
    expect(database.learningRecords.get(hypothesisId)).toMatchObject({
      recordType: "hypothesis",
      state: "proposed"
    });
    expect(JSON.parse(String(database.learningRecords.get(hypothesisId)?.payload))).toEqual([
      { hypothesis: expect.objectContaining({ causality_status: "unvalidated" }) }
    ]);

    const recommendationInput = {
      accountId,
      context: context(accountId, "f15-recommendation"),
      contextSnapshotReference: "snapshot://f15/recommendation",
      hypothesisIds: [hypothesisId],
      ownerReference: "operator-1",
      recommendation: { action: "consider_this_pattern", scope: "account" },
      recommendationId,
      ruleVersion: "recommendation-v1"
    };
    await commands.learning.createRecommendation(recommendationInput);
    expect(database.learningRecords.get(recommendationId)).toMatchObject({
      recordType: "recommendation",
      state: "awaiting_human_review",
      stateVersion: 0
    });
    expect(JSON.parse(String(database.learningRecords.get(recommendationId)?.payload))).toEqual([
      { recommendation: expect.objectContaining({ claim_type: "descriptive_non_causal" }) }
    ]);

    await expect(
      commands.learning.reviewRecommendation({
        accountId,
        context: context(accountId, "f15-automated-review"),
        contextSnapshotReference: "snapshot://f15/review",
        decision: "approved",
        expectedStatus: "awaiting_human_review",
        expectedVersion: 0,
        expiresAt: "2027-01-01T00:00:00.000Z",
        learningId: recommendationId,
        reviewEvidence: { checklist: "complete" },
        reviewerReference: "telegram:operator-1"
      })
    ).rejects.toMatchObject({ code: "business_blocked" });

    await commands.learning.reviewRecommendation({
      accountId,
      context: { ...context(accountId, "f15-human-review"), actorReference: "telegram:operator-1" },
      contextSnapshotReference: "snapshot://f15/review",
      decision: "approved",
      expectedStatus: "awaiting_human_review",
      expectedVersion: 0,
      expiresAt: "2027-01-01T00:00:00.000Z",
      learningId: recommendationId,
      reviewEvidence: { checklist: "complete" },
      reviewerReference: "telegram:operator-1"
    });
    expect(database.learningRecords.get(recommendationId)).toMatchObject({
      recordType: "validated_rule",
      state: "active",
      stateVersion: 1
    });
    expect(
      [...database.workItems.values()].some(
        (item) => item.consumerOperation === "workflow.handoff.LearningApproved" && item.aggregateId === recommendationId
      )
    ).toBe(true);

    const otherAccountId = uuid(108);
    database.addAccount(otherAccountId);
    await expect(
      commands.learning.createDerivedRatio({
        ...derivedInput,
        accountId: otherAccountId,
        context: context(otherAccountId, "f15-wrong-account"),
        derivedMetricId: uuid(109)
      })
    ).rejects.toMatchObject({ code: "ownership_error" });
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
