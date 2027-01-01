import type {
  AnalyticsAssigneeBreakdown,
  AnalyticsGranularity,
  AnalyticsKindBreakdown,
  AnalyticsPageBreakdown,
  AnalyticsPlatformBreakdown,
  AnalyticsPriorityBreakdown,
  AnalyticsRange,
  AnalyticsSeriesPoint,
  AnalyticsStatusBreakdown,
  AnalyticsTagBreakdown,
  IssueKind,
  IssuePriority,
  IssueStatus,
  ProjectAnalytics,
} from "@tellfix/shared";

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const ANALYTICS_STATUS_ORDER: readonly IssueStatus[] = ["new", "open", "in_progress", "resolved", "closed"];
export const ANALYTICS_PRIORITY_ORDER: readonly IssuePriority[] = ["urgent", "high", "medium", "low", "none"];
export const ANALYTICS_KIND_ORDER: readonly IssueKind[] = ["bug", "feature"];
export const REQUIRING_ACTION_STATUSES = new Set<IssueStatus>(["new", "open", "in_progress"]);
export const RESOLVED_STATUSES = new Set<IssueStatus>(["resolved", "closed"]);
export const TOP_PAGES_LIMIT = 10;

export interface AnalyticsWindow {
  range: AnalyticsRange;
  granularity: AnalyticsGranularity;
  windowStart: Date;
  windowEnd: Date;
  previousStart: Date;
  previousEnd: Date;
  clampedByRetention: boolean;
  retentionSince: string | null;
}

export interface AnalyticsIssueRow {
  id: string;
  createdAt: number;
  status: IssueStatus;
  priority: IssuePriority;
  kind: IssueKind;
  statusChangedAt: number | null;
  assigneeId: string | null;
  url: string;
  platform: string | null;
  source: string | null;
  tagIds: readonly string[];
}

export interface AnalyticsTagMeta {
  id: string;
  name: string;
  slug: string;
}

export function granularityForRange(range: AnalyticsRange): AnalyticsGranularity {
  if (range === "7d" || range === "14d" || range === "30d") return "day";
  if (range === "3m") return "week";
  return "month";
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Start of the ISO UTC week (Monday 00:00:00Z), matching Postgres `date_trunc('week', ... AT TIME ZONE 'UTC')`. */
export function startOfUtcWeek(date: Date): Date {
  const dayStart = startOfUtcDay(date);
  const dow = dayStart.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const daysSinceMonday = (dow + 6) % 7;
  return new Date(dayStart.getTime() - daysSinceMonday * DAY_MS);
}

export function startOfUtcMonth(date: Date, monthOffset = 0): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + monthOffset, 1));
}

export function bucketStartForTimestamp(tsMs: number, granularity: AnalyticsGranularity): number {
  const d = new Date(tsMs);
  if (granularity === "day") return startOfUtcDay(d).getTime();
  if (granularity === "week") return startOfUtcWeek(d).getTime();
  return startOfUtcMonth(d).getTime();
}

export function formatBucketLabel(bucketStartMs: number, granularity: AnalyticsGranularity): string {
  const d = new Date(bucketStartMs);
  const month = MONTH_NAMES[d.getUTCMonth()] ?? "Jan";
  if (granularity === "month") {
    return `${month} ${String(d.getUTCFullYear()).slice(-2)}`;
  }
  return `${month} ${d.getUTCDate()}`;
}

/** Resolves the effective query window and comparison window for a range,
 *  clamped to `since` (retention boundary in ms) when set. */
