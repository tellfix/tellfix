import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

import { getDb } from "../src/db/client.ts";
import * as schema from "../src/db/schema/index.ts";
import { issues } from "../src/db/schema/index.ts";
import { getStore } from "../src/store/index.ts";
import { createPostgresStore } from "../src/store/postgres.ts";
import { TEST_STORE, workerDatabaseUrl } from "./env.ts";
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

  it("runs a constant number of queries for bulk tag replacement and removal across 100 issues and 50 tags", async () => {
    const user = await makeUser("bulk-tags@pg.test");
    const project = await makeProject(user.id);
    const issueIds: string[] = [];
    for (let i = 0; i < 100; i++) {
      issueIds.push((await makeIssue(project.id)).id);
    }
    const tagIds: string[] = [];
    for (let i = 0; i < 50; i++) {
      const tag = await getStore().collaboration.createTag({
        projectId: project.id,
        name: `Tag ${String(i).padStart(2, "0")}`,
        slug: `tag-${i}`,
        description: null,
      });
      tagIds.push(tag.id);
    }

    let queries: string[] = [];
    const client = postgres(workerDatabaseUrl());
    const countedDb = drizzle(client, {
      schema,
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    });
    const store = createPostgresStore(countedDb);

    try {
      // 1. Bulk tagIds replacement across 100 issues x 50 tags
      queries = [];
      await store.collaboration.bulkSetIssueTags(issueIds, tagIds, user.id);
      expect(queries.length).toBeLessThanOrEqual(6);

      // 2. Repeating the exact same tagIds skips writes (the lock and the reads)
      queries = [];
      await store.collaboration.bulkSetIssueTags(issueIds, tagIds, user.id);
      expect(queries.length).toBeLessThanOrEqual(3);

      // 3. Bulk removal of 50 tags across 100 issues (was 5,002 statements)
      queries = [];
      await store.collaboration.bulkUpdateIssueTags(issueIds, { removeTagIds: tagIds }, user.id);
      expect(queries.length).toBeLessThanOrEqual(6);

      // Verify all tags were removed
      const afterRemove = await store.collaboration.tagsForIssues(issueIds);
      expect(afterRemove.size).toBe(0);

      // 4. Bulk add + remove simultaneously across 100 issues x 50 tags
      const firstHalf = tagIds.slice(0, 25);
      const secondHalf = tagIds.slice(25);
      await store.collaboration.bulkSetIssueTags(issueIds, firstHalf, user.id);
      queries = [];
      await store.collaboration.bulkUpdateIssueTags(
        issueIds,
        { addTagIds: secondHalf, removeTagIds: firstHalf },
        user.id,
      );
      expect(queries.length).toBeLessThanOrEqual(6);

      // 5. Bulk clear with [] across 100 issues
      queries = [];
      await store.collaboration.bulkSetIssueTags(issueIds, [], user.id);
      expect(queries.length).toBeLessThanOrEqual(6);
      expect((await store.collaboration.tagsForIssues(issueIds)).size).toBe(0);
    } finally {
      await client.end();
    }
  });

  it("keeps bulk tag edits of the same issues apart, whatever order their ids come in", async () => {
    const { collaboration } = getStore();
    const user = await makeUser("tag-race@pg.test");
    const project = await makeProject(user.id);
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) ids.push((await makeIssue(project.id)).id);
    const reversed = [...ids].reverse();
    const tags: string[] = [];
    for (const name of ["a", "b", "c", "d", "e", "f"]) {
      tags.push((await collaboration.createTag({ projectId: project.id, name, slug: name, description: null })).id);
    }
    const [first, second] = [tags.slice(0, 3), tags.slice(3)];
    const tagSets = async () => {
      const byIssue = await collaboration.tagsForIssues(ids);
      return new Set(ids.map((id) => (byIssue.get(id) ?? []).map((t) => t.name).join("")));
    };

    for (let round = 0; round < 8; round++) {
      await collaboration.bulkSetIssueTags(ids, [], user.id);
      await Promise.all([
        collaboration.bulkSetIssueTags(ids, first, user.id),
        collaboration.bulkSetIssueTags(reversed, second, user.id),
      ]);
      // One of the two replacements won, on every issue alike.
      expect(["abc", "def"]).toContain([...(await tagSets())].join("|"));

      await collaboration.bulkSetIssueTags(ids, [], user.id);
      await Promise.all([
        collaboration.bulkUpdateIssueTags(ids, { addTagIds: tags }, user.id),
        collaboration.bulkUpdateIssueTags(reversed, { addTagIds: tags }, user.id),
      ]);
      expect([...(await tagSets())]).toEqual(["abcdef"]);
    }
  }, 20_000);
});
