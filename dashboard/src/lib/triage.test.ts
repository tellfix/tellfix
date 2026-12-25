import { describe, expect, it } from "vitest";
import type { Issue, IssueEvent } from "@tellfix/shared";

import {
  applyTriage,
  BULK_BATCH_CONCURRENCY,
  byPriority,
  chunkIds,
  defaultTab,
  describeBulkPatch,
  describeEvent,
  groupUndoPatches,
  revertTriage,
  runBatches,
  TRIAGE_TABS,
  triageSnapshot,
  undoPatch,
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
    const merged = issue({
      id: "1",
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "2",
      duplicateTarget: { id: "2", title: "Checkout freezes", status: "open" },
    });
    const reopened = applyTriage(merged, { status: "open" });
    expect(reopened.duplicateOf).toBeUndefined();
    expect(reopened.duplicateTarget).toBeUndefined();
    expect(revertTriage(reopened, merged, { status: "open" }).duplicateTarget).toEqual({
      id: "2",
      title: "Checkout freezes",
      status: "open",
    });
    expect(applyTriage(merged, { priority: "low" }).duplicateOf).toBe("2");
    expect(applyTriage(merged, { priority: "low" }).duplicateTarget).toEqual({
      id: "2",
      title: "Checkout freezes",
      status: "open",
    });
  });

  it("undoes a merge back to where the report stood", () => {
    expect(undoPatch({ status: "open", priority: "none" }, { duplicateOf: "2" })).toEqual({
      status: "open",
      closeReason: undefined,
      duplicateOf: null,
    });
    const was = { status: "closed", priority: "none", closeReason: "duplicate", duplicateOf: "3" } as const;
    expect(undoPatch(was, { status: "open" })).toEqual({
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "3",
    });
  });

  it("logs a merge and an unmerge, naming the target when known", () => {
    const base = { id: "e", issueId: "1", createdAt: "2026-10-01T10:00:00.000Z", actor: { id: "u", name: "Ada" } };
    expect(describeEvent({ ...base, kind: "duplicate_of", from: null, to: "2", targetTitle: "Checkout freezes" })).toBe(
      "Ada merged it into Checkout freezes",
    );
    expect(describeEvent({ ...base, kind: "duplicate_of", from: null, to: "2" })).toBe(
      "Ada merged it into another report",
    );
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

  it("describes assignee and tags events and reverts assignee changes", () => {
    const base = { id: "e", issueId: "1", createdAt: "2026-10-01T10:00:00.000Z", actor: { id: "u", name: "Ada" } };
    expect(describeEvent({ ...base, kind: "assignee", from: null, to: "Alex" })).toBe("Ada assigned it to Alex");
    expect(describeEvent({ ...base, kind: "assignee", from: "Alex", to: null })).toBe("Ada unassigned it");
    expect(describeEvent({ ...base, kind: "tags", from: null, to: "Checkout, iOS" })).toBe(
      "Ada set tags to Checkout, iOS",
    );
    const i = issue({ id: "1", assigneeId: "u1" });
    const unassigned = applyTriage(i, { assigneeId: null });
    expect(unassigned.assigneeId).toBeUndefined();
    expect(revertTriage(unassigned, i, { assigneeId: null }).assigneeId).toBe("u1");
    expect(undoPatch(i, { assigneeId: null })).toEqual({ assigneeId: "u1" });
  });
});

