import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

interface WorkflowNode {
  name: string;
  parameters: { jsCode?: string };
}

interface WorkflowDefinition {
  nodes: WorkflowNode[];
}

function workflowNode(workflowFile: string, nodeName: string): WorkflowNode {
  const testDirectory = path.dirname(fileURLToPath(import.meta.url));
  const workflowPath = path.join(testDirectory, "..", "n8n", "workflows", workflowFile);
  const workflow = JSON.parse(readFileSync(workflowPath, "utf8")) as WorkflowDefinition;
  const node = workflow.nodes.find((candidate) => candidate.name === nodeName);

  if (node?.parameters.jsCode === undefined) {
    throw new Error("Workflow node code was not found: " + nodeName);
  }

  return node;
}

function executeCodeNode(code: string, json: Record<string, unknown>, environment: Record<string, string>) {
  const dollar = (nodeName: string) => ({ item: { json } });
  return new Function("$json", "$env", "$", code)(json, environment, dollar) as Array<{ json: Record<string, unknown> }>;
}

describe("A6 Telegram workflow contract", () => {
  const accountId = "00000000-0000-4000-8000-000000000001";
  const selectionId = "00000000-0000-4000-8000-000000000002";
  const workItemId = "00000000-0000-4000-8000-000000000003";

  const leasedWorkItem = {
    aggregateId: selectionId,
    causationId: "00000000-0000-4000-8000-000000000004",
    correlationId: "00000000-0000-4000-8000-000000000005",
    payload: {
      body: {
        approval: {
          offer: { merchant_or_program: "local-pilot-test" },
          product: { name: "Local Pilot Product" },
          risk_and_eligibility: { riskLevel: "high" },
          selection_score: 80.89,
          selection_state_version: 0
        },
        context_snapshot_reference: "local://pilot/selection-input"
      },
      request_fingerprint: "test-fingerprint"
    },
    state: "leased",
    stateVersion: 1,
    workItemId
  };

  it("unwraps the durable-work-item envelope before formatting a reviewer message", () => {
    const node = workflowNode(
      "a6-telegram-selection-review-dispatch.json",
      "Prepare reviewer message"
    );
    const [result] = executeCodeNode(node.parameters.jsCode!, { workItem: leasedWorkItem }, {
      TELEGRAM_REVIEW_ACCOUNT_ID: accountId
    });

    expect(result.json.text).toContain("Local Pilot Product");
    expect(result.json.text).toContain("Score: 80.89");
    expect(JSON.parse(String(result.json.replyMarkup))).toEqual({
      inline_keyboard: [[
        { text: "Approve", callback_data: "a|" + workItemId + "|selected" },
        { text: "Reject", callback_data: "a|" + workItemId + "|rejected" }
      ]]
    });
  });

  it("uses the selection version for selection transition and the work-item version for acknowledgement", () => {
    const node = workflowNode(
      "a6-telegram-selection-review-callback.json",
      "Build transition context"
    );
    const [result] = executeCodeNode(node.parameters.jsCode!, {
      accountId,
      chatId: "12345",
      decision: "selected",
      updateId: "telegram-update-1",
      workItemResponse: { workItem: leasedWorkItem }
    }, {});

    expect(JSON.parse(String(result.json.transitionBody))).toMatchObject({
      expectedState: "evaluated",
      expectedVersion: 0,
      selectionId,
      targetState: "selected"
    });
    expect(result.json.ackBody).toMatchObject({
      expectedState: "leased",
      expectedVersion: 1,
      workItemId
    });
  });

  it("classifies transition result properly whether error is in result.error or result.body.error", () => {
    const node = workflowNode(
      "a6-telegram-selection-review-callback.json",
      "Classify transition result"
    );

    const [successResult] = executeCodeNode(node.parameters.jsCode!, {
      aggregateId: selectionId,
      replayed: false
    }, {});
    expect(successResult.json.reviewStatus).toBe("transitioned");

    const [errorInResult] = executeCodeNode(node.parameters.jsCode!, {
      error: { code: "state_conflict", message: "Conflict" }
    }, {});
    expect(errorInResult.json.reviewStatus).toBe("duplicate_or_conflict");

    const [errorInBody] = executeCodeNode(node.parameters.jsCode!, {
      body: { error: { code: "state_conflict", message: "Conflict" } }
    }, {});
    expect(errorInBody.json.reviewStatus).toBe("duplicate_or_conflict");
  });
});
