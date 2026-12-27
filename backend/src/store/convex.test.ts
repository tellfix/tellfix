import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { convexTest } from "convex-test";
import { beforeAll, expect, it, vi } from "vitest";

import { api } from "../../convex/_generated/api.js";
import schema from "../../convex/schema.ts";
import { generateProjectKey } from "../lib/projectKey.ts";
import { describeStoreConformance, issueInput } from "../testing/store-conformance.ts";
import type { ConvexCaller } from "../convex-caller.ts";
import { createConvexStore } from "./convex.ts";

// The Convex store and the functions in convex/, run together in-process with
// convex-test: the same conformance suite as Postgres and the in-memory store,
// without a Convex deployment. convex-test checks every write and every
// function's arguments against the real schema and validators, so a field the
// shared schema gained but convex/validators.ts did not fails here.
// (test/store-conformance.int.test.ts runs the suite against a real local
// deployment with TEST_STORE=convex.)

const SECRET = "convex-test-server-secret";

/** convex/'s modules as convex-test loads them: every function file, and
 *  _generated so it can find the folder. */
const convexDir = join(import.meta.dirname, "../../convex");
const modules: Record<string, () => Promise<unknown>> = Object.fromEntries(
  readdirSync(convexDir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(ts|js)$/.test(file) && !file.endsWith(".d.ts"))
    .map((file) => [`./${relative(import.meta.dirname, join(convexDir, file))}`, () => import(join(convexDir, file))]),
);

/** The backend's caller, with convex-test in place of a deployment. */
function caller(deployment = convexTest(schema, modules)): ConvexCaller {
  // convex-test types each call by its function; the caller's own signature
  // already does that, so it is called untyped here
  const t = deployment as unknown as {
    query(fn: unknown, args: object): Promise<never>;
    mutation(fn: unknown, args: object): Promise<never>;
  };
  return {
    query: (fn, args) => t.query(fn, { ...args, secret: SECRET }),
    mutation: (fn, args) => t.mutation(fn, { ...args, secret: SECRET }),
  };
}

let store = createConvexStore(caller());

beforeAll(() => {
  vi.stubEnv("TELLFIX_SERVER_SECRET", SECRET);
});

describeStoreConformance("Convex (convex-test)", {
  store: () => store,
  reset: async () => {
    store = createConvexStore(caller());
  },
});

it("pages a project larger than one transaction and backfills it while reports change", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const query = vi.spyOn(client, "query");
  const { projects, issues, triage, retention } = createConvexStore(client);
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Large",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const at = new Date("2026-01-01");
  // More than 16 MiB of reports with one timestamp. Only the oldest two
  // match both terms. Reproduce a deployment predating status and kind.
  const size = 1100;
  const template = issueInput(projectId);
  const transcript = "something on this page is broken ".repeat(500);
  await t.run(async ({ db }) => {
    const project = await db.query("projects").unique();
    await db.patch(project!._id, { issueIndex: undefined, issueCount: size });
  });
  for (let start = 0; start < size; start += 100) {
    await t.run(async ({ db }) => {
      for (let i = start; i < start + 100; i++) {
        await db.insert("issues", {
          ...template,
          id: String(i).padStart(4, "0"),
          createdAt: at.getTime(),
          kind: undefined,
          text: i < 2 ? "Unexpected ÉCRAN-x!" : "ordinary",
          audioTranscript: transcript,
          videoTranscript: null,
        });
      }
    });
  }
  const rare = { q: "CRAN-X! billing" };
  expect((await issues.listForProject(projectId, { ...rare, limit: 2 })).map((r) => r.id)).toEqual(["0001", "0000"]);
  expect(query.mock.calls.length).toBeGreaterThan(1);
  const migrate = () => client.mutation(api.migrations.issueIndex, { projectId });
  expect(await migrate()).toEqual({ done: false, added: 64 });
  expect((await issues.countByStatus(projectId)).open).toBe(size);
  await triage.apply(["0001", "1099", "0001"], { status: "resolved" }, null);
  await retention.deleteIssues(["0002", "1098"]);
  await issues.create(issueInput(projectId, { id: "import", kind: "feature", createdAt: at, status: "in_progress" }));
  await issues.setTranscript("1099", "video", { status: "done", text: "ÉCRAN-x!" });
  for (let i = 0; i < 30; i++) {
    if ((await migrate()).done) break;
  }
  expect(await migrate()).toEqual({ done: true, added: 0 });
  query.mockClear();
  expect(await issues.countByStatus(projectId)).toEqual({
    new: 0,
    open: size - 4,
    in_progress: 1,
    resolved: 2,
    closed: 0,
  });
  expect(await issues.countForProject(projectId, { kind: "bug", status: ["resolved", "resolved"] })).toBe(2);
  expect(await issues.countForProject(projectId, { kind: "feature" })).toBe(1);
  expect((await issues.countByStatus(projectId, rare)).resolved).toBe(2);
  expect(query).toHaveBeenCalledTimes(4);
  expect((await issues.countByStatus(projectId, { since: at.getTime() })).resolved).toBe(2);
  expect(await issues.countForProject(projectId, { since: at.getTime() + 1 })).toBe(0);
  expect(await issues.listForProject(projectId, { ...rare, since: at.getTime() + 1 })).toEqual([]);
  expect(await projects.listForTeams(["t"], new Map([["t", at.getTime() + 1]]))).toMatchObject([
    { issueCount: 0, featureRequestCount: 0 },
  ]);
  const first = await issues.listSummariesForProject(projectId, { ...rare, limit: 2 });
  expect(first.map((r) => r.id)).toEqual(["1099", "0001"]);
  await retention.deleteIssues(["0001"]);
  const after = { id: "0001", createdAt: at };
  expect((await issues.listForProject(projectId, { ...rare, after })).map((r) => r.id)).toEqual(["0000"]);
  expect((await issues.countByStatus(projectId)).resolved).toBe(1);
  // One common term exceeds Convex's search result cap. Don't truncate,
  // and don't lose the later, rare word when falling back to ordered pages.
  expect(await issues.countForProject(projectId, { q: "something" })).toBe(size - 3);
  expect((await issues.listForProject(projectId, { q: "something CRAN-X!", limit: 2 })).map((r) => r.id)).toEqual([
    "1099",
    "0000",
  ]);
  await issues.setTranscript("1099", "video", { status: "done", text: "changed" });
  expect(await issues.countForProject(projectId, rare)).toBe(1);
}, 30000);

