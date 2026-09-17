import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";

export interface RecordPerformanceObservationInput {
  accountId: string;
  attributionQuality: "unknown" | "low" | "medium" | "high";
  context: CommandContext;
  contextSnapshotReference: string;
  metricName: string;
  metricObservationId: string;
  metricUnit: string;
  metricValue: number;
  observationSource: string;
  observedAt: string;
  offerId?: string;
  publicationId?: string;
  revision: number;
  subjectId: string;
  subjectType: "account" | "offer" | "publication";
  windowEndedAt: string;
  windowStartedAt: string;
}

function assertSubject(input: RecordPerformanceObservationInput): void {
  if (input.context.accountId !== input.accountId) {
    throw applicationError("ownership_error", "The command account does not match the observation account.");
  }

  if (!Number.isFinite(input.metricValue) || !Number.isInteger(input.revision) || input.revision < 1) {
    throw applicationError("validation_error", "The metric value or revision is invalid.");
  }

  if (
    (input.subjectType === "account" &&
      (input.subjectId !== input.accountId || input.offerId !== undefined || input.publicationId !== undefined)) ||
    (input.subjectType === "offer" &&
      (input.subjectId !== input.offerId || input.offerId === undefined || input.publicationId !== undefined)) ||
    (input.subjectType === "publication" &&
      (input.subjectId !== input.publicationId || input.publicationId === undefined || input.offerId !== undefined))
  ) {
    throw applicationError("validation_error", "The metric subject does not match its references.");
  }
}

export async function recordPerformanceObservation(
  database: ApplicationDatabase,
  input: RecordPerformanceObservationInput
) {
  assertSubject(input);

  return executeIdempotentCommand(database, {
    aggregateId: input.metricObservationId,
    aggregateType: "performance_observation",
    context: input.context,
    operationName: "performance_observation.record",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO performance_observation (" +
          "metric_observation_id, account_id, publication_id, offer_id, subject_type, subject_id, " +
          "observation_source, metric_name, metric_value, metric_unit, window_started_at, window_ended_at, " +
          "observed_at, revision, attribution_quality" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, " +
          "$12::timestamptz, $13::timestamptz, $14, $15)",
        [
          input.metricObservationId,
          input.accountId,
          input.publicationId ?? null,
          input.offerId ?? null,
          input.subjectType,
          input.subjectId,
          input.observationSource,
          input.metricName,
          input.metricValue,
          input.metricUnit,
          input.windowStartedAt,
          input.windowEndedAt,
          input.observedAt,
          input.revision,
          input.attributionQuality
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "performance_observation.recorded",
        aggregateId: input.metricObservationId,
        aggregateType: "performance_observation",
        inputReference: { subject_id: input.subjectId, metric_name: input.metricName },
        outputReference: { revision: input.revision }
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
