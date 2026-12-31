import type { Identity, ReportField, WidgetAccess } from "@tellfix/shared";
import type { ScreenshotOptions } from "./capture.ts";
import type { FixedReports } from "./fixed.ts";
import { createDraft, type BeforeSend, type Draft, type DraftOptions } from "./draft.ts";
import { defaultCaptureLoader, preloadCapture, type CaptureLoader } from "./loader.ts";
import { captureErrors, captureSlowInteractions, type ErrorLog, type SlowInteractionLog } from "./metadata.ts";
import { captureTrail, type Trail, type TrailOptions } from "./trail.ts";
import type { PrivacyOptions } from "./privacy.ts";
import { startReplayBuffer, type ReplayBuffer, type ReplayBufferOptions } from "./replay-buffer.ts";
import { canSessionRecord, type RecordingOptions } from "./session.ts";
import { readSentry, sendSentryFeedback, type SentrySource } from "./sentry.ts";
import { SHOW_WIDGET, type SubmitResult, type Transport } from "./transport.ts";

export interface TellfixOptions {
  /** Where finished reports go. */
  transport: Transport;
  /** Who is filing. Can be set later with `identify()`. */
  identity?: Identity;
  /** Your app's own details for every report (clinic, plan, ...). Can be set
   *  later with `setFields()`. */
  fields?: ReportField[];
  /** Hold back more of the page: mask text in recordings, cover it in
   *  screenshots. All off by default. */
  privacy?: PrivacyOptions;
  /** Collect the page's console errors and uncaught exceptions for bug
   *  reports. Default true. With false, `console.error` is never patched and
   *  reports carry an empty list. Or a log from `captureErrors()` started
   *  earlier, to keep what was logged before the engine was created; the
   *  engine then owns it and stops it on `destroy()`. */
  consoleErrors?: boolean | ErrorLog;
  /** Keep the page's recent console messages (errors and warnings, unless
   *  asked for every level) and the requests it makes (method, address,
   *  status and time; headers and text bodies only when `capturePayloads` is
   *  opted in), and what the user clicked, typed in and went to (never what
   *  they typed), each with its time, for bug reports. Default true. False
   *  keeps none of it; `consoleErrors: false` leaves the console alone here too. Or a
   *  trail from `captureTrail()` started earlier; the engine then owns it and
   *  stops it on `destroy()`. */
  trail?: boolean | TrailOptions | Trail;
  /** Keep the last 10 clicks and key presses the page took 200 ms or more to
   *  answer (what kind, on which element, how long), for bug reports.
   *  Default true; browsers that can't time them (Safari) keep none. Or a log
   *  from `captureSlowInteractions()` started earlier; the engine then owns
   *  it and stops it on `destroy()`. */
  slowInteractions?: boolean | SlowInteractionLog;
  /** Where a bug report's Sentry ids (last error event, replay, trace) come
   *  from, read when the page is captured. Your Sentry namespace (`import *
   *  as Sentry from "@sentry/browser"`), or ids passed by hand (`{ eventId,
   *  replayId, traceId, dsn }`). Default true: `window.Sentry` when the page
   *  has one. False reads nothing. Only ids are read, never what an event
   *  holds. Can be changed later with `setSentry()`. */
  sentry?: SentrySource;
  /** Also file each report in Sentry's own User Feedback, beside the error it
   *  points at, through the Sentry SDK above. Default false: it sends the
   *  user's words to Sentry. */
  sentryFeedback?: boolean;
  /** Session recordings: whether to record narration over the mic (default
   *  yes), and extra rrweb options. */
  recording?: RecordingOptions;
  /** Let the user attach what just happened: keep the last moments of the
   *  page in memory, masked like a recording, from `startReplay()` on (our
   *  widget calls it, for visitors who can see it). `true` keeps 60 seconds;
   *  `{ windowMs, checkoutMs }` sets it, up to 120. Default false: nothing is
   *  kept, and rrweb still waits for the first recording. */
  replayBuffer?: boolean | ReplayBufferOptions;
  /** Screenshot tuning: pixel density, asset timeout, size budget. */
  screenshot?: ScreenshotOptions;
  /** How rrweb and modern-screenshot are loaded. Default `import()`, which a
   *  bundler splits into chunks of their own; supply your own to load them
   *  from somewhere else. */
  loader?: CaptureLoader;
  /** Sees every finished report before it goes to the transport, to scrub what
   *  the host may not send (console errors, the URL's query string, identity)
   *  or return null to drop it. Submit then rejects, so the UI does not claim
   *  it was sent. */
  beforeSend?: BeforeSend;
  /** Called after every successful submit. */
  onSubmitted?: (result: SubmitResult) => void;
}

