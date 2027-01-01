import type { ActionEntry, ConsoleEntry, ConsoleLevel, RequestEntry } from "@tellfix/shared";
import { elementWords } from "./comment.ts";
import { earlyErrors } from "./early.ts";
import type { PrivacyOptions } from "./privacy.ts";
import { BODY_SCAN_MAX, redactBody, redactHeaders, redactSecrets, redactUrl } from "./redact.ts";
import { closestAcross, cssPath, ownUi, shadowHost } from "./selector.ts";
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
/** A line logged, or a control clicked, again within this long (ms) of its
 *  first time counts as a repeat of it rather than a new entry. */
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

/** `address` is the request's own, before its secrets are taken out: only to
 *  match a host's `ignore` rules, never kept. */
type RequestListener = (entry: RequestEntry, address: string) => void;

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
    sub.listen(entry, absolute.href);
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

/** A console line as a report keeps it: without its secrets, then cut. It is
 *  read a little past the cut, so a token there isn't kept in half. */
export function logText(raw: string): string {
  return cut(redactSecrets(cut(raw, TEXT_MAX * 2)), TEXT_MAX);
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

/** Something the user did, before a trail makes an entry of it. */
interface Action {
  entry: ActionEntry;
  /** The control clicked. Each trail names it by its own masking rules. */
  control?: Element;
}

type ActionListener = (action: Action) => void;

const INTERACTIVE = 'button, a, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"]';
const FORM_FIELD = "input, textarea, select, [contenteditable]";

const actionListeners = new Set<ActionListener>();
let actionUnpatch: (() => void) | null = null;

function emitAction(action: Action): void {
  for (const listen of actionListeners) listen(action);
}

/** The page's own element an event happened on, inside web components too;
 *  null for Tellfix's own UI. */
function eventElement(e: Event): Element | null {
  // Heard on the document, `target` is only the outermost component.
  const el = e.composedPath?.()[0] ?? e.target;
  return el instanceof Element && !ownUi(el) ? el : null;
}

/** `cssPath`, from the page down through each shadow root. */
function actionTarget(el: Element): { target?: string } {
  const paths: string[] = [];
  for (let node: Element | null = el; node; node = shadowHost(node)) paths.unshift(cssPath(node) ?? "");
  const target = paths.filter(Boolean).join(" >> ");
  return target ? { target: cut(target, ACTION_TARGET_MAX) } : {};
}

/** The part of an address that says which page of the app it is: its path,
 *  and a hash a router reads as one (`#/settings`). */
function routeOf(href: string): string {
  const url = new URL(href);
  return `${url.origin}${url.pathname}${/^#!?\//.test(url.hash) ? url.hash.replace(/\?.*/, "") : ""}`;
}

function patchActions(): () => void {
  const undo: (() => void)[] = [];

  // Every handler only watches: an error of ours never reaches the page.
  const quietly =
    <A extends unknown[]>(watch: (...args: A) => void) =>
    (...args: A) => {
      try {
        watch(...args);
      } catch {
        // unrecorded, not broken
      }
    };

  const onClick = quietly((e: Event) => {
    const el = eventElement(e);
    if (!el) return;
    const control = closestAcross(el, INTERACTIVE) ?? undefined;
    emitAction({ entry: { at: Date.now(), type: "click", ...actionTarget(control ?? el) }, control });
  });

  // Typing sends an event a key: the field's path is worked out once.
  let field: { el: Element; path: { target?: string } } | undefined;
  const onInput = quietly((e: Event) => {
    const el = eventElement(e);
    if (!el || !(el.matches(FORM_FIELD) || (el as HTMLElement).isContentEditable === true)) return;
    if (field?.el !== el) field = { el, path: actionTarget(el) };
    emitAction({ entry: { at: Date.now(), type: "input", ...field.path } });
  });

  let seen = location.href;
  /** The address may have changed. `replaced`: through `replaceState`, which
   *  apps also call to keep a search box, a filter or the scroll position in
   *  the address; only a new route counts as going somewhere then. */
  const navigated = quietly((replaced: boolean) => {
    const before = seen;
    seen = location.href;
    if (seen === before || (replaced && routeOf(seen) === routeOf(before))) return;
    emitAction({ entry: { at: Date.now(), type: "navigate", url: cut(redactUrl(seen), URL_MAX) } });
  });
  const onNavigate = () => navigated(false);

  const opts: AddEventListenerOptions = { capture: true, passive: true };
  document.addEventListener("click", onClick, opts);
  document.addEventListener("input", onInput, opts);
  document.addEventListener("change", onInput, opts);
  window.addEventListener("popstate", onNavigate);
  window.addEventListener("hashchange", onNavigate);
  undo.push(() => {
    document.removeEventListener("click", onClick, opts);
    document.removeEventListener("input", onInput, opts);
    document.removeEventListener("change", onInput, opts);
    window.removeEventListener("popstate", onNavigate);
    window.removeEventListener("hashchange", onNavigate);
  });

  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    const patched: History["pushState"] = function (this: History, ...args) {
      original.apply(this, args);
      navigated(method === "replaceState");
    };
    try {
      history[method] = patched;
      undo.push(() => {
        if (history[method] === patched) history[method] = original;
      });
    } catch {
      // host froze history
    }
  }

  return () => {
    for (const step of undo) step();
  };
}

/** Hear clicks, typing in form fields, and moves between an app's pages.
 *  Listeners and history wrappers are installed once, however many trails
 *  listen, and restored when the last of them unsubscribes. */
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
  /** Keep what the user did: what they clicked, the fields they typed in and
   *  the pages of the app they went to. Default true. What they typed, and
   *  how much, is never kept. */
  actions?: boolean;
  /** The text a click's label leaves out, as in recordings. `createTellfix`
   *  passes its own `privacy` on; give it to a trail you start yourself. */
  privacy?: PrivacyOptions;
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

/** The page's recent console messages, requests and user actions, kept from the moment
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

/** Start keeping the page's console messages, requests and user actions. */
export function captureTrail({
  console: levels = "warn",
  network = true,
  actions = true,
  privacy = {},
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
      const text = logText(raw);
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
      onRequest((entry, address) => {
        if (ignore.some((rule) => ignores(rule, address) || ignores(rule, entry.url))) return;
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
      onAction(({ entry, control }) => {
        const words = control && elementWords(control, privacy, ACTION_LABEL_MAX);
        const label = words ? cut(words, ACTION_LABEL_MAX) : undefined;
        const last = actionEntries.at(-1);
        if (last && last.type === entry.type && last.target === entry.target) {
          // Typing in one field is one entry, however long it goes on. It
          // isn't counted: the count would give a password's length away.
          if (entry.type === "input") return;
          // A control clicked over and over is one entry that counts.
          if (entry.type === "click" && last.label === label && entry.at - last.at <= REPEAT_WINDOW) {
            last.repeats = (last.repeats ?? 1) + 1;
            return;
          }
        }
        // Each trail's own copy, since it may go on to count repeats in it.
        actionEntries.push({ ...entry, ...(label && { label }) });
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