it("keeps substring matches beyond the term budget and cleans up the index", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { projects, issues } = createConvexStore(caller(t));
  const { id } = await projects.create({ teamId: "t", name: "Long", key: generateProjectKey(), allowedOrigins: [] });
  const report = issueInput(id);
  await issues.create(report);
  const long = Array.from({ length: 4000 }, (_, i) => String.fromCharCode(0x4000 + i)).join("");
  await issues.setTranscript(report.id, "audio", { status: "done", text: long + " ending!" });
  expect(await issues.countForProject(id, { q: "DING!" })).toBe(1);
  expect(await issues.countForProject(id, { q: "!" })).toBe(1);
  expect(await issues.countForProject(id, { q: "absent" })).toBe(0);
  await projects.delete(id);
  expect(await t.run((ctx) => ctx.db.query("issueSearch").collect())).toEqual([]);
});

it("bounds bytes even for a small number of large filtered reports and merged counts", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { projects, issues, features } = createConvexStore(caller(t));
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Large reports",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const template = issueInput(projectId);
  const feature = await features.create({ projectId, title: "Large", description: null });
  for (let batch = 0; batch < 3; batch++) {
    await t.run(async ({ db }) => {
      for (let i = 0; i < 10; i++) {
        const id = String(10 * batch + i);
        await db.insert("issues", {
          ...template,
          id,
          createdAt: 1,
          kind: "feature",
          featureId: feature.id,
          duplicateOf: "parent",
          status: "closed",
          closeReason: "duplicate",
          videoTranscript: null,
          audioTranscript: "x".repeat(600000),
        });
        await db.insert("issueTags", { issueId: id, tagId: "tag", createdAt: 1 });
        await db.insert("issueComments", {
          id,
          projectId,
          issueId: id,
          authorId: null,
          parentCommentId: null,
          body: "open",
          resolvedAt: null,
          resolvedBy: null,
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
  }
  const filter = { featureId: feature.id, tagId: "tag", unresolved: true };
  expect(await issues.countForProject(projectId, filter)).toBe(30);
  expect(await features.listForProject(projectId, 1)).toMatchObject([{ requestCount: 30 }]);
  expect(await features.listForProject(projectId, 2)).toMatchObject([{ requestCount: 0 }]);
  expect((await issues.listForProject(projectId, { ...filter, limit: 12 })).map((row) => row.id)).toEqual(
    Array.from({ length: 30 }, (_, i) => String(i))
      .sort()
      .reverse()
      .slice(0, 12),
  );
  expect(await issues.mergedCounts(projectId, ["none", "parent", "parent", "other"])).toEqual(
    new Map([["parent", 30]]),
  );
});

it("batches listUnsubscribedEmails into one RPC per 500 unique addresses and skips empty input", async () => {
  const t = convexTest(schema, modules);
  const client = caller(t);
  const query = vi.spyOn(client, "query");
  const { projects } = createConvexStore(client);
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Unsub batch",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  await projects.unsubscribeEmail(projectId, "u0@example.com");
  await projects.unsubscribeEmail(projectId, "u500@example.com");

  query.mockClear();
  expect(await projects.listUnsubscribedEmails(projectId, [])).toEqual(new Set());
  expect(query).toHaveBeenCalledTimes(0);

  const first500 = Array.from({ length: 500 }, (_, i) => `u${i}@example.com`);
  expect(await projects.listUnsubscribedEmails(projectId, [...first500, "U0@EXAMPLE.COM"])).toEqual(
    new Set(["u0@example.com"]),
  );
  expect(query).toHaveBeenCalledTimes(1);

  query.mockClear();
  expect(await projects.listUnsubscribedEmails(projectId, [...first500, "u500@example.com"])).toEqual(
    new Set(["u0@example.com", "u500@example.com"]),
  );
  expect(query).toHaveBeenCalledTimes(2);
});

it("counts >16 MiB of multi-day reports with daily usage buckets, bounded boundary scans, and backfill", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const query = vi.spyOn(client, "query");
  const { teams, projects, issues, billing, retention } = createConvexStore(client);

  const ownerId = "usage-owner";
  const otherId = "usage-other";
  const team = await teams.create({ name: "Usage Team", ownerId });
  const { id: projectId } = await projects.create({
    teamId: team.id,
    name: "Heavy Usage",
    key: generateProjectKey(),
    allowedOrigins: [],
  });

  // Simulate a legacy project predating usageBuckets.
  await t.run(async ({ db }) => {
    const project = await db.query("projects").unique();
    await db.patch(project!._id, { usageIndex: undefined, issueIndex: undefined, issueCount: 1200 });
  });

  const DAY_MS = 86_400_000;
  const day0 = Date.UTC(2026, 0, 1);
  const transcript = "something on this page is broken ".repeat(500); // ~16.5 KiB each -> >19 MiB total
  const template = issueInput(projectId);
  const totalSeeded = 1200; // 6 days * 200 reports/day
  let expectedBillable = 0;
  let expectedPartialWindow = 0; // [day0 + 12h, day5 + 12h)
  const partialSince = day0 + 12 * 3_600_000;
  const partialUntil = day0 + 5 * DAY_MS + 12 * 3_600_000;

  const allDocs = Array.from({ length: totalSeeded }, (_, i) => {
    const dayOffset = Math.floor(i / 200);
    const withinDay = i % 200;
    // Exercise exact midnight, mid-day ties (10 identical timestamps per day), and end-of-day timestamps.
    const offsetMs =
      withinDay === 0 ? 0 : withinDay <= 10 ? 12 * 3_600_000 : withinDay === 199 ? DAY_MS - 1 : withinDay * 60_000;
    const createdAt = day0 + dayOffset * DAY_MS + offsetMs;
    // Every 20th report is imported (excluded); every 3rd non-imported has legacy importSource: undefined (included).
    const isImported = i % 20 === 0;
    const importSource = isImported ? "bugherd" : i % 3 === 0 ? undefined : null;
    const importId = isImported ? `bh-${i}` : null;
    if (!isImported) {
      expectedBillable++;
      if (createdAt >= partialSince && createdAt < partialUntil) expectedPartialWindow++;
    }
    return {
      ...template,
      id: String(i).padStart(4, "0"),
      createdAt,
      importSource,
      importId,
      audioTranscript: transcript,
      videoTranscript: null,
    };
  });
  for (let start = 0; start < allDocs.length; start += 100) {
    const batch = allDocs.slice(start, start + 100);
    await t.run(async ({ db }) => {
      for (const doc of batch) await db.insert("issues", doc);
    });
  }

  // Before backfill: bounded scans succeed under Convex's 16 MiB transaction limit.
  query.mockClear();
  expect(await billing.countUsageForUser(ownerId, new Date(day0), new Date(day0 + 6 * DAY_MS))).toBe(expectedBillable);
  expect(query.mock.calls.length).toBeGreaterThan(1);

  expect(await billing.countUsageForUser(ownerId, new Date(partialSince), new Date(partialUntil))).toBe(
    expectedPartialWindow,
  );
  // Empty window short-circuits without querying.
  query.mockClear();
  expect(await billing.countUsageForUser(ownerId, new Date(day0), new Date(day0))).toBe(0);
  expect(query).toHaveBeenCalledTimes(0);

  // Start resumable backfill, then interleave concurrent creates and retention deletes.
  const migrate = () => client.mutation(api.migrations.usageBuckets, { projectId });
  const firstBatch = await migrate();
  expect(firstBatch.done).toBe(false);
  expect(firstBatch.added).toBeGreaterThan(0);

  // Mid-backfill reads still fall back to bounded scans and remain exact.
  expect(await billing.countUsageForUser(ownerId, new Date(day0), new Date(day0 + 6 * DAY_MS))).toBe(expectedBillable);

  // Delete one already-scanned billable issue (0001, at partialSince), one not-yet-scanned
  // billable issue (1199, after partialUntil), and one imported issue (0020).
  await retention.deleteIssues(["0001", "1199", "0020"]);
  expectedBillable -= 2;
  expectedPartialWindow -= 1;

  // Create a new billable report after cutoff (day 6) and an imported report on day 6.
  const day6 = day0 + 6 * DAY_MS;
  await issues.create(issueInput(projectId, { id: "new-billable", createdAt: new Date(day6 + 1000) }));
  await issues.create(
    issueInput(projectId, {
      id: "new-imported",
      createdAt: new Date(day6 + 2000),
      importSource: "github",
      importId: "gh-1",
    }),
  );

  // Finish backfill.
  for (let i = 0; i < 40; i++) {
    if ((await migrate()).done) break;
  }
  expect(await migrate()).toEqual({ done: true, added: 0 });

  // After backfill: full UTC-day windows read only O(days) bucket rows in a single query.
  query.mockClear();
  expect(await billing.countUsageForUser(ownerId, new Date(day0), new Date(day6))).toBe(expectedBillable);
  expect(query).toHaveBeenCalledTimes(1);

  query.mockClear();
  expect(await billing.countUsageForUser(ownerId, new Date(day0))).toBe(expectedBillable + 1);
  expect(query).toHaveBeenCalledTimes(1);

  // Partial boundary-day window combines interior buckets with bounded boundary scans.
  query.mockClear();
  expect(await billing.countUsageForUser(ownerId, new Date(partialSince), new Date(partialUntil))).toBe(
    expectedPartialWindow,
  );
  const partialQueries = query.mock.calls.length;
  expect(partialQueries).toBeGreaterThanOrEqual(1);
  expect(partialQueries).toBeLessThanOrEqual(3);

  // Retention delete after backfill decrements/deletes the corresponding day bucket.
  await retention.deleteIssues(["new-billable", "new-imported"]);
  expect(await billing.countUsageForUser(ownerId, new Date(day0))).toBe(expectedBillable);
  const day6Bucket = await t.run(({ db }) =>
    db
      .query("usageBuckets")
      .withIndex("by_project_day", (q) => q.eq("projectId", projectId).eq("dayStart", day6))
      .unique(),
  );
  expect(day6Bucket).toBeNull();

  // Team ownership changes reflect immediately without touching buckets.
  const invite = await teams.createInvite({
    teamId: team.id,
    email: "other@example.com",
    role: "member",
    invitedBy: ownerId,
    expiresAt: new Date(Date.now() + 60_000),
  });
  await teams.acceptInvite(invite.id, otherId, new Date());
  expect(await billing.countUsageForUser(otherId, new Date(day0), new Date(day6))).toBe(0);
  await teams.setRole(team.id, otherId, "owner");
  expect(await billing.countUsageForUser(otherId, new Date(day0), new Date(day6))).toBe(expectedBillable);
  await teams.removeMember(team.id, otherId);
  expect(await billing.countUsageForUser(otherId, new Date(day0), new Date(day6))).toBe(0);

  // Project deletion cleans up all usageBuckets rows for the deleted project.
  const { id: smallProjectId } = await projects.create({
    teamId: team.id,
    name: "Cleanup Project",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  await issues.create(issueInput(smallProjectId, { createdAt: new Date(day0 + 1000) }));
  await issues.create(issueInput(smallProjectId, { createdAt: new Date(day0 + DAY_MS + 1000) }));
  expect(
    await t.run(({ db }) =>
      db
        .query("usageBuckets")
        .withIndex("by_project_day", (q) => q.eq("projectId", smallProjectId))
        .collect(),
    ),
  ).toHaveLength(2);
  await projects.delete(smallProjectId);
  expect(
    await t.run(({ db }) =>
      db
        .query("usageBuckets")
        .withIndex("by_project_day", (q) => q.eq("projectId", smallProjectId))
        .collect(),
    ),
  ).toEqual([]);
}, 30000);
