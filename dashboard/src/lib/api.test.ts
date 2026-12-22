import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// api.ts keeps a module-level latch, so every test needs a fresh import.
async function freshApi() {
  vi.resetModules();
  return import("./api.ts");
}

/** Replace window.location with something assignable - jsdom refuses to
 *  navigate, and the assignment is exactly what we're asserting on. */
function stubLocation(pathname: string): { href: string; pathname: string } {
  const loc = { href: `http://localhost${pathname}`, pathname };
  Object.defineProperty(window, "location", {
    value: loc,
    writable: true,
    configurable: true,
  });
  return loc;
}

function respondWith(status: number) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify({ error: "nope" }), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
}

const realLocation = window.location;

afterEach(() => {
  Object.defineProperty(window, "location", {
    value: realLocation,
    writable: true,
    configurable: true,
  });
  vi.unstubAllGlobals();
});

describe("401 handling", () => {
  beforeEach(() => stubLocation("/projects/all"));

  it("does not redirect for the login page's public sign-in options", async () => {
    // A backend older than /api/sign-in-options answers 401. Sending the login
    // page to /login for it would reload the page, which asks again, forever.
    const loc = stubLocation("/login");
    vi.stubGlobal("fetch", respondWith(401));
    const { api, isAuthRedirect } = await freshApi();

    const err = await api.getSignInOptions().catch((e: unknown) => e);

    expect(loc.href).toBe("http://localhost/login");
    expect(isAuthRedirect(err)).toBe(false);
  });

  it("redirects to /login and throws a recognisable error", async () => {
    const loc = stubLocation("/projects/all");
    vi.stubGlobal("fetch", respondWith(401));
    const { api, isAuthRedirect } = await freshApi();

    const err = await api.listProjects().catch((e: unknown) => e);

    expect(loc.href).toBe("/login");
    expect(isAuthRedirect(err)).toBe(true);
  });

  it("navigates ONCE when a fan-out of requests all fail", async () => {
    // The all-projects view issues one request per project. Before the latch
    // each failure assigned window.location independently, so N dead requests
    // meant N navigations and N error banners.
    const loc = stubLocation("/projects/all");
    vi.stubGlobal("fetch", respondWith(401));
    const { api, isAuthRedirect } = await freshApi();

    const setHref = vi.fn();
    Object.defineProperty(loc, "href", {
      set: setHref,
      get: () => "http://localhost/projects/all",
      configurable: true,
    });

    const results = await Promise.allSettled([
      api.listIssues("a"),
      api.listIssues("b"),
      api.listIssues("c"),
      api.listIssues("d"),
    ]);

    expect(setHref).toHaveBeenCalledTimes(1);
    expect(setHref).toHaveBeenCalledWith("/login");
    // Every caller still rejects, so none of them proceeds with no data.
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    for (const r of results) {
      if (r.status === "rejected") expect(isAuthRedirect(r.reason)).toBe(true);
    }
  });
});

describe("402 handling", () => {
  it("sends an unpaid account to the plan picker", async () => {
    const loc = stubLocation("/projects/all");
    vi.stubGlobal("fetch", respondWith(402));
    const { api, isAuthRedirect } = await freshApi();

    const err = await api.listProjects().catch((e: unknown) => e);

    expect(loc.href).toBe("/billing");
    expect(isAuthRedirect(err)).toBe(true);
  });

  it("does not redirect when already on /billing, so the page can show the error", async () => {
    const loc = stubLocation("/billing");
    vi.stubGlobal("fetch", respondWith(402));
    const { api, isAuthRedirect } = await freshApi();

    const err = await api.listProjects().catch((e: unknown) => e);

    expect(loc.href).toBe("http://localhost/billing");
    // A real error here, not a redirect sentinel: nothing is navigating, so the
    // page must render it or the user sees a silent dead end.
    expect(isAuthRedirect(err)).toBe(false);
    expect((err as Error).message).toBe("Subscription required");
  });
  it("returns structured ApiError without redirecting when redirects: false is set", async () => {
    const loc = stubLocation("/projects/p1");
    vi.stubGlobal("fetch", respondWith(402));
    const { ApiError, api, isAuthRedirect } = await freshApi();

    const prefetchErr = await api.listProjects({ redirects: false }).catch((e: unknown) => e);
    expect(loc.href).toBe("http://localhost/projects/p1");
    expect(isAuthRedirect(prefetchErr)).toBe(false);
    expect(prefetchErr).toBeInstanceOf(ApiError);
    expect((prefetchErr as InstanceType<typeof ApiError>).status).toBe(402);

    // The redirect latch must remain un-tripped so a real redirecting call still navigates.
    const liveErr = await api.listProjects().catch((e: unknown) => e);
    expect(loc.href).toBe("/billing");
    expect(isAuthRedirect(liveErr)).toBe(true);
  });
});

