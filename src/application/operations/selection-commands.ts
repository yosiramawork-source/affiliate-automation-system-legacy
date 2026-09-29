import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";
import { ensureActiveAccount, ensureScopedOwnership } from "../ownership/account-scope.js";
import {
  evaluateOpportunitySelection,
  type OpportunityEvidence
} from "../policy/opportunity-selection-policy.js";
import { createWorkflowHandoff } from "../workflow/workflow-handoff.js";
import { createDurableWorkItem } from "./durable-work-item.js";

const selectionStates = new Set([
  "candidate",
  "evaluated",
  "selected",
  "consumed",
  "rejected",
  "expired",
  "blocked"
]);

export interface CreateSelectionDecisionInput {
  confidence?: number;
  context: CommandContext;
  contextSnapshotReference: string;
  evidenceSnapshot?: Record<string, unknown>[];
  offerId: string;
  reviewPayload?: Record<string, unknown>;
  reviewerReference?: string;
  requiresHumanReview?: boolean;
  rubricVersion: string;
  score?: number;
  selectionCycleKey: string;
  selectionId: string;
  state: string;
}

export interface EvaluateSelectionCandidateInput {
  context: CommandContext;
  contextSnapshotReference: string;
  evidence: OpportunityEvidence;
  offerId: string;
  selectionCycleKey: string;
  selectionId: string;
}

export interface TransitionSelectionDecisionInput {
  context: CommandContext;
  contextSnapshotReference: string;
  expectedState: string;
  expectedVersion: number;
  reasonCode?: string;
  rejectionReason?: string;
  reviewerReference?: string;
  selectionId: string;
  targetState: string;
}

const selectionTransitions: Record<string, readonly string[]> = {
  candidate: ["evaluated", "rejected", "expired", "blocked"],
  evaluated: ["selected", "rejected", "expired", "blocked"],
  selected: ["consumed", "blocked"],
  consumed: [],
  rejected: [],
  expired: [],
  blocked: []
};

