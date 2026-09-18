import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase, ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";

type AttributionQuality = "unknown" | "low" | "medium" | "high";
type LearningReviewDecision = "approved" | "rejected";

export interface CreateDerivedRatioMetricInput {
  accountId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  denominatorObservationId: string;
  derivedMetricId: string;
  formulaVersion: string;
  metricName: string;
  metricUnit: string;
  numeratorObservationId: string;
  ownerReference: string;
}

export interface CreateDescriptiveRecommendationInput {
  accountId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  hypothesisIds: string[];
  ownerReference: string;
  recommendation: Record<string, unknown>;
  recommendationId: string;
  ruleVersion: string;
}

export interface CreateDescriptivePatternInput {
  accountId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  derivedMetricIds: string[];
  ownerReference: string;
  pattern: Record<string, unknown>;
  patternId: string;
  patternVersion: string;
}

export interface CreateHypothesisInput {
  accountId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  hypothesis: Record<string, unknown>;
  hypothesisId: string;
  hypothesisVersion: string;
  ownerReference: string;
  patternIds: string[];
}

export interface ReviewLearningRecommendationInput {
  accountId: string;
  context: CommandContext;
  contextSnapshotReference: string;
  decision: LearningReviewDecision;
  expectedStatus: "awaiting_human_review";
  expectedVersion: number;
  expiresAt?: string;
  learningId: string;
  reviewEvidence: Record<string, unknown>;
  reviewerReference: string;
}

interface PerformanceEvidenceRow {
  attribution_quality: unknown;
  metric_name: unknown;
  metric_observation_id: unknown;
  metric_value: unknown;
  publication_id: unknown;
  revision: unknown;
  window_ended_at: unknown;
  window_started_at: unknown;
}

interface LearningEvidenceRow {
  confidence: unknown;
  learning_id: unknown;
  record_type: unknown;
}

