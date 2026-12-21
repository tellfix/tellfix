import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { getDb } from "../src/db/client.ts";
import { issues } from "../src/db/schema/index.ts";
import { getStore } from "../src/store/index.ts";
import { TEST_STORE } from "./env.ts";
import { makeIssue, makeProject, makeUser } from "./helpers.ts";

// Postgres-only behaviour; the shared suite covers the store itself.

// Postgres keeps a report's time to the microsecond, finer than the Date a
// page's last issue comes back as. Convex keeps milliseconds, as a Date does.
describe.skipIf(TEST_STORE !== "postgres")("Postgres store", () => {
  it("pages through issues created within one millisecond", async () => {
    const project = await makeProject((await makeUser()).id);
    const times = ["2026-01-01 00:00:00.000900+00", "2026-01-01 00:00:00.000500+00", "2026-01-01 00:00:00.000100+00"];
    const ids = [];
    for (const at of times) {
      const { id } = await makeIssue(project.id);
      await getDb()
        .update(issues)
        .set({ createdAt: sql`${at}::timestamptz` })
        .where(eq(issues.id, id));
      ids.push(id);
    }
    const seen: string[] = [];
    let page = await getStore().issues.listForProject(project.id, { limit: 1 });
    while (page.length > 0) {
      seen.push(...page.map((r) => r.id));
      page = await getStore().issues.listForProject(project.id, { limit: 1, after: page.at(-1) });
    }
    expect(seen).toEqual(ids);
  });

  it("defines valid B-tree indexes for the six multi-tenant lookup paths", async () => {
    const expected = [
      { table: "integration_connections", index: "integration_connections_provider_idx" },
      { table: "project_destinations", index: "project_destinations_connection_id_idx" },
      { table: "deliveries", index: "deliveries_provider_external_url_idx" },
      { table: "projects", index: "projects_team_id_idx" },
      { table: "issues", index: "issues_created_at_idx" },
      { table: "webhook_events", index: "webhook_events_received_at_idx" },
    ];

    const names = expected.map((e) => e.index);
    const rows = await getDb().execute<{ index_name: string; table_name: string; indisvalid: boolean }>(sql`
      SELECT
        idx.relname AS index_name,
        tbl.relname AS table_name,
        i.indisvalid
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_class tbl ON tbl.oid = i.indrelid
      JOIN pg_namespace ns ON ns.oid = idx.relnamespace
      WHERE ns.nspname = current_schema()
        AND idx.relname IN (${sql.join(
          names.map((n) => sql`${n}`),
          sql`, `,
        )})
    `);

    const byName = new Map(Array.from(rows, (r) => [r.index_name, r]));
    for (const { table, index } of expected) {
      const row = byName.get(index);
      expect(row, `missing index ${index}`).toBeDefined();
      expect(row?.table_name).toBe(table);
      expect(row?.indisvalid).toBe(true);
    }
  });

  it("plans index scans using each of the six B-tree indexes", async () => {
    const cases = [
      {
        index: "integration_connections_provider_idx",
        query: sql`EXPLAIN SELECT id FROM integration_connections WHERE provider = 'jira' ORDER BY created_at ASC`,
      },
      {
        index: "project_destinations_connection_id_idx",
        query: sql`EXPLAIN SELECT id FROM project_destinations WHERE connection_id = 'conn-1'`,
      },
      {
        index: "deliveries_provider_external_url_idx",
        query: sql`EXPLAIN SELECT id FROM deliveries WHERE provider = 'github' AND external_url = 'https://github.com/org/repo/issues/1' AND status = 'sent' LIMIT 1`,
      },
      {
        index: "projects_team_id_idx",
        query: sql`EXPLAIN SELECT id FROM projects WHERE team_id = 'team-1'`,
      },
      {
        index: "issues_created_at_idx",
        query: sql`EXPLAIN SELECT count(*) FROM issues WHERE created_at < now()`,
      },
      {
        index: "webhook_events_received_at_idx",
        query: sql`EXPLAIN SELECT count(*) FROM webhook_events WHERE received_at < now()`,
      },
    ];

    await getDb().transaction(async (tx) => {
      // Force index selection even on small/empty test tables so the plan
      // verifies index eligibility deterministically without seeding thousands of rows.
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      for (const { index, query } of cases) {
        const plan = await tx.execute<{ "QUERY PLAN": string }>(query);
        const text = Array.from(plan, (row) => row["QUERY PLAN"]).join("\n");
        expect(text).toContain(index);
      }
    });
  });
});
