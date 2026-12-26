import type { Context } from "hono";
import type { StatusSyncProvider } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { sendResolutionEmailsForMoves } from "../lib/lifecycle-emails.ts";
import { runInBackground } from "../runtime/background.ts";
import { pushStatusEverywhere } from "./syncs.ts";
import { sendIssueStatusEvents, type IssueStatusMove } from "./webhook-events.ts";

/** Maximum concurrent outbound tracker reads per batched webhook delivery. */
export const WEBHOOK_SYNC_CONCURRENCY = 5;

/** How long a webhook handler waits for sync work before answering 200 and
 *  finishing the rest in the background. */
export const WEBHOOK_RESPONSE_BUDGET_MS = 4_000;

/** The waits before items that failed after the 200 are tried again. The
 *  tracker won't send them again, so nothing else would. A Worker is stopped
 *  30 seconds after it answers, so only the first two are sure to fit there. */
export const WEBHOOK_LATE_RETRY_MS: readonly number[] = [5_000, 15_000, 60_000];

export type WebhookBudgetOutcome = "ok" | "failed" | "late";

/**
 * Triggers the post-move side effects (push to other trackers, outbound
 * `issue.status_changed` webhooks, and resolution emails) in the background,
 * returning a promise that settles once all three complete without rejecting.
 */
export function dispatchStatusMoveEffects(
  c: Context,
  deps: Deps,
  provider: StatusSyncProvider,
  moved: IssueStatusMove,
): Promise<void> {
  const tasks = [
    pushStatusEverywhere(deps, moved.from, moved.issue, provider),
    sendIssueStatusEvents(deps, [moved], { type: provider }),
    sendResolutionEmailsForMoves(deps, [moved]),
  ];
  for (const task of tasks) runInBackground(c, task);
  return Promise.allSettled(tasks).then(() => undefined);
}

/**
 * Races a single webhook sync task (resolving `true` on success, `false` on a
 * logged transient failure, and never rejecting) against `budgetMs`. When the
 * budget expires, hands `work` to `runInBackground` so the route can answer
 * HTTP 200 while the sync finishes.
 */
export async function answerWithinBudget(
  c: Context,
  work: Promise<boolean>,
  budgetMs = WEBHOOK_RESPONSE_BUDGET_MS,
): Promise<WebhookBudgetOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), budgetMs);
  });
  const outcome = await Promise.race([work.then((ok) => (ok ? ("ok" as const) : ("failed" as const))), late]);
  clearTimeout(timer);
  if (outcome === "late") runInBackground(c, work);
  return outcome;
}

/**
 * Runs a batch of matched webhook sync items with bounded concurrency and a
 * response-time budget.
 *
 * - Every moved report triggers its side effects via `runInBackground`.
 * - A fast transient error before `budgetMs` resolves `"failed"` so the route
 *   can answer HTTP 500 and have the tracker retry delivery.
 * - If work exceeds `budgetMs`, hands the remaining pool (and any side effects
 *   it triggers) to `runInBackground` and resolves `"late"` so the route
 *   answers HTTP 200 instead of tripping tracker webhook timeouts/suspension.
 *   Items that fail from then on are tried again after `lateRetryMs`.
 * - All worker errors are caught and logged so background promises never cause
 *   unhandled rejections.
 */
export async function runWebhookSyncBatch<T>(
  c: Context,
  deps: Deps,
  opts: {
    provider: StatusSyncProvider;
    items: readonly T[];
    pull: (item: T) => Promise<IssueStatusMove | null>;
    label: (item: T) => string;
    concurrency?: number;
    budgetMs?: number;
    lateRetryMs?: readonly number[];
  },
): Promise<WebhookBudgetOutcome> {
  const {
    provider,
    items,
    pull,
    label,
    concurrency = WEBHOOK_SYNC_CONCURRENCY,
    budgetMs = WEBHOOK_RESPONSE_BUDGET_MS,
    lateRetryMs = WEBHOOK_LATE_RETRY_MS,
  } = opts;
  if (items.length === 0) return "ok";

  let timedOut = false;
  const effects: Promise<void>[] = [];
  let resolveFirstFailure: (() => void) | undefined;
  const firstFailure = new Promise<"failed">((resolve) => {
    resolveFirstFailure = () => resolve("failed");
  });

  /** Works through `batch` and returns the items that failed. Before the
   *  answer, one failure stops it: the tracker sends the whole event again. */
  const run = async (batch: readonly T[]): Promise<T[]> => {
    const failed: T[] = [];
    const queue = batch.values();
    const worker = async (): Promise<void> => {
      for (const item of queue) {
        try {
          const moved = await pull(item);
          if (moved) effects.push(dispatchStatusMoveEffects(c, deps, provider, moved));
        } catch (err) {
          console.error(`[webhooks] failed to sync ${label(item)}'s status:`, err);
          failed.push(item);
          resolveFirstFailure?.();
        }
        if (failed.length > 0 && !timedOut) return;
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), batch.length) }, () => worker()));
    return failed;
  };

  const pool = (async (): Promise<"ok" | "failed"> => {
    let failed = await run(items);
    for (const wait of lateRetryMs) {
      if (failed.length === 0 || !timedOut) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
      failed = await run(failed);
    }
    return failed.length > 0 ? "failed" : "ok";
  })();
  // Keep in-flight work and side effects registered on serverless runtimes when
  // the route responds early (on budget expiry or fast failure).
  const backgroundWork = pool.then(() => Promise.allSettled(effects)).catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve("late");
    }, budgetMs);
  });

  const outcome = await Promise.race([pool, firstFailure, late]);
  clearTimeout(timer);
  if (outcome === "late" || outcome === "failed") {
    runInBackground(c, backgroundWork);
  }
  return outcome;
}
