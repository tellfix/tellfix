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
import { earlyErrors, earlyTrail } from "./early.ts";
import { cssPath } from "./selector.ts";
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
  for (const entry of earlyTrail().console) {
    if (entry.level === "error") push(entry.text);
  }
  const stop = onConsole(["error"], (_level, msg) => push(msg));
  return {
    snapshot: () => [...buffer],
    stop,
  };
}

const MAX_SLOW = 10;
/** The most ingest takes (`SLOW_INTERACTION_LIMITS.entries` in
 *  @tellfix/server): a larger `max` is held to it, so a report never carries
 *  more than the server keeps. */
const MAX_SLOW_SENT = 20;
/** An answer this slow is one a user notices: the "needs improvement" line
 *  of Interaction to Next Paint. */
const SLOW_MS = 200;
const TARGET_MAX = 500;
/** Tellfix's own UI, and the host's buttons that open it: taking a
 *  screenshot can hold up the click that asked for it. */
const OWN_UI = "[data-tellfix],[data-tellfix-host],[data-tellfix-root],[data-tellfix-highlight]";

/** Whether `el` is in Tellfix's own UI. The widget renders in a shadow root,
 *  which `closest()` doesn't leave, so the walk goes on from each root's
 *  host. */
function ownUi(el: Element): boolean {
  for (let node: Element | null = el; node; ) {
    if (node.closest(OWN_UI)) return true;
    const root = node.getRootNode();
    node = typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

/** A rolling buffer of the interactions the page was slow to answer, owned
 *  by one `createTellfix()` instance. */
export interface SlowInteractionLog {
  /** The buffer as it stands, oldest first: those over by `until` (epoch ms,
   *  default now), so the click that opened Tellfix isn't one of them.
   *  Undefined where the browser can't time interactions, so a report
   *  doesn't read "none" for "unknown". */
  snapshot(until?: number): SlowInteraction[] | undefined;
  /** Keeps aside those over by `until` (default now), so the interactions
   *  after it can't push them out of the buffer, and gives a reader for them.
   *  One the browser reports a moment late still lands while it's buffered. */
  hold(until?: number): () => SlowInteraction[] | undefined;
  stop(): void;
}

/** Start keeping the last `max` (default 10, at most 20) interactions the
 *  page took `threshold` ms (default 200) or more to answer, worst moment of
 *  each. A browser that can't time interactions (Safari) keeps none, and its
 *  snapshot is undefined. Each one costs a lookup in a buffer of `max`; the
 *  browser itself leaves out the faster ones. Only the element's CSS path
 *  (tag names, ids, positions) is kept, never its text. */
export function captureSlowInteractions({
  max: asked = MAX_SLOW,
  threshold = SLOW_MS,
}: {
  max?: number;
  threshold?: number;
} = {}): SlowInteractionLog {
  const max = Math.max(1, Math.min(asked, MAX_SLOW_SENT));
  const buffer: { id: number; entry: SlowInteraction }[] = [];
  const record = (e: PerformanceEventTiming) => {
    // Events that aren't an interaction (a mouseover) have no id.
    if (!e.interactionId || e.duration < threshold) return;
    const el = e.target instanceof Element ? e.target : null;
    if (el && ownUi(el)) return;
    // On the wall clock, like the trail's console lines and requests:
    // `timeOrigin` drifts from it across a laptop's sleep.
    const at = Math.round(Date.now() - (performance.now() - e.startTime));
    const ms = Math.round(e.duration);
    // One interaction is several events (pointerdown, pointerup, click): it
    // is as slow as the slowest of them.
    const known = buffer.find((b) => b.id === e.interactionId)?.entry;
    if (known) {
      known.at = Math.min(known.at, at);
      known.ms = Math.max(known.ms, ms);
      if (!known.target && el) {
        const target = cssPath(el);
        if (target) known.target = cut(target, TARGET_MAX);
      }
      return;
    }
    const target = el ? cssPath(el) : undefined;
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
    observer?.disconnect();
    observer = null;
  }

  const hold = (until = Date.now()) => {
    if (!supported) return () => undefined;
    const over = (e: SlowInteraction) => e.at + e.ms <= until;
    // Kept by reference, so a slower event of the same interaction still
    // lands; copied when read.
    const kept = buffer.map((b) => b.entry).filter(over);
    return () => {
      const late = buffer.map((b) => b.entry).filter((e) => over(e) && !kept.includes(e));
      return [...kept, ...late]
        .filter(over)
        .sort((x, y) => x.at - y.at)
        .slice(-max)
        .map((e) => ({ ...e }));
    };
  };

  return {
    snapshot: (until) => hold(until)(),
    hold,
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
