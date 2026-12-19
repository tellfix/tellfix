import { describe, expect, it } from "vitest";

import { normalizeTags, planTriageWrite, tagsError, triageError } from "./issue-triage.ts";

const now = new Date("2026-10-13T12:00:00Z");
const fresh = {
  id: "a",
  status: "new",
  priority: "none",
  closeReason: null,
  duplicateOf: null,
  assigneeId: null,
  tags: [] as string[],
} as const;
const closed = {
  id: "a",
  status: "closed",
  priority: "none",
  closeReason: "wont_fix",
  duplicateOf: null,
  assigneeId: null,
  tags: [] as string[],
} as const;
const merged = {
  id: "a",
  status: "closed",
  priority: "none",
  closeReason: "duplicate",
  duplicateOf: "b",
  assigneeId: null,
  tags: [] as string[],
} as const;

describe("triageError", () => {
  it("accepts ordinary status and priority changes", () => {
    expect(triageError(fresh, { status: "open", priority: "high" })).toBeNull();
  });

  it("requires a reason to close", () => {
    expect(triageError(fresh, { status: "closed" })).toMatch(/needs a reason/);
    expect(triageError(fresh, { status: "closed", closeReason: null })).toMatch(/needs a reason/);
    expect(triageError(fresh, { status: "closed", closeReason: "spam" })).toBeNull();
  });

  it("keeps an already closed issue's reason when the patch doesn't touch it", () => {
    expect(triageError(closed, { priority: "low" })).toBeNull();
    expect(triageError(closed, { status: "closed" })).toBeNull();
  });

  it("won't clear the reason of an issue that stays closed", () => {
    expect(triageError(closed, { closeReason: null })).toMatch(/needs a reason/);
  });

  it("rejects a reason for any status but closed", () => {
    expect(triageError(fresh, { closeReason: "spam" })).toMatch(/needs status closed/);
    expect(triageError(closed, { status: "resolved", closeReason: "spam" })).toMatch(/needs status closed/);
  });

  it("lets a merge close the report as a duplicate, and nothing else", () => {
    expect(triageError(fresh, { duplicateOf: "b" })).toBeNull();
    expect(triageError(fresh, { duplicateOf: "b", status: "closed", closeReason: "duplicate" })).toBeNull();
    expect(triageError(fresh, { duplicateOf: "b", status: "open" })).toMatch(/closes the report/);
    expect(triageError(fresh, { duplicateOf: "b", closeReason: "spam" })).toMatch(/as a duplicate/);
    expect(triageError(fresh, { duplicateOf: "a" })).toMatch(/into itself/);
    expect(triageError(merged, { duplicateOf: null })).toBeNull();
  });
});