describe("ordinary failures", () => {
  it("surfaces the server's message and is not treated as a redirect", async () => {
    stubLocation("/projects/all");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Project not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const { api, isAuthRedirect } = await freshApi();

    const err = await api.getProject("nope").catch((e: unknown) => e);

    expect((err as Error).message).toBe("Project not found");
    expect(isAuthRedirect(err)).toBe(false);
  });
});

describe("integration requests", () => {
  function recordingFetch(body: unknown) {
    return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }

  it("starts a GitHub install for a project", async () => {
    const fetch = recordingFetch({ url: "https://github.com/apps/x/installations/new?state=s" });
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    expect(await api.startGithubInstall("p1")).toEqual({
      url: "https://github.com/apps/x/installations/new?state=s",
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/integrations\/github\/install$/);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ projectId: "p1" });
  });

  it("saves a destination with PUT under the project and provider", async () => {
    const fetch = recordingFetch({});
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    await api.saveDestination("p1", "github", {
      connectionId: "c1",
      config: { owner: "acme", repo: "web", labels: ["bug"] },
      enabled: true,
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/projects\/p1\/destinations\/github$/);
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({
      connectionId: "c1",
      config: { owner: "acme", repo: "web", labels: ["bug"] },
      enabled: true,
    });
  });

  it("sends an issue with POST to its deliveries", async () => {
    const fetch = recordingFetch([]);
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    await api.sendIssue("i1");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/api\/issues\/i1\/deliveries$/);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeUndefined();

    await api.sendIssue("i1", "azure-devops");
    expect(fetch.mock.calls[1]![1]?.body).toBe(JSON.stringify({ provider: "azure-devops" }));
  });
});

