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
  consumeMe,
  defaultIssueKind,
  loadProjects,
  prefetchBootIssue,
  prefetchInvites,
  prefetchIssues,
  prefetchMe,
  prefetchProjects,
  setCachedProjects,
} from "./boot-cache";

const settle = () => new Promise((r) => setTimeout(r, 0));

const sampleProject = (id = "p1"): Project =>
  ({
    id,
    name: `Project ${id}`,
    key: `pk_${id}`,
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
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
});
