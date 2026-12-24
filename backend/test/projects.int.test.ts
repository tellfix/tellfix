import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { resetInstallSignalThrottle } from "../src/lib/install-status.ts";
import { ACCESS_PER_IP_PER_MINUTE } from "../src/routes/ingest.ts";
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
    const project = (await res.json()) as {
      key: string;
      name: string;
      allowedOrigins: string[];
      allowedApps: string[];
    };
    expect(project.key).toMatch(/^pk_/);
    expect(project.name).toBe("My App");
    expect(project.allowedOrigins).toEqual(["https://app.example", "https://*.app.example", "http://localhost:*"]);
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
    const get = (query: string) => app.request(`/api/projects/${project.id}/issues?${query}`, { headers: { cookie } });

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

  it("counts a project's issues by status with the list's filters, for members only", async () => {
    const me = await makeUser();
    const other = await makeUser();
    const project = await makeProject(me.id);
    await makeIssue(project.id, { text: "checkout broken" });
    await makeIssue(project.id, { text: "checkout slow" });
    await makeIssue(project.id, { text: "idea", kind: "feature" });
    const done = await makeIssue(project.id, { text: "checkout fixed" });
    const cookie = await authCookie(me.id);
    await app.request(`/api/issues/${done.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    const counts = async (query = "", as = cookie) => {
      const res = await app.request(`/api/projects/${project.id}/issues/counts?${query}`, { headers: { cookie: as } });
      return { status: res.status, body: res.status === 200 ? await res.json() : null };
    };

    expect(await counts("kind=bug")).toEqual({
      status: 200,
      body: { byStatus: { new: 2, open: 0, in_progress: 0, resolved: 1, closed: 0 }, total: 3 },
    });
    expect((await counts()).body).toMatchObject({ byStatus: { new: 3 }, total: 4 });
    expect((await counts(`q=${encodeURIComponent("CHECKOUT")}`)).body).toMatchObject({
      byStatus: { new: 2, resolved: 1 },
      total: 3,
    });
    expect((await counts("status=resolved")).body).toMatchObject({ byStatus: { new: 0, resolved: 1 }, total: 1 });
    expect((await counts("status=lost")).status).toBe(400);
    // no existence leak for someone else's project
    expect((await counts("", await authCookie(other.id))).status).toBe(404);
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

  it("filters by priority and content filter (replay, video, errors, crash, failed_delivery) and updates counts", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const baseMeta = { ...REPORT_METADATA, consoleErrors: [] as string[] };
    const replay = await makeIssue(project.id, {
      text: "replay report",
      priority: "urgent",
      sessionKey: `${project.id}/s/session.json.gz`,
      metadata: baseMeta,
    });
    const video = await makeIssue(project.id, {
      text: "video report",
      priority: "high",
      videoKey: `${project.id}/v/video.webm`,
      videoMime: "video/webm",
      metadata: baseMeta,
    });
    const errors = await makeIssue(project.id, {
      text: "error report",
      priority: "medium",
      metadata: { ...baseMeta, consoleErrors: ["TypeError: boom"] },
    });
    const crash = await makeIssue(project.id, {
      text: "crash report",
      priority: "low",
      crashKey: `${project.id}/c/crash.json`,
      crash: {
        kind: "anr",
        at: 1000,
        reason: "Blocked",
        appVersion: "1.0.0",
        build: "1",
        stackHead: "main",
        stackLines: 5,
      },
      metadata: baseMeta,
    });
    const failedDelivery = await makeIssue(project.id, {
      text: "failed delivery report",
      priority: "none",
      metadata: baseMeta,
    });

    const store = getStore();
    if (store.integrations) {
      const conn = await store.integrations.saveConnection({
        teamId: project.teamId,
        provider: "github",
        externalId: `inst-${crypto.randomUUID().slice(0, 8)}`,
        label: "acme",
        auth: "app",
        credentials: null,
      });
      const dest = await store.integrations.saveDestination({
        projectId: project.id,
        connectionId: conn.id,
        provider: "github",
        config: { owner: "acme", repo: "web", labels: [] },
        enabled: true,
      });
      const claimed = await store.integrations.claimDelivery({
        issueId: failedDelivery.id,
        destinationId: dest.id,
        provider: "github",
        retry: false,
        now: new Date(),
      });
      if (claimed) {
        await store.integrations.finishDelivery(claimed, { ok: false, error: "503 Unavailable" });
      }
    }

    const cookie = await authCookie(me.id);
    const get = (query: string) => app.request(`/api/projects/${project.id}/issues?${query}`, { headers: { cookie } });
    const counts = (query: string) =>
      app.request(`/api/projects/${project.id}/issues/counts?${query}`, { headers: { cookie } });
    const ids = async (res: Response) => ((await res.json()) as { id: string }[]).map((r) => r.id);

    expect(await ids(await get("priority=urgent&limit=10"))).toEqual([replay.id]);
    expect(await ids(await get("priority=high&view=summary&limit=10"))).toEqual([video.id]);
    expect(await ids(await get("filter=replay&limit=10"))).toEqual([replay.id]);
    expect(await ids(await get("filter=video&limit=10"))).toEqual([video.id]);
    expect(await ids(await get("filter=errors&limit=10"))).toEqual([errors.id]);
    expect(await ids(await get("filter=crash&limit=10"))).toEqual([crash.id]);
    if (store.integrations) {
      expect(await ids(await get("filter=failed_delivery&limit=10"))).toEqual([failedDelivery.id]);
      expect(await ids(await get("filter=failed_delivery&view=summary&limit=10"))).toEqual([failedDelivery.id]);
      const fdCounts = await counts("filter=failed_delivery");
      expect(fdCounts.status).toBe(200);
      expect(await fdCounts.json()).toMatchObject({ total: 1 });

      // Disconnected destination failures are excluded
      await store.integrations.deleteDestination(project.id, "github");
      expect(await ids(await get("filter=failed_delivery&limit=10"))).toEqual([]);
    }

    const urgentCounts = await counts("priority=urgent");
    expect(urgentCounts.status).toBe(200);
    expect(await urgentCounts.json()).toMatchObject({ total: 1 });

    // Invalid query params return 400
    expect((await get("priority=critical")).status).toBe(400);
    expect((await get("filter=unknown")).status).toBe(400);
    expect((await get("sort=oldest")).status).toBe(400);
  });

  it("pages by priority with sort=priority and rejects mismatched cursors with HTTP 400", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const sameTime = new Date("2026-03-01T12:00:00.000Z");
    const olderTime = new Date("2026-02-01T12:00:00.000Z");

    const noneIssue = await makeIssue(project.id, { text: "none", priority: "none", createdAt: sameTime });
    const lowIssue = await makeIssue(project.id, { text: "low", priority: "low", createdAt: olderTime });
    const highOld = await makeIssue(project.id, { text: "high-old", priority: "high", createdAt: olderTime });
    const highTie1 = await makeIssue(project.id, { text: "high-tie-1", priority: "high", createdAt: sameTime });
    const highTie2 = await makeIssue(project.id, { text: "high-tie-2", priority: "high", createdAt: sameTime });
    const urgentIssue = await makeIssue(project.id, { text: "urgent", priority: "urgent", createdAt: olderTime });

    const cookie = await authCookie(me.id);
    const get = (query: string) => app.request(`/api/projects/${project.id}/issues?${query}`, { headers: { cookie } });

    const page1 = await get("sort=priority&view=summary&limit=2");
    expect(page1.status).toBe(200);
    expect(page1.headers.get("x-total-count")).toBe("6");
    const priorityCursor = page1.headers.get("x-next-cursor");
    expect(priorityCursor).toMatch(/^p[0-4]:/);
    const rows1 = (await page1.json()) as { id: string }[];

    const page2 = await get(`sort=priority&view=summary&limit=2&cursor=${encodeURIComponent(priorityCursor ?? "")}`);
    expect(page2.status).toBe(200);
    expect(page2.headers.get("x-total-count")).toBeNull();
    const rows2 = (await page2.json()) as { id: string }[];
    const cursor2 = page2.headers.get("x-next-cursor");
    expect(cursor2).toMatch(/^p[0-4]:/);

    const page3 = await get(`sort=priority&view=summary&limit=2&cursor=${encodeURIComponent(cursor2 ?? "")}`);
    expect(page3.status).toBe(200);
    expect(page3.headers.get("x-next-cursor")).toBeNull();
    const rows3 = (await page3.json()) as { id: string }[];

    const tieOrder = [highTie1.id, highTie2.id].sort((a, b) => (a < b ? 1 : -1));
    expect([...rows1, ...rows2, ...rows3].map((r) => r.id)).toEqual([
      urgentIssue.id,
      ...tieOrder,
      highOld.id,
      lowIssue.id,
      noneIssue.id,
    ]);

    // Mismatched cursors return 400
    const newestPage = await get("limit=2");
    const newestCursor = newestPage.headers.get("x-next-cursor") ?? "";
    expect(newestCursor).toBeTruthy();

    expect((await get(`sort=newest&limit=2&cursor=${encodeURIComponent(priorityCursor ?? "")}`)).status).toBe(400);
    expect((await get(`limit=2&cursor=${encodeURIComponent(priorityCursor ?? "")}`)).status).toBe(400);
    expect((await get(`sort=priority&limit=2&cursor=${encodeURIComponent(newestCursor)}`)).status).toBe(400);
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

describe("GET /api/projects/:id/issues deliveries", () => {
  it("batch-loads deliveries for each issue in the list", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const withDelivery = await makeIssue(project.id, { text: "has delivery" });
    const withoutDelivery = await makeIssue(project.id, { text: "no delivery" });

    const integrations = getStore().integrations;
    const conn = await integrations.saveConnection({
      teamId: project.teamId,
      provider: "github",
      externalId: "12345",
      label: "acme",
      auth: "app",
      credentials: null,
    });
    const dest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config: { owner: "acme", repo: "web", labels: [] },
      enabled: true,
    });
    const claim = await integrations.claimDelivery({
      issueId: withDelivery.id,
      destinationId: dest.id,
      provider: "github",
      retry: false,
      now: new Date(),
    });
    expect(claim).not.toBeNull();
    await integrations.finishDelivery(claim!, { ok: false, error: "HTTP 403" });

    const res = await app.request(`/api/projects/${project.id}/issues`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Issue[];
    const first = rows.find((r) => r.id === withDelivery.id);
    const second = rows.find((r) => r.id === withoutDelivery.id);
    expect(first?.deliveries).toHaveLength(1);
    expect(first?.deliveries?.[0]).toMatchObject({ provider: "github", status: "failed", error: "HTTP 403" });
    expect(second?.deliveries).toEqual([]);

    // Triage answers with the report as the list shows it, deliveries kept,
    // so a triaged report doesn't lose its Failed delivery badge.
    const cookie = await authCookie(me.id);
    const single = await app.request(`/api/issues/${withDelivery.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ priority: "high" }),
    });
    expect(single.status).toBe(200);
    expect(((await single.json()) as Issue).deliveries).toMatchObject([{ status: "failed" }]);
    const bulk = await app.request(`/api/issues`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ids: [withDelivery.id, withoutDelivery.id], patch: { priority: "low" } }),
    });
    expect(bulk.status).toBe(200);
    const bulkRows = (await bulk.json()) as Issue[];
    expect(bulkRows.find((r) => r.id === withDelivery.id)?.deliveries).toMatchObject([{ status: "failed" }]);
    expect(bulkRows.find((r) => r.id === withoutDelivery.id)?.deliveries).toEqual([]);
  });
});

