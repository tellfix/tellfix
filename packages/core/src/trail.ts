import type { ConsoleEntry, ConsoleLevel, RequestEntry } from "@tellfix/shared";
import { earlyErrors } from "./early.ts";
import { redactUrl } from "./redact.ts";
import { stringify } from "./stringify.ts";

// The page's recent past, for a bug report: console messages and the requests
// it made, each with its time, so an agent can line them up with the replay.
//
// Watching the host's console and network means wrapping its own functions,
// so every wrapper here only watches. It calls the original first, hands back
// exactly what the original returned, and swallows any error of its own: a
// bug in here must never change or break a request or a log line. Requests
// are recorded as method, address, status and time, never their headers or
// bodies, and the address loses its secrets (`redactUrl`).

/** How many of each the trail keeps. */
export const TRAIL_MAX = 50;
/** The longest a console message or an address is kept. */
export const TEXT_MAX = 2_000;
const URL_MAX = 500;
/** A line logged again within this long (ms) of its first time counts as a
 *  repeat of it rather than a new line. */
const REPEAT_WINDOW = 1_000;

// --- console -----------------------------------------------------------------

type ConsoleListener = (level: ConsoleLevel, text: string) => void;

const LEVELS: readonly ConsoleLevel[] = ["error", "warn", "info", "log", "debug"];
const consoleListeners = new Map<ConsoleLevel, Set<ConsoleListener>>();
const consoleUnpatch = new Map<ConsoleLevel, () => void>();

function patchConsole(level: ConsoleLevel): () => void {
  const original = console[level];
  const patched = (...args: unknown[]) => {
    // The host's log line comes first; capturing it must never be able to stop it.
    original.apply(console, args);
    try {
      emitConsole(level, args.map(stringify).join(" "));
    } catch {
      // A value we couldn't read is a missed entry, not the host's problem.
    }
  };
  console[level] = patched;

  // Uncaught errors and rejections never pass through console.error, but
  // they are what a bug report most needs.
  const onError = (e: ErrorEvent) => emitConsole("error", e.message);
  const onRejection = (e: PromiseRejectionEvent) => emitConsole("error", `Unhandled rejection: ${stringify(e.reason)}`);
  if (level === "error") {
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
  }
  return () => {
    // Someone else may have wrapped it after us; only unwind our own.
    if (console[level] === patched) console[level] = original;
    if (level === "error") {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    }
  };
}

function emitConsole(level: ConsoleLevel, text: string): void {
  for (const listen of consoleListeners.get(level) ?? []) listen(level, text);
}

/** Hear `levels` of the host's console (uncaught errors and rejections come
 *  as `error`). A level's method is patched once, however many listen, and
 *  restored when the last of them unsubscribes. */
export function onConsole(levels: readonly ConsoleLevel[], listen: ConsoleListener): () => void {
  for (const level of levels) {
    let listeners = consoleListeners.get(level);
    if (!listeners) consoleListeners.set(level, (listeners = new Set()));
    listeners.add(listen);
    if (!consoleUnpatch.has(level)) consoleUnpatch.set(level, patchConsole(level));
  }
  return () => {
    for (const level of levels) {
      const listeners = consoleListeners.get(level);
      listeners?.delete(listen);
      if (listeners?.size) continue;
      consoleUnpatch.get(level)?.();
      consoleUnpatch.delete(level);
    }
  };
}

// --- network -----------------------------------------------------------------

type RequestListener = (entry: RequestEntry) => void;

const requestListeners = new Set<RequestListener>();
let networkUnpatch: (() => void) | null = null;
/** Set while Tellfix sends a report itself (`untracked`). */
let quiet = false;

/** Run `send` without the trail seeing the requests it starts right away:
 *  the widget's own upload is not part of the page's story. */
export function untracked<T>(send: () => T): T {
  quiet = true;
  try {
    return send();
  } finally {
    quiet = false;
  }
}

/** A new entry for a request starting now, shown to every listener, or null
 *  when nobody listens or it isn't a network request. Listeners keep the same
 *  object, so `end` fills in the status where they all see it. */
