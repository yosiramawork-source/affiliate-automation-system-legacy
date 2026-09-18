import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";
import { createDurableWorkItem } from "./durable-work-item.js";

type AttributionQuality = "unknown" | "low" | "medium" | "high";
type ObservationAvailability = "observed" | "unavailable";

export interface ImportManualPerformanceInput {
  accountId: string;
  attributionEvidence?: Record<string, unknown>;
  attributionQuality: AttributionQuality;
  availability: ObservationAvailability;
  context: CommandContext;
  contextSnapshotReference: string;
  metricName: string;
  metricObservationId: string;
  metricUnit: string;
  metricValue?: number;
  observedAt: string;
  publicationId: string;
  rawReference: Record<string, unknown>;
  revision: number;
  windowEndedAt: string;
  windowStartedAt: string;
}

interface PublicationForPerformance {
  account_id: unknown;
  state: unknown;
}

function requireNonEmptyString(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw applicationError("validation_error", field + " is required.");
  }
}

function requireNonEmptyObject(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).length === 0) {
    throw applicationError("validation_error", field + " must not be empty.");
  }
}

function requireTimestamp(value: unknown, field: string): asserts value is string {
  requireNonEmptyString(value, field);
  if (Number.isNaN(Date.parse(value))) {
    throw applicationError("validation_error", field + " must be an ISO timestamp.");
  }
}

function assertAttribution(input: ImportManualPerformanceInput): void {
  if (!(["unknown", "low", "medium", "high"] as string[]).includes(input.attributionQuality)) {
    throw applicationError("validation_error", "The attribution quality is not supported.");
  }
  if (input.attributionQuality === "high") {
    requireNonEmptyObject(input.attributionEvidence, "attributionEvidence");
  }
}

function assertObservation(input: ImportManualPerformanceInput): void {
  if (input.accountId !== input.context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the performance account.");
  }
  if (input.availability !== "observed" && input.availability !== "unavailable") {
    throw applicationError("validation_error", "The performance availability is not supported.");
  }
  if (!Number.isInteger(input.revision) || input.revision < 1) {
    throw applicationError("validation_error", "The performance revision must be positive.");
  }
  requireNonEmptyString(input.metricName, "metricName");
  requireNonEmptyString(input.metricUnit, "metricUnit");
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyObject(input.rawReference, "rawReference");
  requireTimestamp(input.windowStartedAt, "windowStartedAt");
  requireTimestamp(input.windowEndedAt, "windowEndedAt");
  requireTimestamp(input.observedAt, "observedAt");
  if (Date.parse(input.windowStartedAt) > Date.parse(input.windowEndedAt)) {
    throw applicationError("validation_error", "The performance window is invalid.");
  }
  if (input.availability === "observed" && (typeof input.metricValue !== "number" || !Number.isFinite(input.metricValue))) {
    throw applicationError("validation_error", "An observed metric requires a finite metricValue.");
  }
  if (input.availability === "unavailable" && input.metricValue !== undefined) {
    throw applicationError("validation_error", "An unavailable metric must not fabricate a metricValue.");
  }
  assertAttribution(input);
}

async function ensureTrackablePublication(
  transaction: ApplicationTransaction,
  publicationId: string,
  accountId: string
): Promise<void> {
  const result = await transaction.query(
    "SELECT account_id::text AS account_id, state FROM publication WHERE publication_id = $1 FOR UPDATE",
    [publicationId]
  );
  const publication = result.rows[0] as unknown as PublicationForPerformance | undefined;
  if (typeof publication?.account_id !== "string" || typeof publication.state !== "string") {
    throw applicationError("not_found", "The publication was not found.");
  }
  if (publication.account_id !== accountId) {
    throw applicationError("ownership_error", "The publication belongs to another account.");
  }
  if (publication.state !== "published" && publication.state !== "tracking") {
    throw applicationError("business_blocked", "Performance can be imported only for a published publication.");
  }
}

export async function importManualPerformance(
  database: ApplicationDatabase,
  input: ImportManualPerformanceInput
) {
  assertObservation(input);
  const aggregateType = input.availability === "observed" ? "performance_observation" : "performance_window";

  return executeIdempotentCommand(database, {
    aggregateId: input.metricObservationId,
    aggregateType,
    context: input.context,
    operationName: "performance.manual_import",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      await ensureTrackablePublication(transaction, input.publicationId, input.accountId);

      if (input.availability === "unavailable") {
        await recordActivity(transaction, input.context, {
          activityType: "performance_window.unavailable",
          aggregateId: input.metricObservationId,
          aggregateType: "performance_window",
          inputReference: {
            metric_name: input.metricName,
            publication_id: input.publicationId,
            revision: input.revision,
            window_ended_at: input.windowEndedAt,
            window_started_at: input.windowStartedAt
          },
          outputReference: {
            attribution_quality: input.attributionQuality,
            raw_reference: input.rawReference
          },
          stateTo: "awaiting_data"
        });
        await createDurableWorkItem(transaction, {
          accountId: input.accountId,
          aggregateId: input.metricObservationId,
          aggregateType: "performance_window",
          causationId: input.context.causationId,
          consumerOrOperation: "workflow.performance.DataQualityReview",
          correlationId: input.context.correlationId,
          idempotencyKey: input.context.idempotencyKey + ":data-quality",
          itemType: "data_quality",
          payload: {
            metric_name: input.metricName,
            publication_id: input.publicationId,
            reason: "unavailable",
            revision: input.revision
          },
          policyVersion: input.context.policyVersion
        });
        return;
      }

      await transaction.query(
        "INSERT INTO performance_observation (" +
          "metric_observation_id, account_id, publication_id, subject_type, subject_id, observation_source, " +
          "metric_name, metric_value, metric_unit, window_started_at, window_ended_at, observed_at, revision, " +
          "attribution_quality, raw_reference" +
          ") VALUES ($1, $2, $3, 'publication', $3, 'manual_import', $4, $5, $6, $7::timestamptz, " +
          "$8::timestamptz, $9::timestamptz, $10, $11, $12::jsonb)",
        [
          input.metricObservationId,
          input.accountId,
          input.publicationId,
          input.metricName,
          input.metricValue,
          input.metricUnit,
          input.windowStartedAt,
          input.windowEndedAt,
          input.observedAt,
          input.revision,
          input.attributionQuality,
          JSON.stringify(input.rawReference)
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "performance_observation.manual_imported",
        aggregateId: input.metricObservationId,
        aggregateType: "performance_observation",
        inputReference: {
          attribution_evidence: input.attributionEvidence ?? null,
          metric_name: input.metricName,
          publication_id: input.publicationId,
          revision: input.revision,
          window_ended_at: input.windowEndedAt,
          window_started_at: input.windowStartedAt
        },
        outputReference: {
          attribution_quality: input.attributionQuality,
          availability: "observed"
        }
      });
      await createWorkflowHandoff(transaction, {
        aggregateId: input.metricObservationId,
        aggregateType: "performance_observation",
        context: input.context,
        contextSnapshotReference: input.contextSnapshotReference,
        eventType: "PerformanceWindowReady",
        idempotencyKey: input.context.idempotencyKey + ":handoff"
      });
    }
  });
}
