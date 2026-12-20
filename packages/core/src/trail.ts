import type { ActionEntry, ConsoleEntry, ConsoleLevel, RequestEntry } from "@tellfix/shared";
import { textHidden } from "./comment.ts";
import { earlyErrors } from "./early.ts";
import { BODY_SCAN_MAX, redactBody, redactHeaders, redactUrl } from "./redact.ts";
import { cssPath, ownUi } from "./selector.ts";
import { stringify } from "./stringify.ts";

// The page's recent past, for a bug report: console messages and the requests
// it made, each with its time, so an agent can line them up with the replay.
//
// Watching the host's console and network means wrapping its own functions,
// so every wrapper here only watches. It calls the original first, hands back
// exactly what the original returned, and swallows any error of its own: a
// bug in here must never change or break a request or a log line. Requests
// are recorded as method, address, status and time by default (the address
// loses its secrets via `redactUrl`); headers and text bodies are only
// captured, redacted, and truncated when the host explicitly opts in.

/** How many of each the trail keeps. */
export const TRAIL_MAX = 50;
/** The longest a console message or an address is kept. */
export const TEXT_MAX = 2_000;
const URL_MAX = 500;
const ACTION_TARGET_MAX = 500;
const ACTION_LABEL_MAX = 80;
/** Back-to-back identical navigations within this window (ms) collapse into one
 *  (e.g. a hash click firing both `popstate` and `hashchange`). */
const NAV_DEDUP_WINDOW = 100;
/** Default and maximum per-request body character cap for opt-in payload capture. */
const DEFAULT_MAX_BODY_BYTES = 4_096;
const MAX_BODY_BYTES_CAP = 8_192;
/** The most a report's request payloads (headers and bodies) may add up to,
 *  in UTF-8 bytes as sent. Ingest refuses a report whose JSON passes 2 MB;
 *  this leaves the rest of the report room under it. */
export const PAYLOAD_BUDGET_BYTES = 512 * 1024;
/** The most of a response read to capture its body: as much as redaction
 *  scans, in the worst case of 4 UTF-8 bytes a character. */
const RESPONSE_READ_MAX = BODY_SCAN_MAX * 4;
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

export type PayloadCaptureMode = false | "errors" | "all";

interface RequestPayloadConfig {
  capturePayloads: PayloadCaptureMode;
  maxBodyBytes: number;
  redactHeaders?: readonly (string | RegExp)[];
}

type RequestListener = (entry: RequestEntry) => void;

interface RequestSubscription {
  listen: RequestListener;
  payload: RequestPayloadConfig;
}

const requestSubs = new Set<RequestSubscription>();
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

type RequestOutcome = { status: number } | { failed: NonNullable<RequestEntry["failed"]> };

interface ActiveRequest {
  items: Array<{ entry: RequestEntry; payload: RequestPayloadConfig }>;
  anyPayloads: boolean;
}

/** A new request starting now, handed to every active trail listener, or null
 *  when nobody listens or it isn't an HTTP(S) request. */
function startRequest(method: string, rawUrl: string): ActiveRequest | null {
  if (quiet || requestSubs.size === 0) return null;
  // as fetch and XHR resolve it: against the page's <base href>, if it has one
  const absolute = new URL(rawUrl, document.baseURI);
  if (absolute.protocol !== "http:" && absolute.protocol !== "https:") return null;
  const base: RequestEntry = {
    at: Date.now(),
    method: method.toUpperCase().slice(0, 20),
    url: redactUrl(absolute.href).slice(0, URL_MAX),
  };
  const items: ActiveRequest["items"] = [];
  let anyPayloads = false;
  for (const sub of requestSubs) {
    const entry: RequestEntry = { ...base };
    sub.listen(entry);
    items.push({ entry, payload: sub.payload });
    if (sub.payload.capturePayloads !== false) anyPayloads = true;
  }
  return { items, anyPayloads };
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

function end(entry: RequestEntry, outcome: RequestOutcome): void {
  // a clock set back mid-request would give a negative time
  entry.ms = Math.max(0, Date.now() - entry.at);
  Object.assign(entry, outcome);
}

function failure(error: unknown): NonNullable<RequestEntry["failed"]> {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "AbortError" ? "aborted" : name === "TimeoutError" ? "timeout" : "network";
}

function wantsPayload(mode: PayloadCaptureMode, outcome: RequestOutcome): boolean {
  if (mode === "all") return true;
  if (mode === "errors") return "failed" in outcome || outcome.status >= 400;
  return false;
}

function isTextContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return true;
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    mime === "" ||
    // a stream that never ends: nothing to read for a report
    (mime.startsWith("text/") && mime !== "text/event-stream") ||
    mime === "application/json" ||
    mime.endsWith("+json") ||
    mime === "application/xml" ||
    mime.endsWith("+xml") ||
    mime === "application/x-www-form-urlencoded" ||
    mime === "application/javascript" ||
    mime === "application/graphql"
  );
}

