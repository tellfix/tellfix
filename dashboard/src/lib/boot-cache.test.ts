import type { Issue, Me, Project, ReceivedInvite } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, api, isAuthRedirect } from "./api";
import {
  FRESH_MS,
  cachedProjects,
  clearBootCache,
  consumeBootIssue,
  consumeInvites,
  consumeIssues,
  consumeIssuesPage,
  consumeMe,
  defaultIssueKind,
  defaultIssueStatuses,
  forgetIssueLists,
  forgetProjects,
  loadProjects,
  prefetchBootIssue,
  prefetchInvites,
  prefetchIssues,
  prefetchIssuesPage,
  prefetchMe,
  prefetchProjects,
  setCachedProjects,
} from "./boot-cache";
import { forgetIssue } from "./issue-cache";

const settle = () => new Promise((r) => setTimeout(r, 0));

const sampleProject = (id = "p1"): Project =>
  ({
    id,
    name: `Project ${id}`,
    key: `pk_${id}`,
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    team: { id: "t1", name: "Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  }) as Project;

const sampleIssue = (id = "i1"): Issue => ({ id, projectId: "p1" }) as Issue;

describe("boot-cache", () => {
  beforeEach(() => {
    clearBootCache();
  });

  afterEach(() => {
    clearBootCache();
    vi.restoreAllMocks();
  });

  it("deduplicates fresh prefetches and expires entries after FRESH_MS", async () => {
    const getMe = vi.spyOn(api, "getMe").mockResolvedValue({ id: "u1", modules: ["teams", "features"] } as Partial<Me>);

    prefetchMe(0);
    prefetchMe(100);
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(getMe).toHaveBeenCalledWith({ redirects: false });

    // Expired at FRESH_MS: triggers a new fetch
    prefetchMe(FRESH_MS);
    expect(getMe).toHaveBeenCalledTimes(2);
    expect(await consumeMe(FRESH_MS + 10)).toEqual({ id: "u1", modules: ["teams", "features"] });
  });

  it("reuses prefetched projects and shares setCachedProjects across consumers", async () => {
    const listProjects = vi.spyOn(api, "listProjects").mockResolvedValue([sampleProject("p1")]);

    prefetchProjects(0);
    expect(cachedProjects(0)).toBeNull();
    const loaded = await loadProjects(10);
    expect(loaded).toHaveLength(1);
    expect(listProjects).toHaveBeenCalledTimes(1);
    expect(cachedProjects(100)?.[0]?.id).toBe("p1");

    // Expired after FRESH_MS
    expect(cachedProjects(FRESH_MS)).toBeNull();

    setCachedProjects([sampleProject("p2")], FRESH_MS);
    expect(cachedProjects(FRESH_MS + 10)?.[0]?.id).toBe("p2");
    expect(await loadProjects(FRESH_MS + 10)).toEqual([sampleProject("p2")]);
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it("evicts failed prefetches so subsequent calls retry cleanly", async () => {
    const listProjects = vi
      .spyOn(api, "listProjects")
      .mockRejectedValueOnce(new ApiError("Internal error", 500, { error: "Internal error" }))
      .mockResolvedValueOnce([sampleProject("p1")]);

    prefetchProjects(0);
    await settle();
    expect(cachedProjects(10)).toBeNull();

    const loaded = await loadProjects(20);
    expect(loaded[0]?.id).toBe("p1");
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it("shares one-shot issue prefetches across synchronous StrictMode double-consume, then fetches fresh later", async () => {
    const listIssues = vi
      .spyOn(api, "listIssues")
      .mockResolvedValueOnce([sampleIssue("i1")])
      .mockResolvedValueOnce([sampleIssue("i2")]);

    prefetchIssues("p1", "bug", 0);
    // Synchronous double consume (StrictMode) shares the same promise
    const first = consumeIssues("p1", { kind: "bug" }, 1);
    const second = consumeIssues("p1", { kind: "bug" }, 1);
    expect(await first).toEqual([sampleIssue("i1")]);
    expect(await second).toEqual([sampleIssue("i1")]);
    expect(listIssues).toHaveBeenCalledTimes(1);

    // After microtask eviction, a later navigation fetches fresh
    await settle();
    expect(await consumeIssues("p1", { kind: "bug" }, 2)).toEqual([sampleIssue("i2")]);
    expect(listIssues).toHaveBeenCalledTimes(2);
  });

  it("shares one-shot boot issue detail prefetches across StrictMode double-consume, then fetches fresh later", async () => {
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValueOnce(sampleIssue("i1"))
      .mockResolvedValueOnce(sampleIssue("i1-fresh"));

    prefetchBootIssue("i1", 0);
    const first = consumeBootIssue("i1", 1);
    const second = consumeBootIssue("i1", 1);
    expect(await first).toEqual(sampleIssue("i1"));
    expect(await second).toEqual(sampleIssue("i1"));
    expect(getIssue).toHaveBeenCalledTimes(1);

    await settle();
    expect(await consumeBootIssue("i1", 2)).toEqual(sampleIssue("i1-fresh"));
    expect(getIssue).toHaveBeenCalledTimes(2);
  });

  it("skips invites prefetch and switches defaultIssueKind once /api/me reports disabled modules", async () => {
    expect(defaultIssueKind()).toBe("bug");
    vi.spyOn(api, "getMe").mockResolvedValue({ id: "u1", modules: ["triage"] } as Partial<Me>);
    const myInvites = vi.spyOn(api, "myInvites").mockResolvedValue([] as ReceivedInvite[]);

    prefetchMe(0);
    await consumeMe(1);

    expect(defaultIssueKind()).toBeUndefined();
    prefetchInvites(2);
    expect(myInvites).not.toHaveBeenCalled();

    clearBootCache();
    expect(defaultIssueKind()).toBe("bug");
    prefetchInvites(3);
    expect(await consumeInvites(4)).toEqual([]);
    expect(myInvites).toHaveBeenCalledTimes(1);
  });

  it("translates in-flight 401/402 prefetch errors into auth redirects when consumed", async () => {
    const realLocation = window.location;
    const loc = { href: "http://localhost/projects/p1", pathname: "/projects/p1" };
    Object.defineProperty(window, "location", { value: loc, writable: true, configurable: true });
    try {
      let rejectProjects: ((err: unknown) => void) | undefined;
      vi.spyOn(api, "listProjects").mockImplementation(
        () =>
          new Promise<Project[]>((_resolve, reject) => {
            rejectProjects = reject;
          }),
      );

      prefetchProjects(0);
      const pending = loadProjects(1);
      rejectProjects?.(new ApiError("Subscription required", 402, { error: "Subscription required" }));

      const err = await pending.catch((e: unknown) => e);
      expect(isAuthRedirect(err)).toBe(true);
      expect(loc.href).toBe("/billing");
    } finally {
      Object.defineProperty(window, "location", { value: realLocation, writable: true, configurable: true });
    }
  });
  it("stops paging a prefetched list once every screen that took it over has gone", async () => {
    let stopped: (() => boolean) | undefined;
    vi.spyOn(api, "listIssues").mockImplementation((_id, opts) => {
      stopped = opts?.stopped;
      return new Promise<Issue[]>(() => undefined);
    });

    prefetchIssues("p1", "bug", Date.now());
    let firstGone = false;
    let secondGone = false;
    void consumeIssues("p1", { kind: "bug", stopped: () => firstGone });
    void consumeIssues("p1", { kind: "bug", stopped: () => secondGone });
    expect(stopped?.()).toBe(false);

    firstGone = true;
    expect(stopped?.()).toBe(false);
    secondGone = true;
    expect(stopped?.()).toBe(true);
  });

  it("stops an untaken prefetch for a kind the backend turns out not to list", async () => {
    let stopped: (() => boolean) | undefined;
    vi.spyOn(api, "listIssues").mockImplementation((_id, opts) => {
      stopped = opts?.stopped;
      return new Promise<Issue[]>(() => undefined);
    });
    vi.spyOn(api, "getMe").mockResolvedValue({ id: "u1", modules: ["triage"] } as Partial<Me>);

    prefetchIssues("p1", "bug", Date.now());
    expect(stopped?.()).toBe(false);
    prefetchMe();
    await consumeMe();
    expect(stopped?.()).toBe(true);
  });

  it("replaces an answered prefetch nobody took instead of handing it out later", async () => {
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValueOnce({ ...sampleIssue("i2"), status: "new" } as Issue)
      .mockResolvedValueOnce({ ...sampleIssue("i2"), status: "resolved" } as Issue);
    const listIssues = vi
      .spyOn(api, "listIssues")
      .mockResolvedValueOnce([sampleIssue("old")])
      .mockResolvedValueOnce([sampleIssue("new")]);

    prefetchBootIssue("i2", 0);
    prefetchIssues("p1", "bug", 0);
    await settle();
    prefetchBootIssue("i2", 10);
    prefetchIssues("p1", "bug", 10);
    expect(getIssue).toHaveBeenCalledTimes(2);
    expect(listIssues).toHaveBeenCalledTimes(2);
    expect((await consumeBootIssue("i2", 20)).status).toBe("resolved");
    expect(await consumeIssues("p1", { kind: "bug" }, 20)).toEqual([sampleIssue("new")]);
  });

  it("drops a prefetched report when it is changed here", async () => {
    const getIssue = vi.spyOn(api, "getIssue").mockResolvedValue(sampleIssue("i1"));

    prefetchBootIssue("i1", 0);
    forgetIssue("i1");
    await consumeBootIssue("i1", 1);
    expect(getIssue).toHaveBeenCalledTimes(2);
  });

  it("forgetIssueLists makes the next list read fresh, even while a prefetch is still out", async () => {
    let answer: (issues: Issue[]) => void = () => undefined;
    const listIssues = vi
      .spyOn(api, "listIssues")
      .mockImplementationOnce(
        () =>
          new Promise<Issue[]>((resolve) => {
            answer = resolve;
          }),
      )
      .mockResolvedValueOnce([sampleIssue("restored")]);

    prefetchIssues("p1", "bug", 0);
    forgetIssueLists();
    answer([sampleIssue("merged")]);
    expect(await consumeIssues("p1", { kind: "bug" }, 1)).toEqual([sampleIssue("restored")]);
    expect(listIssues).toHaveBeenCalledTimes(2);

    const listIssuesPage = vi
      .spyOn(api, "listIssuesPage")
      .mockResolvedValueOnce({ issues: [sampleIssue("merged")], next: null, total: 1 })
      .mockResolvedValueOnce({ issues: [sampleIssue("restored")], next: null, total: 1 });
    prefetchIssuesPage("p1", { kind: "bug", status: ["new"] }, 0);
    forgetIssueLists();
    expect(await consumeIssuesPage("p1", { kind: "bug", status: ["new"] }, 1)).toEqual({
      issues: [sampleIssue("restored")],
      next: null,
      total: 1,
    });
    expect(listIssuesPage).toHaveBeenCalledTimes(2);
  });

  it("forgetProjects makes the next reader fetch the list again", async () => {
    const listProjects = vi.spyOn(api, "listProjects").mockResolvedValue([sampleProject("p1")]);

    setCachedProjects([sampleProject("old")], 0);
    forgetProjects();
    expect(cachedProjects(1)).toBeNull();
    expect(await loadProjects(1)).toEqual([sampleProject("p1")]);
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it("keeps a sign-out's cleared modules when an older /api/me answers after it", async () => {
    let answer: ((me: Partial<Me>) => void) | undefined;
    vi.spyOn(api, "getMe").mockImplementation(
      () =>
        new Promise<Partial<Me>>((resolve) => {
          answer = resolve;
        }),
    );

    prefetchMe(0);
    clearBootCache();
    answer?.({ id: "u1", modules: ["triage"] } as Partial<Me>);
    await settle();
    expect(defaultIssueKind()).toBe("bug");
  });

  it("shares one-shot single-page issue prefetches across StrictMode double-consume and tracks triage module for defaultIssueStatuses", async () => {
    const page1 = { issues: [sampleIssue("i1")], next: "c1", total: 10 };
    const page2 = { issues: [sampleIssue("i2")], next: null, total: 1 };
    const listIssuesPage = vi.spyOn(api, "listIssuesPage").mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);

    expect(defaultIssueStatuses()).toEqual(["new"]);
    expect(defaultIssueStatuses("open")).toEqual(["open", "in_progress"]);

    prefetchIssuesPage("p1", { kind: "bug", status: ["new"] }, 0);
    expect(listIssuesPage).toHaveBeenCalledWith("p1", { kind: "bug", status: ["new"], redirects: false });
    const first = consumeIssuesPage("p1", { kind: "bug", status: ["new"] }, 1);
    const second = consumeIssuesPage("p1", { kind: "bug", status: ["new"] }, 1);
    expect(await first).toEqual(page1);
    expect(await second).toEqual(page1);
    expect(listIssuesPage).toHaveBeenCalledTimes(1);

    await settle();
    expect(await consumeIssuesPage("p1", { kind: "bug", status: ["new"] }, 2)).toEqual(page2);
    expect(listIssuesPage).toHaveBeenCalledTimes(2);

    vi.spyOn(api, "getMe").mockResolvedValue({ id: "u1", modules: ["features"] } as Partial<Me>);
    prefetchMe(3);
    await consumeMe(4);
    expect(defaultIssueStatuses("inbox")).toBeUndefined();
  });

  it("keys prefetched issue pages by priority, filter, and sort", async () => {
    const pageDefault = { issues: [sampleIssue("i1")], next: null, total: 1 };
    const pagePriority = { issues: [sampleIssue("i2")], next: null, total: 1 };
    const listIssuesPage = vi
      .spyOn(api, "listIssuesPage")
      .mockResolvedValueOnce(pageDefault)
      .mockResolvedValueOnce(pagePriority);

    prefetchIssuesPage("p1", { kind: "bug", status: ["new"] }, 0);
    // sort: "newest" normalizes to the same cache key as omitted sort
    expect(await consumeIssuesPage("p1", { kind: "bug", status: ["new"], sort: "newest" }, 1)).toEqual(pageDefault);
    expect(listIssuesPage).toHaveBeenCalledTimes(1);

    // priority / filter / sort="priority" miss the default cache entry
    expect(
      await consumeIssuesPage(
        "p1",
        { kind: "bug", status: ["new"], priority: ["urgent"], filter: "errors", sort: "priority" },
        2,
      ),
    ).toEqual(pagePriority);
    expect(listIssuesPage).toHaveBeenCalledTimes(2);
  });
});
