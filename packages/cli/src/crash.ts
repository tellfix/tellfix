import type { CrashKind, CrashSummary } from "@tellfix/shared";

import { oneLine } from "./format.ts";

// A crash from a native app, as text: what kind, when, the system's reason
// and the first lines of the stack. The CLI, the MCP server, tickets and the
// dashboard all say it this way. Like steps.ts, nothing here needs Node.

const KIND: Record<CrashKind, string> = {
  crash: "Crash",
  anr: "ANR (the app stopped responding and Android closed it)",
  hang: "Hang (the app stopped responding)",
};

/** `Crash`, `ANR (...)`, `Hang (...)`. */
export function crashKindLabel(kind: CrashKind): string {
  return KIND[kind] ?? "Crash";
}

/** `40 s`, `12 min`, `3 h 5 min`, `2 days`: how long before the report. */
export function agoText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

/** The crash's one-line headline: `java.lang.IllegalStateException: ...`, or
 *  the reason when there's no exception. */
export function crashHeadline(crash: Pick<CrashSummary, "reason" | "exception" | "signal">): string {
  return oneLine([crash.exception || crash.reason, crash.signal].filter(Boolean).join(" "), 200);
}

/** `Label: value` pairs for a crash, in reading order. */
export function crashFields(crash: CrashSummary): Array<readonly [string, string | undefined]> {
  return [
    ["Kind", crashKindLabel(crash.kind)],
    ["When", `${agoText(crash.at)} before the report`],
    ["Reason", oneLine(crash.reason, 500)],
    ["Exception", crash.exception && oneLine(crash.exception, 500)],
    ["Signal", crash.signal],
    ["Version", `${crash.appVersion} (${crash.build})`],
  ];
}

/** What to say about the stack's head: how much of it this is. */
export function stackNote(crash: CrashSummary): string {
  const shown = crash.stackHead ? (crash.stackHead.match(/\n/g)?.length ?? 0) + 1 : 0;
  const whole =
    shown < crash.stackLines ? `the first ${shown} of ${crash.stackLines} lines` : `${crash.stackLines} lines`;
  return `${whole}, raw: unsymbolicated on iOS, possibly obfuscated on Android`;
}

/** The crash as indented lines under a heading, for a report read as text.
 *  `whole` says where the full stack is (a saved file or a link). */
export function crashLines(crash: CrashSummary, whole?: string): string[] {
  const rows = crashFields(crash).filter((row): row is readonly [string, string] => Boolean(row[1]));
  const width = Math.max(...rows.map(([label]) => label.length)) + 1;
  const lines = [
    `${crashKindLabel(crash.kind).split(" ")[0]} (the app's last exit, recorded by the system):`,
    ...rows.map(([label, value]) => `  ${`${label}:`.padEnd(width)}  ${value}`),
  ];
  if (crash.stackHead) {
    lines.push(`  Stack (${stackNote(crash)}${whole ? `; all of it: ${whole}` : ""}):`);
    for (const line of crash.stackHead.split("\n")) lines.push(`    ${line}`.trimEnd());
  }
  return lines;
}
