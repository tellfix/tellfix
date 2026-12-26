import type { AnalyticsGranularity, AnalyticsSeriesPoint } from "@tellfix/shared";

interface AnalyticsChartProps {
  series: readonly AnalyticsSeriesPoint[];
  granularity: AnalyticsGranularity;
}

const VIEW_WIDTH = 960;
const VIEW_HEIGHT = 220;
const PAD_LEFT = 36;
const PAD_RIGHT = 12;
const PAD_TOP = 14;
const PAD_BOTTOM = 28;
const PLOT_WIDTH = VIEW_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = VIEW_HEIGHT - PAD_TOP - PAD_BOTTOM;

function niceMax(maxVal: number): number {
  if (maxVal <= 3) return 3;
  const magnitude = 10 ** Math.floor(Math.log10(maxVal));
  const scaled = maxVal / magnitude;
  let step: number;
  if (scaled <= 1.2) step = 1.2;
  else if (scaled <= 1.5) step = 1.5;
  else if (scaled <= 2.4) step = 2.4;
  else if (scaled <= 3) step = 3;
  else if (scaled <= 4.5) step = 4.5;
  else if (scaled <= 6) step = 6;
  else if (scaled <= 7.5) step = 7.5;
  else step = 9;
  const candidate = Math.ceil(step * magnitude);
  return Math.max(3, Math.ceil(candidate / 3) * 3);
}

function buildLinePath(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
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
  const xFor = (i: number) => (count <= 1 ? PAD_LEFT + PLOT_WIDTH / 2 : PAD_LEFT + (i / (count - 1)) * PLOT_WIDTH);
  const yFor = (val: number) => PAD_TOP + PLOT_HEIGHT - (val / yMax) * PLOT_HEIGHT;

  const createdPoints = series.map((p, i) => ({ x: xFor(i), y: yFor(p.created) }));
  const resolvedPoints = series.map((p, i) => ({ x: xFor(i), y: yFor(p.resolved) }));
  const baselineY = PAD_TOP + PLOT_HEIGHT;

  const createdLine = buildLinePath(createdPoints);
  const resolvedLine = buildLinePath(resolvedPoints);
  const firstPoint = createdPoints[0];
  const lastPoint = createdPoints.at(-1);
  const createdArea =
    firstPoint && lastPoint
      ? `${createdLine} L ${lastPoint.x.toFixed(1)} ${baselineY.toFixed(1)} L ${firstPoint.x.toFixed(1)} ${baselineY.toFixed(1)} Z`
      : "";

  const xTickIndices = pickTickIndices(count);
  const totalCreated = series.reduce((sum, p) => sum + p.created, 0);
  const totalResolved = series.reduce((sum, p) => sum + p.resolved, 0);
  const unitLabel = granularity === "day" ? "Daily" : granularity === "week" ? "Weekly" : "Monthly";
  const chartLabel = `${unitLabel} created (${totalCreated}) and resolved (${totalResolved}) feedback volume`;

  return (
    <div className="flex flex-col gap-2">
      <div className="w-full">
        <svg
          role="img"
          aria-label={chartLabel}
          viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
          className="h-auto max-h-56 w-full overflow-visible"
        >
          {/* Quiet Y-axis labels */}
          {yTicks.map((tick) => {
            const y = yFor(tick);
            return (
              <text key={tick} x={0} y={y + 4} className="fill-current text-xs text-muted tabular-nums">
                {tick}
              </text>
            );
          })}

          {/* Subtle area fill under Created */}
          {createdArea && <path d={createdArea} fill="currentColor" fillOpacity={0.08} className="text-emphasis" />}

          {/* Resolved series (dashed) */}
          {resolvedPoints.length > 1 && (
            <path
              d={resolvedLine}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.75}
              strokeDasharray="5 5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-muted"
            />
          )}

          {/* Created series (solid) */}
          {createdPoints.length > 1 && (
            <path
              d={createdLine}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-emphasis"
            />
          )}

          {/* Single-point markers when retention clamps to one bucket */}
          {createdPoints.length === 1 && firstPoint && resolvedPoints[0] && (
            <>
              <circle
                cx={resolvedPoints[0].x}
                cy={resolvedPoints[0].y}
                r={3.5}
                fill="currentColor"
                className="text-muted"
              />
              <circle cx={firstPoint.x} cy={firstPoint.y} r={4} fill="currentColor" className="text-emphasis" />
            </>
          )}

          {/* Quiet X-axis labels */}
          {xTickIndices.map((idx) => {
            const point = series[idx];
            if (!point) return null;
            const anchor = idx === 0 ? "start" : idx === count - 1 ? "end" : "middle";
            return (
              <text
                key={point.bucketStart}
                x={xFor(idx)}
                y={VIEW_HEIGHT - 4}
                textAnchor={anchor}
                className="fill-current text-xs text-muted"
              >
                {point.label}
              </text>
            );
          })}
        </svg>
      </div>

      <table className="sr-only">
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
  );
}