function headersToRecord(input: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  try {
    if (typeof Headers !== "undefined" && input instanceof Headers) {
      input.forEach((value, key) => {
        out[key] = value;
      });
    } else if (Array.isArray(input)) {
      for (const pair of input) {
        if (Array.isArray(pair) && pair.length >= 2) {
          out[pair[0]] = pair[1];
        }
      }
    } else if (typeof input === "object") {
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined) out[key] = String(value);
      }
    }
  } catch {
    // ignore unreadable headers
  }
  return out;
}

function parseXhrHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const line of raw.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

interface TextBody {
  text: string;
  /** The type the browser sends it with when the page sets none. */
  type?: string;
}

/** A body the page sent as text. Files, blobs, buffers, streams and multipart
 *  forms are never read. */
function extractTextBody(body: unknown): TextBody | undefined {
  if (typeof body === "string") return { text: body };
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    return { text: body.toString(), type: "application/x-www-form-urlencoded" };
  }
  return undefined;
}

/** `res`'s body as text, up to `BODY_SCAN_MAX` characters or `max` bytes,
 *  then the read is cancelled: a huge download or a stream is never
 *  buffered whole. */
async function readLimited(res: Response, max: number): Promise<string | undefined> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  try {
    while (read < max && text.length < BODY_SCAN_MAX) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      const chunk = value.byteLength > max - read ? value.subarray(0, max - read) : value;
      read += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    return text;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function headerValue(headers: Record<string, string> | undefined, target: string): string | undefined {
  if (!headers) return undefined;
  const lower = target.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function attachSyncPayloads(
  entry: RequestEntry,
  payload: RequestPayloadConfig,
  rawReqHeaders: Record<string, string> | undefined,
  rawReqBody: string | undefined,
  rawResHeaders: Record<string, string> | undefined,
  rawResBody: string | undefined,
  reqContentType: string | undefined,
  resContentType: string | undefined,
): void {
  if (rawReqHeaders && Object.keys(rawReqHeaders).length > 0) {
    const redacted = redactHeaders(rawReqHeaders, payload.redactHeaders);
    if (Object.keys(redacted).length > 0) entry.requestHeaders = redacted;
  }
  if (rawReqBody && isTextContentType(reqContentType)) {
    const redacted = redactBody(rawReqBody, payload.maxBodyBytes, reqContentType);
    if (redacted) entry.requestBody = redacted;
  }
  if (rawResHeaders && Object.keys(rawResHeaders).length > 0) {
    const redacted = redactHeaders(rawResHeaders, payload.redactHeaders);
    if (Object.keys(redacted).length > 0) entry.responseHeaders = redacted;
  }
  if (rawResBody && isTextContentType(resContentType)) {
    const redacted = redactBody(rawResBody, payload.maxBodyBytes, resContentType);
    if (redacted) entry.responseBody = redacted;
  }
}

function applyPayloads(
  active: ActiveRequest,
  outcome: RequestOutcome,
  rawReqHeaders?: Record<string, string>,
  reqBody?: TextBody,
  rawResHeaders?: Record<string, string>,
  rawResBody?: string | Promise<string | undefined>,
): void {
  const rawReqBody = reqBody?.text;
  const reqContentType = headerValue(rawReqHeaders, "content-type") ?? reqBody?.type;
  const resContentType = headerValue(rawResHeaders, "content-type");
  const syncResBody = typeof rawResBody === "string" ? rawResBody : undefined;
  const awaitingResBody: Array<{ entry: RequestEntry; payload: RequestPayloadConfig }> = [];

  for (const item of active.items) {
    const { entry, payload } = item;
    end(entry, outcome);
    if (!wantsPayload(payload.capturePayloads, outcome)) continue;
    try {
      attachSyncPayloads(
        entry,
        payload,
        rawReqHeaders,
        rawReqBody,
        rawResHeaders,
        syncResBody,
        reqContentType,
        resContentType,
      );
      if (rawResBody && typeof rawResBody !== "string") awaitingResBody.push(item);
    } catch {
      // payload capture errors must never affect the host page
    }
  }

  if (rawResBody && typeof rawResBody !== "string" && awaitingResBody.length > 0) {
    void rawResBody
      .then((text) => {
        if (!text) return;
        for (const { entry, payload } of awaitingResBody) {
          try {
            const redacted = redactBody(text, payload.maxBodyBytes, resContentType);
            if (redacted) entry.responseBody = redacted;
          } catch {
            // swallow redaction errors
          }
        }
      })
      .catch(() => {
        // swallow clone/read errors
      });
  }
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
        const active = startRequest(init?.method ?? request?.method ?? "GET", request ? request.url : String(input));
        if (active) {
          const rawReqHeaders = active.anyPayloads ? headersToRecord(init?.headers ?? request?.headers) : undefined;
          const reqBody = active.anyPayloads ? extractTextBody(init?.body) : undefined;
          result.then(
            (res) => {
              const outcome: RequestOutcome = { status: res.status };
              if (!active.anyPayloads || !active.items.some((i) => wantsPayload(i.payload.capturePayloads, outcome))) {
                for (const { entry } of active.items) end(entry, outcome);
                return;
              }
              let rawResHeaders: Record<string, string> | undefined;
              let rawResBody: Promise<string | undefined> | undefined;
              try {
                rawResHeaders = headersToRecord(res.headers);
                const contentType = headerValue(rawResHeaders, "content-type");
                if (isTextContentType(contentType) && typeof res.clone === "function") {
                  rawResBody = readLimited(res.clone(), RESPONSE_READ_MAX).catch(() => undefined);
                }
              } catch {
                // swallow clone or header read errors
              }
              applyPayloads(active, outcome, rawReqHeaders, reqBody, rawResHeaders, rawResBody);
            },
            (error: unknown) => {
              const outcome: RequestOutcome = { failed: failure(error) };
              if (!active.anyPayloads) {
                for (const { entry } of active.items) end(entry, outcome);
                return;
              }
              applyPayloads(active, outcome, rawReqHeaders, reqBody);
            },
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
    const { open, send, setRequestHeader } = proto;
    const opened = new WeakMap<XMLHttpRequest, { method: string; url: string; headers: Record<string, string> }>();
    const patchedOpen = function (this: XMLHttpRequest, ...args: unknown[]) {
      try {
        opened.set(this, { method: String(args[0]), url: String(args[1]), headers: {} });
      } catch {
        // unrecorded, not broken
      }
      return (open as (...a: unknown[]) => void).apply(this, args);
    } as typeof proto.open;
    const patchedSetRequestHeader =
      typeof setRequestHeader === "function"
        ? function (this: XMLHttpRequest, name: string, value: string) {
            try {
              const info = opened.get(this);
              if (info) info.headers[name] = value;
            } catch {
              // unrecorded, not broken
            }
            return Reflect.apply(setRequestHeader, this, [name, value]);
          }
        : undefined;
    const patchedSend = function (this: XMLHttpRequest, ...args: Parameters<typeof proto.send>) {
      try {
        const request = opened.get(this);
        const active = request ? startRequest(request.method, request.url) : null;
        if (active) {
          const rawReqHeaders = active.anyPayloads && request ? { ...request.headers } : undefined;
          const reqBody = active.anyPayloads ? extractTextBody(args[0]) : undefined;
          let failed: NonNullable<RequestEntry["failed"]> = "network";
          this.addEventListener("abort", () => (failed = "aborted"));
          this.addEventListener("timeout", () => (failed = "timeout"));
          this.addEventListener("loadend", () => {
            const outcome: RequestOutcome = this.status ? { status: this.status } : { failed };
            if (!active.anyPayloads || !active.items.some((i) => wantsPayload(i.payload.capturePayloads, outcome))) {
              for (const { entry } of active.items) end(entry, outcome);
              return;
            }
            let rawResHeaders: Record<string, string> | undefined;
            let rawResBody: string | undefined;
            try {
              if (this.status) {
                if (typeof this.getAllResponseHeaders === "function") {
                  rawResHeaders = parseXhrHeaders(this.getAllResponseHeaders());
                }
                const contentType = headerValue(rawResHeaders, "content-type");
                const isTextType = !this.responseType || this.responseType === "text";
                if (isTextType && isTextContentType(contentType) && typeof this.responseText === "string") {
                  rawResBody = this.responseText;
                }
              }
            } catch {
              // swallow response reading errors
            }
            applyPayloads(active, outcome, rawReqHeaders, reqBody, rawResHeaders, rawResBody);
          });
        }
      } catch {
        // unrecorded, not broken
      }
      return send.apply(this, args);
    };
    proto.open = patchedOpen;
    proto.send = patchedSend;
    if (patchedSetRequestHeader) proto.setRequestHeader = patchedSetRequestHeader;
    undo.push(() => {
      if (proto.open === patchedOpen) proto.open = open;
      if (proto.send === patchedSend) proto.send = send;
      if (patchedSetRequestHeader && proto.setRequestHeader === patchedSetRequestHeader) {
        proto.setRequestHeader = setRequestHeader;
      }
    });
  }

  return () => {
    for (const step of undo) step();
  };
}

/** Hear every request the page starts. `fetch` and `XMLHttpRequest` are
 *  wrapped once, however many listen, and restored when the last of them
 *  unsubscribes. */
function onRequest(listen: RequestListener, payload: RequestPayloadConfig): () => void {
  const sub: RequestSubscription = { listen, payload };
  requestSubs.add(sub);
  networkUnpatch ??= patchNetwork();
  return () => {
    requestSubs.delete(sub);
    if (requestSubs.size > 0) return;
    networkUnpatch?.();
    networkUnpatch = null;
  };
}

// --- actions -----------------------------------------------------------------

type ActionListener = (entry: ActionEntry) => void;

const INTERACTIVE = 'button, a, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"]';
const FORM_FIELD = "input, textarea, select, [contenteditable]";

const actionListeners = new Set<ActionListener>();
let actionUnpatch: (() => void) | null = null;

function emitAction(entry: ActionEntry): void {
  for (const listen of actionListeners) listen(entry);
}

function isOwnEvent(e: Event, el: Element): boolean {
  if (ownUi(el)) return true;
  if (typeof e.composedPath === "function") {
    for (const node of e.composedPath()) {
      if (node instanceof Element && ownUi(node)) return true;
    }
  }
  return false;
}

function squashWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function visibleText(el: Element, max: number): string {
  let text = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && text.length <= max; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent && !textHidden(parent)) text = squashWhitespace(`${text} ${node.textContent ?? ""}`);
  }
  return text;
}

/** Optional safe non-PII label for a non-input interactive element. Never reads
 *  form fields, contenteditable elements, or `.rr-mask`/`.rr-block` subtrees. */
function actionLabel(interactive: Element): string | undefined {
  if (textHidden(interactive)) return undefined;
  const raw =
    squashWhitespace(interactive.getAttribute("aria-label") ?? "") ||
    squashWhitespace(interactive.getAttribute("title") ?? "") ||
    visibleText(interactive, ACTION_LABEL_MAX);
  return raw ? cut(raw, ACTION_LABEL_MAX) : undefined;
}

function isFormField(el: Element): boolean {
  if (el.matches(FORM_FIELD)) return true;
  return (el as HTMLElement).isContentEditable === true;
}

function patchActions(): () => void {
  const undo: (() => void)[] = [];

  const onClick = (e: Event) => {
    try {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || isOwnEvent(e, el)) return;
      const interactive = el.closest(INTERACTIVE);
      const subject = interactive ?? el;
      const target = cssPath(subject);
      const label = interactive ? actionLabel(interactive) : undefined;
      emitAction({
        at: Date.now(),
        type: "click",
        ...(target && { target: cut(target, ACTION_TARGET_MAX) }),
        ...(label && { label }),
      });
    } catch {
      // swallow internal capture errors so host page behavior is never affected
    }
  };

  const onInput = (e: Event) => {
    try {
      const el = e.target instanceof Element ? e.target : null;
      if (!el || isOwnEvent(e, el) || !isFormField(el)) return;
      const target = cssPath(el);
      emitAction({
        at: Date.now(),
        type: "input",
        ...(target && { target: cut(target, ACTION_TARGET_MAX) }),
      });
    } catch {
      // swallow internal capture errors so host page behavior is never affected
    }
  };

  const emitNavigation = () => {
    const url = cut(redactUrl(location.href), URL_MAX);
    emitAction({ at: Date.now(), type: "navigate", url });
  };

  const onNavigate = () => {
    try {
      emitNavigation();
    } catch {
      // swallow internal capture errors
    }
  };

  if (typeof document !== "undefined") {
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    document.addEventListener("click", onClick, opts);
    document.addEventListener("input", onInput, opts);
    document.addEventListener("change", onInput, opts);
    undo.push(() => {
      document.removeEventListener("click", onClick, opts);
      document.removeEventListener("input", onInput, opts);
      document.removeEventListener("change", onInput, opts);
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("popstate", onNavigate);
    window.addEventListener("hashchange", onNavigate);
    undo.push(() => {
      window.removeEventListener("popstate", onNavigate);
      window.removeEventListener("hashchange", onNavigate);
    });
  }

  if (typeof history !== "undefined") {
    if (typeof history.pushState === "function") {
      const origPush = history.pushState;
      const patchedPush: History["pushState"] = function (this: History, ...args) {
        const result = origPush.apply(this, args);
        try {
          emitNavigation();
        } catch {
          // swallow internal capture errors
        }
        return result;
      };
      try {
        history.pushState = patchedPush;
        undo.push(() => {
          if (history.pushState === patchedPush) history.pushState = origPush;
        });
      } catch {
        // host froze history
      }
    }
    if (typeof history.replaceState === "function") {
      const origReplace = history.replaceState;
      const patchedReplace: History["replaceState"] = function (this: History, ...args) {
        const result = origReplace.apply(this, args);
        try {
          // A replaceState without a URL argument only updates history.state, not the route.
          if (args[2] !== undefined && args[2] !== null) emitNavigation();
        } catch {
          // swallow internal capture errors
        }
        return result;
      };
      try {
        history.replaceState = patchedReplace;
        undo.push(() => {
          if (history.replaceState === patchedReplace) history.replaceState = origReplace;
        });
      } catch {
        // host froze history
      }
    }
  }

  return () => {
    for (const step of undo) step();
  };
}

/** Hear clicks, form inputs/changes, and SPA route navigations. Listeners and
 *  history wrappers are installed once, however many trails listen, and
 *  restored when the last of them unsubscribes. */
function onAction(listen: ActionListener): () => void {
  actionListeners.add(listen);
  actionUnpatch ??= patchActions();
  return () => {
    actionListeners.delete(listen);
    if (actionListeners.size > 0) return;
    actionUnpatch?.();
    actionUnpatch = null;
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
  /** Keep recent user actions (clicks, form inputs, SPA route navigations).
   *  Default true. Never captures typed input values. */
  actions?: boolean;
  /** Requests to leave out: an address containing the string, or matching
   *  the pattern. */
  ignore?: readonly (string | RegExp)[];
  /** Opt-in capture of redacted request/response headers and text bodies.
   *  Default `false`: sends no headers or bodies until explicitly enabled.
   *  `"errors"` records payloads only for status 400+ or network failures;
   *  `"all"` records payloads for every request. Redaction happens here, in
   *  the page: auth and cookie headers, secret-named fields (passwords,
   *  tokens, card numbers, one-time codes) in JSON, forms and other text,
   *  and card numbers by value. Binary bodies, files and multipart forms are
   *  never read, a response is read only as far as it is kept, and a
   *  report's payloads together stay under 512 KB (the oldest that went
   *  fine are dropped first). */
  capturePayloads?: PayloadCaptureMode;
  /** Per-request text body truncation limit (characters). Default 4,096 (4 KB),
   *  capped at 8,192 (8 KB). */
  maxBodyBytes?: number;
  /** Additional header names or patterns whose values should be replaced with
   *  `"redacted"`. */
  redactHeaders?: readonly (string | RegExp)[];
}

/** What a report carries from the trail. */
export interface TrailSnapshot {
  /** Absent when the console is turned off, so a reader doesn't take "none
   *  kept" for "none logged". */
  console?: ConsoleEntry[];
  /** Absent when requests are turned off. */
  requests?: RequestEntry[];
  /** Absent when user actions are turned off. */
  actions?: ActionEntry[];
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

function cloneRequest(r: RequestEntry): RequestEntry {
  return {
    ...r,
    ...(r.requestHeaders && { requestHeaders: { ...r.requestHeaders } }),
    ...(r.responseHeaders && { responseHeaders: { ...r.responseHeaders } }),
  };
}

const PAYLOAD_FIELDS = ["requestHeaders", "responseHeaders", "requestBody", "responseBody"] as const;

/** UTF-8 bytes `value` takes in the report's JSON. */
function jsonBytes(value: unknown): number {
  const json = JSON.stringify(value) ?? "";
  return typeof TextEncoder === "function" ? new TextEncoder().encode(json).length : json.length * 3;
}

/** `requests` (copies, changed in place) with payloads taken off until they
 *  fit `PAYLOAD_BUDGET_BYTES`: the oldest that went fine first, then the
 *  oldest failures, so the report still fits under ingest's cap. The
 *  request itself (method, address, status, time) always stays. */
function fitPayloads(requests: RequestEntry[]): RequestEntry[] {
  const sizes = requests.map((r) =>
    PAYLOAD_FIELDS.some((f) => r[f] !== undefined) ? jsonBytes(PAYLOAD_FIELDS.map((f) => r[f] ?? null)) : 0,
  );
  let total = sizes.reduce((sum, n) => sum + n, 0);
  if (total <= PAYLOAD_BUDGET_BYTES) return requests;
  const failed = requests.map((r) => r.failed !== undefined || (r.status ?? 0) >= 400);
  const order = requests
    .map((_, i) => i)
    .filter((i) => (sizes[i] ?? 0) > 0)
    .sort((a, b) => Number(failed[a]) - Number(failed[b]) || a - b);
  for (const i of order) {
    if (total <= PAYLOAD_BUDGET_BYTES) break;
    const r = requests[i];
    if (!r) continue;
    for (const f of PAYLOAD_FIELDS) delete r[f];
    total -= sizes[i] ?? 0;
  }
  return requests;
}

/** Start keeping the page's console messages and requests. */
export function captureTrail({
  console: levels = "warn",
  network = true,
  actions = true,
  ignore = [],
  capturePayloads = false,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  redactHeaders: extraRedactHeaders,
}: TrailOptions = {}): Trail {
  const messages: ConsoleEntry[] = [];
  const requests: RequestEntry[] = [];
  const actionEntries: ActionEntry[] = [];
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
    const payloadConfig: RequestPayloadConfig = {
      capturePayloads,
      maxBodyBytes: Math.max(0, Math.min(maxBodyBytes, MAX_BODY_BYTES_CAP)),
      redactHeaders: extraRedactHeaders,
    };
    stops.push(
      onRequest((entry) => {
        if (ignore.some((rule) => ignores(rule, entry.url))) return;
        requests.push(entry);
        if (requests.length <= TRAIL_MAX) return;
        // Full: let go of the oldest request that went fine, since a failure
        // is the one most likely to explain the bug.
        const fine = requests.findIndex((r) => r.status !== undefined && r.status < 400);
        requests.splice(fine === -1 ? 0 : fine, 1);
      }, payloadConfig),
    );
  }

  if (actions) {
    stops.push(
      onAction((entry) => {
        const last = actionEntries.at(-1);
        // Rapid repeated input/change events on the same target within a second:
        // one entry that counts, not fifty copies.
        if (
          entry.type === "input" &&
          last?.type === "input" &&
          last.target === entry.target &&
          entry.at - last.at <= REPEAT_WINDOW
        ) {
          last.repeats = (last.repeats ?? 1) + 1;
          return;
        }
        // A hash click can fire both popstate and hashchange for the same URL.
        if (
          entry.type === "navigate" &&
          last?.type === "navigate" &&
          last.url === entry.url &&
          entry.at - last.at <= NAV_DEDUP_WINDOW
        ) {
          return;
        }
        actionEntries.push(entry);
        if (actionEntries.length > TRAIL_MAX) actionEntries.shift();
      }),
    );
  }

  const hold = (until = Date.now()) => {
    // Console lines and actions are copied now: a later repeat isn't part of
    // what was held. Requests are kept by reference, so a status that arrives
    // later still lands; their copies are made when the snapshot is read.
    const logged = levels ? messages.filter((m) => m.at <= until).map((m) => ({ ...m })) : undefined;
    const made = network ? requests.filter((r) => r.at <= until) : undefined;
    const did = actions ? actionEntries.filter((a) => a.at <= until).map((a) => ({ ...a })) : undefined;
    return (): TrailSnapshot => ({
      ...(logged && { console: logged.map((m) => ({ ...m })) }),
      ...(made && { requests: fitPayloads(made.map(cloneRequest)) }),
      ...(did && { actions: did.map((a) => ({ ...a })) }),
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
