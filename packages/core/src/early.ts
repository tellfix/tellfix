import type { ConsoleEntry, ConsoleLevel, RequestEntry } from "@tellfix/shared";
import { redactUrl } from "./redact.ts";
import { stringify } from "./stringify.ts";

// Errors from before Tellfix's code is on the page.
//
// The widget hears the console from the moment its code runs; an app that
// fails while it starts up often logs its error before that. `EARLY_SNIPPET`
// is a few lines a host pastes at the top of <head> that keep those errors in
// a small buffer on `window` until the widget arrives and takes them.
//
// What the snippet may do to the host page is the same as the trail's
// wrappers (trail.ts): it only watches. `console.error` still calls the
// original with the same arguments and returns what it returned, recording
// can't throw, and the buffer stops at `EARLY_MAX` entries, so a page without
// the widget (or with an older one that never drains it) loses nothing but a
// little memory. Two event listeners, never removed, do nothing once drained.

/** Where the snippet keeps its buffer. */
export const EARLY_KEY = "__tellfixEarly";
/** The most entries the snippet keeps; later ones are dropped. */
export const EARLY_MAX = 50;

/** The inline script, without its <script> tag. ES5, so any browser the host
 *  supports parses it. Entries are `[at, kind, value]`: kind `c` holds a
 *  `console.error` call's arguments, `e` an uncaught error's message, `r` an
 *  unhandled rejection's reason. `off` stops it; `error` and `patch` are the
 *  console's own function and the snippet's wrapper, to put back. */
export const EARLY_SNIPPET =
  `!function(w,c){if(w.${EARLY_KEY})return;var q=w.${EARLY_KEY}=[],o=c.error,` +
  `a=function(k,v){q.off||q.length>=${EARLY_MAX}||q.push([Date.now(),k,v])};` +
  `q.error=o;c.error=q.patch=function(){try{a("c",[].slice.call(arguments))}catch(e){}return o.apply(c,arguments)};` +
  `w.addEventListener("error",function(e){a("e",e.message)});` +
  `w.addEventListener("unhandledrejection",function(e){a("r",e.reason)})}(window,console)`;

/** The snippet's SHA-256, as a Content Security Policy source: a page whose
 *  `script-src` blocks inline scripts allows the snippet by adding this, if
 *  the snippet is pasted exactly as given. early.test.ts holds it to the
 *  snippet. */
export const EARLY_SNIPPET_HASH = "'sha256-twWabJucWBJ8AVtzLisRFZuoZep72m8pFWf91TQbbMk='";

/** One error from before the widget, as the trail would have kept it. */
export interface EarlyError {
  at: number;
  text: string;
}

interface EarlyBuffer extends Array<unknown> {
  off?: unknown;
  error?: unknown;
  patch?: unknown;
}

let taken: readonly EarlyError[] | null = null;

/** The errors the snippet kept, oldest first, read once per page: the first
 *  call turns the snippet off and puts `console.error` back the way it found
 *  it (unless something wrapped it since), so what follows is heard live and
 *  nothing is heard twice. Later calls return the same list. Empty without
 *  the snippet. */
export function earlyErrors(): readonly EarlyError[] {
  if (taken) return taken;
  const errors: EarlyError[] = [];
  taken = errors;
  if (typeof window === "undefined") return errors;
  try {
    const buffer: unknown = Reflect.get(window, EARLY_KEY);
    if (!Array.isArray(buffer)) return errors;
    const q = buffer as EarlyBuffer;
    q.off = true;
    if (typeof q.error === "function" && console.error === q.patch) console.error = q.error as typeof console.error;
    for (const entry of q.splice(0)) {
      const read = readEntry(entry);
      if (read) errors.push(read);
    }
  } catch {
    // A buffer we can't read is errors we missed, not a broken page.
  }
  return errors;
}

/** One `[at, kind, value]` as the text the live trail gives the same error,
 *  or null for anything else on that window property. */
function readEntry(entry: unknown): EarlyError | null {
  if (!Array.isArray(entry)) return null;
  const [at, kind, value] = entry as unknown[];
  if (typeof at !== "number") return null;
  try {
    if (kind === "c" && Array.isArray(value)) return { at, text: value.map(stringify).join(" ") };
    if (kind === "e") return { at, text: String(value) };
    if (kind === "r") return { at, text: `Unhandled rejection: ${stringify(value)}` };
  } catch {
    // unreadable: skipped
  }
  return null;
}