/** One embedded Tellfix. Collects console errors from the moment it is
 *  created (unless `consoleErrors: false`) and hands out drafts; `destroy()`
 *  undoes all of it. */
export interface Tellfix {
  /** Who files from now on. `null` (or `undefined`) forgets them, for a
   *  sign-out, so later reports carry no identity. */
  identify(identity: Identity | null | undefined): void;
  /** Current host-supplied identity, if any. */
  getIdentity?(): Identity | undefined;
  /** Subscribe to changes made via `identify()`. */
  subscribeIdentity?(listener: () => void): () => void;
  /** Start keeping the page's last moments, until the function it returns is
   *  called (which forgets them). Several callers share one buffer, which
   *  stops with the last of them. Does nothing without `replayBuffer`. A UI
   *  calls it once the visitor may report, so nobody else is recorded. */
  startReplay?(): () => void;
  /** Whether there is something for `draft.attachReplay()` to attach. */
  hasReplay?(): boolean;
  /** The most a replay covers, in milliseconds, while the buffer runs. */
  replayWindowMs?(): number | undefined;
  /** Subscribe to changes in `hasReplay()`. */
  subscribeReplay?(listener: () => void): () => void;
  /** Replaces the details sent with every report from now on. */
  setFields(fields: ReportField[]): void;
  /** Current host-supplied report fields, if any. */
  getFields?(): ReportField[] | undefined;
  /** Subscribe to changes made via `setFields()`. */
  subscribeFields?(listener: () => void): () => void;
  /** Where Sentry ids come from from now on: your Sentry namespace, ids
   *  passed by hand, `true` for `window.Sentry`, or `false` for none. */
  setSentry(source: SentrySource): void;
  /** A new report. Throws once the instance is destroyed: its drafts would
   *  have no console-error log and nothing to cancel them. */
  draft(options?: DraftOptions): Draft;
  /** Bug reports this browser sent that have been fixed since, when the
   *  transport can tell and the project shows it; null otherwise. Never
   *  rejects. */
  fixedReports(): Promise<FixedReports | null>;
  /** Start loading the capture libraries through this instance's loader, so
   *  the first capture isn't waiting on the network. A UI calls this when it
   *  opens. */
  preloadCapture(): void;
  /** Whether a UI should show on this page view, as the transport says (a
   *  project can be for review-link visitors only); shows when it says
   *  nothing or fails. Never rejects. */
  access(): Promise<WidgetAccess>;
  /** Whether a UI should hold its launcher back until `access()` answers, as
   *  the transport says: only for a project that hid the widget last time, or
   *  has targeting rules that may.
   *  Otherwise the launcher shows at once and goes if `access()` says so. */
  holdForAccess(): boolean;
  /** Cancel every draft and stop collecting console errors. Final: after it,
   *  `draft()` throws, the other methods do nothing, and calling `destroy()`
   *  again is harmless. */
  destroy(): void;
}

