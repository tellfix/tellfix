import type { CapturedMetadata, ConsoleLevel } from "@tellfix/shared";
import { ago, duration, requestAddress, requestFailed, untrailedErrors } from "@tellfix/cli/src/timeline.ts";

// The page's trail (its console messages and requests) as the report's side
// panel lists them. The words come from the CLI's timeline, so the dashboard,
// the CLI and an agent over MCP describe a request the same way.

export interface ConsoleRow {
  level: ConsoleLevel;
  text: string;
  /** How many times the line came in a row; 1 for once. */
  repeats: number;
}

/** The console errors (red, as before the trail) and everything else the
 *  trail kept, each oldest first. An older report has only its error list. */
export function consoleRows(metadata: CapturedMetadata): { errors: ConsoleRow[]; others: ConsoleRow[] } {
  const rows = (metadata.console ?? []).map((entry) => ({
    level: entry.level,
    text: entry.text,
    repeats: entry.repeats ?? 1,
  }));
  const untrailed = untrailedErrors(metadata).map((text) => ({ level: "error" as const, text, repeats: 1 }));
  return {
    errors: [...untrailed, ...rows.filter((row) => row.level === "error")],
    others: rows.filter((row) => row.level !== "error"),
  };
}

/** "Console warnings" when that's all there is, else "Console messages". */
export function othersLabel(others: readonly ConsoleRow[]): string {
  return others.every((row) => row.level === "warn") ? "Console warnings" : "Console messages";
}

interface RequestRow {
  method: string;
  /** A path on the page's own origin, else the whole address. */
  address: string;
  /** The full address, for the row's tooltip. */
  url: string;
  /** `500`, `Failed: network`, `No response yet`. */
  outcome: string;
  /** `1.2 s`, when the request ended. */
  took?: string;
  failed: boolean;
}

/** The requests the page made, oldest first. */
export function requestRows(metadata: CapturedMetadata): RequestRow[] {
  return (metadata.requests ?? []).map((request) => ({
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
  }));
}

export interface SlowInteractionRow {
  /** `Click`, `Key press`. */
  kind: string;
  /** CSS path of the element, when the browser could still name it. */
  target?: string;
  /** `480 ms`, `1.5 s`. */
  took: string;
  /** `12 s before`, unless a clock out of step puts it after the report. */
  before?: string;
}

/** The interactions the page was slow to answer, newest first, said against
 *  `reportedAt` (an ISO time, the report's). */
export function slowInteractionRows(metadata: CapturedMetadata, reportedAt?: string): SlowInteractionRow[] {
  const reported = reportedAt ? Date.parse(reportedAt) : Number.NaN;
  return [...(metadata.slowInteractions ?? [])].reverse().map((slow) => {
    const before = Number.isNaN(reported) ? undefined : ago(reported - slow.at);
    return {
      kind: slow.type === "click" ? "Click" : "Key press",
      ...(slow.target && { target: slow.target }),
      took: duration(slow.ms),
      ...(before && { before: `${before} before` }),
    };
  });
}