/** Forget what was read, for tests that load a page again. */
export function resetEarlyErrors(): void {
  taken = null;
  takenTrail = null;
}

// --- early trail collector (browser extension opt-in document_start) ---------

/** Where the extension's document_start collector keeps its pre-click buffer. */
export const EARLY_TRAIL_KEY = "__tellfixEarlyTrail";

const EARLY_TEXT_MAX = 2_000;
const EARLY_URL_MAX = 500;
const CONSOLE_LEVELS: readonly ConsoleLevel[] = ["error", "warn", "info", "log", "debug"];
const CONSOLE_LEVEL_SET = new Set<string>(CONSOLE_LEVELS);

/** Pre-click console and network entries drained from the collector buffer. */
export interface EarlyTrail {
  console: readonly ConsoleEntry[];
  requests: readonly RequestEntry[];
}

/** In-memory buffer placed on `window[EARLY_TRAIL_KEY]` by the collector. */
export interface EarlyTrailBuffer {
  console: ConsoleEntry[];
  requests: RequestEntry[];
  stop?: () => void;
}

let takenTrail: EarlyTrail | null = null;

function cutEarly(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

function requestFailure(error: unknown): NonNullable<RequestEntry["failed"]> {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "AbortError" ? "aborted" : name === "TimeoutError" ? "timeout" : "network";
}

function makeEarlyRequest(method: string, rawUrl: string): RequestEntry | null {
  const base = typeof document !== "undefined" && document.baseURI ? document.baseURI : window.location.href;
  const absolute = new URL(rawUrl, base);
  if (absolute.protocol !== "http:" && absolute.protocol !== "https:") return null;
  return {
    at: Date.now(),
    method: method.toUpperCase().slice(0, 20),
    url: redactUrl(absolute.href).slice(0, EARLY_URL_MAX),
  };
}

/** Install a lightweight pre-click console and network collector on `window`.
 *  Runs at `document_start` in the page MAIN world on opted-in origins. Never
 *  blocks or modifies host return values, swallows its own errors, redacts
 *  URLs before storing in page memory, and caps each buffer at `EARLY_MAX`. */
export function installEarlyCollector(): () => void {
  if (typeof window === "undefined") return () => {};
  if (Reflect.has(window, EARLY_TRAIL_KEY)) {
    const existing = Reflect.get(window, EARLY_TRAIL_KEY) as EarlyTrailBuffer | undefined;
    return () => existing?.stop?.();
  }

  let stopped = false;
  const consoleEntries: ConsoleEntry[] = [];
  const requestEntries: RequestEntry[] = [];
  const undo: Array<() => void> = [];

  const pushConsole = (level: ConsoleLevel, raw: string) => {
    if (stopped) return;
    consoleEntries.push({ at: Date.now(), level, text: cutEarly(raw, EARLY_TEXT_MAX) });
    if (consoleEntries.length > EARLY_MAX) consoleEntries.shift();
  };

  const pushRequest = (entry: RequestEntry) => {
    if (stopped) return;
    requestEntries.push(entry);
    if (requestEntries.length <= EARLY_MAX) return;
    const fine = requestEntries.findIndex((r) => r.status !== undefined && r.status < 400);
    requestEntries.splice(fine === -1 ? 0 : fine, 1);
  };

  const wrapConsoleLevel = (level: ConsoleLevel) => {
    const original = console[level];
    if (typeof original !== "function") return;
    const patched = (...args: unknown[]) => {
      const result: unknown = original.apply(console, args);
      try {
        if (!stopped) pushConsole(level, args.map(stringify).join(" "));
      } catch {
        // swallow collector errors
      }
      return result;
    };
    console[level] = patched;
    undo.push(() => {
      if (console[level] === patched) console[level] = original;
    });
  };
  for (const level of CONSOLE_LEVELS) wrapConsoleLevel(level);

  const onError = (event: ErrorEvent) => {
    try {
      pushConsole("error", event.message);
    } catch {
      // swallow collector errors
    }
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    try {
      pushConsole("error", `Unhandled rejection: ${stringify(event.reason)}`);
    } catch {
      // swallow collector errors
    }
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  undo.push(() => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  });

  if (typeof window.fetch === "function") {
    const originalFetch = window.fetch;
    const patchedFetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      const result = originalFetch.apply(this, args);
      try {
        if (!stopped) {
          const [input, init] = args;
          const req = typeof Request !== "undefined" && input instanceof Request ? input : null;
          const entry = makeEarlyRequest(init?.method ?? req?.method ?? "GET", req ? req.url : String(input));
          if (entry) {
            pushRequest(entry);
            result.then(
              (res) => {
                entry.ms = Math.max(0, Date.now() - entry.at);
                entry.status = res.status;
              },
              (err: unknown) => {
                entry.ms = Math.max(0, Date.now() - entry.at);
                entry.failed = requestFailure(err);
              },
            );
          }
        }
      } catch {
        // swallow collector errors
      }
      return result;
    } as typeof fetch;
    window.fetch = patchedFetch;
    undo.push(() => {
      if (window.fetch === patchedFetch) window.fetch = originalFetch;
    });
  }

  if (typeof XMLHttpRequest === "function") {
    const proto = XMLHttpRequest.prototype;
    const { open, send } = proto;
    const opened = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
    const patchedOpen = function (this: XMLHttpRequest, ...args: unknown[]) {
      try {
        if (!stopped) opened.set(this, { method: String(args[0]), url: String(args[1]) });
      } catch {
        // swallow collector errors
      }
      return (open as (...a: unknown[]) => void).apply(this, args);
    } as typeof proto.open;
    const patchedSend = function (this: XMLHttpRequest, ...args: Parameters<typeof proto.send>) {
      try {
        if (!stopped) {
          const info = opened.get(this);
          const entry = info ? makeEarlyRequest(info.method, info.url) : null;
          if (entry) {
            pushRequest(entry);
            let failed: NonNullable<RequestEntry["failed"]> = "network";
            this.addEventListener("abort", () => {
              failed = "aborted";
            });
            this.addEventListener("timeout", () => {
              failed = "timeout";
            });
            this.addEventListener("loadend", () => {
              entry.ms = Math.max(0, Date.now() - entry.at);
              if (this.status) entry.status = this.status;
              else entry.failed = failed;
            });
          }
        }
      } catch {
        // swallow collector errors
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

  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const fn of undo.splice(0)) {
      try {
        fn();
      } catch {
        // swallow cleanup errors
      }
    }
  };

  const buffer: EarlyTrailBuffer = { console: consoleEntries, requests: requestEntries, stop };
  Reflect.set(window, EARLY_TRAIL_KEY, buffer);
  return stop;
}

function isConsoleEntry(value: unknown): value is ConsoleEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<ConsoleEntry>;
  return (
    typeof entry.at === "number" &&
    typeof entry.level === "string" &&
    CONSOLE_LEVEL_SET.has(entry.level) &&
    typeof entry.text === "string"
  );
}

