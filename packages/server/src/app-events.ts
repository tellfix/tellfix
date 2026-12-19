import { z } from "zod";
import type { CrashContext, CrashSummary } from "@tellfix/shared";

// The `events` and `crash` parts a native SDK sends (README.md, "Steps and
// crashes from native apps"). The event log is checked loosely: its envelope
// and each event's `at` and `type`, so an SDK that adds an event type, or a
// field, doesn't get its reports turned away. Readers skip what they don't
// know. A crash is checked in full: it is small, and every reader shows it.

/** Caps on the two parts. The 1 MB file caps hold the whole part; `events`
 *  caps the count so a reader never walks an unbounded list. */
export const APP_EVENT_LIMITS = {
  events: 1_000,
  type: 30,
  reason: 1_000,
  exception: 1_000,
  signal: 100,
  version: 50,
} as const;

/** One event as checked at ingest: a time and a type, the rest as sent. */
export const appEventSchema = z.looseObject({
  at: z.number().min(0),
  type: z.string().min(1).max(APP_EVENT_LIMITS.type),
});

export const appEventLogSchema = z.object({
  v: z.literal(1),
  events: z.array(appEventSchema).max(APP_EVENT_LIMITS.events),
});

/** The log with every `input` event cut to its `at`, `type` and `field`.
 *  An SDK never sends what was typed; should one send it anyway (a `text` or
 *  `value` beside the field), it is dropped here, before anything stores it,
 *  as the README promises. Other events are kept as sent. */
export function withoutTypedText<T extends { events: Array<{ at: number; type: string }> }>(log: T): T {
  return {
    ...log,
    events: log.events.map((event) => {
      if (event.type !== "input") return event;
      const { field } = event as { field?: unknown };
      return { at: event.at, type: event.type, ...(typeof field === "string" && { field }) };
    }),
  };
}

export const crashSchema = z.object({
  v: z.literal(1).optional(),
  kind: z.enum(["crash", "anr", "hang"]),
  at: z.number().min(0),
  reason: z.string().trim().min(1).max(APP_EVENT_LIMITS.reason),
  exception: z.string().trim().max(APP_EVENT_LIMITS.exception).optional(),
  signal: z.string().trim().max(APP_EVENT_LIMITS.signal).optional(),
  stack: z.string(),
  appVersion: z.string().trim().min(1).max(APP_EVENT_LIMITS.version),
  build: z.string().trim().min(1).max(APP_EVENT_LIMITS.version),
});

// Drift guard, as schema.ts has: a field CrashContext gains must be checked here.
type _Crash = (x: z.infer<typeof crashSchema>) => CrashContext;
type _CrashKeys = Exclude<keyof CrashContext, keyof z.infer<typeof crashSchema>>;
const _crashKeys: [_CrashKeys] extends [never] ? true : _CrashKeys = true;
const _crash: _Crash = (x) => x;
void _crashKeys;
void _crash;

/** How much of a stack a stored report keeps beside the file: enough for the
 *  frames that matter (the crashed thread, or an ANR's main thread, comes
 *  first), small enough for a ticket. */
export const STACK_HEAD = { lines: 30, chars: 4_000 } as const;

/** A crash as a report keeps it: its stack cut to the first lines. */
export function crashSummary(crash: CrashContext): CrashSummary {
  const { stack, ...rest } = crash;
  const lines = stack.replace(/\s+$/, "").split(/\r?\n/);
  let head = lines.slice(0, STACK_HEAD.lines).join("\n");
  if (head.length > STACK_HEAD.chars) head = head.slice(0, STACK_HEAD.chars);
  return {
    kind: rest.kind,
    at: rest.at,
    reason: rest.reason,
    ...(rest.exception && { exception: rest.exception }),
    ...(rest.signal && { signal: rest.signal }),
    appVersion: rest.appVersion,
    build: rest.build,
    stackHead: head,
    stackLines: stack.trim() ? lines.length : 0,
  };
}