describe("listIssues", () => {
  /** Answers each page from `pages`, by the cursor it was asked with. */
  function pagedFetch(pages: Record<string, { ids: string[]; next?: string }>) {
    return vi.fn(async (url: string) => {
      const cursor = new URL(url).searchParams.get("cursor") ?? "";
      const page = pages[cursor]!;
      return new Response(JSON.stringify(page.ids.map((id) => ({ id }))), {
        status: 200,
        headers: { "Content-Type": "application/json", ...(page.next && { "X-Next-Cursor": page.next }) },
      });
    });
  }

  it("reads every page, a page at a time, showing each but the last as it arrives", async () => {
    const fetch = pagedFetch({
      "": { ids: ["a", "b"], next: "c1" },
      c1: { ids: ["c", "d"], next: "c2" },
      c2: { ids: ["e"] },
    });
    vi.stubGlobal("fetch", fetch);
    const { api, ISSUE_PAGE_SIZE } = await freshApi();
    const shown: string[][] = [];

    const issues = await api.listIssues("p1", { kind: "bug", onPage: (sofar) => shown.push(sofar.map((i) => i.id)) });

    expect(issues.map((i) => i.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(shown).toEqual([
      ["a", "b"],
      ["a", "b", "c", "d"],
    ]);
    const urls = fetch.mock.calls.map(([url]) => new URL(url));
    expect(urls.map((u) => u.pathname)).toEqual(Array.from({ length: 3 }, () => "/api/projects/p1/issues"));
    expect(urls.map((u) => u.searchParams.get("cursor"))).toEqual([null, "c1", "c2"]);
    for (const u of urls) {
      expect(u.searchParams.get("limit")).toBe(String(ISSUE_PAGE_SIZE));
      expect(u.searchParams.get("view")).toBe("summary");
      expect(u.searchParams.get("kind")).toBe("bug");
    }
  });

  it("keeps transcripts for voice-only feature titles on every page", async () => {
    const fetch = vi.fn(async (url: string) => {
      const params = new URL(url).searchParams;
      const first = !params.has("cursor");
      const transcript = first ? "Export to CSV" : "Add dark mode";
      const audio = params.get("view") === "summary" ? true : { key: "k", mime: "audio/webm", transcript };
      return new Response(JSON.stringify([{ id: first ? "a" : "b", kind: "feature", audio }]), {
        headers: { "Content-Type": "application/json", ...(first && { "X-Next-Cursor": "c1" }) },
      });
    });
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();
    const { titleFromRequest } = await import("./feature");
    const issues = await api.listIssues("p1", { kind: "feature" });
    expect(issues.map(titleFromRequest)).toEqual(["Export to CSV", "Add dark mode"]);
  });

  it("reads no further once stopped", async () => {
    const fetch = pagedFetch({ "": { ids: ["a"], next: "c1" }, c1: { ids: ["b"], next: "c2" } });
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    const issues = await api.listIssues("p1", { stopped: () => true });

    expect(issues.map((i) => i.id)).toEqual(["a"]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(new URL(fetch.mock.calls[0]![0]).searchParams.has("kind")).toBe(false);
  });
});

describe("listIssuesPage", () => {
  it("sends kind, status, q, cursor, limit, and signal and returns issues, next cursor, and total count", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify([{ id: "i1" }, { id: "i2" }]), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Next-Cursor": "cur_2",
            "X-Total-Count": "250",
          },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();
    const controller = new AbortController();

    const page = await api.listIssuesPage("p1", {
      kind: "bug",
      status: ["open", "in_progress"],
      q: "  checkout error  ",
      limit: 50,
      signal: controller.signal,
    });

    expect(page).toEqual({
      issues: [{ id: "i1" }, { id: "i2" }],
      next: "cur_2",
      total: 250,
    });
    const [urlStr, init] = fetch.mock.calls[0]!;
    const url = new URL(urlStr);
    expect(url.pathname).toBe("/api/projects/p1/issues");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("view")).toBe("summary");
    expect(url.searchParams.get("kind")).toBe("bug");
    expect(url.searchParams.get("status")).toBe("open,in_progress");
    expect(url.searchParams.get("q")).toBe("checkout error");
    expect(url.searchParams.has("cursor")).toBe(false);
    expect(init?.signal).toBe(controller.signal);
  });

  it("returns null total and next on cursor pages when headers are omitted", async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify([{ id: "i3" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { api, ISSUE_PAGE_SIZE } = await freshApi();

    const page = await api.listIssuesPage("p1", { cursor: "cur_2", q: "   " });

    expect(page).toEqual({
      issues: [{ id: "i3" }],
      next: null,
      total: null,
    });
    const url = new URL(fetch.mock.calls[0]![0]);
    expect(url.searchParams.get("limit")).toBe(String(ISSUE_PAGE_SIZE));
    expect(url.searchParams.get("view")).toBe("summary");
    expect(url.searchParams.get("cursor")).toBe("cur_2");
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.searchParams.has("status")).toBe(false);
  });

  it("serializes priority, filter, sort=priority, and collaboration params when provided", async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    await api.listIssuesPage("p1", {
      priority: ["urgent", "high"],
      filter: "failed_delivery",
      sort: "priority",
      assigneeId: "unassigned",
      tagId: "tag-1",
      unresolved: true,
    });

    const firstUrl = fetch.mock.calls[0]?.[0];
    expect(firstUrl).toBeDefined();
    const url = new URL(firstUrl ?? "");
    expect(url.searchParams.get("priority")).toBe("urgent,high");
    expect(url.searchParams.get("filter")).toBe("failed_delivery");
    expect(url.searchParams.get("sort")).toBe("priority");
    expect(url.searchParams.get("assigneeId")).toBe("unassigned");
    expect(url.searchParams.get("tagId")).toBe("tag-1");
    expect(url.searchParams.get("unresolved")).toBe("true");

    await api.listIssuesPage("p1", { sort: "newest" });
    const secondUrl = new URL(fetch.mock.calls[1]?.[0] ?? "");
    expect(secondUrl.searchParams.has("sort")).toBe(false);
  });

  it("sends unattached=true and allows view=summary for feature requests", async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify([{ id: "f1", kind: "feature", transcriptTitle: "Spoken idea" }]), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Total-Count": "12" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    const page = await api.listIssuesPage("p1", {
      kind: "feature",
      unattached: true,
      view: "summary",
    });

    expect(page).toEqual({
      issues: [{ id: "f1", kind: "feature", transcriptTitle: "Spoken idea" }],
      next: null,
      total: 12,
    });
    const url = new URL(fetch.mock.calls[0]![0]);
    expect(url.searchParams.get("kind")).toBe("feature");
    expect(url.searchParams.get("unattached")).toBe("true");
    expect(url.searchParams.get("view")).toBe("summary");
    expect(url.searchParams.get("limit")).toBe("100");
  });
});

