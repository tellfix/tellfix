import type {
  CapturedMetadata,
  FeedbackPayload,
  Importance,
  IssueKind,
  ProjectKey,
  Region,
  WidgetAccess,
  WidgetCopyOverrides,
  WidgetFormField,
  WidgetLocaleSetting,
} from "@tellfix/shared";
import { forgetReviewToken, rememberHold, rememberedHold, takeReviewToken } from "./review.ts";
import { fetchFixedReports, rememberReport, type FixedReports } from "./fixed.ts";
import { parseWidgetTargeting } from "./targeting.ts";
import { untracked } from "./trail.ts";

/** A finished report, as handed to a `Transport`. Core does not know about
 *  project keys or endpoints; those belong to whichever transport sends it. */
export interface Report {
  /** A bug report or a feature request. Absent means a bug. */
  kind?: IssueKind;
  /** How much a feature request matters to whoever asked. */
  importance?: Importance;
  text?: string;
  /** The area the user's marks cover - from the markup step, or the marks
   *  still in view when a recording stopped. */
  region?: Region;
  metadata: CapturedMetadata;
  screenshot?: Blob;
  /** Gzipped rrweb event log, from a recording. */
  session?: Blob;
  /** Voice note, or the mic track of a recording. */
  audio?: Blob;
  /** Supporting files attached by the reporter. */
  attachments?: File[];
}

/** What a transport reports back. `id` is whatever the receiving side assigned,
 *  if it assigned anything; `url`, when present, links to the saved report. */
export interface SubmitResult {
  id?: string;
  url?: string;
}

/** Where reports go. `tellfixTransport()` is the default; a host with its own
 *  backend supplies its own. */
export interface Transport {
  /** The draft aborts the signal on cancel so uploads and retries can stop. */
  send(report: Report, signal?: AbortSignal): Promise<SubmitResult>;
  /** Whether the widget should show on this page view, and who is reviewing
   *  when the visitor came through a review link. A transport without it
   *  always shows the widget. */
  access?(): Promise<WidgetAccess>;
  /** Whether a UI should hold its launcher back until `access()` answers.
   *  Without it, or when it says no, the launcher shows at once and goes if
   *  `access()` then says to hide it. */
  holdForAccess?(): boolean;
  /** Bug reports sent from this browser that have been fixed since, for the
   *  widget's "Fixed since you reported it" notice; null when there are
   *  none. Optional: a transport without it never shows the notice. */
  fixedReports?(): Promise<FixedReports | null>;
}

/** What a widget does when nobody says otherwise: shows. */
export const SHOW_WIDGET: WidgetAccess = { show: true, review: "none" };

/** How long the widget waits on the access check before showing anyway. */
export const ACCESS_TIMEOUT_MS = 4000;

/** Bounded retry policy for transient upload failures: the request never got
 *  an answer, or the server or a proxy in front of it failed for now. */
const MAX_UPLOAD_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 300;
/** Server errors worth sending again. 501 or 505 won't change on a retry. */
const RETRY_STATUSES = new Set([500, 502, 503, 504]);
/** A `Retry-After` longer than this isn't waited out: the error shows instead. */
const MAX_RETRY_WAIT_MS = 5000;

/** Wake early on cancel. The loop checks the signal before each attempt. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(wake, ms);
    function wake() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", wake);
      resolve();
    }
    signal?.addEventListener("abort", wake);
  });
}

/** One key per upload, sent with every attempt, so a retry after a lost
 *  answer gets the report already stored instead of filing a second one.
 *  `randomUUID` exists only in secure contexts; an http page gets the same
 *  shape from `getRandomValues`. */
function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A value, or a function that produces it at send time: tokens expire and
 *  the current clinic changes, so a static object would go stale. */
type Lazy<T> = T | (() => T);
const resolve = <T>(v: Lazy<T>): T => (typeof v === "function" ? (v as () => T)() : v);

