// Rules every store applies to a webhook's run of failed deliveries, inside the
// same atomic step as the write: how the count of events in a row (new reports
// and status changes) that failed for good moves, when that pauses the endpoint, and how often the Team's
// admins are emailed about it (integrations/webhook-health.ts sends it).

/** Pause an endpoint after this many events in a row failed for good, unless
 *  WEBHOOK_AUTO_PAUSE_AFTER says otherwise (0 turns it off). */
export const DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER = 20;

/** At most one email about a failing endpoint per this long. */
export const WEBHOOK_FAILURE_ALERT_INTERVAL_MS = 24 * 3_600_000;

/** Why an endpoint was paused by Tellfix rather than by a person. */
export interface WebhookAutoPause {
  at: Date;
  /** Reports in a row that had failed for good when it was paused. */
  failures: number;
  /** The last of them's error. */
  lastError: string;
}

/** What a destination keeps about its run of failures. */
export interface WebhookHealth {
  enabled: boolean;
  failureStreak: number;
  autoPaused: WebhookAutoPause | null;
}

/** An event's delivery to a webhook, once it is final: sent, or failed for
 *  good (a report with no step of the retry schedule left, a status event
 *  after its one send). */
export type WebhookReportOutcome = { ok: true } | { ok: false; error: string };

/**
 * The health after one event's final outcome. An event sent sets the count
 * back to 0. One failed for good adds one, and pauses the endpoint once the
 * count reaches `pauseAfter` (0: never), recording why. An endpoint that is
 * paused already (by a person, or before) stays as it is apart from the count.
 */
export function nextWebhookHealth(
  current: WebhookHealth,
  outcome: WebhookReportOutcome,
  opts: { pauseAfter: number; now: Date },
): WebhookHealth & { paused: boolean } {
  if (outcome.ok) return { ...current, failureStreak: 0, paused: false };
  const failureStreak = current.failureStreak + 1;
  const pause = current.enabled && opts.pauseAfter > 0 && failureStreak >= opts.pauseAfter;
  if (!pause) return { ...current, failureStreak, paused: false };
  return {
    enabled: false,
    failureStreak,
    autoPaused: { at: opts.now, failures: failureStreak, lastError: outcome.error },
    paused: true,
  };
}

/** The health when a person saves the destination. Turning it back on
 *  (Resume) starts the count over and forgets the automatic pause; any other
 *  save keeps both. */
export function savedWebhookHealth(
  before: WebhookHealth | null,
  enabled: boolean,
): Omit<WebhookHealth, "enabled"> {
  if (!before || (enabled && !before.enabled)) return { failureStreak: 0, autoPaused: null };
  return { failureStreak: before.failureStreak, autoPaused: before.autoPaused };
}

/** Whether the admins may be emailed about the endpoint at `now`, given when
 *  they last were. */
export function mayAlertWebhookFailure(lastAlertAt: Date | null, now: Date): boolean {
  return lastAlertAt === null || now.getTime() - lastAlertAt.getTime() >= WEBHOOK_FAILURE_ALERT_INTERVAL_MS;
}

/** WEBHOOK_AUTO_PAUSE_AFTER as a count: a whole number of 0 or more, else the
 *  default. */
export function parseAutoPauseAfter(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER;
}
