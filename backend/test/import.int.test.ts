import type { Issue, ImportResult } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { IMPORT_BODY_MAX } from "../src/routes/import.ts";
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

  it("adds an item twice in one batch once", async () => {
    const { project, headers } = await setup();
    const item = { source: "markerio", originalId: "MK-9", title: "Twice" };
    const body = (await (await importInto(project.id, headers, { items: [item, item] })).json()) as ImportResult;
    expect(body).toMatchObject({ created: 1, skipped: 1 });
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
