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

  it("executes constant SQL queries (<= 5) for bulk tag replacement and removal across 100 issues and 50 tags", async () => {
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
      expect(queries.length).toBeLessThanOrEqual(5);

      // 2. Repeating the exact same tagIds skips writes (only reads)
      queries = [];
      await store.collaboration.bulkSetIssueTags(issueIds, tagIds, user.id);
      expect(queries.length).toBeLessThanOrEqual(2);

      // 3. Bulk removal of 50 tags across 100 issues (was 5,002 statements)
      queries = [];
      await store.collaboration.bulkUpdateIssueTags(issueIds, { removeTagIds: tagIds }, user.id);
      expect(queries.length).toBeLessThanOrEqual(5);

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
      expect(queries.length).toBeLessThanOrEqual(5);

      // 5. Bulk clear with [] across 100 issues
      queries = [];
      await store.collaboration.bulkSetIssueTags(issueIds, [], user.id);
      expect(queries.length).toBeLessThanOrEqual(5);
      expect((await store.collaboration.tagsForIssues(issueIds)).size).toBe(0);
    } finally {
      await client.end();
    }
  });
});
