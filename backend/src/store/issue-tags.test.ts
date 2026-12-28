import { describe, expect, it } from "vitest";

import {
  compareTags,
  formatTagNames,
  planBulkSetIssueTags,
  planBulkUpdateIssueTags,
  planSetIssueTags,
  sameTagIds,
  sortTags,
} from "./issue-tags.ts";

const auth = { id: "t-auth", name: "Auth" };
const billing = { id: "t-billing", name: "Billing" };
const ios = { id: "t-ios", name: "iOS" };
const dupA = { id: "t-1", name: "Same" };
const dupB = { id: "t-2", name: "Same" };

const allTags = new Map([
  [auth.id, auth],
  [billing.id, billing],
  [ios.id, ios],
  [dupA.id, dupA],
  [dupB.id, dupB],
]);

describe("tag helpers", () => {
  it("sorts tags by name then id using localeCompare", () => {
    const input = [ios, dupB, billing, dupA, auth];
    expect(sortTags(input)).toEqual([auth, billing, ios, dupA, dupB]);
    expect([...input].sort(compareTags)).toEqual([auth, billing, ios, dupA, dupB]);
    // sortTags does not mutate its input
    expect(input[0]).toBe(ios);
  });

  it("compares sorted tag ID sets regardless of order", () => {
    expect(sameTagIds([], [])).toBe(true);
    expect(sameTagIds(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameTagIds(["a"], ["a", "b"])).toBe(false);
    expect(sameTagIds(["a", "b"], ["a", "c"])).toBe(false);
  });

  it("formats tag names as comma-separated strings or null when empty", () => {
    expect(formatTagNames([])).toBeNull();
    expect(formatTagNames([auth])).toBe("Auth");
    expect(formatTagNames([auth, billing, ios])).toBe("Auth, Billing, iOS");
  });
});

describe("planSetIssueTags", () => {
  it("short-circuits with no writes or event when deduplicated input IDs match beforeTags", () => {
    const plan = planSetIssueTags({
      issueId: "i1",
      beforeTags: [ios, auth],
      tagIds: [auth.id, ios.id, auth.id],
      tagsById: allTags,
      actorId: "u1",
    });
    expect(plan).toEqual({
      changed: false,
      inserts: [],
      afterTags: [auth, ios],
      event: null,
    });
  });

  it("short-circuits when clearing already-empty tags", () => {
    const plan = planSetIssueTags({
      issueId: "i1",
      beforeTags: [],
      tagIds: [],
      tagsById: allTags,
      actorId: null,
    });
    expect(plan).toEqual({
      changed: false,
      inserts: [],
      afterTags: [],
      event: null,
    });
  });

  it("clears existing tags and emits a null `to` event", () => {
    const plan = planSetIssueTags({
      issueId: "i1",
      beforeTags: [ios, auth],
      tagIds: [],
      tagsById: allTags,
      actorId: "u1",
    });
    expect(plan).toEqual({
      changed: true,
      inserts: [],
      afterTags: [],
      event: { issueId: "i1", actorId: "u1", kind: "tags", from: "Auth, iOS", to: null },
    });
  });

  it("deduplicates input IDs, sorts afterTags, and formats the event", () => {
    const plan = planSetIssueTags({
      issueId: "i1",
      beforeTags: [],
      tagIds: [ios.id, auth.id, ios.id],
      tagsById: allTags,
      actorId: "u1",
    });
    expect(plan).toEqual({
      changed: true,
      inserts: [
        { issueId: "i1", tagId: ios.id },
        { issueId: "i1", tagId: auth.id },
      ],
      afterTags: [auth, ios],
      event: { issueId: "i1", actorId: "u1", kind: "tags", from: null, to: "Auth, iOS" },
    });
  });

  it("compares beforeIds against raw deduplicated input IDs even if an unknown ID is passed", () => {
    const plan = planSetIssueTags({
      issueId: "i1",
      beforeTags: [auth],
      tagIds: [auth.id, "missing"],
      tagsById: allTags,
      actorId: "u1",
    });
    expect(plan.changed).toBe(true);
    expect(plan.inserts).toEqual([{ issueId: "i1", tagId: auth.id }]);
    expect(plan.afterTags).toEqual([auth]);
    expect(plan.event).toEqual({ issueId: "i1", actorId: "u1", kind: "tags", from: "Auth", to: "Auth" });
  });
});

describe("planBulkSetIssueTags", () => {
  it("deduplicates issueIds, skips unchanged issues, and plans writes for changed ones", () => {
    const plan = planBulkSetIssueTags({
      issueIds: ["i1", "i1", "i2", "i3"],
      beforeByIssue: new Map([
        ["i1", [billing, auth]],
        ["i2", [ios]],
      ]),
      targetTags: [billing, auth],
      actorId: "u1",
    });
    expect(plan).toEqual({
      changedIssueIds: ["i2", "i3"],
      targetTags: [auth, billing],
      inserts: [
        { issueId: "i2", tagId: auth.id },
        { issueId: "i2", tagId: billing.id },
        { issueId: "i3", tagId: auth.id },
        { issueId: "i3", tagId: billing.id },
      ],
      events: [
        { issueId: "i2", actorId: "u1", kind: "tags", from: "iOS", to: "Auth, Billing" },
        { issueId: "i3", actorId: "u1", kind: "tags", from: null, to: "Auth, Billing" },
      ],
    });
  });

  it("clears tags with empty targetTags and skips issues that already have no tags", () => {
    const plan = planBulkSetIssueTags({
      issueIds: ["i1", "i2"],
      beforeByIssue: new Map([["i1", [auth, billing]]]),
      targetTags: [],
      actorId: null,
    });
    expect(plan).toEqual({
      changedIssueIds: ["i1"],
      targetTags: [],
      inserts: [],
      events: [{ issueId: "i1", actorId: null, kind: "tags", from: "Auth, Billing", to: null }],
    });
  });
});

describe("planBulkUpdateIssueTags", () => {
  it("returns an empty plan for empty issues or empty add/remove inputs", () => {
    expect(
      planBulkUpdateIssueTags({
        issueIds: [],
        beforeByIssue: new Map(),
        addTagIds: [auth.id],
        addedById: allTags,
        actorId: null,
      }),
    ).toEqual({ removes: [], inserts: [], events: [] });

    expect(
      planBulkUpdateIssueTags({
        issueIds: ["i1"],
        beforeByIssue: new Map([["i1", [auth]]]),
        addedById: allTags,
        actorId: null,
      }),
    ).toEqual({ removes: [], inserts: [], events: [] });
  });

  it("skips issues where neither removals nor additions change anything", () => {
    const plan = planBulkUpdateIssueTags({
      issueIds: ["i1", "i2"],
      beforeByIssue: new Map([
        ["i1", [auth]],
        ["i2", [ios]],
      ]),
      addTagIds: [auth.id, "missing"],
      removeTagIds: [billing.id],
      addedById: allTags,
      actorId: "u1",
    });
    expect(plan).toEqual({
      removes: [],
      inserts: [{ issueId: "i2", tagId: auth.id }],
      events: [{ issueId: "i2", actorId: "u1", kind: "tags", from: "iOS", to: "Auth, iOS" }],
    });
  });

  it("applies removals before additions on nextMap and marks overlapping tags as changed", () => {
    const plan = planBulkUpdateIssueTags({
      issueIds: ["i1", "i2", "i1"],
      beforeByIssue: new Map([
        ["i1", [auth]],
        ["i2", [auth, ios]],
      ]),
      addTagIds: [auth.id, billing.id, auth.id],
      removeTagIds: [ios.id, auth.id],
      addedById: allTags,
      actorId: null,
    });
    expect(plan).toEqual({
      removes: [
        { issueId: "i1", tagId: auth.id },
        { issueId: "i2", tagId: ios.id },
        { issueId: "i2", tagId: auth.id },
      ],
      inserts: [
        { issueId: "i1", tagId: auth.id },
        { issueId: "i1", tagId: billing.id },
        { issueId: "i2", tagId: auth.id },
        { issueId: "i2", tagId: billing.id },
      ],
      events: [
        { issueId: "i1", actorId: null, kind: "tags", from: "Auth", to: "Auth, Billing" },
        { issueId: "i2", actorId: null, kind: "tags", from: "Auth, iOS", to: "Auth, Billing" },
      ],
    });
  });

  it("marks an issue as changed when the only change is removing and re-adding the same tag", () => {
    const plan = planBulkUpdateIssueTags({
      issueIds: ["i1"],
      beforeByIssue: new Map([["i1", [auth]]]),
      addTagIds: [auth.id],
      removeTagIds: [auth.id],
      addedById: allTags,
      actorId: "u1",
    });
    expect(plan).toEqual({
      removes: [{ issueId: "i1", tagId: auth.id }],
      inserts: [{ issueId: "i1", tagId: auth.id }],
      events: [{ issueId: "i1", actorId: "u1", kind: "tags", from: "Auth", to: "Auth" }],
    });
  });

  it("emits null `to` when removing the last tag from an issue", () => {
    const plan = planBulkUpdateIssueTags({
      issueIds: ["i1"],
      beforeByIssue: new Map([["i1", [auth]]]),
      removeTagIds: [auth.id],
      addedById: new Map(),
      actorId: "u1",
    });
    expect(plan).toEqual({
      removes: [{ issueId: "i1", tagId: auth.id }],
      inserts: [],
      events: [{ issueId: "i1", actorId: "u1", kind: "tags", from: "Auth", to: null }],
    });
  });
});
