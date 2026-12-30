import type { AnalyticsGranularity, AnalyticsSeriesPoint } from "@tellfix/shared";

import { niceMax } from "../lib/chart-axis";
import { cn } from "../lib/utils";

interface AnalyticsChartProps {
  series: readonly AnalyticsSeriesPoint[];
  granularity: AnalyticsGranularity;
}

// The lines are drawn in a 100 by 100 box stretched to the panel, with strokes
// that don't stretch. The labels are text beside it, so they keep their size
// on a phone.
const SIZE = 100;

function buildLinePath(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(" ");
}

function pickTickIndices(count: number): number[] {
  if (count <= 0) return [];
  if (count <= 5) return Array.from({ length: count }, (_, i) => i);
  const last = count - 1;
  const raw = [0, Math.round(last * 0.25), Math.round(last * 0.5), Math.round(last * 0.75), last];
  return [...new Set(raw)];
}

/** Zero-dependency inline SVG dual-line chart for created vs. resolved volume,
 *  paired with an accessible screen-reader data table. */
export function AnalyticsChart({ series, granularity }: AnalyticsChartProps) {
  const maxObserved = series.reduce((m, p) => Math.max(m, p.created, p.resolved), 0);
  const yMax = niceMax(maxObserved);
  const yTicks = [yMax, Math.round((yMax * 2) / 3), Math.round(yMax / 3), 0];

  const count = series.length;
  const xFor = (i: number) => (count <= 1 ? SIZE / 2 : (i / (count - 1)) * SIZE);
  const yFor = (val: number) => SIZE - (val / yMax) * SIZE;

  const createdPoints = series.map((p, i) => ({ x: xFor(i), y: yFor(p.created) }));
  const resolvedPoints = series.map((p, i) => ({ x: xFor(i), y: yFor(p.resolved) }));

  const createdLine = buildLinePath(createdPoints);
  const resolvedLine = buildLinePath(resolvedPoints);
  const firstPoint = createdPoints[0];
  const lastPoint = createdPoints.at(-1);
  const createdArea =
    firstPoint && lastPoint
      ? `${createdLine} L ${lastPoint.x.toFixed(2)} ${SIZE} L ${firstPoint.x.toFixed(2)} ${SIZE} Z`
      : "";

  const xTickIndices = pickTickIndices(count);
  const totalCreated = series.reduce((sum, p) => sum + p.created, 0);
  const totalResolved = series.reduce((sum, p) => sum + p.resolved, 0);
  const unitLabel = granularity === "day" ? "Daily" : granularity === "week" ? "Weekly" : "Monthly";
  const chartLabel = `${unitLabel} created (${totalCreated}) and resolved (${totalResolved}) feedback volume`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-44 gap-3 py-2 lg:h-52">
        {/* Y-axis labels, each centred on its value */}
        <div aria-hidden="true" className="relative min-w-6 text-xs text-muted tabular-nums">
          {/* holds the column as wide as its widest label */}
          <span className="invisible">{yMax}</span>
          {yTicks.map((tick) => (
            <span key={tick} className="absolute left-0 -translate-y-1/2" style={{ top: `${yFor(tick)}%` }}>
              {tick}
            </span>
          ))}
        </div>
        <svg
          role="img"
          aria-label={chartLabel}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          preserveAspectRatio="none"
          className="h-full min-w-0 flex-1 overflow-visible"
        >
          {/* Subtle area fill under Created */}
          {createdArea && <path d={createdArea} fill="currentColor" fillOpacity={0.08} className="text-emphasis" />}
          {/* One bucket (retention clamped to it) is a dot: a zero-length line with a round cap */}
          <path
            d={count === 1 ? `${resolvedLine} h 0` : resolvedLine}
            fill="none"
            stroke="currentColor"
            strokeWidth={count === 1 ? 7 : 1.75}
            strokeDasharray={count === 1 ? undefined : "5 5"}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            className="text-muted"
          />
          <path
            d={count === 1 ? `${createdLine} h 0` : createdLine}
            fill="none"
            stroke="currentColor"
            strokeWidth={count === 1 ? 8 : 2}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            className="text-emphasis"
          />
        </svg>
      </div>
      {/* X-axis labels, under the plot: the same invisible column keeps them lined up with it */}
      <div aria-hidden="true" className="flex gap-3 text-xs text-muted">
        <span className="invisible min-w-6 tabular-nums">{yMax}</span>
        <div className="relative h-4 flex-1">
          {xTickIndices.map((idx) => {
            const point = series[idx];
            if (!point) return null;
            const at =
              count === 1
                ? "-translate-x-1/2"
                : idx === 0
                  ? ""
                  : idx === count - 1
                    ? "-translate-x-full"
                    : "-translate-x-1/2";
            return (
              <span
                key={point.bucketStart}
                className={cn("absolute whitespace-nowrap", at)}
                style={{ left: `${xFor(idx)}%` }}
              >
                {point.label}
              </span>
            );
          })}
        </div>
      </div>

      {/* hidden in a box of its own: a table grows past sr-only's 1px, and scrolls a phone sideways */}
      <div className="sr-only">
        <table>
          <caption>{chartLabel}</caption>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">Created</th>
              <th scope="col">Resolved</th>
            </tr>
          </thead>
          <tbody>
            {series.map((point) => (
              <tr key={point.bucketStart}>
                <th scope="row">{point.label}</th>
                <td>{point.created}</td>
                <td>{point.resolved}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