interface SelectionReviewSubject {
  externalOfferId: string | null;
  merchantOrProgram: string;
  offerId: string;
  productId: string;
  productName: string;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readEvidenceObservationIds(references: Record<string, unknown>[]): string[] {
  const observationIds = references.map((reference) => readString(reference.observationId));

  if (observationIds.some((observationId) => observationId === undefined)) {
    throw applicationError(
      "validation_error",
      "Every selection evidence reference must contain an observationId."
    );
  }

  const ids = observationIds as string[];
  if (new Set(ids).size !== ids.length) {
    throw applicationError("validation_error", "Selection evidence references must not repeat an observationId.");
  }

  return ids;
}

async function ensureScopedResearchEvidence(
  database: ApplicationDatabase,
  accountId: string,
  observationIds: string[]
): Promise<void> {
  const result = await database.query(
    "SELECT observation_id::text AS observation_id FROM research_observation " +
      "WHERE account_id = $1 AND observation_id = ANY($2::uuid[])",
    [accountId, observationIds]
  );

  if (result.rows.length !== observationIds.length) {
    throw applicationError(
      "ownership_error",
      "One or more research observations are not available in this account."
    );
  }
}

async function readSelectionReviewSubject(
  database: ApplicationDatabase,
  offerId: string
): Promise<SelectionReviewSubject> {
  const result = await database.query(
    "SELECT p.product_id::text AS product_id, p.name AS product_name, " +
      "o.offer_id::text AS offer_id, o.external_offer_id, o.merchant_or_program " +
      "FROM offer o INNER JOIN product p ON p.product_id = o.product_id WHERE o.offer_id = $1",
    [offerId]
  );
  const row = result.rows[0];
  const productId = readString(row?.product_id);
  const productName = readString(row?.product_name);
  const returnedOfferId = readString(row?.offer_id);
  const merchantOrProgram = readString(row?.merchant_or_program);

  if (
    productId === undefined ||
    productName === undefined ||
    returnedOfferId === undefined ||
    merchantOrProgram === undefined
  ) {
    throw applicationError("not_found", "The offer and product required for selection were not found.");
  }

  return {
    externalOfferId: readString(row?.external_offer_id) ?? null,
    merchantOrProgram,
    offerId: returnedOfferId,
    productId,
    productName
  };
}

export async function createSelectionDecision(
  database: ApplicationDatabase,
  input: CreateSelectionDecisionInput
) {
  const unscoredBlockedDecision =
    input.state === "blocked" && input.score === undefined && input.confidence === undefined;

  if (
    (!unscoredBlockedDecision &&
      (!Number.isFinite(input.score) ||
        !Number.isFinite(input.confidence) ||
        (input.confidence ?? 0) < 0 ||
        (input.confidence ?? 0) > 1)) ||
    !selectionStates.has(input.state)
  ) {
    throw applicationError("validation_error", "The selection command contains an invalid value.");
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.selectionId,
    aggregateType: "selection_decision",
    context: input.context,
    operationName: "selection.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO selection_decision (" +
          "selection_id, account_id, offer_id, selection_cycle_key, score, rubric_version, " +
          "evidence_snapshot, confidence, state, reviewer_reference" +
          ") VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)",
        [
          input.selectionId,
          input.context.accountId,
          input.offerId,
          input.selectionCycleKey,
          input.score ?? null,
          input.rubricVersion,
          JSON.stringify(input.evidenceSnapshot ?? []),
          input.confidence ?? null,
          input.state,
          input.reviewerReference ?? null
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "selection.created",
        aggregateId: input.selectionId,
        aggregateType: "selection_decision",
        confidence: input.confidence,
        inputReference: { offer_id: input.offerId, rubric_version: input.rubricVersion },
        outputReference: {
          evidence_available: input.score !== undefined,
          selection_score: input.score ?? null
        },
        stateTo: input.state
      });

      if (input.state === "selected") {
        await createWorkflowHandoff(transaction, {
          aggregateId: input.selectionId,
          aggregateType: "selection_decision",
          context: input.context,
          contextSnapshotReference: input.contextSnapshotReference,
          eventType:
            input.reviewerReference === undefined ? "SelectionAutoAccepted" : "SelectionApproved",
          idempotencyKey: input.context.idempotencyKey + ":handoff"
        });
      }

      if (input.state === "evaluated" && input.requiresHumanReview === true) {
        await createDurableWorkItem(transaction, {
          accountId: input.context.accountId,
          aggregateId: input.selectionId,
          aggregateType: "selection_decision",
          causationId: input.context.causationId,
          consumerOrOperation: "workflow.approval.SelectionReview",
          correlationId: input.context.correlationId,
          idempotencyKey: input.context.idempotencyKey + ":approval",
          itemType: "approval",
          payload: {
            context_snapshot_reference: input.contextSnapshotReference,
            selection_id: input.selectionId,
            ...(input.reviewPayload ?? {})
          },
          policyVersion: input.context.policyVersion
        });
      }
    }
  });
}