interface LearningForReview {
  account_id: unknown;
  record_type: unknown;
  state_version: unknown;
  status: unknown;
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

function requireIsoTimestamp(value: unknown, field: string): asserts value is string {
  requireNonEmptyString(value, field);
  if (Number.isNaN(Date.parse(value))) {
    throw applicationError("validation_error", field + " must be an ISO timestamp.");
  }
}

function readNumeric(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readVersion(value: unknown): number | undefined {
  const parsed = readNumeric(value);
  return parsed !== undefined && Number.isInteger(parsed) ? parsed : undefined;
}

function evidenceConfidence(quality: AttributionQuality): number {
  switch (quality) {
    case "high":
      return 1;
    case "medium":
      return 0.75;
    case "low":
      return 0.5;
    case "unknown":
      return 0.25;
  }
}

function assertAccountContext(accountId: string, context: CommandContext): void {
  if (accountId !== context.accountId) {
    throw applicationError("ownership_error", "The command account does not match the learning account.");
  }
}

function assertHumanReviewer(context: CommandContext, reviewerReference: string): void {
  if (context.actorType !== "human" || context.actorReference !== reviewerReference) {
    throw applicationError("business_blocked", "Learning approval requires the named human reviewer.");
  }
}

async function loadPerformanceEvidence(
  transaction: ApplicationTransaction,
  input: CreateDerivedRatioMetricInput
): Promise<[PerformanceEvidenceRow, PerformanceEvidenceRow]> {
  const ids = [input.numeratorObservationId, input.denominatorObservationId];
  if (ids[0] === ids[1]) {
    throw applicationError("validation_error", "A derived ratio requires two different observations.");
  }
  const result = await transaction.query(
    "SELECT metric_observation_id::text AS metric_observation_id, publication_id::text AS publication_id, " +
      "metric_name, metric_value::text AS metric_value, revision, attribution_quality, " +
      "window_started_at::text AS window_started_at, window_ended_at::text AS window_ended_at " +
      "FROM performance_observation WHERE metric_observation_id = ANY($1::uuid[]) AND account_id = $2",
    [ids, input.accountId]
  );
  if (result.rows.length !== 2) {
    throw applicationError("ownership_error", "The performance evidence is not available in this account.");
  }
  const rows = result.rows as unknown as PerformanceEvidenceRow[];
  const numerator = rows.find((row) => row.metric_observation_id === input.numeratorObservationId);
  const denominator = rows.find((row) => row.metric_observation_id === input.denominatorObservationId);
  if (numerator === undefined || denominator === undefined) {
    throw applicationError("ownership_error", "The performance evidence is not available in this account.");
  }
  if (
    numerator.publication_id !== denominator.publication_id ||
    numerator.window_started_at !== denominator.window_started_at ||
    numerator.window_ended_at !== denominator.window_ended_at
  ) {
    throw applicationError("validation_error", "A derived ratio requires evidence from one publication window.");
  }
  const qualityIsValid = (quality: unknown): quality is AttributionQuality =>
    typeof quality === "string" && ["unknown", "low", "medium", "high"].includes(quality);
  if (!qualityIsValid(numerator.attribution_quality) || !qualityIsValid(denominator.attribution_quality)) {
    throw applicationError("validation_error", "The performance evidence attribution quality is invalid.");
  }
  const denominatorValue = readNumeric(denominator.metric_value);
  if (denominatorValue === undefined || denominatorValue <= 0) {
    throw applicationError("business_blocked", "A ratio cannot be derived from a zero or unavailable denominator.");
  }
  if (readNumeric(numerator.metric_value) === undefined) {
    throw applicationError("business_blocked", "A ratio cannot be derived from unavailable numerator evidence.");
  }

  return [numerator, denominator];
}

async function loadLearningEvidence(
  transaction: ApplicationTransaction,
  accountId: string,
  learningIds: string[],
  expectedRecordType: string,
  field: string
): Promise<LearningEvidenceRow[]> {
  if (!Array.isArray(learningIds) || learningIds.length === 0 || new Set(learningIds).size !== learningIds.length) {
    throw applicationError("validation_error", field + " must contain unique records.");
  }
  const result = await transaction.query(
    "SELECT learning_id::text AS learning_id, record_type, confidence::text AS confidence " +
      "FROM learning_record WHERE learning_id = ANY($1::uuid[]) AND account_id = $2",
    [learningIds, accountId]
  );
  if (result.rows.length !== learningIds.length) {
    throw applicationError("ownership_error", "The learning evidence is not available in this account.");
  }
  const rows = result.rows as unknown as LearningEvidenceRow[];
  if (rows.some((row) => row.record_type !== expectedRecordType || readNumeric(row.confidence) === undefined)) {
    throw applicationError("validation_error", field + " must contain " + expectedRecordType + " records only.");
  }

  return rows;
}

async function lockLearningRecord(
  transaction: ApplicationTransaction,
  learningId: string,
  accountId: string
): Promise<{ recordType: string; status: string; stateVersion: number }> {
  const result = await transaction.query(
    "SELECT account_id::text AS account_id, record_type, status, state_version::text AS state_version " +
      "FROM learning_record WHERE learning_id = $1 FOR UPDATE",
    [learningId]
  );
  const row = result.rows[0] as unknown as LearningForReview | undefined;
  const owner = typeof row?.account_id === "string" ? row.account_id : undefined;
  const recordType = typeof row?.record_type === "string" ? row.record_type : undefined;
  const status = typeof row?.status === "string" ? row.status : undefined;
  const stateVersion = readVersion(row?.state_version);
  if (owner === undefined || recordType === undefined || status === undefined || stateVersion === undefined) {
    throw applicationError("not_found", "The learning record was not found.");
  }
  if (owner !== accountId) {
    throw applicationError("ownership_error", "The learning record belongs to another account.");
  }

  return { recordType, status, stateVersion };
}

export async function createDerivedRatioMetric(
  database: ApplicationDatabase,
  input: CreateDerivedRatioMetricInput
) {
  assertAccountContext(input.accountId, input.context);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyString(input.formulaVersion, "formulaVersion");
  requireNonEmptyString(input.metricName, "metricName");
  requireNonEmptyString(input.metricUnit, "metricUnit");
  requireNonEmptyString(input.ownerReference, "ownerReference");

  return executeIdempotentCommand(database, {
    aggregateId: input.derivedMetricId,
    aggregateType: "learning_record",
    context: input.context,
    operationName: "learning.derived_ratio.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      const [numerator, denominator] = await loadPerformanceEvidence(transaction, input);
      const numeratorValue = readNumeric(numerator.metric_value) as number;
      const denominatorValue = readNumeric(denominator.metric_value) as number;
      const confidence = Math.min(
        evidenceConfidence(numerator.attribution_quality as AttributionQuality),
        evidenceConfidence(denominator.attribution_quality as AttributionQuality)
      );
      const value = numeratorValue / denominatorValue;
      const evidenceReferences = [numerator, denominator].map((row) => ({
        attribution_quality: row.attribution_quality,
        metric_name: row.metric_name,
        observation_id: row.metric_observation_id,
        observed_revision: row.revision
      }));
      const subjectReferences = [{
        derived_metric: {
          evidence_completeness_confidence: confidence,
          formula: "ratio",
          metric_name: input.metricName,
          metric_unit: input.metricUnit,
          publication_id: numerator.publication_id,
          value
        }
      }];
      await transaction.query(
        "INSERT INTO learning_record (" +
          "learning_id, account_id, record_type, scope_type, subject_references, formula_or_rule_version, " +
          "evidence_references, confidence, status, owner_reference" +
          ") VALUES ($1, $2, 'derived_metric', 'account', $3::jsonb, $4, $5::jsonb, $6, 'derived', $7)",
        [
          input.derivedMetricId,
          input.accountId,
          JSON.stringify(subjectReferences),
          input.formulaVersion,
          JSON.stringify(evidenceReferences),
          confidence,
          input.ownerReference
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "learning.derived_ratio.created",
        aggregateId: input.derivedMetricId,
        aggregateType: "learning_record",
        inputReference: {
          denominator_observation_id: input.denominatorObservationId,
          numerator_observation_id: input.numeratorObservationId
        },
        outputReference: {
          evidence_completeness_confidence: confidence,
          metric_name: input.metricName,
          value
        }
      });
    }
  });
}

export async function createDescriptivePattern(
  database: ApplicationDatabase,
  input: CreateDescriptivePatternInput
) {
  assertAccountContext(input.accountId, input.context);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyString(input.ownerReference, "ownerReference");
  requireNonEmptyString(input.patternVersion, "patternVersion");
  requireNonEmptyObject(input.pattern, "pattern");

  return executeIdempotentCommand(database, {
    aggregateId: input.patternId,
    aggregateType: "learning_record",
    context: input.context,
    operationName: "learning.pattern.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      const evidence = await loadLearningEvidence(
        transaction,
        input.accountId,
        input.derivedMetricIds,
        "derived_metric",
        "derivedMetricIds"
      );
      const confidence = Math.min(...evidence.map((row) => readNumeric(row.confidence) as number));
      await transaction.query(
        "INSERT INTO learning_record (" +
          "learning_id, account_id, record_type, scope_type, subject_references, formula_or_rule_version, " +
          "evidence_references, confidence, status, owner_reference" +
          ") VALUES ($1, $2, 'pattern', 'account', $3::jsonb, $4, $5::jsonb, $6, 'descriptive', $7)",
        [
          input.patternId,
          input.accountId,
          JSON.stringify([{ pattern: { ...input.pattern, claim_type: "descriptive_non_causal" } }]),
          input.patternVersion,
          JSON.stringify(evidence.map((row) => ({ learning_id: row.learning_id, record_type: row.record_type }))),
          confidence,
          input.ownerReference
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "learning.pattern.created",
        aggregateId: input.patternId,
        aggregateType: "learning_record",
        inputReference: { derived_metric_ids: input.derivedMetricIds },
        outputReference: {
          claim_type: "descriptive_non_causal",
          evidence_completeness_confidence: confidence
        },
        stateTo: "descriptive"
      });
    }
  });
}

