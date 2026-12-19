import type { Deps } from "../deps.ts";
import { nextAttemptAt } from "../store/delivery-rules.ts";
import type { DueDelivery, IntegrationStore } from "../store/types.ts";
import { deliverIssue } from "./dispatch.ts";

/** How many deliveries one run of the job tries. Sent one after another, a
 *  run stays well inside the time a scheduled Worker is given, and anything
 *  left over is picked up a minute later. */
export const RETRY_BATCH = 25;

/**
 * The retry job: try every delivery that is due (store/delivery-rules.ts has
 * the schedule), a report at a time. Hosts run it every minute: the Worker's
 * Cron Trigger (worker.ts) and a timer in the Node server (index.ts). Never
 * throws. Returns how many deliveries it tried and how many of those were
 * sent.
 */
export async function retryDueDeliveries(
  deps: Deps,
  opts: { now?: () => Date; limit?: number } = {},
): Promise<{ tried: number; sent: number }> {
  const integrations = deps.store.integrations;
  if (!integrations) return { tried: 0, sent: 0 };
  const now = opts.now ?? (() => new Date());
  let due;
  try {
    due = await integrations.dueDeliveries(now(), opts.limit ?? RETRY_BATCH);
  } catch (err) {
    console.error("[integrations] could not look up the deliveries to retry:", err);
    return { tried: 0, sent: 0 };
  }
  // deliverIssue sends a report to each of its due destinations in one go.
  const issueIds = [...new Set(due.map((d) => d.issueId))];
  let tried = 0;
  let sent = 0;
  for (const issueId of issueIds) {
    const attempted = await deliverIssue(deps, issueId, { scheduled: true, now });
    tried += attempted.length;
    sent += attempted.filter((d) => d.status === "sent").length;
    // A due delivery deliverIssue didn't get to (it couldn't look up the
    // report or where to send it) would stay due and come back first every
    // minute, crowding out the rest. Count the attempt it missed, so it moves
    // along the schedule like any failure and stops at the end of it.
    const reached = new Set(attempted.map((d) => d.destinationId));
    for (const missed of due.filter((d) => d.issueId === issueId && !reached.has(d.destinationId))) {
      if (await countMissedAttempt(integrations, missed, now)) tried += 1;
    }
  }
  return { tried, sent };
}

/** Claim a due delivery and record it as failed straight away, on the next
 *  step of the schedule. Nothing happens when it isn't due any more (another
 *  attempt took it, or deliverIssue's own claim did and then couldn't record
 *  the outcome). Returns whether it counted one. Never throws. */
async function countMissedAttempt(
  integrations: IntegrationStore,
  { issueId, destinationId }: DueDelivery,
  now: () => Date,
): Promise<boolean> {
  try {
    const row = await integrations.claimDelivery({
      issueId,
      destinationId,
      // Ignored by a scheduled claim, which never inserts a row.
      provider: "webhook",
      retry: false,
      scheduled: true,
      now: now(),
    });
    if (!row) return false;
    const retryAt = nextAttemptAt(row.autoAttempts, {}, now());
    await integrations.finishDelivery(row, {
      ok: false,
      error: "Couldn't look up the report or where to send it",
      retryAt,
    });
    return true;
  } catch (err) {
    console.error(`[integrations] could not count the missed retry of issue ${issueId}:`, err);
    return false;
  }
}
