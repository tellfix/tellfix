import type { DeliveryRecord } from "./types.ts";

// Rules every store applies to a delivery's claim, inside the same atomic step
// as the claim itself, so two retries at once cannot both send. Also the retry
// schedule a failed delivery is put on (`nextAttemptAt`), which the scheduled
// job (integrations/retry.ts) follows.

/**
 * How long a `pending` delivery belongs to the attempt that claimed it. Until
 * then a retry is refused: the send may still be in flight, and sending again
 * would file a second ticket. After it, the attempt is presumed dead (the
 * process crashed, or the host froze it) and a retry may claim the delivery.
 *
 * Longer than any send can take: an Azure DevOps ticket uploads each
 * attachment with a 2-minute timeout, plus a few 15-second calls.
 */
export const DELIVERY_LEASE_MS = 15 * 60_000;

/**
 * How long after each failed attempt the next one is due, for every
 * destination: the Standard Webhooks schedule (docs/webhooks.md) without its
 * 5 second step, which the job's one-minute tick can't keep and which a
 * webhook's own retry in place already covers. About 18 hours in all; after
 * the last step the delivery stays failed until someone presses Retry.
 */
export const RETRY_SCHEDULE_MS: readonly number[] = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  5 * 3_600_000,
  10 * 3_600_000,
];

/** Each step is moved by up to this share either way, so the deliveries that
 *  failed together (a receiver that was down) don't all come back at once. */
export const RETRY_JITTER = 0.1;

/** A `Retry-After` longer than this is not waited out: the delivery fails for
 *  good and waits for a person instead. */
export const RETRY_AFTER_MAX_MS = 24 * 3_600_000;

/**
 * Whether a failure with this HTTP status could go away on its own. Most 4xx
 * answers won't (a bad token, a deleted repository, a URL that is gone), so
 * they fail at once. Kept: 403 (GitHub's secondary rate limit), 408, 409,
 * 425 and 429. A failure with no status (a network error, a timeout, a token
 * that couldn't be opened) and any 5xx is worth trying again. A redirect
 * (a webhook's 3xx) needs a person to change the URL. A 2xx that still
 * failed (GitHub's 201 with a body we couldn't read) may well have created
 * the ticket, so trying again could file it twice: a person looks first.
 */
export function isRetryableStatus(status: number | undefined): boolean {
  if (status === undefined) return true;
  if (status >= 200 && status < 400) return false;
  if (status >= 400 && status < 500) return [403, 408, 409, 425, 429].includes(status);
  return true;
}

/**
 * When to try a failed delivery again, or null to stop: the failure won't go
 * away on its own, or the schedule has run out. `retried` is how many
 * scheduled retries this delivery has had since it was last sent by hand or
 * first sent (`DeliveryRecord.autoAttempts`). A `Retry-After` the destination
 * asked for wins when it is longer than the step. `random` is in [0, 1).
 */
export function nextAttemptAt(
  retried: number,
  failure: { status?: number; retryAfterMs?: number },
  now: Date,
  random: () => number = Math.random,
): Date | null {
  if (!isRetryableStatus(failure.status)) return null;
  const step = RETRY_SCHEDULE_MS[retried];
  if (step === undefined) return null;
  if (failure.retryAfterMs !== undefined && failure.retryAfterMs > RETRY_AFTER_MAX_MS) return null;
  const jittered = Math.round(step * (1 + RETRY_JITTER * (2 * random() - 1)));
  return new Date(now.getTime() + Math.max(jittered, failure.retryAfterMs ?? 0));
}

/** Whether a retry at `now` may claim this delivery: one that failed, or one
 *  whose pending attempt has outlived its lease. Never one that was sent. A
 *  scheduled retry takes a failed one only once it is due, and never one
 *  that has failed for good (no `nextAttemptAt`). */
export function mayReclaimDelivery(
  row: Pick<DeliveryRecord, "status" | "updatedAt" | "nextAttemptAt">,
  now: Date,
  opts: { scheduled?: boolean } = {},
): boolean {
  if (row.status === "failed") {
    if (!opts.scheduled) return true;
    return row.nextAttemptAt !== null && row.nextAttemptAt.getTime() <= now.getTime();
  }
  return row.status === "pending" && row.updatedAt.getTime() <= leaseCutoff(now).getTime();
}

/** A pending delivery last claimed at or before this has lost its lease. */
export function leaseCutoff(now: Date): Date {
  return new Date(now.getTime() - DELIVERY_LEASE_MS);
}

/** How many scheduled retries a delivery gets before it fails for good. */
export const SCHEDULED_RETRIES = RETRY_SCHEDULE_MS.length;
