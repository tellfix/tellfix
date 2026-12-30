import { describe, expect, it } from "vitest";

import {
  computeAnalyticsFromRows,
  computeDeltaPct,
  computeMedianMs,
  normalizeAnalyticsPageUrl,
  resolveAnalyticsWindow,
  type AnalyticsIssueRow,
} from "./analytics.ts";

describe("normalizeAnalyticsPageUrl", () => {
  it("strips query strings, fragments, and trailing slashes from HTTP(S) URLs", () => {
    expect(normalizeAnalyticsPageUrl("https://app.acme.test/checkout/?token=secret123#step-2")).toBe(
      "https://app.acme.test/checkout",
    );
    expect(normalizeAnalyticsPageUrl("https://app.acme.test/")).toBe("https://app.acme.test/");
    expect(normalizeAnalyticsPageUrl("http://localhost:5173/settings/billing?plan=pro")).toBe(
      "http://localhost:5173/settings/billing",
    );
  });

  it("handles relative paths and empty inputs safely", () => {
    expect(normalizeAnalyticsPageUrl("/checkout?session=abc#top")).toBe("/checkout");
    expect(normalizeAnalyticsPageUrl("   ")).toBeNull();
    expect(normalizeAnalyticsPageUrl("")).toBeNull();
    expect(normalizeAnalyticsPageUrl(null)).toBeNull();
  });
});

describe("resolveAnalyticsWindow", () => {
  const now = new Date("2026-06-15T15:30:00.000Z");

  it("picks automatic granularity by range", () => {
    expect(resolveAnalyticsWindow("7d", now).granularity).toBe("day");
    expect(resolveAnalyticsWindow("14d", now).granularity).toBe("day");
    expect(resolveAnalyticsWindow("30d", now).granularity).toBe("day");
    expect(resolveAnalyticsWindow("3m", now).granularity).toBe("week");
    expect(resolveAnalyticsWindow("6m", now).granularity).toBe("month");
    expect(resolveAnalyticsWindow("12m", now).granularity).toBe("month");
  });

  it("clamps the query window to the plan retention boundary", () => {
    const retentionSince = Date.parse("2026-05-20T00:00:00.000Z");
    const win = resolveAnalyticsWindow("12m", now, retentionSince);
    expect(win.clampedByRetention).toBe(true);
    expect(win.windowStart.getTime()).toBe(retentionSince);
    expect(win.previousStart.getTime()).toBe(retentionSince);
    expect(win.previousEnd.getTime()).toBe(retentionSince);
    expect(win.retentionSince).toBe("2026-05-20T00:00:00.000Z");
  });

  it("compares with no previous window the plan's history only partly covers", () => {
    // 12 months of history: all of the 12m range, and one month of the period before it
    const partly = resolveAnalyticsWindow("12m", now, Date.parse("2025-06-15T15:30:00.000Z"));
    expect(partly.clampedByRetention).toBe(false);
    expect(partly.windowStart.toISOString()).toBe("2025-07-01T00:00:00.000Z");
    expect(partly.previousStart).toEqual(partly.previousEnd);

    const fully = resolveAnalyticsWindow("12m", now, Date.parse("2024-06-15T15:30:00.000Z"));
    expect(fully.previousStart.getTime()).toBeLessThan(fully.previousEnd.getTime());
  });
});

describe("computeMedianMs & computeDeltaPct", () => {
  it("computes medians for odd, even, and empty samples without NaN", () => {
    expect(computeMedianMs([])).toBeNull();
    expect(computeMedianMs([10_000])).toBe(10_000);
    expect(computeMedianMs([30_000, 10_000, 20_000])).toBe(20_000);
    expect(computeMedianMs([10_000, 20_000, 30_000, 40_000])).toBe(25_000);
  });

  it("returns null delta when previous baseline is zero or missing", () => {
    expect(computeDeltaPct(10, 0)).toBeNull();
    expect(computeDeltaPct(10, null)).toBeNull();
    expect(computeDeltaPct(null, 10)).toBeNull();
    expect(computeDeltaPct(15, 10)).toBe(50);
    expect(computeDeltaPct(8, 10)).toBe(-20);
  });
});

describe("computeAnalyticsFromRows", () => {
  it("aggregates KPIs, deltas, series, and normalized breakdowns cleanly", () => {
    const now = new Date("2026-06-15T12:00:00.000Z");
    const window = resolveAnalyticsWindow("7d", now);
    const curDay1 = Date.parse("2026-06-12T10:00:00.000Z");
    const curDay2 = Date.parse("2026-06-14T10:00:00.000Z");
    const prevDay = Date.parse("2026-06-05T10:00:00.000Z");

    const rows: AnalyticsIssueRow[] = [
      {
        id: "i1",
        createdAt: curDay1,
        status: "resolved",
        priority: "urgent",
        kind: "bug",
        statusChangedAt: curDay1 + 4 * 3_600_000,
        assigneeId: "u1",
        url: "https://app.acme.test/checkout?secret=1",
        platform: "web",
        source: null,
        tagIds: ["t1"],
      },
      {
        id: "i2",
        createdAt: curDay2,
        status: "new",
        priority: "high",
        kind: "feature",
        statusChangedAt: null,
        assigneeId: null,
        url: "https://app.acme.test/checkout?secret=2#pay",
        platform: "ios",
        source: null,
        tagIds: ["t1"],
      },
      {
        id: "i-prev",
        createdAt: prevDay,
        status: "resolved",
        priority: "medium",
        kind: "bug",
        statusChangedAt: prevDay + 8 * 3_600_000,
        assigneeId: "u1",
        url: "https://app.acme.test/login",
        platform: "web",
        source: "extension",
        tagIds: [],
      },
    ];

    const result = computeAnalyticsFromRows(rows, [{ id: "t1", name: "Checkout", slug: "checkout" }], window, null);
    expect(result.kpis.totalFeedback).toEqual({ value: 2, previous: 1, deltaPct: 100 });
    expect(result.kpis.requiringAction).toEqual({ value: 1, previous: 0, deltaPct: null });
    expect(result.kpis.medianResolutionMs).toEqual({
      value: 4 * 3_600_000,
      previous: 8 * 3_600_000,
      deltaPct: -50,
    });
    expect(result.kpis.resolutionRate).toEqual({ value: 50, previous: 100, deltaPct: -50 });
    expect(result.breakdowns.topPages).toEqual([{ path: "https://app.acme.test/checkout", count: 2 }]);
    expect(result.breakdowns.byTag).toEqual([{ tagId: "t1", name: "Checkout", slug: "checkout", count: 2 }]);
    expect(result.breakdowns.byPlatform).toEqual([
      { platform: "ios", source: "widget", count: 1 },
      { platform: "web", source: "widget", count: 1 },
    ]);
  });

  it("handles empty datasets without NaN or broken series", () => {
    const now = new Date("2026-06-15T12:00:00.000Z");
    const window = resolveAnalyticsWindow("7d", now);
    const result = computeAnalyticsFromRows([], [], window, null);
    expect(result.kpis.totalFeedback.value).toBe(0);
    expect(result.kpis.medianResolutionMs.value).toBeNull();
    expect(result.kpis.resolutionRate.value).toBeNull();
    expect(result.series).toHaveLength(7);
    expect(result.series.every((p) => p.created === 0 && p.resolved === 0)).toBe(true);
  });
});
