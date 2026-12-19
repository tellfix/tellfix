import type {
  CapturedMetadata,
  ComponentInfo,
  Identity,
  PageComment,
  ReportField,
  SentryContext,
  SlowInteraction,
} from "@tellfix/shared";
import { redactUrl } from "./redact.ts";
import { earlyErrors } from "./early.ts";
import { cssPath } from "./selector.ts";
import { cut, onConsole, type TrailSnapshot } from "./trail.ts";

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
 *  from before (`EARLY_SNIPPET`). `console.error` is patched while any log is
 *  listening; call `stop()` when done. */
export function captureErrors({ max = MAX_ERRORS }: { max?: number } = {}): ErrorLog {
  const buffer: string[] = [];
  const push = (msg: string) => {
    buffer.push(msg);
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

const MAX_SLOW = 10;
/** An answer this slow is one a user notices: the "needs improvement" line
 *  of Interaction to Next Paint. */
const SLOW_MS = 200;
const TARGET_MAX = 500;
/** Tellfix's own UI, and the host's buttons that open it: taking a
 *  screenshot can hold up the click that asked for it. */
const OWN_UI = "[data-tellfix],[data-tellfix-host],[data-tellfix-root],[data-tellfix-highlight]";

/** A rolling buffer of the interactions the page was slow to answer, owned
 *  by one `createTellfix()` instance. */
export interface SlowInteractionLog {
  /** The buffer as it stands, oldest first: those over by `until` (epoch ms,
   *  default now), so the click that opened Tellfix isn't one of them.
   *  Undefined where the browser can't time interactions, so a report
   *  doesn't read "none" for "unknown". */
  snapshot(until?: number): SlowInteraction[] | undefined;
  stop(): void;
}

/** Start keeping the last `max` (default 10) interactions the page took
 *  `threshold` ms (default 200) or more to answer, worst moment of each. A
 *  browser that can't time interactions (Safari) keeps none, and its
 *  snapshot is undefined. */
export function captureSlowInteractions({
  max = MAX_SLOW,
  threshold = SLOW_MS,
}: { max?: number; threshold?: number } = {}): SlowInteractionLog {
  const buffer: { id: number; entry: SlowInteraction }[] = [];
  const record = (e: PerformanceEventTiming) => {
    // Events that aren't an interaction (a mouseover) have no id.
    if (!e.interactionId || e.duration < threshold) return;
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest(OWN_UI)) return;
    const at = Math.round(performance.timeOrigin + e.startTime);
    const ms = Math.round(e.duration);
    const target = el ? cssPath(el) : undefined;
    // One interaction is several events (pointerdown, pointerup, click): it
    // is as slow as the slowest of them.
    const known = buffer.find((b) => b.id === e.interactionId)?.entry;
    if (known) {
      known.at = Math.min(known.at, at);
      known.ms = Math.max(known.ms, ms);
      if (!known.target && target) known.target = cut(target, TARGET_MAX);
      return;
    }
    const type = /^(key|input|composition)/.test(e.name) ? "keypress" : "click";
    buffer.push({
      id: e.interactionId,
      entry: { at, type, ms, ...(target && { target: cut(target, TARGET_MAX) }) },
    });
    if (buffer.length > max) buffer.shift();
  };

  let observer: PerformanceObserver | null = null;
  let supported = false;
  try {
    if (
      PerformanceObserver.supportedEntryTypes.includes("event") &&
      "interactionId" in PerformanceEventTiming.prototype
    ) {
      observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) record(e as PerformanceEventTiming);
      });
      // buffered: the slow clicks from before Tellfix started count too.
      // (durationThreshold is Event Timing's own option, not yet in lib.dom.)
      const options: PerformanceObserverInit & { durationThreshold: number } = {
        type: "event",
        durationThreshold: threshold,
        buffered: true,
      };
      observer.observe(options);
      supported = true;
    }
  } catch {
    // No PerformanceObserver, or no event timing: nothing to keep.
  }

  return {
    snapshot: (until = Infinity) =>
      supported
        ? buffer.filter(({ entry: e }) => e.at + e.ms <= until).map(({ entry }) => ({ ...entry }))
        : undefined,
    stop() {
      observer?.disconnect();
    },
  };
}

/** What a report's metadata carries besides the page itself. */
export interface MetadataInput {
  /** Default none; `ErrorLog.snapshot()` is the usual source. */
  consoleErrors?: string[];
  /** Default none; `Trail.snapshot()` is the usual source. */
  trail?: TrailSnapshot;
  /** Default absent; `SlowInteractionLog.snapshot()` is the usual source. */
  slowInteractions?: SlowInteraction[];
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
  slowInteractions,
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
    ...(slowInteractions && { slowInteractions }),
    identity,
    // An empty list says nothing; leave it out like an unset one.
    ...(fields?.length && { fields }),
    ...(comment && { comment }),
    ...(forAgent && { forAgent: true }),
    ...(sentry && { sentry }),
  };
}
