import { randomUUID } from "node:crypto";

import type { ApplicationTransaction } from "../database/application-transaction.js";
import type { CommandContext } from "../commands/command-context.js";
import { createDurableWorkItem, type DurableWorkItemResult } from "../operations/durable-work-item.js";
import {
  createWorkflowContract,
  workflowSchemaVersion,
  type WorkflowHandoffContract
} from "./workflow-contract.js";

export interface WorkflowHandoffInput {
  aggregateId: string;
  aggregateType: string;
  context: CommandContext;
  contextSnapshotReference: string;
  eventType: string;
  idempotencyKey: string;
}

export interface WorkflowHandoffResult extends Omit<DurableWorkItemResult, "payload"> {
  contract: WorkflowHandoffContract;
}

export async function createWorkflowHandoff(
  transaction: ApplicationTransaction,
  input: WorkflowHandoffInput
): Promise<WorkflowHandoffResult> {
  const eventId = randomUUID();
  const contract = createWorkflowContract({
    account_id: input.context.accountId,
    aggregate_id: input.aggregateId,
    aggregate_type: input.aggregateType,
    causation_id: input.context.causationId,
    context_snapshot_reference: input.contextSnapshotReference,
    correlation_id: input.context.correlationId,
    event_id: eventId,
    event_type: input.eventType,
    idempotency_key: input.idempotencyKey,
    occurred_at: new Date().toISOString(),
    policy_version: input.context.policyVersion,
    schema_version: workflowSchemaVersion
  });
  const workItem = await createDurableWorkItem(transaction, {
    accountId: input.context.accountId,
    aggregateId: input.aggregateId,
    aggregateType: input.aggregateType,
    causationId: input.context.causationId,
    consumerOrOperation: "workflow.handoff." + input.eventType,
    correlationId: input.context.correlationId,
    idempotencyKey: input.idempotencyKey,
    idempotencyPayload: {
      account_id: input.context.accountId,
      aggregate_id: input.aggregateId,
      aggregate_type: input.aggregateType,
      causation_id: input.context.causationId ?? null,
      context_snapshot_reference: input.contextSnapshotReference,
      correlation_id: input.context.correlationId,
      event_type: input.eventType,
      idempotency_key: input.idempotencyKey,
      policy_version: input.context.policyVersion
    },
    itemType: "workflow_handoff",
    payload: { contract },
    policyVersion: input.context.policyVersion,
    workItemId: eventId
  });

  const persistedContract = workItem.payload.contract;
  if (typeof persistedContract !== "object" || persistedContract === null) {
    throw new Error("Persisted workflow handoff is invalid.");
  }

  return {
    replayed: workItem.replayed,
    workItemId: workItem.workItemId,
    contract: createWorkflowContract(persistedContract as WorkflowHandoffContract)
  };
}