describe("GET /api/projects/:id/install-status", () => {
  type Status = {
    allowedOrigins: string[];
    lastOk: { origin: string | null; seenAt: string } | null;
    lastBlocked: { origin: string | null; seenAt: string } | null;
  };

  function ping(key: string, origin?: string) {
    return app.request("/ingest/access", {
      method: "POST",
      headers: { "content-type": "text/plain", ...(origin && { origin }) },
      body: JSON.stringify({ projectKey: key }),
    });
  }

  // The ping is kept after the response; ask until it shows.
  async function statusWhen(id: string, cookie: string, done: (s: Status) => boolean): Promise<Status> {
    let last: Status | undefined;
    await vi.waitFor(async () => {
      const res = await app.request(`/api/projects/${id}/install-status`, { headers: { cookie } });
      expect(res.status).toBe(200);
      last = (await res.json()) as Status;
      expect(done(last)).toBe(true);
    });
    return last!;
  }

  it("keeps the latest ping let in and the latest turned away apart", async () => {
    resetInstallSignalThrottle();
    const me = await makeUser();
    const p = await makeProject(me.id, ["https://allowed.example.com"]);
    const cookie = await authCookie(me.id);

    const initial = await app.request(`/api/projects/${p.id}/install-status`, { headers: { cookie } });
    expect(await initial.json()).toEqual({
      allowedOrigins: ["https://allowed.example.com"],
      lastOk: null,
      lastBlocked: null,
    });

    expect((await ping(p.key, "https://allowed.example.com")).status).toBe(200);
    const afterOk = await statusWhen(p.id, cookie, (s) => s.lastOk !== null);
    expect(afterOk.lastOk?.origin).toBe("https://allowed.example.com");
    expect(afterOk.lastBlocked).toBeNull();

    // A stray page on another site doesn't wipe out the working install.
    expect((await ping(p.key, "https://blocked.example.com")).status).toBe(403);
    const after = await statusWhen(p.id, cookie, (s) => s.lastBlocked !== null);
    expect(after.lastBlocked?.origin).toBe("https://blocked.example.com");
    expect(after.lastOk?.origin).toBe("https://allowed.example.com");
    expect(Number.isNaN(Date.parse(after.lastBlocked?.seenAt ?? ""))).toBe(false);
  });

  it("keeps nothing for a ping without an Origin (curl, a server), which no browser sends", async () => {
    resetInstallSignalThrottle();
    const me = await makeUser();
    const p = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    expect((await ping(p.key)).status).toBe(200);
    // Then one from a browser, so there is something to wait for.
    expect((await ping(p.key, "https://shop.example.com")).status).toBe(200);
    const status = await statusWhen(p.id, cookie, (s) => s.lastOk !== null);
    expect(status.lastOk?.origin).toBe("https://shop.example.com");
  });

  it("turns away one address asking too often", async () => {
    const me = await makeUser();
    const p = await makeProject(me.id);
    const env = { incoming: { socket: { remoteAddress: "203.0.113.77" } } };
    const ask = () =>
      app.request(
        "/ingest/access",
        { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ projectKey: p.key }) },
        env,
      );
    for (let i = 0; i < ACCESS_PER_IP_PER_MINUTE; i++) expect((await ask()).status).toBe(200);
    const limited = await ask();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
  });

  it("writes at most once a window per project, however the Origin changes", async () => {
    resetInstallSignalThrottle();
    const me = await makeUser();
    const p = await makeProject(me.id, ["https://allowed.example.com"]);
    const cookie = await authCookie(me.id);
    expect((await ping(p.key, "https://x1.example.com")).status).toBe(403);
    await statusWhen(p.id, cookie, (s) => s.lastBlocked?.origin === "https://x1.example.com");
    for (let i = 2; i <= 5; i++) expect((await ping(p.key, `https://x${i}.example.com`)).status).toBe(403);
    await new Promise((r) => setTimeout(r, 50));
    const status = await statusWhen(p.id, cookie, () => true);
    expect(status.lastBlocked?.origin).toBe("https://x1.example.com");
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
