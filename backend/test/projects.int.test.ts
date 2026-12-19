import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { getStore } from "../src/store/index.ts";
import type { Issue } from "@tellfix/shared";

import { testDeps } from "./harness.ts";
import { authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

describe("/api/projects", () => {
  it("requires auth (401 without a cookie)", async () => {
    expect((await app.request("/api/projects")).status).toBe(401);
  });

  it("lists only the caller's projects", async () => {
    const me = await makeUser();
    const other = await makeUser();
    await makeProject(me.id);
    await makeProject(other.id);

    const res = await app.request("/api/projects", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    const rows = (await res.json()) as unknown[];
    expect(rows).toHaveLength(1);
  });

  it("creates a project with a generated pk_ key owned by the caller", async () => {
    const me = await makeUser();
    const res = await app.request("/api/projects", {
      method: "POST",
      headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
      body: JSON.stringify({
        name: "My App",
        allowedOrigins: ["https://app.example", "https://*.app.example", "http://localhost:*"],
      }),
    });
    expect(res.status).toBe(201);
    const project = (await res.json()) as { key: string; name: string; allowedOrigins: string[]; allowedApps: string[] };
    expect(project.key).toMatch(/^pk_/);
    expect(project.name).toBe("My App");
    expect(project.allowedOrigins).toEqual([
      "https://app.example",
      "https://*.app.example",
      "http://localhost:*",
    ]);
    expect(project.allowedApps).toEqual([]);
  });

  it("404s another user's project (no existence leak)", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const theirs = await makeProject(other.id);

    const res = await app.request(`/api/projects/${theirs.id}`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(404);
  });

  it("returns a project's issues newest-first", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    await makeIssue(project.id, { text: "older", createdAt: new Date("2024-01-01T00:00:00Z") });
    await makeIssue(project.id, { text: "newer", createdAt: new Date("2024-02-01T00:00:00Z") });

    const res = await app.request(`/api/projects/${project.id}/issues`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    const rows = (await res.json()) as { text: string }[];
    expect(rows.map((r) => r.text)).toEqual(["newer", "older"]);
  });

  it("filters by status and kind, and cuts the list to a limit while counting every match", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    await makeIssue(project.id, { text: "old bug", createdAt: new Date("2024-01-01T00:00:00Z") });
    await makeIssue(project.id, { text: "new bug", createdAt: new Date("2024-02-01T00:00:00Z") });
    await makeIssue(project.id, { text: "idea", kind: "feature" });
    const done = await makeIssue(project.id, { text: "done" });
    const cookie = await authCookie(me.id);
    const resolved = await app.request(`/api/issues/${done.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(resolved.status).toBe(200);
    const get = (query: string) =>
      app.request(`/api/projects/${project.id}/issues?${query}`, { headers: { cookie } });

    const page = await get("kind=bug&status=new,open&limit=1");
    expect(page.status).toBe(200);
    expect(page.headers.get("x-total-count")).toBe("2");
    expect(((await page.json()) as { text: string }[]).map((r) => r.text)).toEqual(["new bug"]);

    const searched = await get(`q=${encodeURIComponent("NEW bug")}`);
    expect(((await searched.json()) as { text: string }[]).map((r) => r.text)).toEqual(["new bug"]);
    expect(searched.headers.get("x-total-count")).toBe("1");

    // only what was sent to an agent
    expect(((await (await get("forAgent=true")).json()) as unknown[]).length).toBe(0);
    await makeIssue(project.id, {
      text: "comment",
      metadata: { ...done.metadata, comment: { element: "h1" }, forAgent: true },
    });
    const forAgent = await get("forAgent=true&limit=5");
    expect(((await forAgent.json()) as { text: string }[]).map((r) => r.text)).toEqual(["comment"]);
    expect(forAgent.headers.get("x-total-count")).toBe("1");
    expect(((await (await get("forAgent=false")).json()) as unknown[]).length).toBe(5);

    // a short page is every match, so it is the count
    const short = await get("kind=feature&limit=5");
    expect(((await short.json()) as { text: string }[]).map((r) => r.text)).toEqual(["idea"]);
    expect(short.headers.get("x-total-count")).toBe("1");

    // a report triaged away between the page and the count can't make the
    // count smaller than the page
    const count = vi.spyOn(getStore().issues, "countForProject").mockResolvedValueOnce(0);
    try {
      const raced = await get("kind=bug&limit=2");
      expect(count).toHaveBeenCalledOnce();
      expect(((await raced.json()) as unknown[]).length).toBe(2);
      expect(raced.headers.get("x-total-count")).toBe("2");
    } finally {
      count.mockRestore();
    }

    expect((await get("forAgent=maybe")).status).toBe(400);
    expect((await get("limit=0")).status).toBe(400);
    expect((await get("status=lost")).status).toBe(400);
  });

  it("pages through the issues with the cursor each page gives", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    for (let day = 1; day <= 5; day++) {
      await makeIssue(project.id, { text: `bug ${day}`, createdAt: new Date(Date.UTC(2024, 0, day)) });
    }
    await makeIssue(project.id, { text: "idea", kind: "feature", createdAt: new Date(Date.UTC(2024, 0, 9)) });
    const cookie = await authCookie(me.id);
    const get = (query: string) =>
      app.request(`/api/projects/${project.id}/issues?${query}`, {
        headers: { cookie, origin: testDeps.options.dashboardOrigin },
      });
    const texts = async (res: Response) => ((await res.json()) as { text: string }[]).map((r) => r.text);

    const first = await get("kind=bug&limit=2");
    expect(await texts(first)).toEqual(["bug 5", "bug 4"]);
    expect(first.headers.get("x-total-count")).toBe("5");
    const next = first.headers.get("x-next-cursor");
    expect(next).toBeTruthy();
    // the dashboard, on an origin of its own, can read both
    expect(first.headers.get("access-control-expose-headers")).toMatch(/X-Total-Count.*X-Next-Cursor/i);

    const second = await get(`kind=bug&limit=2&cursor=${encodeURIComponent(next!)}`);
    expect(await texts(second)).toEqual(["bug 3", "bug 2"]);
    // counted once, on the first page
    expect(second.headers.get("x-total-count")).toBeNull();

    const third = await get(`kind=bug&limit=2&cursor=${encodeURIComponent(second.headers.get("x-next-cursor")!)}`);
    expect(await texts(third)).toEqual(["bug 1"]);
    // the last page says so
    expect(third.headers.get("x-next-cursor")).toBeNull();

    // a page exactly as long as what is left has no next one
    const exact = await get("kind=feature&limit=1");
    expect(await texts(exact)).toEqual(["idea"]);
    expect(exact.headers.get("x-next-cursor")).toBeNull();
    // without a limit, everything, as before
    const all = await get("");
    expect((await texts(all)).length).toBe(6);
    expect(all.headers.get("x-next-cursor")).toBeNull();

    expect((await get("cursor=nonsense")).status).toBe(400);
    expect((await get("cursor=.abc")).status).toBe(400);
  });
});

describe("PATCH /api/projects/:id", () => {
  it("updates allowed origins for the owner", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const res = await app.request(`/api/projects/${p.id}`, {
      method: "PATCH",
      headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
      body: JSON.stringify({
        allowedOrigins: [
          "https://app.example.com",
          "https://*.example.com",
          "http://localhost:3000",
          "http://localhost:*",
        ],
      }),
    });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as { allowedOrigins: string[] };
    expect(updated.allowedOrigins).toEqual([
      "https://app.example.com",
      "https://*.example.com",
      "http://localhost:3000",
      "http://localhost:*",
    ]);
  });

  it("updates the apps it takes reports from, alone, and creates a project with them", async () => {
    const me = await makeUser();
    const cookie = await authCookie(me.id);
    const p = await makeProject(me.id, ["https://app.example.com"]);
    const patch = (body: object) =>
      app.request(`/api/projects/${p.id}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const res = await patch({ allowedApps: ["com.acme.app", "com.acme.app.debug", "app.acme-staging_2"] });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as { allowedApps: string[]; allowedOrigins: string[] };
    expect(updated.allowedApps).toEqual(["com.acme.app", "com.acme.app.debug", "app.acme-staging_2"]);
    expect(updated.allowedOrigins).toEqual(["https://app.example.com"]);

    for (const bad of [["acme"], ["com.acme app"], ["https://acme.com"], [".com.acme"], ["1com.acme"]]) {
      expect((await patch({ allowedApps: bad })).status).toBe(400);
    }
    expect((await patch({ allowedApps: Array.from({ length: 21 }, (_, i) => `com.acme.app${i}`) })).status).toBe(400);

    const created = await app.request("/api/projects", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme iOS", allowedApps: ["com.acme.app"] }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as { allowedApps: string[] }).allowedApps).toEqual(["com.acme.app"]);
  });

  it("rejects values that are not origins or use unsafe wildcards", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    for (const bad of [
      "https://app.example.com/path",
      "https://*.com",
      "https://*.co.uk",
      "https://*",
      "https://example.com:*",
    ]) {
      const res = await app.request(`/api/projects/${p.id}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ allowedOrigins: [bad] }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("404s another user's project", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const p = await makeProject(other.id);
    const res = await app.request(`/api/projects/${p.id}`, {
      method: "PATCH",
      headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
      body: JSON.stringify({ name: "hijack" }),
    });
    expect(res.status).toBe(404);
  });

  it("sets the Sentry organization's slug, serves it on issues as links, and clears it", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const headers = { cookie: await authCookie(me.id), "content-type": "application/json" };
    const patch = (sentryOrg: unknown) =>
      app.request(`/api/projects/${p.id}`, { method: "PATCH", headers, body: JSON.stringify({ sentryOrg }) });

    expect((await patch("not a slug")).status).toBe(400);
    const set = await patch(" Acme-Inc ");
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ sentryOrg: "acme-inc" });

    const eventId = "a".repeat(32);
    const replayId = "b".repeat(32);
    const issue = await makeIssue(p.id, {
      metadata: { ...REPORT_METADATA, sentry: { eventId, replayId } },
    });
    const one = (await (await app.request(`/api/issues/${issue.id}`, { headers })).json()) as Issue;
    expect(one.sentry).toEqual({ eventId, replayId, org: "acme-inc" });
    const [listed] = (await (await app.request(`/api/projects/${p.id}/issues`, { headers })).json()) as Issue[];
    expect(listed?.sentry?.org).toBe("acme-inc");

    const cleared = await patch("");
    expect(await cleared.json()).not.toHaveProperty("sentryOrg");
    const after = (await (await app.request(`/api/issues/${issue.id}`, { headers })).json()) as Issue;
    expect(after.sentry).toEqual({ eventId, replayId });
  });

  it("rejects an empty patch", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const res = await app.request(`/api/projects/${p.id}`, {
      method: "PATCH",
      headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/projects/:id", () => {
  it("deletes the owner's project and cascades its issues", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const issue = await makeIssue(p.id);
    const cookie = await authCookie(me.id);

    const res = await app.request(`/api/projects/${p.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(res.status).toBe(200);

    expect((await app.request(`/api/projects/${p.id}`, { headers: { cookie } })).status).toBe(404);
    expect((await app.request(`/api/issues/${issue.id}`, { headers: { cookie } })).status).toBe(404);
  });

  it("404s another user's project (no existence leak)", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const theirs = await makeProject(other.id);

    const res = await app.request(`/api/projects/${theirs.id}`, {
      method: "DELETE",
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(404);

    // still there for its owner
    const check = await app.request(`/api/projects/${theirs.id}`, {
      headers: { cookie: await authCookie(other.id) },
    });
    expect(check.status).toBe(200);
  });
});

describe("GET /api/projects issue counts", () => {
  it("includes issueCount per project", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    await makeIssue(p.id);
    await makeIssue(p.id);
    const res = await app.request("/api/projects", {
      headers: { cookie: await authCookie(me.id) },
    });
    const rows = (await res.json()) as { id: string; issueCount: number }[];
    expect(rows.find((r) => r.id === p.id)?.issueCount).toBe(2);
  });

  it("says how many of them are feature requests", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const empty = await makeProject(me.id);
    await makeIssue(p.id);
    await makeIssue(p.id, { kind: "feature", text: "dark mode" });
    const res = await app.request("/api/projects", {
      headers: { cookie: await authCookie(me.id) },
    });
    const rows = (await res.json()) as { id: string; issueCount: number; featureRequestCount: number }[];
    expect(rows.find((r) => r.id === p.id)).toMatchObject({ issueCount: 2, featureRequestCount: 1 });
    expect(rows.find((r) => r.id === empty.id)).toMatchObject({ issueCount: 0, featureRequestCount: 0 });
  });
});

describe("GET /api/projects/:id/install-status", () => {
  it("returns null lastSignal initially, then records ok and origin_blocked pings from POST /ingest/access", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id, ["https://allowed.example.com"]);
    const cookie = await authCookie(me.id);

    const initial = await app.request(`/api/projects/${p.id}/install-status`, { headers: { cookie } });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      allowedOrigins: ["https://allowed.example.com"],
      lastSignal: null,
    });

    const blockedPing = await app.request("/ingest/access", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: "https://blocked.example.com" },
      body: JSON.stringify({ projectKey: p.key }),
    });
    expect(blockedPing.status).toBe(403);

    const afterBlocked = await app.request(`/api/projects/${p.id}/install-status`, { headers: { cookie } });
    expect(afterBlocked.status).toBe(200);
    const blockedBody = (await afterBlocked.json()) as {
      allowedOrigins: string[];
      lastSignal: { origin: string | null; outcome: string; seenAt: string } | null;
    };
    expect(blockedBody.allowedOrigins).toEqual(["https://allowed.example.com"]);
    expect(blockedBody.lastSignal?.origin).toBe("https://blocked.example.com");
    expect(blockedBody.lastSignal?.outcome).toBe("origin_blocked");
    expect(Number.isNaN(Date.parse(blockedBody.lastSignal?.seenAt ?? ""))).toBe(false);

    const okPing = await app.request("/ingest/access", {
      method: "POST",
      headers: { "content-type": "text/plain", origin: "https://allowed.example.com" },
      body: JSON.stringify({ projectKey: p.key }),
    });
    expect(okPing.status).toBe(200);

    const afterOk = await app.request(`/api/projects/${p.id}/install-status`, { headers: { cookie } });
    expect(afterOk.status).toBe(200);
    const okBody = (await afterOk.json()) as {
      allowedOrigins: string[];
      lastSignal: { origin: string | null; outcome: string; seenAt: string } | null;
    };
    expect(okBody.lastSignal?.origin).toBe("https://allowed.example.com");
    expect(okBody.lastSignal?.outcome).toBe("ok");
  });

  it("404s another user's project", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const theirs = await makeProject(other.id);
    const res = await app.request(`/api/projects/${theirs.id}/install-status`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /api/projects/:id/sample-report", () => {
  it("creates one realistic bug issue in the inbox without dispatching to integrations", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id, ["https://staging.acmestore.com"]);
    const cookie = await authCookie(me.id);

    const res = await app.request(`/api/projects/${p.id}/sample-report`, {
      method: "POST",
      headers: { cookie },
    });
    expect(res.status).toBe(201);
    const issue = (await res.json()) as Issue;
    expect(issue.projectId).toBe(p.id);
    expect(issue.kind).toBe("bug");
    expect(issue.text).toMatch(/sample report/i);
    expect(issue.metadata.url).toBe("https://staging.acmestore.com/checkout");
    expect(issue.metadata.consoleErrors.length).toBeGreaterThan(0);

    // Confirm it appears in the project's issues list and has no external deliveries.
    const listRes = await app.request(`/api/projects/${p.id}/issues`, { headers: { cookie } });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as Issue[];
    expect(list.map((i) => i.id)).toContain(issue.id);

    const store = getStore();
    const deliveries = store.integrations ? await store.integrations.listDeliveries(issue.id) : [];
    expect(deliveries).toEqual([]);
  });

  it("404s another user's project", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const theirs = await makeProject(other.id);
    const res = await app.request(`/api/projects/${theirs.id}/sample-report`, {
      method: "POST",
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(404);
  });
});