function startRequest(method: string, rawUrl: string): RequestEntry | null {
  if (quiet || requestListeners.size === 0) return null;
  // as fetch and XHR resolve it: against the page's <base href>, if it has one
  const absolute = new URL(rawUrl, document.baseURI);
  if (absolute.protocol !== "http:" && absolute.protocol !== "https:") return null;
  const entry: RequestEntry = {
    at: Date.now(),
    method: method.toUpperCase().slice(0, 20),
    url: redactUrl(absolute.href).slice(0, URL_MAX),
  };
  for (const listen of requestListeners) listen(entry);
  return entry;
}

/** Whether an `ignore` rule matches the address. A /g or /y pattern keeps
 *  its place between calls, so it starts from the beginning each time. */
function ignores(rule: string | RegExp, url: string): boolean {
  if (typeof rule === "string") return url.includes(rule);
  rule.lastIndex = 0;
  return rule.test(url);
}

/** `text` cut to `max` UTF-16 units, without splitting an emoji: half a pair
 *  is text a database's JSON rejects. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

function end(entry: RequestEntry, outcome: { status: number } | { failed: NonNullable<RequestEntry["failed"]> }): void {
  // a clock set back mid-request would give a negative time
  entry.ms = Math.max(0, Date.now() - entry.at);
  Object.assign(entry, outcome);
}

function failure(error: unknown): NonNullable<RequestEntry["failed"]> {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "AbortError" ? "aborted" : name === "TimeoutError" ? "timeout" : "network";
}

function patchNetwork(): () => void {
  const undo: (() => void)[] = [];

  if (typeof window.fetch === "function") {
    const original = window.fetch;
    const patched = function (this: unknown, ...args: Parameters<typeof fetch>) {
      const result = original.apply(this, args);
      try {
        const [input, init] = args;
        const request = typeof Request !== "undefined" && input instanceof Request ? input : null;
        const entry = startRequest(init?.method ?? request?.method ?? "GET", request ? request.url : String(input));
        if (entry) {
          result.then(
            (res) => end(entry, { status: res.status }),
            (error: unknown) => end(entry, { failed: failure(error) }),
          );
        }
      } catch {
        // an address we couldn't read: the request goes on, unrecorded
      }
      return result;
    } as typeof fetch;
    window.fetch = patched;
    undo.push(() => {
      if (window.fetch === patched) window.fetch = original;
    });
  }

  if (typeof XMLHttpRequest === "function") {
    const proto = XMLHttpRequest.prototype;
    const { open, send } = proto;
    const opened = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
    const patchedOpen = function (this: XMLHttpRequest, ...args: unknown[]) {
      try {
        opened.set(this, { method: String(args[0]), url: String(args[1]) });
      } catch {
        // unrecorded, not broken
      }
      return (open as (...a: unknown[]) => void).apply(this, args);
    } as typeof proto.open;
    const patchedSend = function (this: XMLHttpRequest, ...args: Parameters<typeof proto.send>) {
      try {
        const request = opened.get(this);
        const entry = request ? startRequest(request.method, request.url) : null;
        if (entry) {
          let failed: NonNullable<RequestEntry["failed"]> = "network";
          this.addEventListener("abort", () => (failed = "aborted"));
          this.addEventListener("timeout", () => (failed = "timeout"));
          this.addEventListener("loadend", () => end(entry, this.status ? { status: this.status } : { failed }));
        }
      } catch {
        // unrecorded, not broken
      }
      return send.apply(this, args);
    };
    proto.open = patchedOpen;
    proto.send = patchedSend;
    undo.push(() => {
      if (proto.open === patchedOpen) proto.open = open;
      if (proto.send === patchedSend) proto.send = send;
    });
  }

  return () => {
    for (const step of undo) step();
  };
}

/** Hear every request the page starts. `fetch` and `XMLHttpRequest` are
 *  wrapped once, however many listen, and restored when the last of them
 *  unsubscribes. */
function onRequest(listen: RequestListener): () => void {
  requestListeners.add(listen);
  networkUnpatch ??= patchNetwork();
  return () => {
    requestListeners.delete(listen);
    if (requestListeners.size > 0) return;
    networkUnpatch?.();
    networkUnpatch = null;
  };
}

// --- the trail -----------------------------------------------------------------

