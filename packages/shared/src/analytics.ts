import type { IssueKind } from "./feedback.ts";
import type { IssuePriority, IssueStatus } from "./issue.ts";

/** Supported preset lookback ranges for `GET /api/projects/:id/analytics`. */
export type AnalyticsRange = "7d" | "14d" | "30d" | "3m" | "6m" | "12m";

/** Automatic bucket granularity derived from `AnalyticsRange`. */
export type AnalyticsGranularity = "day" | "week" | "month";

/** Single KPI value with prior-period comparison. `deltaPct` is null when no
 *  valid baseline exists (for example, an empty prior window or a window
 *  clamped by plan retention). */
export interface AnalyticsKpiMetric<T extends number | null = number> {
  value: T;
  previous: T;
  deltaPct: number | null;
}

export interface AnalyticsKpis {
  totalFeedback: AnalyticsKpiMetric;
  requiringAction: AnalyticsKpiMetric;
  medianResolutionMs: AnalyticsKpiMetric<number | null>;
  resolutionRate: AnalyticsKpiMetric<number | null>;
}

export interface AnalyticsSeriesPoint {
  /** UTC ISO timestamp for the start of this bucket. */
  bucketStart: string;
  /** Short human-readable axis label for this bucket. */
  label: string;
  created: number;
  resolved: number;
}

export interface AnalyticsStatusBreakdown {
  status: IssueStatus;
  count: number;
}

export interface AnalyticsPriorityBreakdown {
  priority: IssuePriority;
  count: number;
}

export interface AnalyticsKindBreakdown {
  kind: IssueKind;
  count: number;
}

export interface AnalyticsAssigneeBreakdown {
  assigneeId: string | null;
  name: string | null;
  email: string | null;
  count: number;
}

export interface AnalyticsTagBreakdown {
  tagId: string;
  name: string;
  slug: string;
  count: number;
}

export interface AnalyticsPlatformBreakdown {
  platform: string;
  source: string;
  count: number;
}

export interface AnalyticsPageBreakdown {
  /** Normalized `origin + pathname` with query strings and fragments stripped. */
  path: string;
  count: number;
}

export interface AnalyticsBreakdowns {
  byStatus: AnalyticsStatusBreakdown[];
  byPriority: AnalyticsPriorityBreakdown[];
  byKind: AnalyticsKindBreakdown[];
  byAssignee: AnalyticsAssigneeBreakdown[];
  byTag: AnalyticsTagBreakdown[];
  byPlatform: AnalyticsPlatformBreakdown[];
  topPages: AnalyticsPageBreakdown[];
}

/** Response shape for `GET /api/projects/:id/analytics`. */
export interface ProjectAnalytics {
  range: AnalyticsRange;
  kind: IssueKind | null;
  granularity: AnalyticsGranularity;
  windowStart: string;
  windowEnd: string;
  clampedByRetention: boolean;
  retentionSince: string | null;
  kpis: AnalyticsKpis;
  series: AnalyticsSeriesPoint[];
  breakdowns: AnalyticsBreakdowns;
}
