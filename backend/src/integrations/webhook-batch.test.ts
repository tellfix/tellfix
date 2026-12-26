import type { Context } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

const pushStatusEverywhere = vi.fn().mockResolvedValue(undefined);
const sendIssueStatusEvents = vi.fn().mockResolvedValue(undefined);
const sendResolutionEmailsForMoves = vi.fn().mockResolvedValue(undefined);

vi.mock("./syncs.ts", () => ({ pushStatusEverywhere }));
vi.mock("./webhook-events.ts", () => ({ sendIssueStatusEvents }));
vi.mock("../lib/lifecycle-emails.ts", () => ({ sendResolutionEmailsForMoves }));

const { answerWithinBudget, dispatchStatusMoveEffects, runWebhookSyncBatch } = await import("./webhook-batch.ts");

function makeContext() {
  const pending: Promise<unknown>[] = [];
  const waitUntil = vi.fn((task: Promise<unknown>) => {
    pending.push(task);
  });
  const c = { executionCtx: { waitUntil } } as unknown as Context;
  return { c, waitUntil, pending };
}

const dummyDeps = {} as Deps;

function makeMove(id: string): IssueStatusMove {
  return {
    from: "new",
    issue: { id, status: "resolved" },
  } as IssueStatusMove;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("dispatchStatusMoveEffects", () => {
  it("invokes all three side effects in order and registers each with runInBackground", async () => {
    const { c, waitUntil } = makeContext();
    const moved = makeMove("issue-42");
    const order: string[] = [];
    const pushPromise = Promise.resolve();
    const eventsPromise = Promise.resolve();
    const emailPromise = Promise.resolve();

    pushStatusEverywhere.mockImplementationOnce(() => {
      order.push("push");
      return pushPromise;
    });
    sendIssueStatusEvents.mockImplementationOnce(() => {
      order.push("events");
      return eventsPromise;
    });
    sendResolutionEmailsForMoves.mockImplementationOnce(() => {
      order.push("emails");
      return emailPromise;
    });

    await expect(dispatchStatusMoveEffects(c, dummyDeps, "github", moved)).resolves.toBeUndefined();

    expect(order).toEqual(["push", "events", "emails"]);
    expect(pushStatusEverywhere).toHaveBeenCalledWith(dummyDeps, moved.from, moved.issue, "github");
    expect(sendIssueStatusEvents).toHaveBeenCalledWith(dummyDeps, [moved], { type: "github" });
    expect(sendResolutionEmailsForMoves).toHaveBeenCalledWith(dummyDeps, [moved]);
    expect(waitUntil).toHaveBeenCalledTimes(3);
    expect(waitUntil.mock.calls.map(([task]) => task)).toEqual([pushPromise, eventsPromise, emailPromise]);
  });

  it("settles without rejecting when a background task rejects", async () => {
    const { c, waitUntil } = makeContext();
    const moved = makeMove("issue-99");
    pushStatusEverywhere.mockRejectedValueOnce(new Error("downstream sync failed"));
    sendIssueStatusEvents.mockResolvedValueOnce(undefined);
    sendResolutionEmailsForMoves.mockRejectedValueOnce(new Error("email provider down"));

    await expect(dispatchStatusMoveEffects(c, dummyDeps, "azure-devops", moved)).resolves.toBeUndefined();
    expect(waitUntil).toHaveBeenCalledTimes(3);
  });
});

describe("answerWithinBudget", () => {
  it("returns ok or failed when work settles within budget", async () => {
    const { c, waitUntil } = makeContext();
    expect(await answerWithinBudget(c, Promise.resolve(true), 500)).toBe("ok");
    expect(await answerWithinBudget(c, Promise.resolve(false), 500)).toBe("failed");
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("hands slow work to runInBackground and returns late when budget expires", async () => {
    const { c, waitUntil, pending } = makeContext();
    let finish: ((value: boolean) => void) | undefined;
    const work = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const outcome = await answerWithinBudget(c, work, 20);
    expect(outcome).toBe("late");
    expect(waitUntil).toHaveBeenCalledTimes(1);
    finish?.(true);
    await Promise.all(pending);
  });
});

describe("runWebhookSyncBatch", () => {
  it("bounds concurrency to the configured limit and dispatches side effects for every move", async () => {
    const { c, pending } = makeContext();
    const items = Array.from({ length: 16 }, (_, i) => i + 1);
    let inFlight = 0;
    let maxInFlight = 0;

    const outcome = await runWebhookSyncBatch(c, dummyDeps, {
      provider: "asana",
      items,
      concurrency: 4,
      budgetMs: 2_000,
      label: (id) => `task ${id}`,
      pull: async (id) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return id % 2 === 0 ? makeMove(`issue-${id}`) : null;
      },
    });

    expect(outcome).toBe("ok");
    expect(maxInFlight).toBe(4);
    await Promise.all(pending);
    expect(pushStatusEverywhere).toHaveBeenCalledTimes(8);
    expect(sendIssueStatusEvents).toHaveBeenCalledTimes(8);
    expect(sendResolutionEmailsForMoves).toHaveBeenCalledTimes(8);
  });

  it("returns failed promptly on a fast transient error before the response budget expires", async () => {
    const { c, waitUntil, pending } = makeContext();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const started = Date.now();
      const outcome = await runWebhookSyncBatch(c, dummyDeps, {
        provider: "wrike",
        items: [1, 2, 3, 4],
        concurrency: 2,
        budgetMs: 2_000,
        label: (id) => `Wrike task ${id}`,
        pull: async (id) => {
          if (id === 1) throw new Error("503 upstream");
          await new Promise((resolve) => setTimeout(resolve, 40));
          return null;
        },
      });
      expect(outcome).toBe("failed");
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(waitUntil).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith("[webhooks] failed to sync Wrike task 1's status:", expect.any(Error));
      await Promise.all(pending);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("returns late when budget expires, finishes in the background, and tries late failures again", async () => {
    const { c, waitUntil, pending } = makeContext();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const completed: number[] = [];
    const tries = new Map<number, number>();
    try {
      const outcome = await runWebhookSyncBatch(c, dummyDeps, {
        provider: "shortcut",
        items: [1, 2, 3, 4],
        concurrency: 2,
        budgetMs: 25,
        lateRetryMs: [5, 5],
        label: (id) => `shortcut story ${id}`,
        pull: async (id) => {
          const attempt = (tries.get(id) ?? 0) + 1;
          tries.set(id, attempt);
          await new Promise((resolve) => setTimeout(resolve, 50));
          // 3 recovers on its first retry; 4 never does.
          if (id === 4 || (id === 3 && attempt === 1)) throw new Error("late transient error");
          completed.push(id);
          return makeMove(`issue-${id}`);
        },
      });
      expect(outcome).toBe("late");
      expect(waitUntil).toHaveBeenCalled();
      await Promise.all(pending);
      expect(completed.sort((a, b) => a - b)).toEqual([1, 2, 3]);
      expect(Object.fromEntries(tries)).toEqual({ 1: 1, 2: 1, 3: 2, 4: 3 });
      expect(pushStatusEverywhere).toHaveBeenCalledTimes(3);
      expect(errorSpy).toHaveBeenCalledWith("[webhooks] failed to sync shortcut story 3's status:", expect.any(Error));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("does not retry in the background what the tracker will send again", async () => {
    const { c, pending } = makeContext();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const pull = vi.fn().mockRejectedValue(new Error("503 upstream"));
    try {
      const outcome = await runWebhookSyncBatch(c, dummyDeps, {
        provider: "wrike",
        items: [1, 2, 3],
        concurrency: 1,
        lateRetryMs: [1],
        label: String,
        pull,
      });
      expect(outcome).toBe("failed");
      await Promise.all(pending);
      expect(pull).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