describe("planTriageWrite", () => {
  it("writes the new status with an event and stamps when it changed", () => {
    expect(planTriageWrite(fresh, { status: "open" }, now)).toEqual({
      values: {
        status: "open",
        priority: "none",
        closeReason: null,
        duplicateOf: null,
        assigneeId: null,
        tags: [],
        statusChangedAt: now,
      },
      events: [{ kind: "status", from: "new", to: "open" }],
    });
  });

  it("logs one event per changed field", () => {
    const write = planTriageWrite(fresh, { status: "in_progress", priority: "high" }, now);
    expect(write?.events).toEqual([
      { kind: "status", from: "new", to: "in_progress" },
      { kind: "priority", from: "none", to: "high" },
    ]);
  });

  it("leaves statusChangedAt alone when only the priority changes", () => {
    const write = planTriageWrite(fresh, { priority: "urgent" }, now);
    expect(write?.values).not.toHaveProperty("statusChangedAt");
  });

  it("returns null when nothing changes", () => {
    expect(planTriageWrite(fresh, { status: "new", priority: "none" }, now)).toBeNull();
    expect(planTriageWrite(fresh, {}, now)).toBeNull();
    expect(planTriageWrite(closed, { closeReason: "wont_fix" }, now)).toBeNull();
  });

  it("logs the reason along with closing", () => {
    const write = planTriageWrite(fresh, { status: "closed", closeReason: "duplicate" }, now);
    expect(write?.values.closeReason).toBe("duplicate");
    expect(write?.events).toEqual([
      { kind: "status", from: "new", to: "closed" },
      { kind: "close_reason", from: null, to: "duplicate" },
    ]);
  });

  it("logs a changed reason on an issue that stays closed", () => {
    expect(planTriageWrite(closed, { closeReason: "spam" }, now)).toEqual({
      values: { status: "closed", priority: "none", closeReason: "spam", duplicateOf: null, assigneeId: null, tags: [] },
      events: [{ kind: "close_reason", from: "wont_fix", to: "spam" }],
    });
  });

  it("clears and logs the reason when an issue leaves closed", () => {
    const write = planTriageWrite(closed, { status: "open" }, now);
    expect(write?.values.closeReason).toBeNull();
    expect(write?.events).toContainEqual({ kind: "close_reason", from: "wont_fix", to: null });
  });

  it("merges: closes as a duplicate pointing at the other report, and logs each change", () => {
    expect(planTriageWrite(fresh, { duplicateOf: "b" }, now)).toEqual({
      values: {
        status: "closed",
        priority: "none",
        closeReason: "duplicate",
        duplicateOf: "b",
        assigneeId: null,
        tags: [],
        statusChangedAt: now,
      },
      events: [
        { kind: "status", from: "new", to: "closed" },
        { kind: "close_reason", from: null, to: "duplicate" },
        { kind: "duplicate_of", from: null, to: "b" },
      ],
    });
  });

  it("moves a merge to another report, or drops it and stays closed", () => {
    expect(planTriageWrite(merged, { duplicateOf: "c" }, now)?.events).toEqual([
      { kind: "duplicate_of", from: "b", to: "c" },
    ]);
    expect(planTriageWrite(merged, { duplicateOf: null }, now)?.values).toMatchObject({
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: null,
    });
    expect(planTriageWrite(merged, { duplicateOf: "b" }, now)).toBeNull();
  });

  it("forgets the merge when the report reopens or closes for another reason", () => {
    expect(planTriageWrite(merged, { status: "open" }, now)?.values.duplicateOf).toBeNull();
    const write = planTriageWrite(merged, { closeReason: "wont_fix" }, now);
    expect(write?.values.duplicateOf).toBeNull();
    expect(write?.events).toContainEqual({ kind: "duplicate_of", from: "b", to: null });
  });

  it("keeps the merge through a change of priority", () => {
    expect(planTriageWrite(merged, { priority: "high" }, now)?.values.duplicateOf).toBe("b");
  });

  it("throws on a patch triageError rejects", () => {
    expect(() => planTriageWrite(fresh, { status: "closed" }, now)).toThrow(/needs a reason/);
  });

  it("assigns, reassigns, and unassigns with assignee audit events", () => {
    const assign = planTriageWrite(fresh, { assigneeId: "u1" }, now);
    expect(assign?.values.assigneeId).toBe("u1");
    expect(assign?.values).not.toHaveProperty("statusChangedAt");
    expect(assign?.events).toEqual([{ kind: "assignee", from: null, to: "u1" }]);

    const assigned = { ...fresh, assigneeId: "u1" };
    expect(planTriageWrite(assigned, { assigneeId: "u1" }, now)).toBeNull();
    expect(planTriageWrite(assigned, { assigneeId: "u2" }, now)?.events).toEqual([
      { kind: "assignee", from: "u1", to: "u2" },
    ]);
    expect(planTriageWrite(assigned, { assigneeId: null }, now)?.events).toEqual([
      { kind: "assignee", from: "u1", to: null },
    ]);
  });

  it("normalizes, deduplicates, and logs tags changes", () => {
    const write = planTriageWrite(fresh, { tags: [" Checkout ", "checkout", "P1-Bug"] }, now);
    expect(write?.values.tags).toEqual(["checkout", "p1-bug"]);
    expect(write?.events).toEqual([{ kind: "tags", from: null, to: "checkout,p1-bug" }]);

    const tagged = { ...fresh, tags: ["checkout", "p1-bug"] };
    expect(planTriageWrite(tagged, { tags: ["Checkout", "p1-bug"] }, now)).toBeNull();

    const cleared = planTriageWrite(tagged, { tags: [] }, now);
    expect(cleared?.values.tags).toEqual([]);
    expect(cleared?.events).toEqual([{ kind: "tags", from: "checkout,p1-bug", to: null }]);
  });
});

describe("tagsError and normalizeTags", () => {
  it("normalizes case, trims whitespace, and deduplicates preserving order", () => {
    expect(normalizeTags([" Mobile ", "API", "mobile", "billing-v2"])).toEqual(["mobile", "api", "billing-v2"]);
  });

  it("rejects empty tags, invalid characters, overlong tags, and more than 10 tags", () => {
    expect(tagsError([""])).toMatch(/1-32 lowercase letters, numbers, or hyphens/);
    expect(tagsError(["bad tag"])).toMatch(/lowercase letters, numbers, or hyphens/);
    expect(tagsError(["bad_tag"])).toMatch(/lowercase letters, numbers, or hyphens/);
    expect(tagsError(["a".repeat(33)])).toMatch(/1-32 lowercase letters, numbers, or hyphens/);
    expect(tagsError(Array.from({ length: 11 }, (_, i) => `tag-${i}`))).toMatch(/at most 10/i);
    expect(tagsError(Array.from({ length: 10 }, (_, i) => `tag-${i}`))).toBeNull();
  });
});