function isRequestEntry(value: unknown): value is RequestEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<RequestEntry>;
  return typeof entry.at === "number" && typeof entry.method === "string" && typeof entry.url === "string";
}

/** Drain pre-click console and network entries from the extension's collector
 *  buffer once per page and unwind its wrappers so live hooks never duplicate
 *  subsequent entries. */
export function earlyTrail(): EarlyTrail {
  if (takenTrail) return takenTrail;
  const consoleOut: ConsoleEntry[] = [];
  const requestOut: RequestEntry[] = [];
  takenTrail = { console: consoleOut, requests: requestOut };
  if (typeof window === "undefined") return takenTrail;
  try {
    const raw: unknown = Reflect.get(window, EARLY_TRAIL_KEY);
    if (typeof raw !== "object" || raw === null) return takenTrail;
    const buffer = raw as Partial<EarlyTrailBuffer>;
    if (typeof buffer.stop === "function") buffer.stop();
    if (Array.isArray(buffer.console)) {
      for (const entry of buffer.console.splice(0)) {
        if (isConsoleEntry(entry)) consoleOut.push(entry);
      }
    }
    if (Array.isArray(buffer.requests)) {
      for (const entry of buffer.requests.splice(0)) {
        if (isRequestEntry(entry)) requestOut.push(entry);
      }
    }
  } catch {
    // Unreadable collector buffer is missed pre-click logs, not a broken page.
  }
  return takenTrail;
}
