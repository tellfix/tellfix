import type {
  ActionEntry,
  CapturedMetadata,
  ComponentInfo,
  ConsoleEntry,
  RequestEntry,
  SlowInteraction,
} from "@tellfix/shared";

import { oneLine } from "./format.ts";
import type { Step } from "./steps.ts";

// The page's trail (requests, console messages and user actions, each timed)
// as lines a person or an agent reads: on the replay's clock, merged into the
// steps the user took, or on their own for a report without a replay. Like
// steps.ts this needs no Node: the backend's MCP server reads reports with it.

/** How long a console line may run on the timeline. */
const CONSOLE_LINE_MAX = 300;

/** The marked element's React component on one line, outermost first:
 *  `SettingsPage › BillingCard › SaveButton (src/billing/Card.tsx:42)`.
 *  Undefined for a page that isn't React, or a report older than it. */
export function componentText(component: ComponentInfo | undefined): string | undefined {
  if (!component) return undefined;
  const { stack, source } = component;
  const where = source && `${source.file}:${source.line}`;
  const names = stack.join(" › ");
  if (names && where) return `${names} (${where})`;
  return names || where || undefined;
}

/** A request that went wrong: an error status, or no response at all. */
export function requestFailed(request: RequestEntry): boolean {
  return request.failed !== undefined || (request.status !== undefined && request.status >= 400);
}

/** The requests that went wrong, oldest first. */
export function failedRequests(metadata: Pick<CapturedMetadata, "requests">): RequestEntry[] {
  return (metadata.requests ?? []).filter(requestFailed);
}

/** `12 (3 failed)`, for a report's header; undefined for a report from a
 *  widget older than the trail. */
export function requestsSummary(metadata: Pick<CapturedMetadata, "requests">): string | undefined {
  if (!metadata.requests) return undefined;
  const failed = failedRequests(metadata).length;
  return `${metadata.requests.length}${failed > 0 ? ` (${failed} failed)` : ""}`;
}

/** `120 ms`, `1.4 s`. */
export function duration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The request's address, as a path when it went to the page's own origin. */
export function requestAddress(url: string, pageUrl: string): string {
  try {
    const target = new URL(url);
    if (target.origin === new URL(pageUrl).origin) return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    // not a URL we can read: as it came
  }
  return url;
}

/** `POST /api/pay → 500 (1.2 s)`, `GET /api/me → failed: network`, or
 *  `→ no response yet` for one still running when the report was made. */
export function requestLine(request: RequestEntry, pageUrl: string): string {
  const took = request.ms !== undefined ? ` (${duration(request.ms)})` : "";
  const outcome =
    request.status !== undefined
      ? `${request.status}${took}`
      : request.failed
        ? `failed: ${request.failed}${took}`
        : "no response yet";
  return `${request.method} ${requestAddress(request.url, pageUrl)} → ${outcome}`;
}

/** `console.warn: Stock is low (x3)`, on one line. */
export function consoleLine(entry: ConsoleEntry): string {
  const repeats = entry.repeats && entry.repeats > 1 ? ` (x${entry.repeats})` : "";
  return `console.${entry.level}: ${oneLine(entry.text, CONSOLE_LINE_MAX)}${repeats}`;
}

/** `click on button#save took 480 ms`, and with `reportedAt` (epoch ms)
 *  `(12 s before the report)` after it. */
export function slowInteractionLine(entry: SlowInteraction, reportedAt?: number): string {
  const on = entry.target ? ` on ${oneLine(entry.target, CONSOLE_LINE_MAX)}` : "";
  const before = reportedAt === undefined ? undefined : ago(reportedAt - entry.at);
  return `${interactionName(entry.type)}${on} took ${duration(entry.ms)}${before ? ` (${before} before the report)` : ""}`;
}

/** `click`, `key press`: the words every surface uses for an interaction. */
export function interactionName(type: SlowInteraction["type"]): string {
  return type === "keypress" ? "key press" : "click";
}

/** `clicked "Pay" (button#pay) (x3)`, `input on input#email`, or
 *  `navigated to /checkout`, on one line. */
export function actionLine(entry: ActionEntry, pageUrl: string): string {
  if (entry.type === "navigate") {
    return entry.url ? `navigated to ${oneLine(requestAddress(entry.url, pageUrl), CONSOLE_LINE_MAX)}` : "navigated";
  }
  const repeats = entry.repeats && entry.repeats > 1 ? ` (x${entry.repeats})` : "";
  const label = entry.label ? `"${oneLine(entry.label, CONSOLE_LINE_MAX)}"` : undefined;
  const target = entry.target ? oneLine(entry.target, CONSOLE_LINE_MAX) : undefined;
  if (entry.type === "input") return `input${target ? ` on ${target}` : ""}${repeats}`;
  const what = label && target ? `${label} (${target})` : (label ?? target);
  return `clicked${what ? ` ${what}` : ""}${repeats}`;
}

/** `12 s`, `3 min`, `2 h`; undefined for a time after the report, which only
 *  a clock out of step can give. Rounded before the unit is picked, so 59.6 s
 *  reads `1 min`, not `60 s`. */
