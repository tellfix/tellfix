import { useEffect, useState } from "react";
import { Link } from "react-router";
import { BarChart3, ChevronRight } from "lucide-react";
import type { AnalyticsRange, IssueKind, IssuePriority, IssueStatus, Project, ProjectAnalytics } from "@tellfix/shared";

import { AnalyticsChart } from "../components/AnalyticsChart";
import { EmptyState } from "../components/EmptyState";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { Tabs, TabsList, TabsTrigger } from "../components/ui/tabs";
import { FilterToggleGroup, FilterToggleItem } from "../components/ui/toggle-group";
import { api, isAuthRedirect } from "../lib/api";
import { useModules } from "../lib/modules";
import { usePageTitle } from "../lib/page-title";
import { priorityLabel, statusLabel, type TriageTabKey } from "../lib/triage";
import { useProject } from "../lib/useProject";
import { cn } from "../lib/utils";

type KindFilter = "all" | IssueKind;

const RANGE_OPTIONS: ReadonlyArray<{ value: AnalyticsRange; label: string }> = [
  { value: "7d", label: "7D" },
  { value: "14d", label: "14D" },
  { value: "30d", label: "30D" },
  { value: "3m", label: "3M" },
  { value: "6m", label: "6M" },
  { value: "12m", label: "12M" },
];