export async function createHypothesis(
  database: ApplicationDatabase,
  input: CreateHypothesisInput
) {
  assertAccountContext(input.accountId, input.context);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyString(input.ownerReference, "ownerReference");
  requireNonEmptyString(input.hypothesisVersion, "hypothesisVersion");
  requireNonEmptyObject(input.hypothesis, "hypothesis");

  return executeIdempotentCommand(database, {
    aggregateId: input.hypothesisId,
    aggregateType: "learning_record",
    context: input.context,
    operationName: "learning.hypothesis.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      const evidence = await loadLearningEvidence(
        transaction,
        input.accountId,
        input.patternIds,
        "pattern",
        "patternIds"
      );
      const confidence = Math.min(...evidence.map((row) => readNumeric(row.confidence) as number));
      await transaction.query(
        "INSERT INTO learning_record (" +
          "learning_id, account_id, record_type, scope_type, subject_references, formula_or_rule_version, " +
          "evidence_references, confidence, status, owner_reference" +
          ") VALUES ($1, $2, 'hypothesis', 'account', $3::jsonb, $4, $5::jsonb, $6, 'proposed', $7)",
        [
          input.hypothesisId,
          input.accountId,
          JSON.stringify([{ hypothesis: { ...input.hypothesis, causality_status: "unvalidated" } }]),
          input.hypothesisVersion,
          JSON.stringify(evidence.map((row) => ({ learning_id: row.learning_id, record_type: row.record_type }))),
          confidence,
          input.ownerReference
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "learning.hypothesis.created",
        aggregateId: input.hypothesisId,
        aggregateType: "learning_record",
        inputReference: { pattern_ids: input.patternIds },
        outputReference: {
          causality_status: "unvalidated",
          evidence_completeness_confidence: confidence
        },
        stateTo: "proposed"
      });
    }
  });
}

