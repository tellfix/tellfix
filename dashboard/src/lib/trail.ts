import type { ActionType, CapturedMetadata, ConsoleLevel } from "@tellfix/shared";
import {
  ago,
  duration,
  interactionName,
  requestAddress,
  requestFailed,
  signedClock,
  untrailedErrors,
} from "@tellfix/cli/src/timeline.ts";

// The page's trail (its console messages, requests and slow interactions) as the report's side
// panel lists them. The words come from the CLI's timeline, so the dashboard,
// the CLI and an agent over MCP describe a request the same way.

export interface ConsoleRow {
  /** Epoch milliseconds when logged; absent for legacy `consoleErrors` without a trail. */
  at?: number;
  level: ConsoleLevel;
  text: string;
  /** How many times the line came in a row; 1 for once. */
  repeats: number;
}

/** The console errors (red, as before the trail) and everything else the
 *  trail kept, each oldest first. An older report has only its error list. */
export function consoleRows(metadata: CapturedMetadata): { errors: ConsoleRow[]; others: ConsoleRow[] } {
  const rows: ConsoleRow[] = (metadata.console ?? []).map((entry) => ({
    at: entry.at,
    level: entry.level,
    text: entry.text,
    repeats: entry.repeats ?? 1,
  }));
  const untrailed: ConsoleRow[] = untrailedErrors(metadata).map((text) => ({
    level: "error" as const,
    text,
    repeats: 1,
  }));
  return {
    errors: [...untrailed, ...rows.filter((row) => row.level === "error")],
    others: rows.filter((row) => row.level !== "error"),
  };
}

/** "Console warnings" when that's all there is, else "Console messages". */
export function othersLabel(others: readonly ConsoleRow[]): string {
  return others.every((row) => row.level === "warn") ? "Console warnings" : "Console messages";
}

export interface RequestRow {
  /** Epoch milliseconds when the request started. */
  at: number;
  method: string;
  /** A path on the page's own origin, else the whole address. */
  address: string;
  /** The full redacted address, for the row's tooltip and cURL. */
  url: string;
  /** `500`, `Failed: network`, `No response yet`. */
  outcome: string;
  /** `1.2 s`, when the request ended. */
  took?: string;
  failed: boolean;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
}

/** The requests the page made, oldest first. */
export function requestRows(metadata: CapturedMetadata): RequestRow[] {
  return (metadata.requests ?? []).map((request) => ({
    at: request.at,
    method: request.method,
    address: requestAddress(request.url, metadata.url),
    url: request.url,
    outcome:
      request.status !== undefined
        ? String(request.status)
        : request.failed
          ? `Failed: ${request.failed}`
          : "No response yet",
    ...(request.ms !== undefined && { took: duration(request.ms) }),
    failed: requestFailed(request),
    ...(request.requestHeaders && { requestHeaders: request.requestHeaders }),
    ...(request.responseHeaders && { responseHeaders: request.responseHeaders }),
    ...(request.requestBody !== undefined && { requestBody: request.requestBody }),
    ...(request.responseBody !== undefined && { responseBody: request.responseBody }),
  }));
}

export interface SlowInteractionRow {
  /** Epoch milliseconds when the input came. */
  at: number;
  /** `Click`, `Key press`. */
  kind: string;
  /** CSS path of the element, when the browser could still name it. */
  target?: string;
  /** `480 ms`, `1.5 s`. */
  took: string;
  /** `12 s before`, said against `reportedAt`; absent without it, or when a
   *  clock out of step puts it after the report. */
  before?: string;
}

/** The interactions the page was slow to answer, oldest first. */
export function slowInteractionRows(metadata: CapturedMetadata, reportedAt?: string): SlowInteractionRow[] {
  const reported = reportedAt ? Date.parse(reportedAt) : Number.NaN;
  return (metadata.slowInteractions ?? []).map((slow) => {
    const before = Number.isNaN(reported) ? undefined : ago(reported - slow.at);
    const name = interactionName(slow.type);
    return {
      at: slow.at,
      kind: name.charAt(0).toUpperCase() + name.slice(1),
      ...(slow.target && { target: slow.target }),
      took: duration(slow.ms),
      ...(before && { before: `${before} before` }),
    };
  });
}

