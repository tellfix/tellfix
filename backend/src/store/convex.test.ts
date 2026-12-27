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
