import { applicationError } from "../errors/application-errors.js";

export const workflowSchemaVersion = 1;

export interface WorkflowHandoffContract {
  account_id: string;
  aggregate_id: string;
  aggregate_type: string;
  causation_id?: string;
  context_snapshot_reference: string;
  correlation_id: string;
  event_id: string;
  event_type: string;
  idempotency_key: string;
  occurred_at: string;
  policy_version: string;
  schema_version: number;
}

export interface WorkflowContractInput extends WorkflowHandoffContract {}

export interface WorkflowOrchestratorPort {
  accept(contract: WorkflowHandoffContract): Promise<void>;
}

export function createWorkflowContract(input: WorkflowContractInput): WorkflowHandoffContract {
  if (input.schema_version !== workflowSchemaVersion) {
    throw applicationError("validation_error", "The workflow schema version is not supported.");
  }

  const required: Array<keyof WorkflowHandoffContract> = [
    "account_id",
    "aggregate_id",
    "aggregate_type",
    "context_snapshot_reference",
    "correlation_id",
    "event_id",
    "event_type",
    "idempotency_key",
    "occurred_at",
    "policy_version"
  ];

  for (const field of required) {
    if (typeof input[field] !== "string" || input[field].trim().length === 0) {
      throw applicationError("validation_error", "Workflow contract field " + field + " is required.");
    }
  }

  return {
    ...input,
    causation_id: input.causation_id
  };
}
