import type { CapturedMetadata, ComponentInfo, Identity, PageComment, ReportField, SentryContext } from "@tellfix/shared";
import { redactUrl } from "./redact.ts";
import { earlyErrors } from "./early.ts";
import { cut, onConsole, TEXT_MAX, type TrailSnapshot } from "./trail.ts";

const MAX_ERRORS = 20;

/** A rolling buffer of the host page's recent console errors and uncaught
 *  exceptions, owned by one `createTellfix()` instance. */
export interface ErrorLog {
  /** The buffer as it stands, oldest first. */
  snapshot(): string[];
  /** Stop collecting. Removes the shared hooks once no log is left listening. */
  stop(): void;
}

/** Start collecting console errors and uncaught exceptions into a new buffer
 *  of the last `max` (default 20), starting with any the <head> snippet kept
 *  from before (`EARLY_SNIPPET`). Each is cut at 2,000 characters, as the
 *  trail cuts its lines. `console.error` is patched while any log is
 *  listening; call `stop()` when done. */
export function captureErrors({ max = MAX_ERRORS }: { max?: number } = {}): ErrorLog {
  const buffer: string[] = [];
  const push = (msg: string) => {
    buffer.push(cut(msg, TEXT_MAX));
    while (buffer.length > max) buffer.shift();
  };
  // read before the patch below, so nothing is in both
  for (const { text } of earlyErrors()) push(text);
  const stop = onConsole(["error"], (_level, msg) => push(msg));
  return {
    snapshot: () => [...buffer],
    stop,
  };
}

/** What a report's metadata carries besides the page itself. */
export interface MetadataInput {
  /** Default none; `ErrorLog.snapshot()` is the usual source. */
  consoleErrors?: string[];
  /** Default none; `Trail.snapshot()` is the usual source. */
  trail?: TrailSnapshot;
  identity?: Identity;
  fields?: ReportField[];
  /** CSS path of the element the report is about (`cssPath()`). */
  selector?: string;
  /** What a comment on the live page is about. */
  comment?: PageComment;
  /** The user asked for a coding agent to take it. Only `true` is sent. */
  forAgent?: boolean;
  /** React component of that element (`componentPath()`). */
  component?: ComponentInfo;
  /** The page's Sentry ids (`readSentry()`). */
  sentry?: SentryContext;
}

/** Snapshot of the host page (URL, title, viewport, browser) plus `input`, as
 *  a report's `metadata`. The URL loses the values of secret-looking
 *  parameters (`redactUrl`). */
export function captureMetadata({
  consoleErrors = [],
  trail,
  identity,
  fields,
  selector,
  comment,
  forAgent,
  component,
  sentry,
}: MetadataInput = {}): CapturedMetadata {
  return {
    url: redactUrl(location.href),
    title: document.title,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    devicePixelRatio: window.devicePixelRatio,
    userAgent: navigator.userAgent,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    selector,
    ...(component && { component }),
    consoleErrors,
    ...(trail?.console && { console: trail.console }),
    ...(trail?.requests && { requests: trail.requests }),
    identity,
    // An empty list says nothing; leave it out like an unset one.
    ...(fields?.length && { fields }),
    ...(comment && { comment }),
    ...(forAgent && { forAgent: true }),
    ...(sentry && { sentry }),
  };
}
