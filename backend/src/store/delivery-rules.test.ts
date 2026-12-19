import { describe, expect, it } from "vitest";

import {
  DELIVERY_LEASE_MS,
  isRetryableStatus,
  mayReclaimDelivery,
  nextAttemptAt,
  RETRY_JITTER,
  RETRY_SCHEDULE_MS,
  SCHEDULED_RETRIES,
} from "./delivery-rules.ts";

const now = new Date("2026-12-15T10:00:00.000Z");
const after = (date: Date | null) => (date ? date.getTime() - now.getTime() : null);

describe("the retry schedule", () => {
  it("waits longer after each failure, about 18 hours in all", () => {
    const middle = () => 0.5; // no jitter
    const delays = RETRY_SCHEDULE_MS.map((_, i) => after(nextAttemptAt(i, {}, now, middle)));
    expect(delays).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 18_000_000, 36_000_000]);
    const total = delays.reduce<number>((sum, d) => sum + (d ?? 0), 0);
    expect(total / 3_600_000).toBeCloseTo(17.6, 1);
  });

  it("stops once the schedule has run out", () => {
    expect(nextAttemptAt(SCHEDULED_RETRIES, {}, now)).toBeNull();
    expect(nextAttemptAt(SCHEDULED_RETRIES + 3, { status: 503 }, now)).toBeNull();
  });

  it("moves each step by at most the jitter, either way", () => {
    for (const [i, step] of RETRY_SCHEDULE_MS.entries()) {
      const low = after(nextAttemptAt(i, {}, now, () => 0))!;
      const high = after(nextAttemptAt(i, {}, now, () => 0.999_999))!;
      expect(low).toBe(Math.round(step * (1 - RETRY_JITTER)));
      expect(high).toBeLessThanOrEqual(Math.round(step * (1 + RETRY_JITTER)));
      expect(high).toBeGreaterThan(step);
    }
  });

  it("waits out a longer Retry-After, but gives up on one longer than a day", () => {
    expect(after(nextAttemptAt(0, { status: 429, retryAfterMs: 10 * 60_000 }, now, () => 0.5))).toBe(600_000);
    // Shorter than the step: the step wins.
    expect(after(nextAttemptAt(1, { status: 429, retryAfterMs: 1_000 }, now, () => 0.5))).toBe(300_000);
    expect(nextAttemptAt(0, { status: 503, retryAfterMs: 2 * 24 * 3_600_000 }, now)).toBeNull();
  });

  it("doesn't retry a success it couldn't read: the ticket may exist, and a retry would file it twice", () => {
    // e.g. GitHub answering 201 with a body that isn't the issue it expected.
    for (const status of [200, 201, 202, 204, 299]) {
      expect(isRetryableStatus(status), String(status)).toBe(false);
      expect(nextAttemptAt(0, { status }, now)).toBeNull();
    }
  });

  it("doesn't retry an answer that won't change on its own", () => {
    for (const status of [301, 400, 401, 404, 410, 413, 422]) {
      expect(isRetryableStatus(status), String(status)).toBe(false);
      expect(nextAttemptAt(0, { status }, now)).toBeNull();
    }
    for (const status of [undefined, 403, 408, 409, 425, 429, 500, 502, 503, 504]) {
      expect(isRetryableStatus(status), String(status)).toBe(true);
    }
  });
});

describe("mayReclaimDelivery", () => {
  const failed = { status: "failed" as const, updatedAt: now };

  it("lets a person retry any failed delivery, scheduled or not", () => {
    expect(mayReclaimDelivery({ ...failed, nextAttemptAt: null }, now)).toBe(true);
    expect(mayReclaimDelivery({ ...failed, nextAttemptAt: new Date(now.getTime() + 60_000) }, now)).toBe(true);
  });

  it("lets the job take a failed delivery only once it is due", () => {
    const scheduled = { scheduled: true };
    expect(mayReclaimDelivery({ ...failed, nextAttemptAt: null }, now, scheduled)).toBe(false);
    expect(mayReclaimDelivery({ ...failed, nextAttemptAt: new Date(now.getTime() + 1) }, now, scheduled)).toBe(false);
    expect(mayReclaimDelivery({ ...failed, nextAttemptAt: now }, now, scheduled)).toBe(true);
  });

  it("never takes a sent delivery, nor a pending one inside its lease", () => {
    const pending = { status: "pending" as const, nextAttemptAt: null };
    expect(mayReclaimDelivery({ status: "sent", updatedAt: now, nextAttemptAt: null }, now)).toBe(false);
    expect(mayReclaimDelivery({ ...pending, updatedAt: now }, now, { scheduled: true })).toBe(false);
    const stale = new Date(now.getTime() - DELIVERY_LEASE_MS);
    expect(mayReclaimDelivery({ ...pending, updatedAt: stale }, now, { scheduled: true })).toBe(true);
  });
});
