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
