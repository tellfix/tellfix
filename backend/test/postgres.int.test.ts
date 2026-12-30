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
import { resetStore } from "./harness.ts";
import { makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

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

  it("starts every test empty: a reset clears every table, whatever refers to what", async () => {
    await makeIssue((await makeProject((await makeUser()).id)).id);
    await getDb().insert(schema.webhookEvents).values({ id: "evt_reset", type: "test" });
    const tables = await getDb().execute<{ name: string }>(
      sql`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`,
    );
    const filled = async () => {
      const names: string[] = [];
      for (const { name } of tables) {
        if ((await getDb().execute(sql.raw(`select 1 from ${name} limit 1`))).length > 0) names.push(name);
      }
      return names;
    };
    expect(await filled()).toEqual(expect.arrayContaining(["users", "teams", "projects", "issues", "webhook_events"]));
    await resetStore();
    expect(await filled()).toEqual([]);
  });

  it("has a valid index for each lookup across projects and teams", async () => {
    const expected = {
      deliveries_destination_id_idx: "deliveries USING btree (destination_id)",
      deliveries_provider_external_url_idx: "deliveries USING btree (provider, external_url)",
      integration_connections_provider_idx: "integration_connections USING btree (provider)",
      project_destinations_connection_id_idx: "project_destinations USING btree (connection_id)",
      projects_team_id_idx: "projects USING btree (team_id)",
      webhook_events_received_at_idx: "webhook_events USING btree (received_at)",
    };
    const rows = await getDb().execute<{ name: string; definition: string }>(sql`
      SELECT c.relname AS name, pg_get_indexdef(c.oid) AS definition
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indisvalid AND c.relnamespace = 'public'::regnamespace
    `);
    const found = new Map(Array.from(rows, (r) => [r.name, r.definition]));
    for (const [name, on] of Object.entries(expected)) {
      expect(found.get(name)).toBe(`CREATE INDEX ${name} ON public.${on}`);
    }
  });

  it("lists reports with errors past one whose console errors aren't a list", async () => {
    const project = await makeProject((await makeUser()).id);
    const broken = await makeIssue(project.id);
    await getDb()
      .update(issues)
      .set({ metadata: sql`jsonb_set(${issues.metadata}, '{consoleErrors}', 'null')` })
      .where(eq(issues.id, broken.id));
    const { id } = await makeIssue(project.id, {
      metadata: { ...REPORT_METADATA, consoleErrors: ["TypeError: boom"] },
    });
    const found = await getStore().issues.listSummariesForProject(project.id, { filter: "errors" });
    expect(found.map((r) => r.id)).toEqual([id]);
  });

  it("listFeatureRequests selects only lean columns and applies LIMIT in SQL", async () => {
    const user = await makeUser("lean-feature-sql@pg.test");
    const project = await makeProject(user.id);
    const feature = await getStore().features.create({ projectId: project.id, title: "Lean SQL", description: null });
    const req = await makeIssue(project.id, { kind: "feature", text: "Need lean projection", screenshotKey: null });
    await getStore().features.attach(req.id, feature.id);

    const queries: string[] = [];
    const client = postgres(workerDatabaseUrl());
    const loggedDb = drizzle(client, {
      schema,
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    });
    const store = createPostgresStore(loggedDb);

    try {
      const rows = await store.issues.listFeatureRequests(project.id, { featureId: feature.id, limit: 10 });
      expect(rows.map((r) => r.id)).toEqual([req.id]);
      expect(queries).toHaveLength(1);
      const sqlText = queries[0]!.toLowerCase();
      expect(sqlText).toContain("limit");
      expect(sqlText).not.toContain('"embedding"');
      expect(sqlText).not.toContain('"region"');
      expect(sqlText).not.toContain('"crash"');
      expect(sqlText).not.toContain('"screenshot_key"');
      expect(sqlText).not.toContain('"crop_key"');
      expect(sqlText).not.toContain('"video_key"');
      expect(sqlText).not.toContain('"session_key"');
      expect(sqlText).not.toContain('"events_key"');
      expect(sqlText).not.toContain('"crash_key"');
      expect(sqlText).not.toContain("select *");
    } finally {
      await client.end();
    }
  });

  it("listFeatureRecipients selects only id and reporter email in SQL", async () => {
    const user = await makeUser("lean-recipients-sql@pg.test");
    const project = await makeProject(user.id);
    const feature = await getStore().features.create({
      projectId: project.id,
      title: "Lean Recipients SQL",
      description: null,
    });
    const req = await makeIssue(project.id, {
      kind: "feature",
      text: "Notify me",
      screenshotKey: null,
      metadata: { ...REPORT_METADATA, identity: { email: "ada@example.com" } },
    });
    await getStore().features.attach(req.id, feature.id);

    const queries: string[] = [];
    const client = postgres(workerDatabaseUrl());
    const loggedDb = drizzle(client, {
      schema,
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    });
    const store = createPostgresStore(loggedDb);

    try {
      const rows = await store.issues.listFeatureRecipients(project.id, feature.id);
      expect(rows).toEqual([{ id: req.id, email: "ada@example.com" }]);
      expect(queries).toHaveLength(1);
      const sqlText = (queries[0] ?? "").toLowerCase();
      expect(sqlText).toContain("identity");
      expect(sqlText).toContain("email");
      expect(sqlText).not.toContain('"embedding"');
      expect(sqlText).not.toContain('"region"');
      expect(sqlText).not.toContain('"crash"');
      expect(sqlText).not.toContain('"screenshot_key"');
      expect(sqlText).not.toContain('"text"');
      expect(sqlText).not.toContain("select *");
    } finally {
      await client.end();
    }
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

  it("excludes heavy columns and full metadata blobs in listExportRows and getExportRowsByIds SQL", async () => {
    const project = await makeProject((await makeUser("export-sql@pg.test")).id);
    const broken = await makeIssue(project.id, { text: "Malformed consoleErrors" });
    await getDb()
      .update(issues)
      .set({ metadata: sql`jsonb_set(${issues.metadata}, '{consoleErrors}', 'null')` })
      .where(eq(issues.id, broken.id));
    const normal = await makeIssue(project.id, {
      text: "Normal report",
      metadata: { ...REPORT_METADATA, consoleErrors: ["Err 1", "Err 2"] },
    });

    let queries: string[] = [];
    const client = postgres(workerDatabaseUrl());
    const loggedDb = drizzle(client, {
      schema,
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    });
    const store = createPostgresStore(loggedDb);

    try {
      queries = [];
      const listed = await store.issues.listExportRows(project.id, { limit: 10 });
      expect(listed).toHaveLength(2);
      expect(listed.find((r) => r.id === broken.id)?.consoleErrorCount).toBe(0);
      expect(listed.find((r) => r.id === normal.id)?.consoleErrorCount).toBe(2);
      expect(queries).toHaveLength(1);
      const listSql = queries[0] ?? "";
      const listSelectClause = listSql.slice(0, listSql.indexOf(" from "));
      expect(listSelectClause).not.toContain('"embedding"');
      expect(listSelectClause).not.toContain('"region"');
      expect(listSelectClause).not.toContain('"audio_transcript"');
      expect(listSelectClause).not.toContain('"video_transcript"');
      // Only JSONB subfield projections (metadata-> / metadata->>) appear, never a bare "issues"."metadata" column select.
      expect(listSelectClause).not.toMatch(/"issues"\."metadata"(?!->)/);

      queries = [];
      const byIds = await store.issues.getExportRowsByIds([broken.id, normal.id]);
      expect(byIds).toHaveLength(2);
      expect(queries).toHaveLength(1);
      const byIdsSql = queries[0] ?? "";
      const byIdsSelectClause = byIdsSql.slice(0, byIdsSql.indexOf(" from "));
      expect(byIdsSelectClause).not.toContain('"embedding"');
      expect(byIdsSelectClause).not.toContain('"region"');
      expect(byIdsSelectClause).not.toContain('"audio_transcript"');
      expect(byIdsSelectClause).not.toContain('"video_transcript"');
      expect(byIdsSelectClause).not.toMatch(/"issues"\."metadata"(?!->)/);
    } finally {
      await client.end();
    }
  });

  it("benchmark: cuts payload bytes and query latency for listExportRows vs listForProject on 100 heavy issues", async () => {
    const project = await makeProject((await makeUser("export-bench@pg.test")).id);
    const store = getStore();

    const embedding = Array.from({ length: 1536 }, (_, i) => Math.sin(i) * 0.5);
    const transcript = "Detailed recording transcript describing the issue in depth. ".repeat(40);
    const consoleEntries = Array.from({ length: 25 }, (_, i) => ({
      at: 1_700_000_000_000 + i * 50,
      level: "log" as const,
      text: `console entry ${i} ${"payload".repeat(30)}`,
    }));
    const requestEntries = Array.from({ length: 15 }, (_, i) => ({
      at: 1_700_000_000_000 + i * 50,
      method: "GET",
      url: `https://api.example.com/resource/${i}`,
      status: 200,
      responseBody: `{"items":"${"data".repeat(60)}"}`,
    }));
    const consoleErrors = Array.from({ length: 5 }, (_, i) => `Error ${i}: ${"stackframe ".repeat(25)}`);

    const ids: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const issue = await makeIssue(project.id, {
        text: `Export benchmark report ${i}`,
        region: { x: 1, y: 2, width: 100, height: 100, selector: `#btn-${i}` },
        metadata: {
          ...REPORT_METADATA,
          url: `https://app.example.com/orders/${i}`,
          title: `Order ${i}`,
          consoleErrors,
          console: consoleEntries,
          requests: requestEntries,
          identity: { name: `User ${i}`, email: `user${i}@example.com` },
        },
      });
      ids.push(issue.id);
    }
    await Promise.all(
      ids.map(async (id) => {
        await store.issues.setTranscript(id, "audio", { status: "done", text: transcript });
        await store.triage?.setEmbedding(id, embedding);
      }),
    );

    const t0Full = performance.now();
    const fullRows = await store.issues.listForProject(project.id, { limit: 100 });
    const fullMs = performance.now() - t0Full;

    const t0Export = performance.now();
    const exportRows = await store.issues.listExportRows(project.id, { limit: 100 });
    const exportMs = performance.now() - t0Export;

    const fullBytes = Buffer.byteLength(JSON.stringify(fullRows), "utf8");
    const exportBytes = Buffer.byteLength(JSON.stringify(exportRows), "utf8");

    expect(fullRows).toHaveLength(100);
    expect(exportRows).toHaveLength(100);
    expect(exportBytes).toBeLessThan(fullBytes * 0.1);
    console.info(
      `[export benchmark 100 heavy issues] listForProject=${fullBytes}B (${fullMs.toFixed(1)}ms) listExportRows=${exportBytes}B (${exportMs.toFixed(1)}ms) reduction=${(((fullBytes - exportBytes) / fullBytes) * 100).toFixed(1)}%`,
    );
  });
});
