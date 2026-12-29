import type { Issue } from "@tellfix/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getIssue = vi.fn<(id: string) => Promise<Issue>>();
const forgetBootIssue = vi.fn<(id: string) => void>();
const forgetIssueLists = vi.fn<() => void>();
vi.mock("./api", () => ({ api: { getIssue: (id: string) => getIssue(id) } }));
vi.mock("./boot-cache", () => ({
  forgetBootIssue: (id: string) => forgetBootIssue(id),
  forgetIssueLists: () => forgetIssueLists(),
}));
const { cachedIssue, forgetIssue, forgetMerge, prefetchIssue } = await import("./issue-cache");

const issue = (id: string) => ({ id }) as Issue;
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  getIssue.mockReset();
  getIssue.mockImplementation((id) => Promise.resolve(issue(id)));
  forgetIssue("a");
  forgetIssue("b");
  forgetBootIssue.mockClear();
  forgetIssueLists.mockClear();
});

describe("issue cache", () => {
  it("has a prefetched report to paint once it has arrived, and asks only once", async () => {
    prefetchIssue("a", 0);
    expect(cachedIssue("a", 0)).toBeUndefined();
    await settle();
    expect(cachedIssue("a", 1)).toEqual(issue("a"));
    prefetchIssue("a", 2);
    expect(getIssue).toHaveBeenCalledTimes(1);
  });

  it("lets a prefetch go once it is old", async () => {
    prefetchIssue("a", 0);
    await settle();
    expect(cachedIssue("a", 15_000)).toBeUndefined();
    prefetchIssue("a", 15_000);
    expect(getIssue).toHaveBeenCalledTimes(2);
  });

  it("sweeps out the old ones as it fetches more, so a long pass doesn't pile them up", async () => {
    prefetchIssue("b", 0);
    await settle();
    prefetchIssue("a", 15_000);
    // asked as of a moment it would still have been fresh: it is gone, not just stale
    expect(cachedIssue("b", 1)).toBeUndefined();
  });

  it("forgets a report changed here", async () => {
    prefetchIssue("a", 0);
    await settle();
    forgetIssue("a");
    expect(cachedIssue("a", 1)).toBeUndefined();
    expect(forgetBootIssue).toHaveBeenCalledWith("a");
  });

  it("forgets both merged reports and all cached issue lists", async () => {
    prefetchIssue("a", 0);
    prefetchIssue("b", 0);
    await settle();
    expect(cachedIssue("a", 1)).toEqual(issue("a"));
    expect(cachedIssue("b", 1)).toEqual(issue("b"));

    forgetMerge("a", "b");

    expect(cachedIssue("a", 1)).toBeUndefined();
    expect(cachedIssue("b", 1)).toBeUndefined();
    expect(forgetBootIssue).toHaveBeenCalledWith("a");
    expect(forgetBootIssue).toHaveBeenCalledWith("b");
    expect(forgetIssueLists).toHaveBeenCalledTimes(1);
  });

  it("doesn't keep a failed prefetch", async () => {
    getIssue.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    prefetchIssue("a", 0);
    await settle();
    prefetchIssue("a", 1);
    expect(getIssue).toHaveBeenCalledTimes(2);
  });
});