interface TellfixTransportOptions {
  endpoint: string;
  projectKey: ProjectKey;
  /** Extra request headers, for a backend that wants a bearer token. */
  headers?: Lazy<HeadersInit>;
  /** Your own fields, sent as a `context` part (JSON) next to `json`. The
   *  Tellfix backend ignores it; your own backend can read it. */
  context?: Lazy<Record<string, unknown>>;
  /** Passed to `fetch`. Default `"same-origin"`, which sends no cookies to a
   *  Tellfix Cloud endpoint on another origin. */
  credentials?: RequestCredentials;
  /** Review links (default true): take a review link's token off the page's
   *  address and keep it for the browser session, send it with every report,
   *  and ask the backend as the widget loads whether to show it. False does
   *  none of it, and the widget always shows. */
  reviewLinks?: boolean;
}

/** The Tellfix backend's `/ingest` contract: a multipart POST with a `json`
 *  part (`FeedbackPayload`) plus one file part per attachment. */
export function tellfixTransport({
  endpoint,
  projectKey,
  headers,
  context,
  credentials = "same-origin",
  reviewLinks = true,
}: TellfixTransportOptions): Transport {
  // Taken as soon as Tellfix starts, before an app's router can rewrite the
  // address and drop it.
  let reviewToken = reviewLinks ? takeReviewToken() : null;
  // One check per page load: the next one asks again.
  let checked: Promise<WidgetAccess> | null = null;
  // A project that hid the widget last time is likely link-only still, and one
  // with targeting rules may hide it on this page: the launcher waits for this
  // page load's answer instead of flashing up. Every other project's shows at
  // once, as it did before review links.
  const hold = reviewLinks && rememberedHold(projectKey);

  return {
    async send(report, signal) {
      const payload: FeedbackPayload = {
        projectKey,
        kind: report.kind,
        importance: report.importance,
        region: report.region,
        text: report.text,
        metadata: report.metadata,
        ...(reviewToken && { reviewToken }),
      };
      const resolvedContext = context ? JSON.stringify(resolve(context)) : undefined;
      const requestHeaders = new Headers(headers ? resolve(headers) : undefined);
      requestHeaders.set("Idempotency-Key", newIdempotencyKey());
      // A fresh body per attempt: one already sent may not be readable again.
      const buildInit = (): RequestInit => {
        const fd = new FormData();
        fd.append("json", JSON.stringify(payload));
        if (resolvedContext !== undefined) fd.append("context", resolvedContext);
        if (report.screenshot) fd.append("screenshot", report.screenshot, "screenshot.png");
        if (report.session) {
          const name = report.session.type.includes("gzip") ? "session.json.gz" : "session.json";
          fd.append("session", report.session, name);
        }
        if (report.audio && report.audio.size > 0) {
          fd.append("audio", report.audio, audioFilename(report.audio.type));
        }
        if (report.attachments) {
          for (const attachment of report.attachments) {
            fd.append("attachments", attachment, attachment.name);
          }
        }
        return { method: "POST", body: fd, mode: "cors", credentials, headers: requestHeaders, signal };
      };

      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted();
        const init = buildInit();
        const backoff = INITIAL_RETRY_DELAY_MS * 2 ** attempt;
        let res: Response;
        try {
          // The upload itself isn't part of the page's story: keep it off the
          // trail, or the next report would list this one going out.
          res = await untracked(() => fetch(endpoint, init));
        } catch (err) {
          // fetch rejects with a TypeError when no answer came back at all.
          if (err instanceof TypeError && attempt < MAX_UPLOAD_RETRIES) {
            await sleep(backoff, signal);
            continue;
          }
          throw err;
        }
        if (res.status === 429) throw new RateLimitedError(await retryAfterSeconds(res));
        if (RETRY_STATUSES.has(res.status) && attempt < MAX_UPLOAD_RETRIES) {
          const asked = retryAfterHeaderMs(res);
          if (asked === null || asked <= MAX_RETRY_WAIT_MS) {
            await sleep(Math.max(backoff, asked ?? 0), signal);
            continue;
          }
        }
        if (!res.ok) {
          throw new Error(await errorMessage(res));
        }
        const data: { id?: string } = await res.json();
        if (!data.id) throw new Error("Malformed response");
        // Kept to ask about on a later visit: did it get fixed? Feature
        // requests are answered by their Feature, not one by one.
        if (report.kind !== "feature") rememberReport(projectKey, data.id);
        return { id: data.id };
      }
    },
    holdForAccess() {
      return hold;
    },
    access() {
      if (!reviewLinks) return Promise.resolve(SHOW_WIDGET);
      checked ??= checkAccess(endpoint, projectKey, reviewToken, credentials).then((answer) => {
        // A link that no longer works is forgotten: later reports go without it.
        if (answer.review === "invalid") {
          reviewToken = null;
          forgetReviewToken();
        }
        return answer;
      });
      return checked;
    },
    fixedReports: () => fetchFixedReports(endpoint, projectKey, credentials),
  };
}