export function createTellfix({
  transport,
  identity,
  fields,
  privacy,
  consoleErrors = true,
  trail: trailOption = true,
  slowInteractions = true,
  sentry = true,
  sentryFeedback = false,
  recording,
  replayBuffer: replayBufferOption = false,
  screenshot,
  loader = defaultCaptureLoader,
  beforeSend,
  onSubmitted,
}: TellfixOptions): Tellfix {
  let who = identity;
  const identityListeners = new Set<() => void>();
  let details = fields;
  const fieldsListeners = new Set<() => void>();
  let sentrySource = sentry;
  const errors = consoleErrors === true ? captureErrors() : consoleErrors || null;
  const trail = startTrail(trailOption, consoleErrors !== false, privacy);
  const slow = slowInteractions === true ? captureSlowInteractions() : slowInteractions || null;
  let replayBuffer: ReplayBuffer | null = null;
  let replayUsers = 0;
  const replayListeners = new Set<() => void>();
  const drafts = new Set<Draft>();
  let destroyed = false;
  const stopReplay = () => {
    const buffer = replayBuffer;
    // gone first: stopping tells the listeners, who ask `hasReplay()`
    replayBuffer = null;
    buffer?.stop();
  };

  return {
    identify(next) {
      if (destroyed) return;
      // What was on one user's screen is not the next one's to send.
      if (who && !sameUser(who, next)) replayBuffer?.clear();
      who = next ?? undefined;
      for (const listener of identityListeners) listener();
    },
    getIdentity() {
      return who;
    },
    subscribeIdentity(listener) {
      identityListeners.add(listener);
      return () => {
        identityListeners.delete(listener);
      };
    },
    startReplay() {
      if (destroyed || !replayBufferOption || !canSessionRecord()) return () => {};
      replayUsers += 1;
      if (!replayBuffer) {
        replayBuffer = startReplayBuffer({
          ...(typeof replayBufferOption === "object" && replayBufferOption),
          privacy,
          rrweb: recording?.rrweb,
          loader,
        });
        replayBuffer.subscribe(() => {
          for (const listener of replayListeners) listener();
        });
      }
      let using = true;
      return () => {
        if (!using) return;
        using = false;
        replayUsers -= 1;
        if (replayUsers === 0) stopReplay();
      };
    },
    hasReplay() {
      return replayBuffer?.hasEvents() ?? false;
    },
    replayWindowMs() {
      return replayBuffer?.windowMs;
    },
    subscribeReplay(listener) {
      replayListeners.add(listener);
      return () => {
        replayListeners.delete(listener);
      };
    },
    setFields(next) {
      if (destroyed) return;
      details = next;
      for (const listener of fieldsListeners) listener();
    },
    getFields() {
      return details;
    },
    subscribeFields(listener) {
      fieldsListeners.add(listener);
      return () => {
        fieldsListeners.delete(listener);
      };
    },
    setSentry(next) {
      if (!destroyed) sentrySource = next;
    },
    draft(options) {
      if (destroyed) throw new Error("This Tellfix was destroyed - create a new one");
      const draft = createDraft(
        {
          transport,
          identity: () => who,
          fields: () => details,
          consoleErrors: () => errors?.snapshot() ?? [],
          trail: (until) => trail?.hold(until),
          slowInteractions: (until) => slow?.hold(until),
          sentry: () => readSentry(sentrySource),
          ...(sentryFeedback && {
            sentryFeedback: (report, result) => sendSentryFeedback(sentrySource, report, result.id),
          }),
          privacy,
          screenshot,
          recording,
          replayBuffer: () => replayBuffer,
          loader,
          beforeSend,
          onSubmitted,
        },
        options,
      );
      drafts.add(draft);
      return draft;
    },
    async fixedReports() {
      if (destroyed || !transport.fixedReports) return null;
      try {
        return await transport.fixedReports();
      } catch {
        return null;
      }
    },
    preloadCapture() {
      if (!destroyed) preloadCapture(loader);
    },
    access() {
      if (destroyed || !transport.access) return Promise.resolve(SHOW_WIDGET);
      // A transport of the host's own that fails to answer shows the widget.
      return Promise.resolve()
        .then(() => transport.access?.() ?? SHOW_WIDGET)
        .catch(() => SHOW_WIDGET);
    },
    holdForAccess() {
      if (destroyed) return false;
      try {
        return transport.holdForAccess?.() ?? false;
      } catch {
        return false;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const draft of drafts) draft.cancel();
      drafts.clear();
      errors?.stop();
      trail?.stop();
      slow?.stop();
      stopReplay();
    },
  };
}

/** Whether two identities are one person: by id, else by email, else by name.
 *  With nothing to compare them by they are not. */
function sameUser(a: Identity, b: Identity | null | undefined): boolean {
  for (const key of ["id", "email", "name"] as const) if (a[key] && b?.[key]) return a[key] === b[key];
  return false;
}

/** The trail `option` asks for. With the console turned off (`consoleErrors:
 *  false`), a trail made here leaves it alone unless told otherwise. */
function startTrail(
  option: boolean | TrailOptions | Trail,
  console: boolean,
  privacy: PrivacyOptions | undefined,
): Trail | null {
  if (option === false) return null;
  if (option !== true && "snapshot" in option) return option;
  return captureTrail({ privacy, ...(!console && { console: false }), ...(option === true ? {} : option) });
}