describe("triageSnapshot", () => {
  it("captures triage fields for revertTriage and undoPatch without carrying unrelated issue properties", () => {
    const tag = {
      id: "t1",
      projectId: "p1",
      name: "Checkout",
      slug: "checkout",
      createdAt: "2026-10-01T10:00:00.000Z",
    };
    const source = issue({
      id: "1",
      text: "Checkout button unresponsive",
      status: "closed",
      priority: "high",
      closeReason: "duplicate",
      duplicateOf: "2",
      duplicateTarget: { id: "2", title: "Checkout freezes", status: "open" },
      assigneeId: "u1",
      assignee: { id: "u1", name: "Ada", email: "ada@acme.io" },
      tags: [tag],
    });

    const snap = triageSnapshot(source);

    expect(snap).toEqual({
      status: "closed",
      priority: "high",
      closeReason: "duplicate",
      duplicateOf: "2",
      duplicateTarget: { id: "2", title: "Checkout freezes", status: "open" },
      assigneeId: "u1",
      assignee: { id: "u1", name: "Ada", email: "ada@acme.io" },
      tags: [tag],
    });
    expect("text" in snap).toBe(false);

    const reopened = applyTriage(source, { status: "open" });
    expect(revertTriage(reopened, snap, { status: "open" })).toMatchObject({
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "2",
      duplicateTarget: { id: "2", title: "Checkout freezes", status: "open" },
    });
    expect(undoPatch(snap, { status: "open" })).toEqual({
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "2",
    });
  });
});

describe("chunkIds", () => {
  it("splits ids into batches of the requested size", () => {
    expect(chunkIds(["a", "b", "c", "d", "e"], 2)).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(chunkIds([], 100)).toEqual([]);
  });
});

describe("groupUndoPatches", () => {
  it("groups heterogeneous prior triage fields by identical inverse patch and chunks large groups", () => {
    const snapshots = [
      { id: "1", before: { status: "new" as const, priority: "high" as const } },
      { id: "2", before: { status: "new" as const, priority: "low" as const } },
      { id: "3", before: { status: "closed" as const, priority: "urgent" as const, closeReason: "spam" as const } },
      { id: "4", before: { status: "open" as const, priority: "none" as const } },
      { id: "5", before: { status: "new" as const, priority: "medium" as const } },
    ];
    const groups = groupUndoPatches(snapshots, { status: "resolved" }, 2);
    expect(groups).toEqual([
      { ids: ["1", "2"], patch: { status: "new", closeReason: undefined } },
      { ids: ["5"], patch: { status: "new", closeReason: undefined } },
      { ids: ["3"], patch: { status: "closed", closeReason: "spam" } },
      { ids: ["4"], patch: { status: "open", closeReason: undefined } },
    ]);
  });

  it("groups priority undo patches by prior priority only", () => {
    const snapshots = [
      { id: "1", before: { status: "new" as const, priority: "urgent" as const } },
      { id: "2", before: { status: "open" as const, priority: "urgent" as const } },
      { id: "3", before: { status: "open" as const, priority: "low" as const } },
    ];
    expect(groupUndoPatches(snapshots, { priority: "medium" })).toEqual([
      { ids: ["1", "2"], patch: { priority: "urgent" } },
      { ids: ["3"], patch: { priority: "low" } },
    ]);
  });
});

