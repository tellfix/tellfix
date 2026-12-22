import { describe, expect, it } from "vitest";
import type { Issue } from "@tellfix/shared";

import {
  appendPage,
  applyChanges,
  firstPage,
  mergePages,
  newerFirst,
  priorityFirst,
  readBoundary,
  restoreRows,
  withinBoundary,
} from "./report-pages";

const at = (minutesAgo: number) => new Date(Date.UTC(2026, 11, 20, 12) - minutesAgo * 60_000).toISOString();

function issue(id: string, minutesAgo: number, over: Partial<Issue> = {}): Issue {
  return { id, projectId: "a", createdAt: at(minutesAgo), status: "new", kind: "bug", ...over } as Issue;
}

const isNew = (i: Issue) => i.status === "new";

describe("newerFirst", () => {
  it("orders by time, then by the higher id, as the API pages", () => {
    const same = at(5);
    const rows = [issue("b", 5), issue("c", 1), { ...issue("d", 5), createdAt: same }, issue("a", 9)];
    expect([...rows].sort(newerFirst).map((r) => r.id)).toEqual(["c", "d", "b", "a"]);
  });
});

describe("appendPage", () => {
  it("adds the next page, keeps the first page's total, and skips a report already listed", () => {
    const page = firstPage({ issues: [issue("a1", 1), issue("a2", 2)], next: "c1", total: 4 });
    const next = appendPage(page, { issues: [issue("a2", 2), issue("a3", 3)], next: null, total: null });
    expect(next.issues.map((i) => i.id)).toEqual(["a1", "a2", "a3"]);
    expect(next).toMatchObject({ next: null, total: 4, last: { id: "a3" } });
  });
});

describe("mergePages and the read boundary", () => {
  // a busy project with more to read, and a quiet one read to its end
  const busy = firstPage({
    issues: [issue("b1", 1, { projectId: "busy" }), issue("b2", 2, { projectId: "busy" })],
    next: "c",
    total: 50,
  });
  const quiet = firstPage({
    issues: [issue("q1", 1.5, { projectId: "quiet" }), issue("q2", 60 * 24 * 300, { projectId: "quiet" })],
    next: null,
    total: 2,
  });
  const pages = { busy, quiet };

  it("merges newest first and holds back what unread pages could still come above", () => {
    const merged = mergePages(["busy", "quiet"], pages);
    expect(merged.map((i) => i.id)).toEqual(["b1", "q1", "b2", "q2"]);
    const boundary = readBoundary(["busy", "quiet"], pages);
    expect(boundary?.id).toBe("b2");
    // the year-old report waits for the busy project's older pages
    expect(merged.filter((i) => withinBoundary(i, boundary)).map((i) => i.id)).toEqual(["b1", "q1", "b2"]);
  });

  it("holds nothing back once every project is read to its end, or for the projects not shown", () => {
    expect(readBoundary(["quiet"], pages)).toBeNull();
    expect(readBoundary(["busy", "quiet"], { busy: { ...busy, next: null }, quiet })).toBeNull();
  });

  it("keeps the place a project's next page starts after its last report left", () => {
    const left = applyChanges(pages, new Map([["b2", { ...busy.issues[1]!, status: "resolved" }]]), isNew);
    expect(left.busy?.issues.map((i) => i.id)).toEqual(["b1"]);
    expect(readBoundary(["busy", "quiet"], left)?.id).toBe("b2");
  });
});

describe("applyChanges", () => {
  it("drops and uncounts reports that left the list, keeps the rest as changed", () => {
    const pages = { a: firstPage({ issues: [issue("a1", 1), issue("a2", 2)], next: "c", total: 10 }) };
    const changed = new Map([
      ["a1", issue("a1", 1, { status: "resolved" })],
      ["a2", issue("a2", 2, { priority: "urgent" })],
    ]);
    const next = applyChanges(pages, changed, isNew);
    expect(next.a?.issues.map((i) => [i.id, i.priority])).toEqual([["a2", "urgent"]]);
    expect(next.a?.total).toBe(9);
  });

  it("returns the same pages when none of the changed reports is listed", () => {
    const pages = { a: firstPage({ issues: [issue("a1", 1)], next: null, total: 1 }) };
    expect(applyChanges(pages, new Map([["zz", issue("zz", 1)]]), isNew)).toBe(pages);
  });
});

