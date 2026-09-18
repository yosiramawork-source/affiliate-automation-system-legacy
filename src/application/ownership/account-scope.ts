import type { ApplicationTransaction } from "../database/application-transaction.js";
import { applicationError } from "../errors/application-errors.js";

interface ScopedRow {
  account_id: unknown;
  state: unknown;
  state_version: unknown;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readVersion(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === "string" && /^\d+$/.test(value)) {
    return Number(value);
  }

  return undefined;
}

export async function ensureActiveAccount(
  transaction: ApplicationTransaction,
  accountId: string
): Promise<void> {
  const result = await transaction.query(
    "SELECT status FROM account WHERE account_id = $1",
    [accountId]
  );
  const status = readString(result.rows[0]?.status);

  if (status === undefined) {
    throw applicationError("not_found", "The account was not found.");
  }

  if (status !== "active") {
    throw applicationError("business_blocked", "The account is not active.");
  }
}

export async function ensureScopedOwnership(
  transaction: ApplicationTransaction,
  table: "publication" | "selection_decision" | "work_item",
  recordId: string,
  accountId: string
): Promise<{ state: string; stateVersion: number }> {
  const identifierColumn =
    table === "publication"
      ? "publication_id"
      : table === "selection_decision"
        ? "selection_id"
        : "work_item_id";
  const result = await transaction.query(
    "SELECT account_id::text AS account_id, state, state_version::text AS state_version " +
      "FROM " +
      table +
      " WHERE " +
      identifierColumn +
      " = $1",
    [recordId]
  );
  const row = result.rows[0] as unknown as ScopedRow | undefined;
  const owner = readString(row?.account_id);
  const state = readString(row?.state);
  const stateVersion = readVersion(row?.state_version);

  if (owner === undefined || state === undefined || stateVersion === undefined) {
    throw applicationError("not_found", "The requested record was not found.");
  }

  if (owner !== accountId) {
    throw applicationError("ownership_error", "The requested record belongs to another account.");
  }

  return { state, stateVersion };
}
