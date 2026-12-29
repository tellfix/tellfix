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

it("backfills denormalized feature vote counts and serves large vote history within transaction limits", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const { projects, features } = createConvexStore(client);
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Popular portal",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const now = Date.now();
  // 6 features x 6,000 votes = 36,000 total votes, exceeding Convex's 32,000
  // per-transaction document read limit if list queries scan featureVotes.
  const featureIds = Array.from({ length: 6 }, (_, i) => `feat-large-${i}`);
  const featureA = featureIds[0] as string;
  await t.run(async ({ db }) => {
    for (const [idx, id] of featureIds.entries()) {
      await db.insert("features", {
        id,
        projectId,
        title: `Feature ${idx}`,
        description: null,
        status: "planned",
        isPublic: true,
        createdAt: now + idx,
        updatedAt: now + idx,
      });
    }
  });

  const voteTotal = 6000;
  for (const featureId of featureIds) {
    for (let start = 0; start < voteTotal; start += 1000) {
      await t.run(async ({ db }) => {
        for (let i = start; i < start + 1000; i++) {
          await db.insert("featureVotes", {
            id: `${featureId}-v-${i}`,
            featureId,
            projectId,
            voterHash: featureId === featureA ? `voter-${i}` : `${featureId}-voter-${i}`,
            voterEmail: null,
            shippedEmailSentAt: null,
            createdAt: now + i,
          });
        }
      });
    }
  }

  let cursor: string | null = null;
  let totalUpdated = 0;
  let batches = 0;
  for (let i = 0; i < 20; i++) {
    const res: { done: boolean; cursor: string | null; updated: number; skipped: number } = await client.mutation(
      api.migrations.featureVoteCounts,
      { cursor, batchSize: 2 },
    );
    totalUpdated += res.updated;
    batches++;
    cursor = res.cursor;
    if (res.done) break;
  }
  expect(totalUpdated).toBe(featureIds.length);
  expect(batches).toBeGreaterThanOrEqual(3);
  expect(await client.mutation(api.migrations.featureVoteCounts, {})).toEqual({
    done: true,
    cursor: null,
    updated: 0,
    skipped: featureIds.length,
  });

  const expectedNewestFirst = [...featureIds].reverse();
  const all = await features.listForProject(projectId);
  expect(all.map((f) => ({ id: f.id, voteCount: f.voteCount }))).toEqual(
    expectedNewestFirst.map((id) => ({ id, voteCount: voteTotal })),
  );

  const pubAnon = await features.listPublicForProject(projectId);
  expect(pubAnon.map((f) => ({ id: f.id, voteCount: f.voteCount, voted: f.voted }))).toEqual(
    expectedNewestFirst.map((id) => ({ id, voteCount: voteTotal, voted: false })),
  );

  const pubVoter = await features.listPublicForProject(projectId, "voter-0");
  expect(pubVoter.map((f) => ({ id: f.id, voteCount: f.voteCount, voted: f.voted }))).toEqual(
    expectedNewestFirst.map((id) => ({ id, voteCount: voteTotal, voted: id === featureA })),
  );

  expect(await features.countVotes(featureA)).toBe(voteTotal);
  expect(
    await features.toggleVote({
      featureId: featureA,
      projectId,
      voterHash: "new-voter",
      voterEmail: null,
      action: "vote",
    }),
  ).toEqual({ voted: true, voteCount: voteTotal + 1 });
  expect(
    await features.toggleVote({
      featureId: featureA,
      projectId,
      voterHash: "new-voter",
      voterEmail: "ada@example.com",
      action: "vote",
    }),
  ).toEqual({ voted: true, voteCount: voteTotal + 1 });
  expect(
    await features.toggleVote({
      featureId: featureA,
      projectId,
      voterHash: "new-voter",
      voterEmail: null,
      action: "unvote",
    }),
  ).toEqual({ voted: false, voteCount: voteTotal });
  expect(
    await features.toggleVote({
      featureId: featureA,
      projectId,
      voterHash: "new-voter",
      voterEmail: null,
      action: "unvote",
    }),
  ).toEqual({ voted: false, voteCount: voteTotal });

  const fetched = await features.get(featureA);
  expect(fetched).not.toBeNull();
  expect("voteCount" in (fetched as object)).toBe(false);
}, 30000);

