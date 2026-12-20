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
});