export function resolveAnalyticsWindow(range: AnalyticsRange, now: Date, since?: number): AnalyticsWindow {
  const granularity = granularityForRange(range);
  const windowEnd = new Date(now);
  const todayStart = startOfUtcDay(windowEnd);

  let naturalStart: Date;
  switch (range) {
    case "7d":
      naturalStart = new Date(todayStart.getTime() - 6 * DAY_MS);
      break;
    case "14d":
      naturalStart = new Date(todayStart.getTime() - 13 * DAY_MS);
      break;
    case "30d":
      naturalStart = new Date(todayStart.getTime() - 29 * DAY_MS);
      break;
    case "3m":
      naturalStart = new Date(startOfUtcWeek(windowEnd).getTime() - 12 * 7 * DAY_MS);
      break;
    case "6m":
      naturalStart = startOfUtcMonth(windowEnd, -5);
      break;
    case "12m":
      naturalStart = startOfUtcMonth(windowEnd, -11);
      break;
  }

  const clampedByRetention = since !== undefined && since > naturalStart.getTime();
  const effectiveStartMs = clampedByRetention ? Math.min(since, windowEnd.getTime()) : naturalStart.getTime();
  const windowStart = new Date(effectiveStartMs);
  const durationMs = Math.max(0, windowEnd.getTime() - windowStart.getTime());

  // A previous window the plan's history only partly covers would compare a
  // full period with a sliver of one, so then there is none (start = end).
  const previousEnd = new Date(windowStart);
  const fullPreviousStartMs = windowStart.getTime() - durationMs;
  const previousStartMs =
    since !== undefined && fullPreviousStartMs < since ? previousEnd.getTime() : fullPreviousStartMs;

  return {
    range,
    granularity,
    windowStart,
    windowEnd,
    previousStart: new Date(previousStartMs),
    previousEnd,
    clampedByRetention,
    retentionSince: since !== undefined ? new Date(since).toISOString() : null,
  };
}

/** Generates the ordered list of UTC bucket start timestamps covering `[windowStart, windowEnd]`. */
export function buildTimeBuckets(windowStart: Date, windowEnd: Date, granularity: AnalyticsGranularity): number[] {
  const endMs = windowEnd.getTime();
  const firstBucket = bucketStartForTimestamp(windowStart.getTime(), granularity);
  const buckets: number[] = [];

  if (granularity === "day") {
    for (let cursor = firstBucket; cursor <= endMs; cursor += DAY_MS) {
      buckets.push(cursor);
    }
  } else if (granularity === "week") {
    for (let cursor = firstBucket; cursor <= endMs; cursor += 7 * DAY_MS) {
      buckets.push(cursor);
    }
  } else {
    let year = new Date(firstBucket).getUTCFullYear();
    let month = new Date(firstBucket).getUTCMonth();
    while (true) {
      const ts = Date.UTC(year, month, 1);
      if (ts > endMs && buckets.length > 0) break;
      buckets.push(ts);
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
      if (buckets.length > 24) break;
    }
  }

  return buckets;
}

/** Normalizes a captured `metadata.url` to `origin + pathname` with query
 *  strings and fragments stripped so sensitive query tokens never appear in
 *  page breakdowns. */
export function normalizeAnalyticsPageUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname || "/";
      return `${parsed.origin}${pathname}`;
    }
    const cleanPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    return `${parsed.protocol}//${parsed.host}${cleanPath}`;
  } catch {
    const withoutFragment = trimmed.split("#")[0] ?? "";
    const withoutQuery = withoutFragment.split("?")[0] ?? "";
    const cleaned = withoutQuery.trim();
    if (!cleaned) return null;
    return cleaned.length > 1 ? cleaned.replace(/\/+$/, "") : cleaned;
  }
}

export function computeMedianMs(durationsMs: readonly number[]): number | null {
  if (durationsMs.length === 0) return null;
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid] ?? 0);
  }
  const low = sorted[mid - 1] ?? 0;
  const high = sorted[mid] ?? 0;
  return Math.round((low + high) / 2);
}

export function computeResolutionRate(resolvedCount: number, totalCount: number): number | null {
  if (totalCount <= 0) return null;
  return Math.round((resolvedCount / totalCount) * 1000) / 10;
}