describe("exportIssuesCsv", () => {
  it("sends credentials, encodes active filters, and parses Content-Disposition filename", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response("\uFEFFid,title\r\ni1,Checkout\r\n", {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="acme-issues-2026-07-04.csv"',
          },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();

    const result = await api.exportIssuesCsv("p1", {
      kind: "bug",
      status: ["open", "in_progress"],
      q: "checkout",
      assigneeId: "unassigned",
      tagId: "tag_1",
      unresolved: true,
      priority: ["urgent", "high"],
      filter: "errors",
      sort: "priority",
    });

    expect(result.filename).toBe("acme-issues-2026-07-04.csv");
    expect([...new Uint8Array(await result.blob.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(await result.blob.text()).toBe("id,title\r\ni1,Checkout\r\n");
    const call = fetch.mock.calls[0];
    expect(call).toBeDefined();
    const url = new URL(call?.[0] ?? "");
    expect(url.pathname).toBe("/api/projects/p1/issues/export.csv");
    expect(url.searchParams.get("kind")).toBe("bug");
    expect(url.searchParams.get("status")).toBe("open,in_progress");
    expect(url.searchParams.get("q")).toBe("checkout");
    expect(url.searchParams.get("assigneeId")).toBe("unassigned");
    expect(url.searchParams.get("tagId")).toBe("tag_1");
    expect(url.searchParams.get("unresolved")).toBe("true");
    expect(url.searchParams.get("priority")).toBe("urgent,high");
    expect(url.searchParams.get("filter")).toBe("errors");
    expect(url.searchParams.get("sort")).toBe("priority");
    expect(call?.[1]?.credentials).toBe("include");
  });

  it("sends picked ids in the body, where thousands fit", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response("id\r\n"));
    vi.stubGlobal("fetch", fetch);
    const { api } = await freshApi();
    const ids = Array.from({ length: 3000 }, () => crypto.randomUUID());
    await api.exportIssuesCsv("p1", { ids });
    const [url, init] = fetch.mock.calls[0]!;
    expect(new URL(url).search).toBe("");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({ ids });
  });

  it("says so when the file breaks off, rather than saving half of it", async () => {
    const broken = new ReadableStream({
      pull(controller) {
        controller.error(new TypeError("network error"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(broken)),
    );
    const { api } = await freshApi();
    await expect(api.exportIssuesCsv("p1")).rejects.toThrow("The export stopped before the end. Try again.");
  });

  it("redirects to /login on 401 and throws ApiError on 500", async () => {
    const loc = stubLocation("/projects/p1");
    vi.stubGlobal("fetch", respondWith(401));
    const { api, isAuthRedirect } = await freshApi();

    const authErr = await api.exportIssuesCsv("p1").catch((e: unknown) => e);
    expect(loc.href).toBe("/login");
    expect(isAuthRedirect(authErr)).toBe(true);

    vi.stubGlobal("fetch", respondWith(500));
    const { api: api2, ApiError } = await freshApi();
    const serverErr = await api2.exportIssuesCsv("p1").catch((e: unknown) => e);
    expect(serverErr).toBeInstanceOf(ApiError);
  });
});