export function ago(ms: number): string | undefined {
  if (!(ms >= 0)) return undefined;
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

/** Whether the report carries a trail, as widgets since the trail send. Older
 *  reports have only `consoleErrors`. Slow interactions count: a host can
 *  turn the console and requests off and still keep them. */
export function hasTrail(metadata: CapturedMetadata): boolean {
  return (
    metadata.console !== undefined ||
    metadata.requests !== undefined ||
    metadata.slowInteractions !== undefined ||
    metadata.actions !== undefined
  );
}

/** Where core's trail cuts a console line: a longer error kept whole in
 *  `consoleErrors` is the same error when the trail's copy starts it. */
const TRAIL_TEXT_MAX = 2_000;

/** The console errors to show on their own: those in `consoleErrors` the
 *  trail doesn't hold, because it's older than the trail's 50 lines, the
 *  report's widget is older than the trail, or the trail's console is off.
 *  The ones it does hold are on the timeline with their times. */
export function untrailedErrors(metadata: Pick<CapturedMetadata, "console" | "consoleErrors">): string[] {
  const held = (metadata.console ?? []).filter((entry) => entry.level === "error").map((entry) => entry.text);
  return metadata.consoleErrors.filter(
    (error) => !held.some((text) => error === text || (error.length > TRAIL_TEXT_MAX && error.startsWith(text))),
  );
}

/** The trail as lines, `at` in epoch milliseconds, oldest first. */
function trailSteps(metadata: CapturedMetadata): Step[] {
  return [
    ...(metadata.console ?? []).map((entry) => ({ at: entry.at, text: consoleLine(entry) })),
    ...(metadata.requests ?? []).map((request) => ({ at: request.at, text: requestLine(request, metadata.url) })),
    ...(metadata.slowInteractions ?? []).map((slow) => ({ at: slow.at, text: `slow ${slowInteractionLine(slow)}` })),
    ...(metadata.actions ?? []).map((action) => ({ at: action.at, text: actionLine(action, metadata.url) })),
  ].sort((a, b) => a.at - b.at);
}

/**
 * The replay's steps with the trail merged in, on the replay's clock: `start`
 * is when the recording began (its first event's timestamp). What happened
 * before Record comes first, at negative times. The trail's own clicks and
 * typing during the recording are left out: the steps already tell them, and
 * name them better. At the same moment a step
 * comes before what it set off, and the recording's end (the last step
 * `sessionSteps` gives) after everything.
 */
export function mergeTimeline(steps: readonly Step[], metadata: CapturedMetadata, start: number): Step[] {
  const end = start + (steps.at(-1)?.at ?? -1);
  const actions = metadata.actions?.filter((a) => a.type === "navigate" || a.at < start || a.at > end);
  const trail = trailSteps({ ...metadata, actions }).map((line) => ({ at: line.at - start, text: line.text }));
  const last = steps.length - 1;
  const merged = [
    ...steps.map((step, order) => ({ step, order, rank: order === last ? 2 : 0 })),
    ...trail.map((step, order) => ({ step, order, rank: 1 })),
  ];
  merged.sort((a, b) => a.step.at - b.step.at || a.rank - b.rank || a.order - b.order);
  return merged.map(({ step }) => step);
}

/** The replay's steps with the report's trail merged in, when it has one and
 *  the recording's start is known; the steps alone otherwise. */
export function withTrail(steps: readonly Step[], metadata: CapturedMetadata, start: number | undefined): Step[] {
  return start === undefined || !hasTrail(metadata) ? [...steps] : mergeTimeline(steps, metadata, start);
}

/** The trail on its own, for a report without a replay: times from the first
 *  line, since there is no recording to count from. */
export function trailTimeline(metadata: CapturedMetadata): Step[] {
  const lines = trailSteps(metadata);
  const first = lines[0]?.at ?? 0;
  return lines.map((line) => ({ at: line.at - first, text: line.text }));
}

/**
 * The part of a merged timeline to show in `max` lines. What the page
 * and the user did before Record go first, oldest first, so what the user
 * did on the recording isn't crowded out; then the tail. `earlier` and
 * `later` count what was left out at each end.
 */
export function shownTimeline(lines: readonly Step[], max: number): { lines: Step[]; earlier: number; later: number } {
  const beforeRecord = lines.findIndex((line) => line.at >= 0);
  const earlier = Math.max(0, Math.min(beforeRecord === -1 ? lines.length : beforeRecord, lines.length - max));
  const rest = lines.slice(earlier);
  return { lines: rest.slice(0, max), earlier, later: Math.max(0, rest.length - max) };
}

/** `m:ss`, or `-m:ss` before the recording began. */
export function signedClock(ms: number): string {
  const seconds = Math.floor(Math.abs(ms) / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return ms < 0 && seconds > 0 ? `-${time}` : time;
}

export function timelineLines(lines: readonly Step[]): string[] {
  const clocks = lines.map((line) => signedClock(line.at));
  const width = Math.max(0, ...clocks.map((c) => c.length));
  return lines.map((line, i) => `${(clocks[i] ?? "").padStart(width)}  ${line.text}`);
}