/** Asks the backend whether to show the widget, giving up (and showing it)
 *  after `ACCESS_TIMEOUT_MS`. Raced against a timer of our own rather than
 *  aborted with `AbortSignal.timeout()`, which older browsers lack: a stalled
 *  request must not keep the widget hidden. Asked once per transport, so a
 *  single-page app asks again on a full page load, not on each route. */
function checkAccess(
  endpoint: string,
  projectKey: ProjectKey,
  reviewToken: string | null,
  credentials: RequestCredentials,
): Promise<WidgetAccess> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<WidgetAccess>((resolve) => {
    timer = setTimeout(() => resolve(SHOW_WIDGET), ACCESS_TIMEOUT_MS);
  });
  const asked = askAccess(endpoint, projectKey, reviewToken, credentials).then((answer) => {
    // Only an answer from the backend is remembered, not a failure to get one.
    if (answer) rememberHold(projectKey, !answer.show || answer.targeting !== undefined);
    return answer ?? SHOW_WIDGET;
  });
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

/** The question itself. The body is JSON sent as text/plain, which a browser
 *  sends cross-origin without a preflight. Null when the backend can't be
 *  asked or doesn't know the question (one from before review links), and the
 *  widget shows: the backend still refuses a report a link-only project
 *  shouldn't take. */
async function askAccess(
  endpoint: string,
  projectKey: ProjectKey,
  reviewToken: string | null,
  credentials: RequestCredentials,
): Promise<WidgetAccess | null> {
  try {
    const res = await untracked(() =>
      fetch(`${endpoint.replace(/\/+$/, "")}/access`, {
        method: "POST",
        mode: "cors",
        credentials,
        headers: { "content-type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ projectKey, ...(reviewToken && { reviewToken }) }),
      }),
    );
    if (!res.ok) return null;
    const answer: Partial<WidgetAccess> = await res.json();
    if (typeof answer.show !== "boolean") return null;
    const emailCapture =
      answer.emailCapture === "off" || answer.emailCapture === "optional" || answer.emailCapture === "required"
        ? answer.emailCapture
        : undefined;
    const nameCapture = typeof answer.nameCapture === "boolean" ? answer.nameCapture : undefined;
    const formFields = parseFormFields(answer.formFields);
    const widgetLocale = isWidgetLocaleSetting(answer.widgetLocale) ? answer.widgetLocale : undefined;
    const widgetCopy = parseWidgetCopy(answer.widgetCopy);
    const targeting = parseWidgetTargeting(answer.targeting);
    const widgetColor =
      typeof answer.widgetColor === "string" && /^#[0-9A-Fa-f]{6}$/.test(answer.widgetColor)
        ? answer.widgetColor
        : undefined;
    const widgetLauncherStyle =
      answer.widgetLauncherStyle === "circle" ||
      answer.widgetLauncherStyle === "pill" ||
      answer.widgetLauncherStyle === "tab"
        ? answer.widgetLauncherStyle
        : undefined;
    const widgetLauncherLabel =
      typeof answer.widgetLauncherLabel === "string" && answer.widgetLauncherLabel.trim().length > 0
        ? answer.widgetLauncherLabel.trim().slice(0, 24)
        : undefined;
    const widgetLogoUrl =
      typeof answer.widgetLogoUrl === "string" && answer.widgetLogoUrl.length > 0 ? answer.widgetLogoUrl : undefined;
    return {
      show: answer.show,
      review: answer.review === "valid" || answer.review === "invalid" ? answer.review : "none",
      ...(answer.reviewer && { reviewer: answer.reviewer }),
      ...(emailCapture && { emailCapture }),
      ...(nameCapture && { nameCapture }),
      ...(typeof answer.widgetBrand === "string" && { widgetBrand: answer.widgetBrand }),
      ...(formFields && formFields.length > 0 && { formFields }),
      ...(widgetLocale && { widgetLocale }),
      ...(widgetCopy && { widgetCopy }),
      ...(targeting && { targeting }),
      ...(widgetColor && { widgetColor }),
      ...(widgetLauncherStyle && { widgetLauncherStyle }),
      ...(widgetLauncherLabel && { widgetLauncherLabel }),
      ...(widgetLogoUrl && { widgetLogoUrl }),
    };
  } catch {
    return null;
  }
}

function parseFormFields(raw: unknown): WidgetFormField[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: WidgetFormField[] = [];
  for (const item of raw) {
    if (out.length >= 10 || !item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    if (typeof f.id !== "string" || !f.id.trim()) continue;
    if (typeof f.label !== "string" || !f.label.trim()) continue;
    if (f.type !== "select" && f.type !== "text" && f.type !== "textarea" && f.type !== "checkbox") continue;
    if (typeof f.required !== "boolean") continue;
    if (f.appliesTo !== "bug" && f.appliesTo !== "feature" && f.appliesTo !== "both") continue;
    const options =
      f.type === "select" && Array.isArray(f.options)
        ? f.options.filter((o): o is string => typeof o === "string" && o.trim().length > 0).slice(0, 20)
        : undefined;
    if (f.type === "select" && (!options || options.length === 0)) continue;
    const placeholder =
      (f.type === "text" || f.type === "textarea") && typeof f.placeholder === "string" && f.placeholder.trim()
        ? f.placeholder.trim()
        : undefined;
    out.push({
      id: f.id.trim(),
      label: f.label.trim().slice(0, 60),
      type: f.type,
      ...(placeholder !== undefined && { placeholder }),
      ...(options !== undefined && { options }),
      required: f.required,
      appliesTo: f.appliesTo,
    });
  }
  return out.length > 0 ? out : undefined;
}

const WIDGET_LOCALE_SETTINGS: ReadonlySet<string> = new Set(["auto", "en", "es", "fr", "de", "pt", "ja", "nl", "it"]);

function isWidgetLocaleSetting(value: unknown): value is WidgetLocaleSetting {
  return typeof value === "string" && WIDGET_LOCALE_SETTINGS.has(value);
}

const WIDGET_COPY_KEYS = ["panelTitle", "screenshotLabel", "submitLabel", "confirmationMessage"] as const;

function parseWidgetCopy(value: unknown): WidgetCopyOverrides | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const out: WidgetCopyOverrides = {};
  let hasAny = false;
  for (const key of WIDGET_COPY_KEYS) {
    const raw = record[key];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        out[key] = trimmed;
        hasAny = true;
      }
    }
  }
  return hasAny ? out : undefined;
}

