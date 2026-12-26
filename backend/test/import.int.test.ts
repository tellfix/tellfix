import type { Issue, ImportResult } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { IMPORT_BODY_MAX } from "../src/routes/import.ts";
import { getStore } from "../src/store/index.ts";
import { stored } from "./harness.ts";
import { addMember, authCookie, makeProject, makeToken, makeUser, settled, teamOf } from "./helpers.ts";

// POST /api/projects/:id/issues/import: reports from BugHerd, Marker.io or
// another tool, in bulk. What `tellfix issue import` and the MCP server's
// import_issues send.

// The backend as configured, but sending webhooks with the global fetch that
// a test stubs, as webhooks-out.int.test.ts does.
const { integrations: configured = {}, ...options } = fromEnv();
const viaGlobalFetch = (input: string | URL | Request, init?: RequestInit) => globalThis.fetch(input, init);
const app = createApp({
  ...options,
  integrations: { ...configured, webhook: { ...configured.webhook!, fetch: viaGlobalFetch as typeof fetch } },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const JSON_HEADERS = { "content-type": "application/json" };
const HOOK = "https://hooks.zapier.com/hooks/catch/123/abcdef/";

async function setup() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const token = await makeToken(me.id);
  return { me, project, headers: { ...token.headers, ...JSON_HEADERS } };
}

async function importInto(projectId: string, headers: Record<string, string>, body: unknown) {
  return app.request(`/api/projects/${projectId}/issues/import`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const BUGHERD = [
  {
    source: "bugherd",
    originalId: "101",
    title: "Logo is blurry",
    text: "On retina screens the header logo is blurry.",
    status: "open",
    priority: "high",
    pageUrl: "https://shop.test/",
    reporterName: "Ada",
    reporterEmail: "ada@shop.test",
    createdAt: "2025-03-04T05:06:07Z",
    screenshotUrl: "https://files.bugherd.test/101.png",
    sourceUrl: "https://www.bugherd.test/projects/1/tasks/101",
    userAgent: "Chrome 120 on macOS",
    fields: [{ label: "Tag", value: "design" }],
  },
  { source: "bugherd", originalId: "102", text: "Let me pay with PayPal", kind: "feature" },
];

describe("POST /api/projects/:id/issues/import", () => {
  it("creates each report with what the original said, marked as imported", async () => {
    const { project, headers } = await setup();

    const res = await importInto(project.id, headers, { items: BUGHERD });

    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportResult;
    expect(body).toMatchObject({ created: 2, skipped: 0, failed: 0 });
    const [first, second] = body.results;
    expect(first).toMatchObject({ index: 0, source: "bugherd", originalId: "101", status: "created" });
    expect(second).toMatchObject({ index: 1, originalId: "102", status: "created" });

    const got = await app.request(`/api/issues/${first && "id" in first ? first.id : ""}`, { headers });
    const issue = (await got.json()) as Issue;
    expect(issue).toMatchObject({
      kind: "bug",
      status: "open",
      priority: "high",
      createdAt: "2025-03-04T05:06:07.000Z",
      text: "Logo is blurry\n\nOn retina screens the header logo is blurry.",
      imported: { source: "bugherd", originalId: "101" },
    });
    expect(issue.metadata).toMatchObject({
      url: "https://shop.test/",
      userAgent: "Chrome 120 on macOS",
      identity: { name: "Ada", email: "ada@shop.test" },
      fields: [
        { label: "In bugherd", value: "https://www.bugherd.test/projects/1/tasks/101", type: "url" },
        { label: "Screenshot", value: "https://files.bugherd.test/101.png", type: "url" },
        { label: "Tag", value: "design" },
      ],
    });
    // nothing to sign: the files stay where they were
    expect(issue.screenshot).toBeUndefined();

    const listed = await app.request(`/api/projects/${project.id}/issues?kind=feature`, { headers });
    expect(((await listed.json()) as Issue[]).map((i) => i.text)).toEqual(["Let me pay with PayPal"]);
  });

  it("skips what it already imported, so running an import again adds only what is new", async () => {
    const { project, headers } = await setup();
    const first = (await (await importInto(project.id, headers, { items: BUGHERD })).json()) as ImportResult;

    const again = await importInto(project.id, headers, {
      items: [...BUGHERD, { source: "BugHerd", originalId: "103", text: "New since last time" }],
    });

    const body = (await again.json()) as ImportResult;
    expect(body).toMatchObject({ created: 1, skipped: 2, failed: 0 });
    // a skip names the report already there
    expect(body.results[0]).toEqual({ ...first.results[0], status: "skipped" });
    expect(body.results[2]).toMatchObject({ source: "bugherd", originalId: "103", status: "created" });
    expect(await stored.issueCount(project.id)).toBe(3);
  });

  it("adds an item twice in one batch once and reports its id on the skipped duplicate", async () => {
    const { project, headers } = await setup();
    const first = { source: "markerio", originalId: "MK-9", title: "Twice" };
    const second = { source: "MarkerIO", originalId: "MK-9", title: "Twice again" };
    const body = (await (await importInto(project.id, headers, { items: [first, second] })).json()) as ImportResult;
    expect(body).toMatchObject({ created: 1, skipped: 1, failed: 0 });
    expect(body.results[0]).toMatchObject({ index: 0, source: "markerio", originalId: "MK-9", status: "created" });
    const createdId = body.results[0]?.status === "created" ? body.results[0].id : undefined;
    expect(createdId).toBeTruthy();
    expect(body.results[1]).toEqual({
      index: 1,
      source: "markerio",
      originalId: "MK-9",
      status: "skipped",
      id: createdId,
    });
  });

  it("preserves exact index ordering across mixed invalid, existing, new, and in-batch duplicate items", async () => {
    const { project, headers } = await setup();
    const seed = (await (
      await importInto(project.id, headers, {
        items: [{ source: "bugherd", originalId: "existing-1", text: "Already here" }],
      })
    ).json()) as ImportResult;
    const existingId = seed.results[0]?.status === "created" ? seed.results[0].id : "";

    const res = await importInto(project.id, headers, {
      items: [
        { source: "bugherd", originalId: "bad-0" }, // 0: invalid
        { source: "bugherd", originalId: "new-1", text: "First new" }, // 1: created
        { source: "bugherd", originalId: "existing-1", text: "Dup of stored" }, // 2: skipped (existingId)
        { source: "bugherd", originalId: "new-1", text: "Dup in batch" }, // 3: skipped (new-1 id)
        { source: "markerio", originalId: "new-2", text: "Second new" }, // 4: created
        { source: "bugherd", originalId: "existing-1", text: "Second dup of stored" }, // 5: skipped (existingId)
      ],
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportResult;
    expect(body).toMatchObject({ created: 2, skipped: 3, failed: 1 });
    expect(body.results.map((r) => r.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(body.results[0]?.status).toBe("failed");
    expect(body.results[1]).toMatchObject({ index: 1, source: "bugherd", originalId: "new-1", status: "created" });
    const new1Id = body.results[1]?.status === "created" ? body.results[1].id : "";
    expect(body.results[2]).toEqual({
      index: 2,
      source: "bugherd",
      originalId: "existing-1",
      status: "skipped",
      id: existingId,
    });
    expect(body.results[3]).toEqual({
      index: 3,
      source: "bugherd",
      originalId: "new-1",
      status: "skipped",
      id: new1Id,
    });
    expect(body.results[4]).toMatchObject({ index: 4, source: "markerio", originalId: "new-2", status: "created" });
    expect(body.results[5]).toEqual({
      index: 5,
      source: "bugherd",
      originalId: "existing-1",
      status: "skipped",
      id: existingId,
    });
  });

  it("batches a 100-item import into one findImportedMany call, zero findImported calls, and bounded create concurrency", async () => {
    const { project, headers } = await setup();
    const baseStore = getStore();
    let findImportedCalls = 0;
    let findImportedManyCalls = 0;
    let inFlightCreates = 0;
    let maxInFlightCreates = 0;

    const instrumentedStore = {
      ...baseStore,
      issues: {
        ...baseStore.issues,
        findImported: async (...args: Parameters<typeof baseStore.issues.findImported>) => {
          findImportedCalls++;
          return baseStore.issues.findImported(...args);
        },
        findImportedMany: async (...args: Parameters<typeof baseStore.issues.findImportedMany>) => {
          findImportedManyCalls++;
          return baseStore.issues.findImportedMany(...args);
        },
        create: async (...args: Parameters<typeof baseStore.issues.create>) => {
          inFlightCreates++;
          maxInFlightCreates = Math.max(maxInFlightCreates, inFlightCreates);
          try {
            return await baseStore.issues.create(...args);
          } finally {
            inFlightCreates--;
          }
        },
      },
    };
    const instrumentedApp = createApp({ ...options, store: instrumentedStore });

    const items = Array.from({ length: 100 }, (_, i) => ({
      source: i % 2 === 0 ? "bugherd" : "markerio",
      originalId: `batch-${i}`,
      text: `Report ${i}`,
    }));
    const res = await instrumentedApp.request(`/api/projects/${project.id}/issues/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportResult;
    expect(body).toMatchObject({ created: 100, skipped: 0, failed: 0 });
    expect(body.results.map((r) => r.index)).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(findImportedManyCalls).toBe(1);
    expect(findImportedCalls).toBe(0);
    // A store where creates conflict asks for fewer at once (Convex: one).
    expect(maxInFlightCreates).toBe(baseStore.issues.createConcurrency ?? 10);
  });

  it("creates no more at once than the store takes", async () => {
    const { project, headers } = await setup();
    const baseStore = getStore();
    let inFlight = 0;
    let most = 0;
    const oneAtATime = createApp({
      ...options,
      store: {
        ...baseStore,
        issues: {
          ...baseStore.issues,
          createConcurrency: 1,
          create: async (...args: Parameters<typeof baseStore.issues.create>) => {
            most = Math.max(most, ++inFlight);
            try {
              return await baseStore.issues.create(...args);
            } finally {
              inFlight--;
            }
          },
        },
      },
    });
    const items = Array.from({ length: 12 }, (_, i) => ({
      source: "bugherd",
      originalId: `${i}`,
      text: `Report ${i}`,
    }));
    const res = await oneAtATime.request(`/api/projects/${project.id}/issues/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items }),
    });
    expect(await res.json()).toMatchObject({ created: 12, skipped: 0, failed: 0 });
    expect(most).toBe(1);
  });

  it("keeps undated reports in the order they were sent, however their creates finish", async () => {
    const { project, headers } = await setup();
    const baseStore = getStore();
    const shuffled = createApp({
      ...options,
      store: {
        ...baseStore,
        issues: {
          ...baseStore.issues,
          create: async (...args: Parameters<typeof baseStore.issues.create>) => {
            // The earlier in the batch, the later it is written.
            await new Promise((done) => setTimeout(done, 40 - 4 * Number(args[0].importId)));
            return baseStore.issues.create(...args);
          },
        },
      },
    });
    const items = Array.from({ length: 10 }, (_, i) => ({
      source: "bugherd",
      originalId: `${i}`,
      text: `Report ${i}`,
    }));
    await shuffled.request(`/api/projects/${project.id}/issues/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items }),
    });
    const newestFirst = await baseStore.issues.listForProject(project.id);
    expect(newestFirst.map((issue) => issue.importId)).toEqual(items.map((item) => item.originalId).reverse());
  });

  it("still takes each item by itself when the batched lookup fails", async () => {
    const { project, headers } = await setup();
    const item = (originalId: string) => ({ source: "bugherd", originalId, text: "Report" });
    await importInto(project.id, headers, { items: [item("stored")] });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const baseStore = getStore();
    const noLookup = createApp({
      ...options,
      store: {
        ...baseStore,
        issues: {
          ...baseStore.issues,
          findImportedMany: async () => {
            throw new Error("lookup down");
          },
          create: async (...args: Parameters<typeof baseStore.issues.create>) => {
            if (args[0].importId === "bad") throw new Error("can't be stored");
            return baseStore.issues.create(...args);
          },
        },
      },
    });
    const res = await noLookup.request(`/api/projects/${project.id}/issues/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [item("stored"), item("bad"), item("new")] }),
    });
    const body = (await res.json()) as ImportResult;
    expect(body.results.map((r) => r.status)).toEqual(["skipped", "failed", "created"]);
    expect(quiet).toHaveBeenCalled();
  });

  it("falls back to findImported on a concurrent insert race and propagates the id to in-batch duplicates", async () => {
    const { project, headers } = await setup();
    const baseStore = getStore();
    const racedItem = { source: "bugherd", originalId: "race-1", text: "Concurrent" };

    // Simulate another request inserting race-1 right after findImportedMany returns empty.
    const racingStore = {
      ...baseStore,
      issues: {
        ...baseStore.issues,
        findImportedMany: async () => {
          await baseStore.issues.create({
            id: "raced-issue-id",
            projectId: project.id,
            kind: "bug",
            importance: null,
            text: "Inserted by concurrent request",
            screenshotKey: null,
            cropKey: null,
            videoKey: null,
            videoMime: null,
            videoTranscriptStatus: null,
            sessionKey: null,
            audioKey: null,
            audioMime: null,
            audioTranscriptStatus: null,
            region: null,
            metadata: {
              url: "",
              title: "",
              viewport: { width: 0, height: 0 },
              devicePixelRatio: 1,
              userAgent: "",
              language: "",
              timezone: "",
              consoleErrors: [],
            },
            status: "new",
            priority: "none",
            closeReason: null,
            importSource: "bugherd",
            importId: "race-1",
          });
          return [];
        },
      },
    };
    const racingApp = createApp({ ...options, store: racingStore });

    const res = await racingApp.request(`/api/projects/${project.id}/issues/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [racedItem, racedItem] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportResult;
    expect(body).toMatchObject({ created: 0, skipped: 2, failed: 0 });
    expect(body.results).toEqual([
      { index: 0, source: "bugherd", originalId: "race-1", status: "skipped", id: "raced-issue-id" },
      { index: 1, source: "bugherd", originalId: "race-1", status: "skipped", id: "raced-issue-id" },
    ]);
  });

  it("does not skip a later in-batch duplicate when the first occurrence fails with a transient error", async () => {
    const { project, headers } = await setup();
    const baseStore = getStore();
    let attempts = 0;

    const flakyStore = {
      ...baseStore,
      issues: {
        ...baseStore.issues,
        create: async (...args: Parameters<typeof baseStore.issues.create>) => {
          attempts++;
          if (attempts === 1) throw new Error("transient db hiccup");
          return baseStore.issues.create(...args);
        },
      },
    };
    const flakyApp = createApp({ ...options, store: flakyStore });
    const item = { source: "bugherd", originalId: "flaky-1", text: "Retryable" };

    const res = await flakyApp.request(`/api/projects/${project.id}/issues/import`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [item, item, item] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportResult;
    expect(body).toMatchObject({ created: 1, skipped: 1, failed: 1 });
    expect(body.results[0]).toMatchObject({ index: 0, source: "bugherd", originalId: "flaky-1", status: "failed" });
    expect(body.results[1]).toMatchObject({ index: 1, source: "bugherd", originalId: "flaky-1", status: "created" });
    const createdId = body.results[1]?.status === "created" ? body.results[1].id : "";
    expect(body.results[2]).toEqual({
      index: 2,
      source: "bugherd",
      originalId: "flaky-1",
      status: "skipped",
      id: createdId,
    });
  });

  it("fails an item it can't take with its reason, and imports the rest", async () => {
    const { project, headers } = await setup();

    const res = await importInto(project.id, headers, {
      items: [
        { source: "bugherd", originalId: "1" },
        { source: "bugherd", originalId: "2", text: "x", status: "closed" },
        { source: "bugherd", originalId: "3", text: "x", pageUrl: "javascript:alert(1)" },
        { source: "bugherd", originalId: "4", text: "x", createdAt: "last tuesday" },
        "not an object",
        { source: "bugherd", originalId: "5", text: "fine", status: "closed", closeReason: "wont_fix" },
      ],
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as ImportResult;
    expect(body).toMatchObject({ created: 1, skipped: 0, failed: 5 });
    const errors = body.results.map((r) => (r.status === "failed" ? r.error : r.status));
    expect(errors[0]).toContain("needs a title or a text");
    expect(errors[1]).toContain("Closing needs a reason");
    expect(errors[2]).toContain("pageUrl");
    expect(errors[3]).toContain("createdAt");
    expect(body.results[4]).toMatchObject({ index: 4, status: "failed" });
    expect(errors[5]).toBe("created");
    expect(body.results[0]).toMatchObject({ source: "bugherd", originalId: "1" });
  });

  it("refuses a body that is not a batch of 1 to 100 items", async () => {
    const { project, headers } = await setup();
    for (const body of [{}, { items: [] }, { items: Array.from({ length: 101 }, () => ({})) }, []]) {
      expect((await importInto(project.id, headers, body)).status).toBe(400);
    }
    expect(await stored.issueCount(project.id)).toBe(0);
  });

  it("refuses a body over the size limit before reading it in, and takes a full batch of long reports", async () => {
    const { project, headers } = await setup();
    const huge = { items: [{ source: "bugherd", originalId: "1", text: "x".repeat(IMPORT_BODY_MAX) }] };
    const refused = await importInto(project.id, headers, huge);
    expect(refused.status).toBe(413);
    expect(((await refused.json()) as { error: string }).error).toContain("smaller batches");
    expect(await stored.issueCount(project.id)).toBe(0);

    const long = Array.from({ length: 100 }, (_, i) => ({
      source: "bugherd",
      originalId: String(i),
      title: "t".repeat(500),
      text: "x".repeat(20_000),
      fields: Array.from({ length: 20 }, (_, n) => ({ label: `Field ${n}`, value: "v".repeat(2000) })),
    }));
    const taken = await importInto(project.id, headers, { items: long });
    expect(taken.status).toBe(200);
    expect(await taken.json()).toMatchObject({ created: 100, failed: 0 });
  });

  it("is a team admin's: 403 to a member, 404 outside the team, 401 without a login", async () => {
    const { me, project } = await setup();
    const member = await makeUser();
    await addMember(await teamOf(me.id), member.id, "member");
    const memberHeaders = { cookie: await authCookie(member.id), ...JSON_HEADERS };
    expect((await importInto(project.id, memberHeaders, { items: BUGHERD })).status).toBe(403);

    const stranger = await makeUser();
    const strangerHeaders = { cookie: await authCookie(stranger.id), ...JSON_HEADERS };
    expect((await importInto(project.id, strangerHeaders, { items: BUGHERD })).status).toBe(404);
    expect((await importInto(project.id, JSON_HEADERS, { items: BUGHERD })).status).toBe(401);
    expect(await stored.issueCount(project.id)).toBe(0);
  });
});

describe("importing into a project that sends to a tracker", () => {
  /** A project sending to a webhook, and what the webhook receives. */
  async function sending() {
    const s = await setup();
    const cookieHeaders = { cookie: await authCookie(s.me.id), ...JSON_HEADERS };
    const added = await app.request("/api/integrations/webhook", {
      method: "POST",
      headers: cookieHeaders,
      body: JSON.stringify({ teamId: await teamOf(s.me.id), url: HOOK }),
    });
    const { connection } = (await added.json()) as { connection: { id: string } };
    const saved = await app.request(`/api/projects/${s.project.id}/destinations/webhook`, {
      method: "PUT",
      headers: cookieHeaders,
      body: JSON.stringify({ connectionId: connection.id }),
    });
    expect(saved.status).toBe(200);
    const received: string[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host !== "hooks.zapier.com") return realFetch(input, init);
      received.push(typeof init?.body === "string" ? init.body : "");
      return new Response('{"status":"success"}', { status: 200 });
    });
    return { ...s, received };
  }

  it("sends nothing by default", async () => {
    const { project, headers, received } = await sending();
    const body = (await (await importInto(project.id, headers, { items: BUGHERD })).json()) as ImportResult;
    expect(body.created).toBe(2);
    await new Promise((r) => setTimeout(r, 200));
    for (const result of body.results) {
      if (result.status === "created") expect(await stored.deliveries(result.id)).toEqual([]);
    }
    expect(received).toEqual([]);
  });

  it("sends each new report when asked to", async () => {
    const { project, headers, received } = await sending();
    const body = (await (
      await importInto(project.id, headers, { items: BUGHERD, deliver: true })
    ).json()) as ImportResult;
    for (const result of body.results) {
      if (result.status !== "created") throw new Error("expected every item created");
      expect((await settled(result.id)).map((d) => d.status)).toEqual(["sent"]);
    }
    expect(received).toHaveLength(2);
  });
});