export async function createDescriptiveRecommendation(
  database: ApplicationDatabase,
  input: CreateDescriptiveRecommendationInput
) {
  assertAccountContext(input.accountId, input.context);
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyString(input.ownerReference, "ownerReference");
  requireNonEmptyString(input.ruleVersion, "ruleVersion");
  requireNonEmptyObject(input.recommendation, "recommendation");

  return executeIdempotentCommand(database, {
    aggregateId: input.recommendationId,
    aggregateType: "learning_record",
    context: input.context,
    operationName: "learning.recommendation.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      const evidence = await loadLearningEvidence(
        transaction,
        input.accountId,
        input.hypothesisIds,
        "hypothesis",
        "hypothesisIds"
      );
      const confidence = Math.min(...evidence.map((row) => readNumeric(row.confidence) as number));
      await transaction.query(
        "INSERT INTO learning_record (" +
          "learning_id, account_id, record_type, scope_type, subject_references, formula_or_rule_version, " +
          "evidence_references, confidence, status, owner_reference" +
          ") VALUES ($1, $2, 'recommendation', 'account', $3::jsonb, $4, $5::jsonb, $6, 'awaiting_human_review', $7)",
        [
          input.recommendationId,
          input.accountId,
          JSON.stringify([
            { recommendation: { ...input.recommendation, claim_type: "descriptive_non_causal" } }
          ]),
          input.ruleVersion,
          JSON.stringify(
            evidence.map((row) => ({ learning_id: row.learning_id, record_type: row.record_type }))
          ),
          confidence,
          input.ownerReference
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "learning.recommendation.created",
        aggregateId: input.recommendationId,
        aggregateType: "learning_record",
        inputReference: { hypothesis_ids: input.hypothesisIds },
        outputReference: {
          claim_type: "descriptive_non_causal",
          evidence_completeness_confidence: confidence
        },
        stateTo: "awaiting_human_review"
      });
    }
  });
}

export async function reviewLearningRecommendation(
  database: ApplicationDatabase,
  input: ReviewLearningRecommendationInput
) {
  assertAccountContext(input.accountId, input.context);
  if (input.decision !== "approved" && input.decision !== "rejected") {
    throw applicationError("validation_error", "The learning review decision is not supported.");
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw applicationError("validation_error", "The expected learning version is invalid.");
  }
  requireNonEmptyString(input.contextSnapshotReference, "contextSnapshotReference");
  requireNonEmptyString(input.reviewerReference, "reviewerReference");
  requireNonEmptyObject(input.reviewEvidence, "reviewEvidence");
  assertHumanReviewer(input.context, input.reviewerReference);
  if (input.decision === "approved") {
    requireIsoTimestamp(input.expiresAt, "expiresAt");
    if (Date.parse(input.expiresAt) <= Date.now()) {
      throw applicationError("validation_error", "expiresAt must be in the future for an approved rule.");
    }
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.learningId,
    aggregateType: "learning_record",
    context: input.context,
    operationName: "learning.recommendation.review",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.accountId);
      const current = await lockLearningRecord(transaction, input.learningId, input.accountId);
      if (current.recordType !== "recommendation" || current.status !== input.expectedStatus) {
        throw applicationError("state_conflict", "The learning record is not awaiting human review.");
      }
      if (current.stateVersion !== input.expectedVersion) {
        throw applicationError("concurrency_conflict", "The learning record changed before review.");
      }
      const approved = input.decision === "approved";
      const targetStatus = approved ? "active" : "rejected";
      const update = await transaction.query(
        "UPDATE learning_record SET record_type = CASE WHEN $1 THEN 'validated_rule' ELSE record_type END, " +
          "status = $2, reviewer_reference = $3, reviewed_at = CURRENT_TIMESTAMP, expires_at = $4::timestamptz, " +
          "state_version = state_version + 1, updated_at = CURRENT_TIMESTAMP " +
          "WHERE learning_id = $5 AND account_id = $6 AND record_type = 'recommendation' AND status = $7 AND state_version = $8 " +
          "RETURNING state_version::text AS state_version",
        [
          approved,
          targetStatus,
          input.reviewerReference,
          approved ? input.expiresAt : null,
          input.learningId,
          input.accountId,
          input.expectedStatus,
          input.expectedVersion
        ]
      );
      if (update.rows.length === 0) {
        throw applicationError("concurrency_conflict", "The learning record changed before review.");
      }
      await recordActivity(transaction, input.context, {
        activityType: "learning.recommendation.reviewed",
        aggregateId: input.learningId,
        aggregateType: "learning_record",
        inputReference: { expected_status: input.expectedStatus, expected_version: input.expectedVersion },
        outputReference: {
          decision: input.decision,
          review_evidence: input.reviewEvidence,
          reviewer_reference: input.reviewerReference
        },
        stateFrom: input.expectedStatus,
        stateTo: targetStatus
      });
      if (approved) {
        await createWorkflowHandoff(transaction, {
          aggregateId: input.learningId,
          aggregateType: "learning_record",
          context: input.context,
          contextSnapshotReference: input.contextSnapshotReference,
          eventType: "LearningApproved",
          idempotencyKey: input.context.idempotencyKey + ":handoff"
        });
      }
    }
  });
}