/** The backend turned the report away for now: too many came from this
 *  address, or into this project, in a short time. What was being sent is
 *  fine; sending it again later works. */
export class RateLimitedError extends Error {
  /** When to try again, from the response; null when it didn't say. */
  readonly retryAfterSeconds: number | null;

  constructor(retryAfterSeconds: number | null) {
    super(`Too many reports were sent just now. Try again ${whenAgain(retryAfterSeconds)}.`);
    this.name = "RateLimitedError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function whenAgain(seconds: number | null): string {
  if (seconds === null) return "in a few minutes";
  if (seconds <= 60) return "in a minute";
  return `in ${Math.ceil(seconds / 60)} minutes`;
}

/** `Retry-After` in seconds, else the body's `retryAfter`. An HTTP-date, or
 *  nothing readable, is null. */
async function retryAfterSeconds(res: Response): Promise<number | null> {
  const seconds = (value: unknown): number | null => {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null;
  };
  const header = seconds(res.headers.get("retry-after"));
  if (header !== null) return header;
  try {
    const data: { retryAfter?: unknown } = await res.json();
    return seconds(data.retryAfter);
  } catch {
    return null;
  }
}

/** How long a 5xx's `Retry-After` header asks to wait, in ms: seconds or an
 *  HTTP date. Null when it says nothing usable. */
function retryAfterHeaderMs(res: Response): number | null {
  const value = res.headers.get("retry-after")?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

const AUDIO_EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
};

function audioFilename(mime: string): string {
  const base = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return `voice.${AUDIO_EXT[base] ?? "webm"}`;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const data: { error?: string } = await res.json();
    if (data.error) return data.error;
  } catch {
    /* non-JSON error body */
  }
  return `Upload failed (${res.status})`;
}
