import { describe, expect, it } from "vitest";

import {
  DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER,
  mayAlertWebhookFailure,
  nextWebhookHealth,
  parseAutoPauseAfter,
  savedWebhookHealth,
  WEBHOOK_FAILURE_ALERT_INTERVAL_MS,
  type WebhookHealth,
} from "./webhook-health.ts";

const now = new Date("2026-12-16T10:00:00.000Z");
const fresh: WebhookHealth = { enabled: true, failureStreak: 0, autoPaused: null };
const failed = { ok: false, error: "HTTP 500: down" } as const;

describe("a webhook's run of failed reports", () => {
  it("counts each report that failed for good, and a sent one starts it over", () => {
    let health = fresh;
    for (let i = 0; i < 3; i++) health = nextWebhookHealth(health, failed, { pauseAfter: 20, now });
    expect(health).toMatchObject({ enabled: true, failureStreak: 3, autoPaused: null, paused: false });
    expect(nextWebhookHealth(health, { ok: true }, { pauseAfter: 20, now })).toMatchObject({
      enabled: true,
      failureStreak: 0,
      paused: false,
    });
  });

  it("pauses the endpoint when the count reaches the limit, recording why", () => {
    const before = { ...fresh, failureStreak: 19 };
    expect(nextWebhookHealth(before, failed, { pauseAfter: 20, now })).toEqual({
      enabled: false,
      failureStreak: 20,
      autoPaused: { at: now, failures: 20, lastError: "HTTP 500: down" },
      paused: true,
    });
  });

  it("never pauses with the limit at 0", () => {
    const before = { ...fresh, failureStreak: 500 };
    expect(nextWebhookHealth(before, failed, { pauseAfter: 0, now })).toMatchObject({
      enabled: true,
      failureStreak: 501,
      paused: false,
    });
  });

  it("leaves an endpoint that is paused already as it was, apart from the count", () => {
    const byPerson = { enabled: false, failureStreak: 25, autoPaused: null };
    expect(nextWebhookHealth(byPerson, failed, { pauseAfter: 20, now })).toEqual({
      ...byPerson,
      failureStreak: 26,
      paused: false,
    });
    const auto = { at: new Date("2026-12-15T00:00:00Z"), failures: 20, lastError: "HTTP 404" };
    const byTellfix = { enabled: false, failureStreak: 20, autoPaused: auto };
    expect(nextWebhookHealth(byTellfix, failed, { pauseAfter: 20, now })).toMatchObject({
      autoPaused: auto,
      paused: false,
    });
    // A Retry by hand that got through: the count starts over, still paused.
    expect(nextWebhookHealth(byTellfix, { ok: true }, { pauseAfter: 20, now })).toMatchObject({
      enabled: false,
      failureStreak: 0,
      autoPaused: auto,
    });
  });
});

describe("saving a webhook", () => {
  const auto = { at: now, failures: 20, lastError: "HTTP 500" };
  const paused = { enabled: false, failureStreak: 20, autoPaused: auto };

  it("starts a new one at 0", () => {
    expect(savedWebhookHealth(null, true)).toEqual({ failureStreak: 0, autoPaused: null });
  });

  it("forgets the count and the automatic pause on Resume", () => {
    expect(savedWebhookHealth(paused, true)).toEqual({ failureStreak: 0, autoPaused: null });
  });

  it("keeps both on any other save", () => {
    expect(savedWebhookHealth(paused, false)).toEqual({ failureStreak: 20, autoPaused: auto });
    expect(savedWebhookHealth({ enabled: true, failureStreak: 4, autoPaused: null }, true)).toEqual({
      failureStreak: 4,
      autoPaused: null,
    });
  });
});

describe("the failure email's throttle", () => {
  it("allows one a day", () => {
    expect(mayAlertWebhookFailure(null, now)).toBe(true);
    const justUnder = new Date(now.getTime() - WEBHOOK_FAILURE_ALERT_INTERVAL_MS + 1);
    expect(mayAlertWebhookFailure(justUnder, now)).toBe(false);
    const aDayAgo = new Date(now.getTime() - WEBHOOK_FAILURE_ALERT_INTERVAL_MS);
    expect(mayAlertWebhookFailure(aDayAgo, now)).toBe(true);
  });
});

describe("WEBHOOK_AUTO_PAUSE_AFTER", () => {
  it("is a whole number of 0 or more, else 20", () => {
    expect(DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER).toBe(20);
    expect(parseAutoPauseAfter(undefined)).toBe(20);
    expect(parseAutoPauseAfter("")).toBe(20);
    expect(parseAutoPauseAfter("5")).toBe(5);
    expect(parseAutoPauseAfter(" 0 ")).toBe(0);
    expect(parseAutoPauseAfter("-1")).toBe(20);
    expect(parseAutoPauseAfter("2.5")).toBe(20);
    expect(parseAutoPauseAfter("off")).toBe(20);
  });
});