it("supports pre-backfill legacy features on read and self-heals voteCount on toggleVote and migration", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const { projects, features } = createConvexStore(client);
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Legacy portal",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const now = Date.now();
  const legacyA = "legacy-a";
  const legacyB = "legacy-b";
  await t.run(async ({ db }) => {
    await db.insert("features", {
      id: legacyA,
      projectId,
      title: "Legacy A",
      description: null,
      status: "under_review",
      isPublic: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert("features", {
      id: legacyB,
      projectId,
      title: "Legacy B",
      description: null,
      status: "under_review",
      isPublic: true,
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    for (const voterHash of ["v1", "v2", "v3"]) {
      await db.insert("featureVotes", {
        id: `a-${voterHash}`,
        featureId: legacyA,
        projectId,
        voterHash,
        voterEmail: null,
        shippedEmailSentAt: null,
        createdAt: now,
      });
    }
    for (const voterHash of ["v1", "v2"]) {
      await db.insert("featureVotes", {
        id: `b-${voterHash}`,
        featureId: legacyB,
        projectId,
        voterHash,
        voterEmail: null,
        shippedEmailSentAt: null,
        createdAt: now,
      });
    }
  });

  expect((await features.listForProject(projectId)).map((f) => ({ id: f.id, voteCount: f.voteCount }))).toEqual([
    { id: legacyB, voteCount: 2 },
    { id: legacyA, voteCount: 3 },
  ]);
  expect(
    (await features.listPublicForProject(projectId, "v3")).map((f) => ({
      id: f.id,
      voteCount: f.voteCount,
      voted: f.voted,
    })),
  ).toEqual([
    { id: legacyB, voteCount: 2, voted: false },
    { id: legacyA, voteCount: 3, voted: true },
  ]);
  expect(await features.countVotes(legacyA)).toBe(3);
  expect(await features.countVotes(legacyB)).toBe(2);

  expect(
    await features.toggleVote({
      featureId: legacyA,
      projectId,
      voterHash: "v4",
      voterEmail: null,
      action: "vote",
    }),
  ).toEqual({ voted: true, voteCount: 4 });

  const docsAfterToggle = await t.run(async ({ db }) => {
    const a = await db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", legacyA))
      .unique();
    const b = await db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", legacyB))
      .unique();
    return { a: a?.voteCount, b: b?.voteCount };
  });
  expect(docsAfterToggle).toEqual({ a: 4, b: undefined });

  expect(await client.mutation(api.migrations.featureVoteCounts, {})).toEqual({
    done: true,
    cursor: null,
    updated: 1,
    skipped: 1,
  });
  expect(await client.mutation(api.migrations.featureVoteCounts, {})).toEqual({
    done: true,
    cursor: null,
    updated: 0,
    skipped: 2,
  });

  const docBAfterMigration = await t.run(async ({ db }) => {
    const b = await db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", legacyB))
      .unique();
    return b?.voteCount;
  });
  expect(docBAfterMigration).toBe(2);
});

it("updates denormalized voteCount accurately when merging features with overlapping voters", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { projects, features } = createConvexStore(caller(t));
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Merge portal",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const from = await features.create({ projectId, title: "Duplicate", description: null, isPublic: true });
  const into = await features.create({ projectId, title: "Primary", description: null, isPublic: true });
  expect("voteCount" in from).toBe(false);

  for (const voterHash of ["shared-1", "shared-2", "from-only"]) {
    await features.toggleVote({ featureId: from.id, projectId, voterHash, voterEmail: null, action: "vote" });
  }
  for (const voterHash of ["shared-1", "shared-2", "into-only-1", "into-only-2"]) {
    await features.toggleVote({ featureId: into.id, projectId, voterHash, voterEmail: null, action: "vote" });
  }

  await features.merge(from.id, into.id);

  const survivingDoc = await t.run(async ({ db }) =>
    db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", into.id))
      .unique(),
  );
  expect(survivingDoc?.voteCount).toBe(5);
  expect(await features.countVotes(into.id)).toBe(5);
  expect(await features.listForProject(projectId)).toMatchObject([{ id: into.id, voteCount: 5 }]);
  expect(await features.listPublicForProject(projectId, "from-only")).toMatchObject([
    { id: into.id, voteCount: 5, voted: true },
  ]);
  expect(
    await features.toggleVote({
      featureId: into.id,
      projectId,
      voterHash: "from-only",
      voterEmail: null,
      action: "unvote",
    }),
  ).toEqual({ voted: false, voteCount: 4 });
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

it("counts unresolved root threads across 100 issues without scanning large replies or resolved comments", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const { collaboration } = createConvexStore(client);
  const issueIds = Array.from({ length: 100 }, (_, i) => `issue-${String(i).padStart(3, "0")}`);
  const largeBody = "x".repeat(60_000);

  // 100 issues x (2 large replies + 2 large resolved roots) = ~24 MiB of non-open
  // comments, which exceeds Convex's 16 MiB transaction read limit if scanned via by_issue.
  for (let start = 0; start < 100; start += 10) {
    await t.run(async ({ db }) => {
      for (let i = start; i < start + 10; i++) {
        const issueId = issueIds[i]!;
        const openCount = i % 3;
        const parentId = openCount > 0 ? `open-${i}-0` : `resolved-${i}-0`;
        for (let o = 0; o < openCount; o++) {
          await db.insert("issueComments", {
            id: `open-${i}-${o}`,
            projectId: "proj-1",
            issueId,
            authorId: null,
            parentCommentId: null,
            body: "open root",
            resolvedAt: null,
            resolvedBy: null,
            createdAt: 1 + o,
            updatedAt: 1 + o,
          });
        }
        for (let res = 0; res < 2; res++) {
          await db.insert("issueComments", {
            id: `resolved-${i}-${res}`,
            projectId: "proj-1",
            issueId,
            authorId: null,
            parentCommentId: null,
            body: largeBody,
            resolvedAt: 100,
            resolvedBy: "user-1",
            createdAt: 10 + res,
            updatedAt: 10 + res,
          });
        }
        for (let r = 0; r < 2; r++) {
          await db.insert("issueComments", {
            id: `reply-${i}-${r}`,
            projectId: "proj-1",
            issueId,
            authorId: null,
            parentCommentId: parentId,
            body: largeBody,
            resolvedAt: null,
            resolvedBy: null,
            createdAt: 20 + r,
            updatedAt: 20 + r,
          });
        }
      }
    });
  }

  expect(await client.query(api.collaboration.unresolvedThreadCounts, { issueIds: [] })).toEqual([]);

  // Include duplicate issue IDs to verify deduplication and first-seen ordering.
  const withDuplicates = [issueIds[2]!, ...issueIds, issueIds[1]!, issueIds[0]!];
  const raw = await client.query(api.collaboration.unresolvedThreadCounts, { issueIds: withDuplicates });
  const expectedOrder = [...new Set(withDuplicates)]
    .map((issueId) => ({ issueId, count: Number(issueId.slice(-3)) % 3 }))
    .filter((entry) => entry.count > 0);
  expect(raw).toEqual(expectedOrder);

  const mapped = await collaboration.unresolvedThreadCounts(withDuplicates);
  expect(mapped.size).toBe(expectedOrder.length);
  expect(mapped.get("issue-000")).toBeUndefined();
  expect(mapped.get("issue-001")).toBe(1);
  expect(mapped.get("issue-002")).toBe(2);
});

it("loads tagsForIssues across 100 issues with deduplication, shared tags, orphaned tagIds, and deterministic sort", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const { collaboration } = createConvexStore(client);
  const issueIds = Array.from({ length: 100 }, (_, i) => `issue-${String(i).padStart(3, "0")}`);

  await t.run(async ({ db }) => {
    // Two tags with the same name to verify secondary sort by id, plus distinct names.
    const seedTags = [
      { id: "tag-z", name: "Zeta", slug: "zeta" },
      { id: "tag-a2", name: "Alpha", slug: "alpha-2" },
      { id: "tag-a1", name: "Alpha", slug: "alpha-1" },
      { id: "tag-m", name: "Mid", slug: "mid" },
    ];
    for (const tag of seedTags) {
      await db.insert("projectTags", {
        ...tag,
        projectId: "proj-1",
        description: null,
        createdAt: 1,
      });
    }
    for (let i = 0; i < 100; i++) {
      const issueId = issueIds[i]!;
      if (i === 0) {
        // Only an orphaned tag link -> issue should be omitted from results.
        await db.insert("issueTags", { issueId, tagId: "tag-orphaned", createdAt: 1 });
        continue;
      }
      if (i === 1) {
        // No tags at all -> issue should be omitted from results.
        continue;
      }
      // Insert in unsorted order along with an orphaned tag reference.
      await db.insert("issueTags", { issueId, tagId: "tag-z", createdAt: 1 });
      await db.insert("issueTags", { issueId, tagId: "tag-orphaned", createdAt: 2 });
      await db.insert("issueTags", { issueId, tagId: "tag-a2", createdAt: 3 });
      await db.insert("issueTags", { issueId, tagId: "tag-a1", createdAt: 4 });
      if (i % 2 === 0) {
        await db.insert("issueTags", { issueId, tagId: "tag-m", createdAt: 5 });
      }
    }
  });

  expect(await client.query(api.collaboration.tagsForIssues, { issueIds: [] })).toEqual([]);

  const withDuplicates = [issueIds[5]!, ...issueIds, issueIds[2]!, issueIds[0]!];
  const raw = await client.query(api.collaboration.tagsForIssues, { issueIds: withDuplicates });
  const expectedIds = [...new Set(withDuplicates)].filter((id) => id !== "issue-000" && id !== "issue-001");
  expect(raw.map((r) => r.issueId)).toEqual(expectedIds);

  const mapped = await collaboration.tagsForIssues(withDuplicates);
  expect(mapped.size).toBe(98);
  expect(mapped.get("issue-000")).toBeUndefined();
  expect(mapped.get("issue-001")).toBeUndefined();
  expect(mapped.get("issue-002")?.map((tag) => tag.id)).toEqual(["tag-a1", "tag-a2", "tag-m", "tag-z"]);
  expect(mapped.get("issue-003")?.map((tag) => tag.id)).toEqual(["tag-a1", "tag-a2", "tag-z"]);
});

it("pages listFeatureRecipients across Convex transaction limits and projects only id and email", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const query = vi.spyOn(client, "query");
  const { projects, features, issues } = createConvexStore(client);
  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Recipients page",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const feature = await features.create({ projectId, title: "Big feature", description: null });
  const template = issueInput(projectId);
  const at = new Date("2026-01-01").getTime();
  const total = 300;
  for (let start = 0; start < total; start += 100) {
    await t.run(async ({ db }) => {
      for (let i = start; i < start + 100; i++) {
        const id = String(i).padStart(4, "0");
        await db.insert("issues", {
          ...template,
          id,
          createdAt: at,
          featureId: feature.id,
          audioTranscript: null,
          videoTranscript: null,
          metadata: {
            ...template.metadata,
            identity: i % 2 === 0 ? { email: `user${id}@example.com` } : undefined,
          },
        });
      }
    });
  }

  query.mockClear();
  const recipients = await issues.listFeatureRecipients(projectId, feature.id);
  expect(query.mock.calls.length).toBeGreaterThan(1);
  expect(recipients).toHaveLength(total / 2);
  expect(recipients[0]).toEqual({ id: "0298", email: "user0298@example.com" });
  expect(recipients.at(-1)).toEqual({ id: "0000", email: "user0000@example.com" });
  expect(Object.keys(recipients[0] ?? {}).sort()).toEqual(["email", "id"]);
});

it("deletes a project larger than one transaction across bounded mutations without leaving orphans", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const client = caller(t);
  const mutation = vi.spyOn(client, "mutation");
  const { projects, features } = createConvexStore(client);

  const { id: projectId } = await projects.create({
    teamId: "t",
    name: "Huge project",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  const { id: otherProjectId } = await projects.create({
    teamId: "t",
    name: "Other project",
    key: generateProjectKey(),
    allowedOrigins: [],
  });

  const template = issueInput(projectId);
  const otherTemplate = issueInput(otherProjectId);
  const feature = await features.create({ projectId, title: "Feature", description: null });
  const otherFeature = await features.create({ projectId: otherProjectId, title: "Other", description: null });

  // Seed 35 large issues (~21 MiB total) to exceed Convex's 16 MiB per-transaction read limit,
  // plus rows across every dependent table and a single issue with >256 comments/events to test mid-issue resume.
  const payload = "x".repeat(600_000);
  for (let batch = 0; batch < 7; batch++) {
    await t.run(async ({ db }) => {
      for (let i = 0; i < 5; i++) {
        const index = batch * 5 + i;
        const issueId = `big-${index}`;
        const docId = await db.insert("issues", {
          ...template,
          id: issueId,
          createdAt: 1000 + index,
          featureId: feature.id,
          duplicateOf: index > 0 && index <= 5 ? "big-0" : null,
          videoTranscript: null,
          audioTranscript: payload,
        });
        await db.insert("issueSearch", {
          issue: docId,
          projectId,
          createdAt: 1000 + index,
          id: issueId,
          terms: "abc",
        });
      }
    });
  }

  await t.run(async ({ db }) => {
    const destId = "dest-1";
    await db.insert("destinations", {
      id: destId,
      projectId,
      connectionId: "conn-1",
      provider: "github",
      config: { owner: "o", repo: "r", labels: [] },
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert("projectTags", {
      id: "tag-1",
      projectId,
      name: "Bug",
      slug: "bug",
      description: null,
      createdAt: 1,
    });
    await db.insert("projectTags", {
      id: "tag-orphan-link",
      projectId,
      name: "Orphan",
      slug: "orphan",
      description: null,
      createdAt: 1,
    });
    await db.insert("issueTags", { issueId: "big-0", tagId: "tag-1", createdAt: 1 });
    await db.insert("issueTags", { issueId: "non-existent-issue", tagId: "tag-orphan-link", createdAt: 1 });

    await db.insert("deliveries", {
      id: "del-issue",
      issueId: "big-0",
      destinationId: destId,
      provider: "github",
      status: "sent",
      externalId: "1",
      externalUrl: "https://example.com/1",
      error: null,
      attempts: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    // Delivery referencing this project's destination from an issue in another project:
    // destination deletion must clear destinationId to null while keeping the delivery.
    await db.insert("deliveries", {
      id: "del-other-issue",
      issueId: "other-issue",
      destinationId: destId,
      provider: "github",
      status: "sent",
      externalId: "2",
      externalUrl: "https://example.com/2",
      error: null,
      attempts: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await db.insert("issueCommentLinks", {
      commentId: null,
      provider: "github",
      destinationId: destId,
      externalCommentId: "ext-dest-only",
      createdAt: 1,
    });

    await db.insert("issueShares", {
      id: "share-1",
      issueId: "big-0",
      tokenHash: "hash-1",
      includeReporter: false,
      createdBy: null,
      createdAt: 1,
      expiresAt: null,
      revokedAt: null,
    });
    await db.insert("featureVotes", {
      id: "vote-1",
      featureId: feature.id,
      projectId,
      voterHash: "v1",
      voterEmail: null,
      createdAt: 1,
    });
    await db.insert("ingestKeys", {
      projectId,
      key: "idem-1",
      issueId: "big-0",
      createdAt: 1,
    });
    await db.insert("shopifyShops", {
      shop: "store.myshopify.com",
      credentials: null,
      scopes: "read_products",
      tokenHash: null,
      projectId,
      installedAt: 1,
      uninstalledAt: null,
    });
    await db.insert("reviewLinks", {
      id: "rl-1",
      projectId,
      name: "Review",
      email: null,
      tokenHash: "rl-hash-1",
      createdBy: null,
      createdAt: 1,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
    });
    await db.insert("emailUnsubscribes", {
      projectId,
      email: "unsub@example.com",
      createdAt: 1,
    });
    for (const viewProjectId of [projectId, otherProjectId]) {
      await db.insert("savedViews", {
        id: `view-${viewProjectId}`,
        projectId: viewProjectId,
        teamId: "t",
        createdBy: "u1",
        name: "Urgent",
        visibility: "team",
        pinned: true,
        filters: {},
        createdAt: 1,
        updatedAt: 1,
      });
    }
    await db.insert("usageBuckets", {
      projectId,
      dayStart: 86_400_000,
      count: 35,
    });
    await db.insert("usageBuckets", {
      projectId: otherProjectId,
      dayStart: 86_400_000,
      count: 1,
    });

    // Seed an unaffected project's issue & children to verify deletion stays scoped.
    const otherDocId = await db.insert("issues", {
      ...otherTemplate,
      id: "other-issue",
      createdAt: 2000,
      featureId: otherFeature.id,
      duplicateOf: "big-0",
      videoTranscript: null,
      audioTranscript: null,
    });
    await db.insert("issueSearch", {
      issue: otherDocId,
      projectId: otherProjectId,
      createdAt: 2000,
      id: "other-issue",
      terms: "xyz",
    });
  });

  // Seed 300 events and 300 comments (with mentions and links) on big-0 so a single issue spans multiple batches.
  await t.run(async ({ db }) => {
    for (let i = 0; i < 300; i++) {
      await db.insert("issueEvents", {
        id: `ev-${i}`,
        issueId: "big-0",
        actorId: null,
        kind: "status",
        from: "new",
        to: "open",
        createdAt: i,
      });
      const commentId = `c-${i}`;
      await db.insert("issueComments", {
        id: commentId,
        projectId,
        issueId: "big-0",
        authorId: null,
        parentCommentId: null,
        body: `comment ${i}`,
        resolvedAt: null,
        resolvedBy: null,
        createdAt: i,
        updatedAt: i,
      });
      if (i < 5) {
        await db.insert("commentMentions", {
          commentId,
          mentionedUserId: "u1",
          createdAt: i,
        });
        await db.insert("issueCommentLinks", {
          commentId,
          provider: "github",
          destinationId: "dest-1",
          externalCommentId: `ext-c-${i}`,
          createdAt: i,
        });
      }
    }
  });

  mutation.mockClear();
  await projects.delete(projectId);

  expect(mutation.mock.calls.length).toBeGreaterThan(1);
  expect(await projects.get(projectId)).toBeNull();
  expect(await projects.get(otherProjectId)).not.toBeNull();

  // Verify zero orphaned rows remain for the deleted project and unaffected records stay intact.
  await t.run(async ({ db }) => {
    expect(
      await db
        .query("issues")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect(),
    ).toEqual([]);
    expect(await db.query("issueSearch").collect()).toMatchObject([{ projectId: otherProjectId, id: "other-issue" }]);
    expect(await db.query("issueEvents").collect()).toEqual([]);
    expect(await db.query("issueShares").collect()).toEqual([]);
    expect(await db.query("issueTags").collect()).toEqual([]);
    expect(await db.query("issueComments").collect()).toEqual([]);
    expect(await db.query("commentMentions").collect()).toEqual([]);
    expect(await db.query("issueCommentLinks").collect()).toEqual([]);
    expect(await db.query("projectTags").collect()).toEqual([]);
    expect(await db.query("savedViews").collect()).toMatchObject([{ projectId: otherProjectId }]);
    expect(await db.query("featureVotes").collect()).toEqual([]);
    expect(await db.query("features").collect()).toMatchObject([{ projectId: otherProjectId }]);
    expect(await db.query("destinations").collect()).toEqual([]);
    expect(await db.query("ingestKeys").collect()).toEqual([]);
    expect(await db.query("reviewLinks").collect()).toEqual([]);
    expect(await db.query("emailUnsubscribes").collect()).toEqual([]);
    expect(await db.query("usageBuckets").collect()).toMatchObject([{ projectId: otherProjectId, count: 1 }]);
    expect(await db.query("shopifyShops").collect()).toMatchObject([{ shop: "store.myshopify.com", projectId: null }]);
    expect(await db.query("deliveries").collect()).toMatchObject([{ id: "del-other-issue", destinationId: null }]);
    // Cross-project duplicateOf reference cleared to null while the other project's issue survives.
    const otherIssue = await db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", "other-issue"))
      .unique();
    expect(otherIssue?.duplicateOf).toBeNull();
  });

  // Deleting a missing project is a fast no-op returning { done: true }.
  expect(await client.mutation(api.projects.remove, { id: "missing-project" })).toEqual({ done: true });
}, 30000);