describe("restoreRows", () => {
  const pages = { a: firstPage({ issues: [issue("a1", 1), issue("a3", 3)], next: "c", total: 5 }) };

  it("puts a report back in its place among the pages read", () => {
    const next = restoreRows(pages, new Map([["a2", issue("a2", 2)]]), isNew);
    expect(next.a?.issues.map((i) => i.id)).toEqual(["a1", "a2", "a3"]);
    expect(next.a?.total).toBe(6);
  });

  it("leaves one older than the pages read to its own page, so Load more doesn't list it twice", () => {
    const old = issue("a9", 90);
    const next = restoreRows(pages, new Map([["a9", old]]), isNew);
    expect(next).toBe(pages);
    const more = appendPage(next.a, { issues: [old], next: null, total: null });
    expect(more.issues.map((i) => i.id)).toEqual(["a1", "a3", "a9"]);
  });

  it("puts back only reports the list holds and the search finds", () => {
    const resolved = issue("a2", 2, { status: "resolved" });
    expect(restoreRows(pages, new Map([["a2", resolved]]), isNew)).toBe(pages);
    expect(restoreRows(pages, new Map([["a2", issue("a2", 2)]]), isNew, () => false)).toBe(pages);
    // a listed one changes whatever the search says
    const listed = restoreRows(pages, new Map([["a1", issue("a1", 1, { priority: "high" })]]), isNew, () => false);
    expect(listed.a?.issues[0]?.priority).toBe("high");
  });
});

describe("priorityFirst and sort=priority multi-project paging", () => {
  it("orders by priority rank (urgent..none), then newest createdAt, then higher id", () => {
    const same = at(5);
    const rows = [
      issue("n1", 1, { priority: "none" }),
      issue("u_b", 5, { priority: "urgent", createdAt: same }),
      issue("h1", 2, { priority: "high" }),
      issue("u_c", 5, { priority: "urgent", createdAt: same }),
      issue("u_new", 1, { priority: "urgent" }),
      issue("l1", 1, { priority: "low" }),
      issue("m1", 1, { priority: "medium" }),
    ];
    expect([...rows].sort(priorityFirst).map((r) => r.id)).toEqual(["u_new", "u_c", "u_b", "h1", "m1", "l1", "n1"]);
  });

  it("holds back lower-priority rows from exhausted projects so Load more never inserts higher-priority rows above them", () => {
    // p1 still has more urgent/high issues on page 2; p2 is exhausted with a medium issue
    const p1 = firstPage({
      issues: [
        issue("p1_u1", 1, { projectId: "p1", priority: "urgent" }),
        issue("p1_u2", 2, { projectId: "p1", priority: "urgent" }),
      ],
      next: "p0:next",
      total: 4,
    });
    const p2 = firstPage({
      issues: [
        issue("p2_u1", 1.5, { projectId: "p2", priority: "urgent" }),
        issue("p2_m1", 0.5, { projectId: "p2", priority: "medium" }),
      ],
      next: null,
      total: 2,
    });
    const pages = { p1, p2 };
    const merged = mergePages(["p1", "p2"], pages, "priority");
    expect(merged.map((i) => i.id)).toEqual(["p1_u1", "p2_u1", "p1_u2", "p2_m1"]);

    const boundary = readBoundary(["p1", "p2"], pages, "priority");
    expect(boundary?.id).toBe("p1_u2");
    // p2_m1 (medium) is held back behind p1_u2 (urgent) until p1's next page arrives
    const shownPage1 = merged.filter((i) => withinBoundary(i, boundary, "priority")).map((i) => i.id);
    expect(shownPage1).toEqual(["p1_u1", "p2_u1", "p1_u2"]);

    // When Load more brings p1's high and low rows, every newly shown row lands strictly AFTER shownPage1
    const pages2 = {
      p1: appendPage(p1, {
        issues: [
          issue("p1_h1", 3, { projectId: "p1", priority: "high" }),
          issue("p1_l1", 4, { projectId: "p1", priority: "low" }),
        ],
        next: null,
        total: null,
      }),
      p2,
    };
    const merged2 = mergePages(["p1", "p2"], pages2, "priority");
    const boundary2 = readBoundary(["p1", "p2"], pages2, "priority");
    expect(boundary2).toBeNull();
    const shownPage2 = merged2.filter((i) => withinBoundary(i, boundary2, "priority")).map((i) => i.id);
    expect(shownPage2).toEqual(["p1_u1", "p2_u1", "p1_u2", "p1_h1", "p2_m1", "p1_l1"]);
    expect(shownPage2.slice(0, shownPage1.length)).toEqual(shownPage1);
  });

  it("restores undone rows in priority order and respects the priority page boundary", () => {
    const pages = {
      a: firstPage({
        issues: [issue("a1", 1, { priority: "urgent" }), issue("a2", 2, { priority: "high" })],
        next: "p1:next",
        total: 5,
      }),
    };
    // High-priority row newer than a2 sits within the loaded priority window -> restored in order
    const restoredHigh = issue("a_h_new", 1.5, { priority: "high" });
    const next = restoreRows(pages, new Map([["a_h_new", restoredHigh]]), isNew, isNew, "priority");
    expect(next.a?.issues.map((i) => i.id)).toEqual(["a1", "a_h_new", "a2"]);

    // Low-priority row sits after a2 (high) -> left to its own page
    const restoredLow = issue("a_low", 0.5, { priority: "low" });
    expect(restoreRows(pages, new Map([["a_low", restoredLow]]), isNew, isNew, "priority")).toBe(pages);
  });
});
