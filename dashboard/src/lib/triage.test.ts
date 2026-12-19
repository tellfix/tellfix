import { describe, expect, it } from "vitest";
import type { Issue, IssueEvent } from "@tellfix/shared";

import {
  applyTriage,
  byPriority,
  defaultTab,
  describeEvent,
  memberInitials,
  memberLabel,
  normalizeTag,
  revertTriage,
  TRIAGE_TABS,
  undoPatch,
  validateTag,
} from "./triage";

const issue = (over: Partial<Issue> & { id: string }): Issue => ({
  projectId: "p1",
  createdAt: "2026-10-01T10:00:00.000Z",
  kind: "bug",
  status: "new",
  priority: "none",
  metadata: {
    url: "https://app.test/",
    title: "App",
    viewport: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  ...over,
});

describe("TRIAGE_TABS", () => {
  const issues = [
    issue({ id: "n", status: "new" }),
    issue({ id: "o", status: "open" }),
    issue({ id: "p", status: "in_progress" }),
    issue({ id: "r", status: "resolved" }),
    issue({ id: "c", status: "closed" }),
  ];
  const tab = (key: string) => {
    const t = TRIAGE_TABS.find((x) => x.key === key)!;
    return issues.filter(t.match).map((i) => i.id);
  };

  it("splits issues into inbox, open work and done", () => {
    expect(tab("inbox")).toEqual(["n"]);
    expect(tab("open")).toEqual(["o", "p"]);
    expect(tab("done")).toEqual(["r", "c"]);
    expect(tab("all")).toEqual(["n", "o", "p", "r", "c"]);
  });
});

describe("defaultTab", () => {
  it("opens the inbox when something is in it, otherwise open work", () => {
    expect(defaultTab([issue({ id: "1", status: "open" }), issue({ id: "2", status: "new" })])).toBe("inbox");
    expect(defaultTab([issue({ id: "1", status: "open" })])).toBe("open");
    expect(defaultTab([])).toBe("open");
  });
});

describe("byPriority", () => {
  it("puts urgent first and no priority last, newest first within a priority", () => {
    const sorted = byPriority([
      issue({ id: "none", priority: "none" }),
      issue({ id: "low", priority: "low" }),
      issue({ id: "high-old", priority: "high", createdAt: "2026-10-01T09:00:00.000Z" }),
      issue({ id: "urgent", priority: "urgent" }),
      issue({ id: "high-new", priority: "high", createdAt: "2026-10-02T09:00:00.000Z" }),
    ]);
    expect(sorted.map((i) => i.id)).toEqual(["urgent", "high-new", "high-old", "low", "none"]);
  });
});

describe("applyTriage", () => {
  it("applies status and priority", () => {
    const next = applyTriage(issue({ id: "1" }), { status: "in_progress", priority: "high" });
    expect(next.status).toBe("in_progress");
    expect(next.priority).toBe("high");
  });

  it("keeps a close reason only on a closed issue", () => {
    const closed = applyTriage(issue({ id: "1" }), { status: "closed", closeReason: "spam" });
    expect(closed.closeReason).toBe("spam");
    expect(applyTriage(closed, { priority: "low" }).closeReason).toBe("spam");
    expect(applyTriage(closed, { status: "open" }).closeReason).toBeUndefined();
  });
});

describe("revertTriage", () => {
  it("puts back only the fields the patch touched", () => {
    const before = issue({ id: "1", status: "new", priority: "low" });
    const optimistic = applyTriage(before, { status: "resolved" });
    // a delivery send landed while the PATCH was out
    const meanwhile = { ...optimistic, deliveries: [], featureId: "f1" };
    const back = revertTriage(meanwhile, before, { status: "resolved" });
    expect(back.status).toBe("new");
    expect(back.priority).toBe("low");
    expect(back.deliveries).toEqual([]);
    expect(back.featureId).toBe("f1");
  });

  it("leaves status alone when only priority was patched", () => {
    const before = issue({ id: "1", status: "open", priority: "none" });
    const current = { ...applyTriage(before, { priority: "urgent" }), status: "resolved" as const };
    const back = revertTriage(current, before, { priority: "urgent" });
    expect(back.priority).toBe("none");
    expect(back.status).toBe("resolved");
  });

  it("restores the close reason a status change dropped", () => {
    const before = issue({ id: "1", status: "closed", closeReason: "duplicate" });
    const back = revertTriage(applyTriage(before, { status: "open" }), before, { status: "open" });
    expect(back.status).toBe("closed");
    expect(back.closeReason).toBe("duplicate");
  });
});

describe("describeEvent", () => {
  const event: IssueEvent = {
    id: "e",
    issueId: "1",
    kind: "status",
    from: "new",
    to: "resolved",
    actor: { id: "u", name: "Ada" },
    createdAt: "2026-10-01T10:00:00.000Z",
  };

  it("names who changed what, with readable values", () => {
    expect(describeEvent(event)).toBe("Ada changed status from New to Resolved");
    expect(describeEvent({ ...event, kind: "priority", from: "none", to: "urgent" })).toBe(
      "Ada changed priority from No priority to Urgent",
    );
  });

  it("describes setting, changing and clearing a close reason", () => {
    const reason = { ...event, kind: "close_reason" as const };
    expect(describeEvent({ ...reason, from: null, to: "duplicate" })).toBe("Ada set the close reason to Duplicate");
    expect(describeEvent({ ...reason, from: "wont_fix", to: "spam" })).toBe(
      "Ada changed the close reason from Won't fix to Spam",
    );
    expect(describeEvent({ ...reason, from: "spam", to: null })).toBe("Ada cleared the close reason");
  });

  it("credits system changes to Tellfix", () => {
    const system: IssueEvent = { ...event };
    delete system.actor;
    expect(describeEvent(system)).toBe("Tellfix changed status from New to Resolved");
  });
});

describe("merging", () => {
  it("shows a merge as closed as a duplicate of the other report, and puts it all back if refused", () => {
    const before = issue({ id: "1", status: "open", priority: "high" });
    const merged = applyTriage(before, { duplicateOf: "2" });
    expect(merged).toMatchObject({ status: "closed", closeReason: "duplicate", duplicateOf: "2", priority: "high" });
    expect(revertTriage(merged, before, { duplicateOf: "2" })).toMatchObject({
      status: "open",
      closeReason: undefined,
      duplicateOf: undefined,
    });
  });

  it("forgets the merge when the report reopens", () => {
    const merged = issue({ id: "1", status: "closed", closeReason: "duplicate", duplicateOf: "2" });
    expect(applyTriage(merged, { status: "open" }).duplicateOf).toBeUndefined();
    expect(applyTriage(merged, { priority: "low" }).duplicateOf).toBe("2");
  });

  it("undoes a merge back to where the report stood", () => {
    expect(undoPatch({ status: "open", priority: "none" }, { duplicateOf: "2" })).toEqual({
      status: "open",
      closeReason: undefined,
      duplicateOf: null,
    });
    const was = { status: "closed", priority: "none", closeReason: "duplicate", duplicateOf: "3" } as const;
    expect(undoPatch(was, { status: "open" })).toEqual({ status: "closed", closeReason: "duplicate", duplicateOf: "3" });
  });

  it("logs a merge and an unmerge", () => {
    const base = { id: "e", issueId: "1", createdAt: "2026-10-01T10:00:00.000Z", actor: { id: "u", name: "Ada" } };
    expect(describeEvent({ ...base, kind: "duplicate_of", from: null, to: "2" })).toBe("Ada merged it into another report");
    expect(describeEvent({ ...base, kind: "duplicate_of", from: "2", to: null })).toBe("Ada unmerged it");
  });
});

describe("undoPatch", () => {
  const before = { status: "closed", priority: "high", closeReason: "duplicate" } as const;

  it("puts back the status, with the close reason it had", () => {
    expect(undoPatch(before, { status: "open" })).toEqual({ status: "closed", closeReason: "duplicate" });
  });

  it("puts back only what the patch touched", () => {
    expect(undoPatch(before, { priority: "low" })).toEqual({ priority: "high" });
  });

  it("puts back a status that had no close reason without inventing one", () => {
    const undo = undoPatch({ status: "new", priority: "none" }, { status: "resolved" });
    expect(JSON.parse(JSON.stringify(undo))).toEqual({ status: "new" });
  });

  it("undoes assignee and tags changes", () => {
    expect(
      undoPatch({ status: "open", priority: "none", assigneeId: "u1", tags: ["checkout"] }, { assigneeId: "u2", tags: ["payments"] }),
    ).toEqual({ assigneeId: "u1", tags: ["checkout"] });
    expect(
      undoPatch({ status: "open", priority: "none" }, { assigneeId: "u2", tags: ["checkout"] }),
    ).toEqual({ assigneeId: null, tags: [] });
  });
});

describe("assignees, tags, and triage notes", () => {
  it("normalizes and validates tags", () => {
    expect(normalizeTag("  Checkout-V2  ")).toBe("checkout-v2");
    expect(validateTag("checkout")).toBeNull();
    expect(validateTag("v2_billing-fix")).toBeNull();
    expect(validateTag("")).toBeTruthy();
    expect(validateTag("bad tag")).toBeTruthy();
    expect(validateTag("-starts-with-dash")).toBeTruthy();
    expect(validateTag("a".repeat(33))).toBeTruthy();
  });

  it("derives member labels and initials", () => {
    expect(memberLabel({ name: "Ada Lin", email: "ada@acme.dev" })).toBe("Ada Lin");
    expect(memberLabel({ name: null, email: "ada@acme.dev" })).toBe("ada@acme.dev");
    expect(memberInitials({ name: "Ada Lin", email: "ada@acme.dev" })).toBe("AL");
    expect(memberInitials({ name: "Ada", email: "ada@acme.dev" })).toBe("AD");
    expect(memberInitials({ name: null, email: "ben.park@acme.dev" })).toBe("BP");
  });

  it("applies and reverts assignee and tags optimistically", () => {
    const before = issue({ id: "1", assigneeId: "u1", tags: ["checkout"] });
    const patched = applyTriage(before, { assigneeId: "u2", tags: ["Payments", "checkout", "payments"] });
    expect(patched.assigneeId).toBe("u2");
    expect(patched.tags).toEqual(["payments", "checkout"]);

    const cleared = applyTriage(patched, { assigneeId: null, tags: [] });
    expect(cleared.assigneeId).toBeUndefined();
    expect(cleared.tags).toBeUndefined();

    const reverted = revertTriage(cleared, before, { assigneeId: null, tags: [] });
    expect(reverted.assigneeId).toBe("u1");
    expect(reverted.tags).toEqual(["checkout"]);
  });

  it("formats assignee, tags, and note activity events", () => {
    const base = { id: "e", issueId: "1", createdAt: "2026-10-01T10:00:00.000Z", actor: { id: "u1", name: "Ada Lin" } };
    const names = new Map([["u1", "Ada Lin"], ["u2", "Ben Park"]]);

    expect(describeEvent({ ...base, kind: "assignee", from: null, to: "u1" }, names)).toBe("Ada Lin assigned to Ada Lin");
    expect(describeEvent({ ...base, kind: "assignee", from: "u1", to: "u2" }, names)).toBe("Ada Lin assigned to Ben Park");
    expect(describeEvent({ ...base, kind: "assignee", from: "u2", to: null }, names)).toBe("Ada Lin unassigned it");
    expect(describeEvent({ ...base, kind: "assignee", from: null, to: "u999" }, names)).toBe("Ada Lin assigned to a teammate");

    expect(describeEvent({ ...base, kind: "tags", from: null, to: "checkout,payments" })).toBe(
      "Ada Lin tagged checkout, payments",
    );
    expect(describeEvent({ ...base, kind: "tags", from: "checkout", to: null })).toBe("Ada Lin cleared tags");

    expect(describeEvent({ ...base, kind: "note", from: null, to: "Reproduces on Safari 18." })).toBe(
      "Ada Lin noted: Reproduces on Safari 18.",
    );
  });
});