export function computeDeltaPct(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export function sortAndLimitTopPages(rawCounts: ReadonlyMap<string, number>): AnalyticsPageBreakdown[] {
  const normalized = new Map<string, number>();
  for (const [rawUrl, count] of rawCounts) {
    if (count <= 0) continue;
    const path = normalizeAnalyticsPageUrl(rawUrl);
    if (!path) continue;
    normalized.set(path, (normalized.get(path) ?? 0) + count);
  }
  return [...normalized.entries()]
    .map(([path, count]) => ({ path, count }))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, TOP_PAGES_LIMIT);
}

/** Pure in-memory aggregation shared by the Memory and Convex stores so all
 *  three backends produce identical `ProjectAnalytics` payloads. */
export function computeAnalyticsFromRows(
  rows: readonly AnalyticsIssueRow[],
  tags: readonly AnalyticsTagMeta[],
  window: AnalyticsWindow,
  kind: IssueKind | null,
): ProjectAnalytics {
  const startMs = window.windowStart.getTime();
  const endMs = window.windowEnd.getTime();
  const prevStartMs = window.previousStart.getTime();
  const prevEndMs = window.previousEnd.getTime();
  const hasPrevWindow = prevEndMs > prevStartMs;

  let curTotal = 0;
  let curRequiring = 0;
  let curResolved = 0;
  const curDurations: number[] = [];

  let prevTotal = 0;
  let prevRequiring = 0;
  let prevResolved = 0;
  const prevDurations: number[] = [];

  const statusCounts = new Map<IssueStatus, number>();
  const priorityCounts = new Map<IssuePriority, number>();
  const kindCounts = new Map<IssueKind, number>();
  const assigneeCounts = new Map<string | null, number>();
  const tagCounts = new Map<string, number>();
  const platformCounts = new Map<string, { platform: string; source: string; count: number }>();
  const urlCounts = new Map<string, number>();

  const buckets = buildTimeBuckets(window.windowStart, window.windowEnd, window.granularity);
  const seriesMap = new Map<number, { created: number; resolved: number }>();
  for (const b of buckets) {
    seriesMap.set(b, { created: 0, resolved: 0 });
  }

  for (const row of rows) {
    if (kind !== null && row.kind !== kind) continue;

    if (row.createdAt >= startMs && row.createdAt <= endMs) {
      curTotal += 1;
      if (REQUIRING_ACTION_STATUSES.has(row.status)) curRequiring += 1;
      if (RESOLVED_STATUSES.has(row.status)) {
        curResolved += 1;
        if (row.statusChangedAt !== null && row.statusChangedAt >= row.createdAt) {
          curDurations.push(row.statusChangedAt - row.createdAt);
        }
        const resolvedPoint =
          row.statusChangedAt !== null && row.statusChangedAt >= startMs && row.statusChangedAt <= endMs
            ? seriesMap.get(bucketStartForTimestamp(row.statusChangedAt, window.granularity))
            : undefined;
        if (resolvedPoint) resolvedPoint.resolved += 1;
      }

      const createdBucket = bucketStartForTimestamp(row.createdAt, window.granularity);
      const point = seriesMap.get(createdBucket);
      if (point) point.created += 1;

      statusCounts.set(row.status, (statusCounts.get(row.status) ?? 0) + 1);
      priorityCounts.set(row.priority, (priorityCounts.get(row.priority) ?? 0) + 1);
      kindCounts.set(row.kind, (kindCounts.get(row.kind) ?? 0) + 1);
      assigneeCounts.set(row.assigneeId, (assigneeCounts.get(row.assigneeId) ?? 0) + 1);

      for (const tagId of row.tagIds) {
        tagCounts.set(tagId, (tagCounts.get(tagId) ?? 0) + 1);
      }

      const platform = row.platform || "web";
      const source = row.source || "widget";
      const platformKey = `${platform}\0${source}`;
      const existingPlatform = platformCounts.get(platformKey);
      if (existingPlatform) existingPlatform.count += 1;
      else platformCounts.set(platformKey, { platform, source, count: 1 });

      if (row.url) {
        urlCounts.set(row.url, (urlCounts.get(row.url) ?? 0) + 1);
      }
    } else if (hasPrevWindow && row.createdAt >= prevStartMs && row.createdAt < prevEndMs) {
      prevTotal += 1;
      if (REQUIRING_ACTION_STATUSES.has(row.status)) prevRequiring += 1;
      if (RESOLVED_STATUSES.has(row.status)) {
        prevResolved += 1;
        if (row.statusChangedAt !== null && row.statusChangedAt >= row.createdAt) {
          prevDurations.push(row.statusChangedAt - row.createdAt);
        }
      }
    }
  }

  const curMedian = computeMedianMs(curDurations);
  const prevMedian = hasPrevWindow ? computeMedianMs(prevDurations) : null;
  const curRate = computeResolutionRate(curResolved, curTotal);
  const prevRate = hasPrevWindow ? computeResolutionRate(prevResolved, prevTotal) : null;

  const series: AnalyticsSeriesPoint[] = buckets.map((bucketStartMs) => {
    const counts = seriesMap.get(bucketStartMs) ?? { created: 0, resolved: 0 };
    return {
      bucketStart: new Date(bucketStartMs).toISOString(),
      label: formatBucketLabel(bucketStartMs, window.granularity),
      created: counts.created,
      resolved: counts.resolved,
    };
  });

  const byStatus: AnalyticsStatusBreakdown[] = ANALYTICS_STATUS_ORDER.map((status) => ({
    status,
    count: statusCounts.get(status) ?? 0,
  }));

  const byPriority: AnalyticsPriorityBreakdown[] = ANALYTICS_PRIORITY_ORDER.map((priority) => ({
    priority,
    count: priorityCounts.get(priority) ?? 0,
  }));

  const byKind: AnalyticsKindBreakdown[] = ANALYTICS_KIND_ORDER.map((k) => ({
    kind: k,
    count: kindCounts.get(k) ?? 0,
  }));

  const byAssignee: AnalyticsAssigneeBreakdown[] = [...assigneeCounts.entries()]
    .filter(([, count]) => count > 0)
    .map(([assigneeId, count]) => ({ assigneeId, name: null, email: null, count }))
    .sort((a, b) => b.count - a.count || (a.assigneeId ?? "").localeCompare(b.assigneeId ?? ""));

  const tagById = new Map(tags.map((t) => [t.id, t]));
  const byTag: AnalyticsTagBreakdown[] = [...tagCounts.entries()]
    .flatMap(([tagId, count]) => {
      const meta = tagById.get(tagId);
      if (!meta || count <= 0) return [];
      return [{ tagId: meta.id, name: meta.name, slug: meta.slug, count }];
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const byPlatform: AnalyticsPlatformBreakdown[] = [...platformCounts.values()].sort(
    (a, b) => b.count - a.count || a.platform.localeCompare(b.platform) || a.source.localeCompare(b.source),
  );

  const topPages = sortAndLimitTopPages(urlCounts);

  return {
    range: window.range,
    kind,
    granularity: window.granularity,
    windowStart: window.windowStart.toISOString(),
    windowEnd: window.windowEnd.toISOString(),
    clampedByRetention: window.clampedByRetention,
    retentionSince: window.retentionSince,
    kpis: {
      totalFeedback: {
        value: curTotal,
        previous: prevTotal,
        deltaPct: hasPrevWindow ? computeDeltaPct(curTotal, prevTotal) : null,
      },
      requiringAction: {
        value: curRequiring,
        previous: prevRequiring,
        deltaPct: hasPrevWindow ? computeDeltaPct(curRequiring, prevRequiring) : null,
      },
      medianResolutionMs: {
        value: curMedian,
        previous: prevMedian,
        deltaPct: hasPrevWindow ? computeDeltaPct(curMedian, prevMedian) : null,
      },
      resolutionRate: {
        value: curRate,
        previous: prevRate,
        deltaPct: hasPrevWindow ? computeDeltaPct(curRate, prevRate) : null,
      },
    },
    series,
    breakdowns: {
      byStatus,
      byPriority,
      byKind,
      byAssignee,
      byTag,
      byPlatform,
      topPages,
    },
  };
}