const KIND_OPTIONS: ReadonlyArray<{ value: KindFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "bug", label: "Bugs" },
  { value: "feature", label: "Features" },
];

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "-";
  const minutes = ms / 60_000;
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`;
  const hours = minutes / 60;
  if (hours < 48) return `${hours.toFixed(1).replace(/\.0$/, "")}h`;
  const days = hours / 24;
  return `${days.toFixed(1).replace(/\.0$/, "")}d`;
}

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "-";
  return `${Math.round(rate)}%`;
}

function formatDelta(deltaPct: number | null): string | null {
  if (deltaPct === null || !Number.isFinite(deltaPct)) return null;
  if (deltaPct === 0) return "0%";
  return deltaPct > 0 ? `+${deltaPct}%` : `${deltaPct}%`;
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function statusToReportTab(status: IssueStatus): TriageTabKey {
  if (status === "new") return "inbox";
  if (status === "open" || status === "in_progress") return "open";
  return "done";
}

function priorityDisplayLabel(priority: IssuePriority): string {
  return priority === "none" ? "None" : priorityLabel(priority);
}

function platformDisplayLabel(platform: string, source: string): string {
  const names: Record<string, string> = {
    web: "Web",
    ios: "iOS",
    android: "Android",
  };
  const p = names[platform] ?? platform;
  if (source === "extension") return `${p} (Extension)`;
  return p;
}

function barWidthPct(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) return "0%";
  const pct = Math.max(4, Math.round((count / maxCount) * 1000) / 10);
  return `${Math.min(100, pct)}%`;
}

interface BreakdownRowItem {
  key: string;
  label: string;
  title?: string;
  count: number;
  to?: string;
}

function formatTopPageLabels(paths: readonly string[]): Map<string, string> {
  const parsed = paths.map((raw) => {
    try {
      const url = new URL(raw);
      return { raw, origin: url.origin, host: url.host, pathname: url.pathname || "/" };
    } catch {
      return { raw, origin: null, host: null, pathname: raw };
    }
  });
  const origins = new Set(parsed.map((p) => p.origin).filter((o): o is string => o !== null));
  const singleOrigin = origins.size === 1;
  const labels = new Map<string, string>();
  for (const p of parsed) {
    if (singleOrigin && p.origin) labels.set(p.raw, p.pathname);
    else if (p.host) labels.set(p.raw, `${p.host}${p.pathname}`);
    else labels.set(p.raw, p.raw);
  }
  return labels;
}

function BreakdownPanel({
  title,
  items,
  emptyText,
  wideLabel = false,
}: {
  title: string;
  items: readonly BreakdownRowItem[];
  emptyText: string;
  wideLabel?: boolean;
}) {
  const maxCount = items.reduce((m, item) => Math.max(m, item.count), 0);
  return (
    <section aria-label={title} className="flex flex-col gap-4 rounded-xl bg-elevated p-6">
      <h2 className="text-lg font-bold text-emphasis">{title}</h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{emptyText}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
            const isTop = maxCount > 0 && item.count === maxCount;
            const content = (
              <>
                <span
                  title={item.title ?? item.label}
                  className={cn(
                    "shrink-0 truncate text-sm",
                    wideLabel ? "w-40" : "w-28",
                    isTop ? "text-emphasis" : "text-default",
                  )}
                >
                  {item.label}
                </span>
                <span className="mx-3 h-2 flex-1 overflow-hidden rounded-lg bg-interactive-hover" aria-hidden="true">
                  <span
                    className={cn("block h-full rounded-lg", isTop ? "bg-brand" : "bg-control-off")}
                    style={{ width: barWidthPct(item.count, maxCount) }}
                  />
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className={cn("w-8 text-right text-sm tabular-nums", isTop ? "text-emphasis" : "text-default")}>
                    {item.count}
                  </span>
                  {item.to && <ChevronRight className="size-4 text-muted" aria-hidden="true" />}
                </span>
              </>
            );
            return (
              <li key={item.key}>
                {item.to ? (
                  <Link
                    to={item.to}
                    className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1.5 focus-ring hover:bg-interactive-hover"
                  >
                    {content}
                  </Link>
                ) : (
                  <div className="flex items-center justify-between py-1.5">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function KpiItem({ label, value, delta }: { label: string; value: string; delta: string | null }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted">{label}</span>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-bold text-emphasis tabular-nums">{value}</span>
        {delta !== null && <span className="text-xs text-muted tabular-nums">{delta}</span>}
      </div>
    </div>
  );
}

export function Analytics() {
  const { project } = useProject();
  usePageTitle(project ? `Analytics · ${project.name}` : "Analytics");
  if (!project) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        <EmptyState icon={<BarChart3 />} title="Select a project to view analytics">
          <p className="mt-1 text-sm text-muted">Project analytics are available per project.</p>
        </EmptyState>
      </div>
    );
  }
  // Keyed, so one project's numbers are never shown under another's name.
  return <ProjectAnalyticsView key={project.id} project={project} />;
}

function ProjectAnalyticsView({ project }: { project: Project }) {
  const { has } = useModules();
  const projectId = project.id;
  const [range, setRange] = useState<AnalyticsRange>("30d");
  const [kind, setKind] = useState<KindFilter>("all");
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${range}:${kind}:${attempt}`;
  const [result, setResult] = useState<{ key: string; data: ProjectAnalytics | null; error: string | null }>({
    key: "",
    data: null,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    api
      .getProjectAnalytics(projectId, {
        range,
        kind: kind === "all" ? undefined : kind,
        signal: controller.signal,
      })
      .then((res) => {
        if (!controller.signal.aborted) {
          setResult({ key: requestKey, data: res, error: null });
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAuthRedirect(err)) return;
        setResult((prev) => ({
          key: requestKey,
          data: prev.data,
          error: err instanceof Error ? err.message : "Failed to load analytics",
        }));
      });
    return () => {
      controller.abort();
    };
  }, [projectId, range, kind, requestKey]);

  const data = result.data;
  const error = result.key === requestKey ? result.error : null;
  const loading = result.key !== requestKey;

  const base = `/projects/${projectId}`;
  // With the Features board on, Reports lists only bugs: a link there from
  // the feature numbers would open a list with none of them.
  const reports = (query: string) => (kind === "feature" && has("features") ? undefined : `${base}?${query}`);
  const retry = () => setAttempt((n) => n + 1);

  const priorityItems: BreakdownRowItem[] = (data?.breakdowns.byPriority ?? []).map((item) => ({
    key: item.priority,
    label: priorityDisplayLabel(item.priority),
    count: item.count,
    to: reports(`tab=all&priority=${encodeURIComponent(item.priority)}`),
  }));

  const statusItems: BreakdownRowItem[] = (data?.breakdowns.byStatus ?? []).map((item) => ({
    key: item.status,
    label: statusLabel(item.status),
    count: item.count,
    to: reports(`tab=${statusToReportTab(item.status)}`),
  }));

  const topPages = data?.breakdowns.topPages ?? [];
  const topPageLabels = formatTopPageLabels(topPages.map((p) => p.path));
  const topPageItems: BreakdownRowItem[] = topPages.map((item) => ({
    key: item.path,
    label: topPageLabels.get(item.path) ?? item.path,
    title: item.path,
    count: item.count,
  }));

  const tagItems: BreakdownRowItem[] = (data?.breakdowns.byTag ?? []).map((item) => ({
    key: item.tagId,
    label: item.name,
    count: item.count,
    to: reports(`tab=all&tag=${encodeURIComponent(item.tagId)}`),
  }));

  const assigneeItems: BreakdownRowItem[] = (data?.breakdowns.byAssignee ?? []).map((item) => ({
    key: item.assigneeId ?? "unassigned",
    label: item.assigneeId ? (item.name ?? item.email ?? item.assigneeId) : "Unassigned",
    count: item.count,
    to: reports(`tab=all&assignee=${encodeURIComponent(item.assigneeId ?? "unassigned")}`),
  }));

  const platformItems: BreakdownRowItem[] = (data?.breakdowns.byPlatform ?? []).map((item) => ({
    key: `${item.platform}:${item.source}`,
    label: platformDisplayLabel(item.platform, item.source),
    count: item.count,
  }));

  const kindItems: BreakdownRowItem[] = (data?.breakdowns.byKind ?? []).map((item) => ({
    key: item.kind,
    label: item.kind === "bug" ? "Bugs" : "Features",
    count: item.count,
  }));

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto px-4 py-6 lg:px-8 lg:py-8">
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-bold text-emphasis">Analytics</h1>
          <div className="flex flex-wrap items-center gap-4">
            <FilterToggleGroup
              aria-label="Feedback kind filter"
              value={kind}
              onValueChange={setKind}
              className="rounded-lg bg-elevated p-1"
            >
              {KIND_OPTIONS.map((opt) => (
                <FilterToggleItem
                  key={opt.value}
                  value={opt.value}
                  className="px-3 py-1 text-sm data-[state=on]:bg-brand data-[state=on]:font-bold data-[state=on]:text-on-brand"
                >
                  {opt.label}
                </FilterToggleItem>
              ))}
            </FilterToggleGroup>

            <Tabs value={range} onValueChange={(v) => setRange(v as AnalyticsRange)}>
              <TabsList aria-label="Time range" className="gap-3">
                {RANGE_OPTIONS.map((opt) => (
                  <TabsTrigger
                    key={opt.value}
                    value={opt.value}
                    className="h-auto rounded-none border-b-2 border-transparent bg-transparent px-1 pb-1.5 text-sm hover:bg-transparent data-[state=active]:border-current data-[state=active]:bg-transparent data-[state=active]:text-emphasis"
                  >
                    {opt.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
        </header>

        {data?.clampedByRetention && (
          <p className="text-xs text-muted">
            Showing data from {formatShortDate(data.windowStart)} based on your plan&apos;s retention window.
          </p>
        )}

        {error && !data ? (
          <LoadError variant="section" message={error} onRetry={retry} />
        ) : loading && !data ? (
          <div className="grid min-h-64 place-items-center">
            <Loading />
          </div>
        ) : data && data.kpis.totalFeedback.value === 0 ? (
          <div className="rounded-xl bg-elevated px-6 py-16">
            <EmptyState icon={<BarChart3 />} title="No feedback in this period">
              <p className="mt-1 text-sm text-muted">
                Try a wider time range or wait for reports to arrive in {project.name}.
              </p>
            </EmptyState>
          </div>
        ) : data ? (
          <>
            {error && <LoadError variant="section" message={error} onRetry={retry} />}

            {/* Headline KPI strip */}
            <section
              aria-label="Headline metrics"
              className="grid grid-cols-2 gap-6 rounded-xl bg-elevated p-6 lg:grid-cols-4"
            >
              <KpiItem
                label="Total feedback"
                value={String(data.kpis.totalFeedback.value)}
                delta={formatDelta(data.kpis.totalFeedback.deltaPct)}
              />
              <KpiItem
                label="Requiring action"
                value={String(data.kpis.requiringAction.value)}
                delta={formatDelta(data.kpis.requiringAction.deltaPct)}
              />
              <KpiItem
                label="Median resolution time"
                value={formatDurationMs(data.kpis.medianResolutionMs.value)}
                delta={formatDelta(data.kpis.medianResolutionMs.deltaPct)}
              />
              <KpiItem
                label="Resolution rate"
                value={formatRate(data.kpis.resolutionRate.value)}
                delta={formatDelta(data.kpis.resolutionRate.deltaPct)}
              />
            </section>

            {/* Full-width Feedback Volume panel */}
            <section aria-label="Feedback volume" className="flex flex-col gap-4 rounded-xl bg-elevated p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold text-emphasis">Feedback volume</h2>
                <div className="flex items-center gap-4">
                  <span className="flex items-center gap-2 text-xs text-default">
                    <svg width="16" height="4" aria-hidden="true" className="text-emphasis">
                      <line x1="0" y1="2" x2="16" y2="2" stroke="currentColor" strokeWidth="2" />
                    </svg>
                    Created
                  </span>
                  <span className="flex items-center gap-2 text-xs text-default">
                    <svg width="16" height="4" aria-hidden="true" className="text-muted">
                      <line x1="0" y1="2" x2="16" y2="2" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
                    </svg>
                    Resolved
                  </span>
                </div>
              </div>
              <AnalyticsChart series={data.series} granularity={data.granularity} />
            </section>

            {/* Breakdown grid */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <BreakdownPanel title="By priority" items={priorityItems} emptyText="No priority data yet." />
              <BreakdownPanel title="By status" items={statusItems} emptyText="No status data yet." />
              <BreakdownPanel title="Top pages" items={topPageItems} emptyText="No page URLs captured yet." wideLabel />
              <BreakdownPanel title="By tag" items={tagItems} emptyText="No tagged reports in this period." />
              <BreakdownPanel title="By assignee" items={assigneeItems} emptyText="No assignee data yet." wideLabel />
              <BreakdownPanel title="By platform" items={platformItems} emptyText="No platform data yet." wideLabel />
              {kind === "all" && (
                <BreakdownPanel title="By kind" items={kindItems} emptyText="No feedback kind data yet." />
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
