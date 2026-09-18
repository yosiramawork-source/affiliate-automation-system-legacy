import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { loadMigrations } from "../src/infrastructure/database/migration-runner.js";

const migrationPath = new URL(
  "../database/migrations/0001_create_domain_data_foundation.sql",
  import.meta.url
);
const migrationDirectory = fileURLToPath(new URL("../database/migrations/", import.meta.url));

describe("F4 domain schema migration", () => {
  it("is discovered deterministically by the F3 migration runner", async () => {
    const migrations = await loadMigrations(migrationDirectory);

    expect(migrations.map((migration) => migration.version)).toEqual(["0001", "0002", "0003", "0004", "0005"]);
    expect(migrations[0]).toMatchObject({
      version: "0001",
      name: "create_domain_data_foundation"
    });
  });

  it("defines exactly the twelve v0.2 domain tables", async () => {
    const sql = await readFile(migrationPath, "utf8");
    const tables = [
      "account",
      "product",
      "offer",
      "research_observation",
      "selection_decision",
      "content_unit",
      "content_version",
      "publication",
      "performance_observation",
      "learning_record",
      "work_item",
      "activity_log"
    ];

    for (const table of tables) {
      expect(sql).toContain("CREATE TABLE " + table + " (");
    }

    expect((sql.match(/CREATE TABLE /g) ?? [])).toHaveLength(tables.length);
  });

  it("preserves key account, idempotency, and versioning invariants", async () => {
    const sql = await readFile(migrationPath, "utf8");

    expect(sql).toContain("UNIQUE (platform, external_account_reference)");
    expect(sql).toContain("REFERENCES selection_decision (selection_id, account_id, offer_id)");
    expect(sql).toContain("REFERENCES content_unit (content_id, account_id)");
    expect(sql).toContain("REFERENCES content_version (content_version_id, account_id)");
    expect(sql).toContain("REFERENCES publication (publication_id, account_id)");
    expect(sql).toContain("UNIQUE (consumer_or_operation, idempotency_key)");
    expect(sql).toContain("UNIQUE (content_id, version_number)");
    expect(sql).toContain("record_type <> 'validated_rule'");
  });
});