describe("bulk undo of assignee and tags", () => {
  const tag = (id: string) => ({ id, projectId: "p", name: id, slug: id, createdAt: "2026-10-01T10:00:00.000Z" });

  it("puts back each report's own assignee", () => {
    const snapshots = [
      { id: "1", before: { status: "new" as const, priority: "none" as const, assigneeId: "u1" } },
      { id: "2", before: { status: "new" as const, priority: "none" as const } },
      { id: "3", before: { status: "open" as const, priority: "low" as const, assigneeId: "u1" } },
    ];
    expect(groupUndoPatches(snapshots, { assigneeId: "u2" })).toEqual([
      { ids: ["1", "3"], patch: { assigneeId: "u1" } },
      { ids: ["2"], patch: { assigneeId: null } },
    ]);
  });

  it("takes off only the tags the change added, and skips reports that already had it", () => {
    const snapshots = [
      { id: "1", before: { status: "new" as const, priority: "none" as const, tags: [] } },
      { id: "2", before: { status: "new" as const, priority: "none" as const, tags: [tag("t1")] } },
    ];
    expect(groupUndoPatches(snapshots, { addTagIds: ["t1"] })).toEqual([
      { ids: ["1"], patch: { removeTagIds: ["t1"] } },
    ]);
  });

  it("puts back a removed tag only where it was", () => {
    const snapshots = [
      { id: "1", before: { status: "new" as const, priority: "none" as const, tags: [tag("t1"), tag("t2")] } },
      { id: "2", before: { status: "new" as const, priority: "none" as const, tags: [tag("t2")] } },
    ];
    expect(groupUndoPatches(snapshots, { removeTagIds: ["t1"] })).toEqual([
      { ids: ["1"], patch: { addTagIds: ["t1"] } },
    ]);
  });

  it("restores the exact set a tag replacement overwrote", () => {
    expect(undoPatch({ status: "new", priority: "none", tags: [tag("t1")] }, { tagIds: ["t2"] })).toEqual({
      tagIds: ["t1"],
    });
  });

  it("describes assign and tag changes", () => {
    expect(describeBulkPatch(2, { assigneeId: "u1" })).toBe("Assigned 2 reports");
    expect(describeBulkPatch(1, { assigneeId: null })).toBe("Unassigned 1 report");
    expect(describeBulkPatch(3, { addTagIds: ["t1"] })).toBe("Tagged 3 reports");
    expect(describeBulkPatch(3, { removeTagIds: ["t1"] })).toBe("Removed a tag from 3 reports");
  });
});

describe("describeBulkPatch", () => {
  it("describes status, close reason, and priority bulk updates", () => {
    expect(describeBulkPatch(1, { status: "open" })).toBe("Marked 1 report as Open");
    expect(describeBulkPatch(3, { status: "resolved" })).toBe("Marked 3 reports as Resolved");
    expect(describeBulkPatch(2, { status: "closed", closeReason: "duplicate" })).toBe("Closed 2 reports as Duplicate");
    expect(describeBulkPatch(4, { priority: "urgent" })).toBe("Set priority to Urgent for 4 reports");
  });
});