export interface TrailOptions {
  /** Which console messages to keep: errors and warnings (`"warn"`, the
   *  default), every level (`"all"`), or none (`false`). `console.log` is
   *  where apps dump user data, which is why it is off unless asked for. */
  console?: "warn" | "all" | false;
  /** Keep the requests the page makes (method, address, status, time).
   *  Default true. */
  network?: boolean;
  /** Requests to leave out: an address containing the string, or matching
   *  the pattern. */
  ignore?: readonly (string | RegExp)[];
}

/** What a report carries from the trail. */
export interface TrailSnapshot {
  /** Absent when the console is turned off, so a reader doesn't take "none
   *  kept" for "none logged". */
  console?: ConsoleEntry[];
  /** Absent when requests are turned off. */
  requests?: RequestEntry[];
}

/** The page's recent console messages and requests, kept from the moment
 *  `captureTrail()` is called. */
export interface Trail {
  /** What happened up to `until` (epoch ms, default now), oldest first. */
  snapshot(until?: number): TrailSnapshot;
  /** Keep what happened up to `until` (default now) aside, so what comes
   *  after can't push it out of the buffer; the result reads it as a
   *  snapshot later, with the status of a request still running at `until`
   *  filled in once it ends. */
  hold(until?: number): () => TrailSnapshot;
  /** Stop listening. The last trail to stop puts the host's functions back. */
  stop(): void;
}

/** Start keeping the page's console messages and requests. */
export function captureTrail({ console: levels = "warn", network = true, ignore = [] }: TrailOptions = {}): Trail {
  const messages: ConsoleEntry[] = [];
  const requests: RequestEntry[] = [];
  const stops: (() => void)[] = [];

  if (levels) {
    const heard: readonly ConsoleLevel[] = levels === "all" ? LEVELS : ["error", "warn"];
    const keep = (level: ConsoleLevel, raw: string, now: number) => {
      const text = cut(raw, TEXT_MAX);
      const last = messages.at(-1);
      // The same line again within a second (a retry loop, a render loop):
      // one entry that counts, not fifty copies. Later than that it is news
      // again and gets its own time, so a timeline shows it where it
      // happened, and a loop that runs for minutes gets a line a second.
      if (last && last.level === level && last.text === text && now - last.at <= REPEAT_WINDOW) {
        last.repeats = (last.repeats ?? 1) + 1;
        return;
      }
      messages.push({ at: now, level, text });
      if (messages.length <= TRAIL_MAX) return;
      // Full: let go of the oldest copy of a line that comes again later,
      // so a line logged once (often the one that explains the bug) isn't
      // pushed out by one that keeps coming back.
      const key = (m: ConsoleEntry) => `${m.level}\n${m.text}`;
      const lastAt = new Map(messages.map((m, i) => [key(m), i]));
      const repeated = messages.findIndex((m, i) => (lastAt.get(key(m)) ?? i) > i);
      messages.splice(repeated === -1 ? 0 : repeated, 1);
    };
    // What the page logged before Tellfix arrived (the <head> snippet,
    // early.ts) comes first, read before the console is patched so no line
    // is both in that buffer and heard live.
    for (const { at, text } of earlyErrors()) keep("error", text, at);
    stops.push(onConsole(heard, (level, raw) => keep(level, raw, Date.now())));
  }

  if (network) {
    stops.push(
      onRequest((entry) => {
        if (ignore.some((rule) => ignores(rule, entry.url))) return;
        requests.push(entry);
        if (requests.length <= TRAIL_MAX) return;
        // Full: let go of the oldest request that went fine, since a failure
        // is the one most likely to explain the bug.
        const fine = requests.findIndex((r) => r.status !== undefined && r.status < 400);
        requests.splice(fine === -1 ? 0 : fine, 1);
      }),
    );
  }

  const hold = (until = Date.now()) => {
    // Console lines are copied now: a later repeat isn't part of what was
    // held. Requests are kept by reference, so a status that arrives later
    // still lands; their copies are made when the snapshot is read.
    const logged = levels ? messages.filter((m) => m.at <= until).map((m) => ({ ...m })) : undefined;
    const made = network ? requests.filter((r) => r.at <= until) : undefined;
    return (): TrailSnapshot => ({
      ...(logged && { console: logged.map((m) => ({ ...m })) }),
      ...(made && { requests: made.map((r) => ({ ...r })) }),
    });
  };

  return {
    snapshot: (until) => hold(until)(),
    hold,
    stop() {
      for (const stop of stops.splice(0)) stop();
    },
  };
}