export interface ActionRow {
  /** Epoch milliseconds when the action happened. */
  at: number;
  type: ActionType;
  /** `Click`, `Input`, `Navigate`. */
  kind: string;
  /** CSS path of the element (`click` or `input`). */
  target?: string;
  /** Safe non-PII label for a non-input interactive element (`click`). */
  label?: string;
  /** A path on the page's own origin, else the whole redacted address (`navigate`). */
  address?: string;
  /** The full redacted URL (`navigate`), for tooltip and search. */
  url?: string;
  /** How many times the same control was clicked in a row; 1 for once. */
  repeats: number;
  /** `12 s before`, said against `reportedAt`; absent without it. */
  before?: string;
}

/** User actions (clicks, form inputs, SPA route navigations), oldest first. */
export function actionRows(metadata: CapturedMetadata, reportedAt?: string): ActionRow[] {
  const reported = reportedAt ? Date.parse(reportedAt) : Number.NaN;
  return (metadata.actions ?? []).map((action) => {
    const before = Number.isNaN(reported) ? undefined : ago(reported - action.at);
    const kind = action.type === "click" ? "Click" : action.type === "input" ? "Input" : "Navigate";
    return {
      at: action.at,
      type: action.type,
      kind,
      ...(action.target && { target: action.target }),
      ...(action.label && { label: action.label }),
      ...(action.url && { address: requestAddress(action.url, metadata.url), url: action.url }),
      repeats: action.repeats ?? 1,
      ...(before && { before: `${before} before` }),
    };
  });
}

/** When each timed trail entry happened (epoch ms), in order. */
export function trailTimes(metadata: CapturedMetadata): number[] {
  return [
    ...(metadata.console ?? []),
    ...(metadata.requests ?? []),
    ...(metadata.slowInteractions ?? []),
    ...(metadata.actions ?? []),
  ]
    .map((entry) => entry.at)
    .sort((x, y) => x - y);
}

/** The replay clock `time` (ms from `startTime`) moved back to the last trail
 *  entry at or before it, or -Infinity before the first. The trail's
 *  highlight only changes when the clock passes an entry, so the report
 *  re-renders then, not on every frame of playback. */
export function trailCursor(times: readonly number[], startTime: number, time: number): number {
  const now = startTime + time;
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((times[mid] ?? Number.POSITIVE_INFINITY) <= now) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? Number.NEGATIVE_INFINITY : (times[lo - 1] ?? 0) - startTime;
}

/** Relative clock label against the recording start (`0:14`, or `-0:03` before Record). */
export function relativeClock(at: number | undefined, startTime: number | undefined): string | undefined {
  if (at === undefined || startTime === undefined) return undefined;
  return signedClock(at - startTime);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** A reproducible `curl` command using the already-redacted URL, headers, and body. */
export function buildCurl(row: Pick<RequestRow, "method" | "url" | "requestHeaders" | "requestBody">): string {
  const parts = ["curl"];
  if (row.method !== "GET" || row.requestBody) {
    parts.push("-X", row.method);
  }
  parts.push(shellQuote(row.url));
  if (row.requestHeaders) {
    for (const [name, value] of Object.entries(row.requestHeaders)) {
      parts.push("-H", shellQuote(`${name}: ${value}`));
    }
  }
  if (row.requestBody) {
    parts.push("--data-raw", shellQuote(row.requestBody));
  }
  return parts.join(" ");
}

/** Pretty-print a JSON body for inline inspection, or return plain text as-is. */
export function formatPayload(body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === "object") {
        return JSON.stringify(parsed, null, 2);
      }
    } catch {
      // fall through to raw text
    }
  }
  return body;
}