describe("runBatches", () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  it("returns empty results with no error for empty input", async () => {
    let calls = 0;
    const out = await runBatches([], async () => {
      calls++;
      return 1;
    });
    expect(out).toEqual({ results: [] });
    expect(out.error).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("caps in-flight batches at BULK_BATCH_CONCURRENCY by default and preserves input order", async () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const gates = items.map(() => deferred<number>());
    let inFlight = 0;
    let maxInFlight = 0;
    const started: number[] = [];

    const runPromise = runBatches(items, async (item) => {
      started.push(item);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await gates[item]?.promise;
      } finally {
        inFlight--;
      }
    });

    expect(BULK_BATCH_CONCURRENCY).toBe(4);
    expect(started).toEqual([0, 1, 2, 3]);
    expect(inFlight).toBe(4);

    // Resolve wave 1 out of order; each completion should schedule one queued batch.
    gates[3]?.resolve(30);
    gates[1]?.resolve(10);
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    expect(inFlight).toBe(4);

    for (const idx of [0, 2, 4, 5, 6, 7, 8, 9]) {
      gates[idx]?.resolve(idx * 10);
      await Promise.resolve();
      await Promise.resolve();
    }

    const out = await runPromise;
    expect(maxInFlight).toBe(4);
    expect(out.error).toBeUndefined();
    expect(out.results).toEqual(items.map((n) => n * 10));
  });

  it("respects a custom concurrency limit", async () => {
    const items = [0, 1, 2, 3, 4];
    const gates = items.map(() => deferred<number>());
    let inFlight = 0;
    let maxInFlight = 0;

    const runPromise = runBatches(
      items,
      async (item) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          return await gates[item]?.promise;
        } finally {
          inFlight--;
        }
      },
      2,
    );

    expect(inFlight).toBe(2);
    for (const idx of items) {
      gates[idx]?.resolve(idx);
      await Promise.resolve();
      await Promise.resolve();
    }
    const out = await runPromise;
    expect(maxInFlight).toBe(2);
    expect(out.results).toEqual([0, 1, 2, 3, 4]);
  });

  it("stops scheduling queued batches on first error, settles in-flight batches, and returns all succeeded results", async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const gates = items.map(() => deferred<string>());
    const started: number[] = [];
    let settled = false;

    const runPromise = runBatches(items, async (item) => {
      started.push(item);
      const gate = gates[item];
      if (!gate) throw new Error("missing gate");
      return gate.promise;
    }).then((res) => {
      settled = true;
      return res;
    });

    // First 4 start immediately; 4 and 5 remain queued.
    expect(started).toEqual([0, 1, 2, 3]);

    const firstFailure = new Error("Batch 1 failed");
    const secondFailure = new Error("Batch 3 failed");
    gates[1]?.reject(firstFailure);
    await Promise.resolve();
    await Promise.resolve();

    // Queued batches 4 and 5 must not start after failure, and runBatches must still wait for 0, 2, 3.
    expect(started).toEqual([0, 1, 2, 3]);
    expect(settled).toBe(false);

    gates[2]?.resolve("ok-2");
    gates[3]?.reject(secondFailure);
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    gates[0]?.resolve("ok-0");
    const out = await runPromise;

    expect(settled).toBe(true);
    expect(started).toEqual([0, 1, 2, 3]);
    expect(out.error).toBe(firstFailure);
    expect(out.results).toEqual(["ok-0", "ok-2"]);
  });

  it("cuts wall-clock latency vs sequential execution for 5 chunks of 100 and 20 heterogeneous undo groups", async () => {
    const latencyMs = 15;
    const wait = () => new Promise<void>((resolve) => setTimeout(resolve, latencyMs));

    const measure = async (batches: readonly unknown[], mode: "sequential" | "parallel") => {
      let inFlight = 0;
      let maxInFlight = 0;
      const start = performance.now();
      if (mode === "sequential") {
        const results: number[] = [];
        for (let i = 0; i < batches.length; i++) {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await wait();
          inFlight--;
          results.push(i);
        }
        return { ms: performance.now() - start, maxInFlight, count: results.length };
      }
      const { results, error } = await runBatches(batches, async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await wait();
          return 1;
        } finally {
          inFlight--;
        }
      });
      expect(error).toBeUndefined();
      return { ms: performance.now() - start, maxInFlight, count: results.length };
    };

    // 500 IDs across 5 chunks of 100: 5 sequential waves vs 2 parallel waves.
    const fiveChunks = chunkIds(Array.from({ length: 500 }, (_, i) => `iss_${i}`));
    expect(fiveChunks).toHaveLength(5);
    const seqFive = await measure(fiveChunks, "sequential");
    const parFive = await measure(fiveChunks, "parallel");
    expect(parFive.count).toBe(5);
    expect(parFive.maxInFlight).toBe(4);
    expect(parFive.ms).toBeLessThan(seqFive.ms);

    // 20 heterogeneous undo groups (distinct prior assignees): 20 sequential waves vs 5 parallel waves.
    const twentySnapshots = Array.from({ length: 20 }, (_, i) => ({
      id: `iss_${i}`,
      before: { status: "new" as const, priority: "none" as const, assigneeId: `user_${i}` },
    }));
    const undoGroups = groupUndoPatches(twentySnapshots, { assigneeId: "target" });
    expect(undoGroups).toHaveLength(20);
    const seqTwenty = await measure(undoGroups, "sequential");
    const parTwenty = await measure(undoGroups, "parallel");
    expect(parTwenty.count).toBe(20);
    expect(parTwenty.maxInFlight).toBe(4);
    expect(parTwenty.ms).toBeLessThan(seqTwenty.ms * 0.5);
  });
});
