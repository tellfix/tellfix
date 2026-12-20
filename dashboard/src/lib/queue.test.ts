import { describe, expect, it } from "vitest";

import { afterTriage, issuePath, position, readFrom, readQueue, readTab, stepIndex, type Queue } from "./queue";

const q = (...ids: string[]): Queue => ({ items: ids.map((id) => ({ id, projectId: "p1" })), back: "/projects/p1" });

describe("readQueue", () => {
  it("reads a queue from location state", () => {
    expect(readQueue({ queue: q("a", "b") })).toEqual(q("a", "b"));
  });

  it("preserves filtered search parameters in queue.back", () => {
    const filtered: Queue = {
      items: [{ id: "a", projectId: "p1" }],
      back: "/projects/p1?tab=open&filter=errors&sort=priority&q=checkout",
      tab: "open",
    };
    expect(readQueue({ queue: filtered })).toEqual(filtered);
  });

  it("keeps the list's tab, and drops one that isn't a tab", () => {
    expect(readQueue({ queue: { ...q("a"), tab: "open" } })?.tab).toBe("open");
    expect(readQueue({ queue: { ...q("a"), tab: "nope" } })).toEqual(q("a"));
  });

  it("is null for no state, or state that isn't a queue", () => {
    for (const state of [
      null,
      undefined,
      "x",
      {},
      { queue: null },
      { queue: { items: "a", back: "/" } },
      { queue: { items: [{ id: 1, projectId: "p" }], back: "/" } },
      { queue: { items: [], back: 3 } },
    ]) {
      expect(readQueue(state)).toBeNull();
    }
  });
});

describe("position", () => {
  it("says where a report sits and what is either side of it", () => {
    expect(position(q("a", "b", "c"), "b")).toEqual({
      index: 1,
      total: 3,
      prev: { id: "a", projectId: "p1" },
      next: { id: "c", projectId: "p1" },
    });
  });

  it("has nothing before the first or after the last", () => {
    expect(position(q("a", "b"), "a")?.prev).toBeUndefined();
    expect(position(q("a", "b"), "b")?.next).toBeUndefined();
  });

  it("is null for a report the queue doesn't hold", () => {
    expect(position(q("a"), "z")).toBeNull();
  });
});

describe("afterTriage", () => {
  it("moves on to the next report, in a queue without the triaged one", () => {
    expect(afterTriage(q("a", "b", "c"), "b")).toEqual({ item: { id: "c", projectId: "p1" }, queue: q("a", "c") });
  });

  it("goes back one when the triaged report was last", () => {
    expect(afterTriage(q("a", "b"), "b")).toEqual({ item: { id: "a", projectId: "p1" }, queue: q("a") });
  });

  it("keeps a report the change leaves in the list, and steps past it", () => {
    expect(afterTriage(q("a", "b", "c"), "b", true)).toEqual({
      item: { id: "c", projectId: "p1" },
      queue: q("a", "b", "c"),
    });
    expect(afterTriage(q("a", "b"), "b", true)).toBeNull();
  });

  it("is null when it was the only one, or not in the queue", () => {
    expect(afterTriage(q("a"), "a")).toBeNull();
    expect(afterTriage(q("a"), "z")).toBeNull();
  });
});

describe("issuePath", () => {
  it("points at the report in its own project", () => {
    expect(issuePath({ id: "i1", projectId: "p2" })).toBe("/projects/p2/issues/i1");
  });
});

describe("readTab", () => {
  it("reads a tab handed back to the list", () => {
    expect(readTab({ tab: "done" })).toBe("done");
  });

  it("is null for anything else", () => {
    for (const state of [null, undefined, {}, { tab: "nope" }, { tab: 2 }]) expect(readTab(state)).toBeNull();
  });
});

describe("readFrom", () => {
  it("reads the report a list was left for", () => {
    expect(readFrom({ tab: "inbox", from: "i1" })).toBe("i1");
    expect(readFrom({ from: 3 })).toBeNull();
    expect(readFrom(null)).toBeNull();
  });
});

describe("stepIndex", () => {
  it("moves down with J and up with K", () => {
    expect(stepIndex(1, 3, "j")).toBe(2);
    expect(stepIndex(1, 3, "k")).toBe(0);
  });

  it("starts at the top when no row has focus", () => {
    expect(stepIndex(-1, 3, "j")).toBe(0);
    expect(stepIndex(-1, 3, "k")).toBe(0);
  });

  it("stops at either end, and has nowhere to go in an empty list", () => {
    expect(stepIndex(2, 3, "j")).toBeNull();
    expect(stepIndex(0, 3, "k")).toBeNull();
    expect(stepIndex(-1, 0, "j")).toBeNull();
  });
});