export async function evaluateSelectionCandidate(
  database: ApplicationDatabase,
  input: EvaluateSelectionCandidateInput
) {
  const evaluation = evaluateOpportunitySelection(input.evidence);
  const observationIds = readEvidenceObservationIds(input.evidence.evidenceReferences);
  await ensureScopedResearchEvidence(database, input.context.accountId, observationIds);
  const subject = await readSelectionReviewSubject(database, input.offerId);
  const isReviewRequired = evaluation.outcome === "review_required";

  return createSelectionDecision(database, {
    confidence: evaluation.evidenceConfidence,
    context: input.context,
    contextSnapshotReference: input.contextSnapshotReference,
    evidenceSnapshot: [
      {
        evidence: input.evidence,
        evaluation: {
          evidence_confidence: evaluation.evidenceConfidence ?? null,
          factors: evaluation.factors,
          freshness: evaluation.freshness,
          negative_factors: evaluation.negativeFactors,
          outcome: evaluation.outcome,
          positive_factors: evaluation.positiveFactors,
          rationale: evaluation.rationale,
          risk_and_eligibility: evaluation.riskAndEligibility,
          selection_score: evaluation.selectionScore ?? null
        },
        policy: evaluation.policySnapshot,
        schema_version: 1,
        type: "opportunity_selection_scorecard"
      }
    ],
    offerId: input.offerId,
    requiresHumanReview: isReviewRequired,
    reviewPayload: {
      approval: {
        selection_state_version: 0,
        freshness: evaluation.freshness,
        negative_factors: evaluation.negativeFactors,
        offer: {
          external_offer_id: subject.externalOfferId,
          merchant_or_program: subject.merchantOrProgram,
          offer_id: subject.offerId
        },
        positive_factors: evaluation.positiveFactors,
        product: {
          name: subject.productName,
          product_id: subject.productId
        },
        rationale: evaluation.rationale,
        risk_and_eligibility: evaluation.riskAndEligibility,
        selection_score: evaluation.selectionScore ?? null
      }
    },
    rubricVersion: evaluation.rubricVersion,
    score: evaluation.selectionScore,
    selectionCycleKey: input.selectionCycleKey,
    selectionId: input.selectionId,
    state: isReviewRequired ? "evaluated" : "blocked"
  });
}

export async function transitionSelectionDecision(
  database: ApplicationDatabase,
  input: TransitionSelectionDecisionInput
) {
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw applicationError("validation_error", "The expected selection version is invalid.");
  }

  if (
    (input.targetState === "selected" || input.targetState === "rejected") &&
    input.reviewerReference === undefined
  ) {
    throw applicationError(
      "validation_error",
      "A reviewer reference is required for a selection approval or rejection."
    );
  }

  return executeIdempotentCommand(database, {
    aggregateId: input.selectionId,
    aggregateType: "selection_decision",
    context: input.context,
    operationName: "selection.transition",
    payload: input,
    operation: async (transaction) => {
      const current = await ensureScopedOwnership(
        transaction,
        "selection_decision",
        input.selectionId,
        input.context.accountId
      );

      if (current.state !== input.expectedState) {
        throw applicationError("state_conflict", "The selection is not in the expected state.");
      }

      if (current.stateVersion !== input.expectedVersion) {
        throw applicationError(
          "concurrency_conflict",
          "The selection version does not match the expected version."
        );
      }

      if (!(selectionTransitions[current.state] ?? []).includes(input.targetState)) {
        throw applicationError("state_conflict", "The selection transition is not allowed.");
      }

      const updated = await transaction.query(
        "UPDATE selection_decision SET state = $1, reviewer_reference = COALESCE($2, reviewer_reference), " +
          "rejection_reason = COALESCE($3, rejection_reason), state_version = state_version + 1, " +
          "updated_at = CURRENT_TIMESTAMP WHERE selection_id = $4 AND account_id = $5 " +
          "AND state = $6 AND state_version = $7 RETURNING state_version::text AS state_version",
        [
          input.targetState,
          input.reviewerReference ?? null,
          input.rejectionReason ?? null,
          input.selectionId,
          input.context.accountId,
          input.expectedState,
          input.expectedVersion
        ]
      );

      if (updated.rows.length === 0) {
        throw applicationError(
          "concurrency_conflict",
          "The selection changed before it could transition."
        );
      }

      await recordActivity(transaction, input.context, {
        activityType: "selection.transitioned",
        aggregateId: input.selectionId,
        aggregateType: "selection_decision",
        inputReference: {
          context_snapshot_reference: input.contextSnapshotReference,
          expected_state: input.expectedState,
          expected_version: input.expectedVersion
        },
        outputReference: { state: input.targetState },
        reasonCode: input.reasonCode,
        stateFrom: input.expectedState,
        stateTo: input.targetState
      });

      if (input.targetState === "selected") {
        await createWorkflowHandoff(transaction, {
          aggregateId: input.selectionId,
          aggregateType: "selection_decision",
          context: input.context,
          contextSnapshotReference: input.contextSnapshotReference,
          eventType: "SelectionApproved",
          idempotencyKey: input.context.idempotencyKey + ":handoff"
        });
      }
    }
  });
}
