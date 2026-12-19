import type { ApiTokenRecord, DeviceGrantRecord } from "./types.ts";

// Rules for API tokens and CLI logins that hold whatever store keeps the rows.

/** How long a CLI login may sit unanswered: both of its codes die with it. */
export const DEVICE_CODE_LIFETIME_MS = 10 * 60_000;

/** The least time a CLI must leave between polls (RFC 8628's `interval`). */
export const POLL_INTERVAL_MS = 5_000;

/** A CLI login lasts this long after its last use, so one in use never
 *  expires and one forgotten on an old machine does. */
export const CLI_TOKEN_IDLE_MS = 90 * 24 * 60 * 60_000;

// A use is written at most this often, so reading the API costs a write an
// hour rather than one a request. "Last used" is therefore right to the hour.
const TOUCH_EVERY_MS = 60 * 60_000;

export function tokenExpired(token: Pick<ApiTokenRecord, "expiresAt">, now: Date): boolean {
  return token.expiresAt !== null && token.expiresAt <= now;
}

/** When a CLI login made or used at `now` expires. */
export function cliTokenExpiry(now: Date): Date {
  return new Date(now.getTime() + CLI_TOKEN_IDLE_MS);
}

/** What using the token at `now` writes, or null when its last use is recent
 *  enough to stand. A CLI login's expiry moves forward; a personal token
 *  keeps the one its owner chose. */
export function tokenUse(
  token: Pick<ApiTokenRecord, "kind" | "lastUsedAt" | "expiresAt">,
  now: Date,
): { lastUsedAt: Date; expiresAt: Date | null } | null {
  if (token.lastUsedAt && now.getTime() - token.lastUsedAt.getTime() < TOUCH_EVERY_MS) return null;
  return { lastUsedAt: now, expiresAt: token.kind === "cli" ? cliTokenExpiry(now) : token.expiresAt };
}

/** The RFC 8628 errors a poll can be answered while its login is not approved. */
export type PollError = "authorization_pending" | "slow_down" | "access_denied" | "expired_token";

/**
 * What a poll at `now` is answered, given the grant as it was just before the
 * poll (`pollGrant`): "approved" when the token is ready to be made, else the
 * RFC 8628 error. A CLI polling faster than the interval is told to slow
 * down whatever the grant's state, so guessing device codes is slow too.
 */
export function pollOutcome(before: DeviceGrantRecord, now: Date): "approved" | PollError {
  if (before.expiresAt <= now) return "expired_token";
  if (before.status === "denied") return "access_denied";
  if (before.lastPolledAt && now.getTime() - before.lastPolledAt.getTime() < POLL_INTERVAL_MS) return "slow_down";
  return before.status === "approved" ? "approved" : "authorization_pending";
}

/** Whether a grant can still be answered at `now`. */
export function grantOpen(grant: Pick<DeviceGrantRecord, "status" | "expiresAt">, now: Date): boolean {
  return grant.status === "pending" && grant.expiresAt > now;
}
