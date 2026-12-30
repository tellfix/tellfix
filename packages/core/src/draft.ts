import type {
  Identity,
  Importance,
  IssueKind,
  PageComment,
  Region,
  ReportField,
  SentryContext,
  SlowInteraction,
} from "@tellfix/shared";
import { createAnnotations, type Annotations } from "./annotate.ts";
import { pointAt, type CommentTarget, type Pointed } from "./comment.ts";
import {
  bakeMarks,
  captureFullPage,
  captureViewport,
  pageY,
  pickScreenshot,
  type Landmark,
  type ScreenshotOptions,
} from "./capture.ts";
import type { CaptureLoader } from "./loader.ts";
import { DEFAULT_COLOR, unionBounds, type Box, type Mark } from "./marks.ts";
import { captureMetadata } from "./metadata.ts";
import type { PrivacyOptions } from "./privacy.ts";
import { componentPath, cssPath, elementIn } from "./selector.ts";
import {
  gzipJson,
  startSessionRecording,
  type RecordingOptions,
  type SessionCapture,
  type SessionRecording,
} from "./session.ts";
import type { ReplayBuffer } from "./replay-buffer.ts";
import type { TrailSnapshot } from "./trail.ts";
import type { Report, SubmitResult, Transport } from "./transport.ts";

const MAX_SESSION_BYTES = 15 * 1024 * 1024;

/** What a UI needs to know about the report in progress. A new object on every
 *  change, so `useSyncExternalStore` and friends can compare by reference. */
export interface DraftState {
  /** Object URL of the latest screenshot (plain or baked), for previews. */
  screenshotUrl: string | null;
  /** Object URL of the unmarked base screenshot, for re-editing marks. */
  baseScreenshotUrl: string | null;
  /** A screenshot, or the bake of the user's marks onto it, is still rendering. */
  screenshotPending: boolean;
  /** The screenshot could not be taken. The report can still go out without it. */
  screenshotFailed: boolean;
  /** Set for a full-page screenshot, from the moment it is asked for: the
   *  page's width in CSS pixels. Marks on it are in these pixels, from the top
   *  left of the page. Null for a screenshot of the viewport. */
  pageWidth: number | null;
  /** A session recording is attached. */
  hasSession: boolean;
  /** Voice was captured during the recording. */
  hasVoice: boolean;
  /** The voice captured during the recording, for playing it back before
   *  sending. A UI makes and revokes its own object URL for it. Null when
   *  there is none, or after `clearVoice()`. */
  voice: Blob | null;
}

const EMPTY: DraftState = {
  screenshotUrl: null,
  baseScreenshotUrl: null,
  screenshotPending: false,
  screenshotFailed: false,
  pageWidth: null,
  hasSession: false,
  hasVoice: false,
  voice: null,
};

/** A session recording in progress. */
export interface Recording {
  /** Maximum duration of this recording in milliseconds. */
  maxMs: number;
  /** Settles once the page is being recorded, and rejects if the recorder
   *  could not be loaded, so the UI can say so straight away instead of
   *  ticking a clock over nothing until Stop. Ignoring it is fine. */
  ready: Promise<void>;
  /** Marks drawn into the host page while recording. rrweb records them as
   *  ordinary mutations, so they show up in the replay. The ones still in view
   *  at `stop()` also become the report's region and are baked onto its
   *  last-frame thumbnail. */
  annotations: Annotations;
  /** Whether the mic came up (the permission prompt can take a while). */
  micActive(): boolean;
  setMicMuted(muted: boolean): void;
  /** Pause the recording (countdown, DOM events, and mic). */
  pause(): void;
  /** Resume a paused recording. */
  resume(): void;
  /** Whether the recording is currently paused. */
  isPaused(): boolean;
  /** Finish the recording: attach the session and its voice to the draft and
   *  take a last-frame thumbnail. Rejects if the recording is too large or
   *  rrweb never loaded. Safe to call more than once (the cap firing as the
   *  user clicks Stop): every call gets the first call's promise. A recording
   *  that caught no events (Stop beat the recorder) attaches no session. */
  stop(): Promise<void>;
}

export interface DraftOptions {
  /** The UI's own host element, left out of screenshots and hidden when
   *  reading which page element sits under the user's marks. */
  exclude?: HTMLElement;
}

export interface CaptureScreenshotOptions {
  /** Scroll and stitch the full page instead of capturing only the visible
   *  viewport. The page scrolls while it runs, so hold off drawing on it until
   *  `screenshotPending` clears. */
  fullPage?: boolean;
}

/** One feedback report being built. Owns everything that is easy to get wrong
 *  about timing: the screenshot still rendering when the composer opens, the
 *  bake of the marks onto it, and results arriving after the user cancelled. */
export interface Draft {
  getState(): DraftState;
  subscribe(listener: () => void): () => void;
  /** Start rasterising the page now. Rendering a big page takes seconds and
   *  marking it up takes tens of them, so by the time the user is done the
   *  shot is usually waiting. */
  captureScreenshot(options?: CaptureScreenshotOptions): void;
  /** Record what the user drew. The marks' bounds become the report's region,
   *  and the marks (and optional crop) are baked onto the screenshot in the
   *  background. A cropped report carries no region, only the element: the
   *  region is a place in the whole screenshot, which is not sent. */
  markUp(marks: Mark[], crop?: Box | null): void;
  /** Drop the voice a recording caught, so the report goes out without it
   *  (or with a voice note recorded in its place). The session stays. */
  clearVoice(): void;
  /** Point the report at one thing on the live page, for a comment: an
   *  element, or a selection of its text. Its box becomes the report's region
   *  and is drawn onto the screenshot (take that first, with
   *  `captureScreenshot()`), its CSS path the selector, and its name and any
   *  quoted text go out as the report's `metadata.comment`. Returns all of
   *  that, for the UI to show and pin, or null when the target has no
   *  element. Text the masking rules hold back is never quoted or named. */
  pointAt(target: CommentTarget): Pointed | null;
  /** Start recording the page. `onAutoStop` fires at the duration cap so the
   *  UI can call `stop()`. `audio` overrides the instance's `recording.audio`
   *  for this one recording. Throws while another recording on this draft is
   *  still running or stopping: a second one would leave the first one's
   *  observers and mic running with nothing to stop them. */
  startRecording(options?: { onAutoStop?: () => void; maxMs?: number; audio?: boolean }): Recording;
  /** Attach what the replay buffer kept of the last moments (the instance's
   *  `replayBuffer`) as the draft's session, with a screenshot of the page as
   *  it is now. Rejects while a recording is running or stopping, when there
   *  is no buffer or it has nothing yet, and when the replay is too large. */
  attachReplay(): Promise<void>;
  /** Send the report. Waits for a bake in flight rather than sending the
   *  un-marked shot. Rejects if there is nothing to send, `beforeSend` drops
   *  it, or the transport fails. A feature request (`kind: "feature"`) needs
   *  text or a voice note; its screenshot is optional and its console errors
   *  are left out.
   *
   *  One report, sent once. It also rejects, without sending, while a
   *  recording is running or stopping (stop it first), while an earlier
   *  `submit` on this draft is still in flight, after one has succeeded (call
   *  `cancel()` to start the next report), and when cancelled before sending.
   *  A failed submit leaves the draft as it was, so it can be tried again. */
  submit(input: SubmitInput): Promise<SubmitResult>;
  /** Throw the report away. Late screenshots are dropped, object URLs revoked,
   *  a recording stopped and its marks removed, and any pending submit
   *  aborted. The default transport stops retries, but can't take back a
   *  request the server already received. The draft can be used again. */
  cancel(): void;
}

/** What the user said, and what kind of report it is. */
export interface SubmitInput {
  text?: string;
  audio?: Blob | null;
  /** Default `bug`. */
  kind?: IssueKind;
  /** Only sent with a feature request. */
  importance?: Importance;
  /** The user asked for a coding agent to take this report: sent as
   *  `metadata.forAgent`, which the CLI and MCP tools filter on. */
  forAgent?: boolean;
  /** Reporter email captured by the widget when the host app did not identify
   *  the visitor with an email. Never overwrites a host identity email. */
  email?: string;
  /** Reporter name captured by the widget when the host app did not identify
   *  the visitor with a name. Never overwrites a host identity name. */
  name?: string;
  /** Custom form field answers captured by the widget. Appended after
   *  host-supplied `setFields()` entries; one whose label the host already uses
   *  is sent as "Label (form)". */
  formFields?: ReportField[];
  /** Supporting files attached by the reporter. */
  attachments?: File[];
}

/** What a draft borrows from its `Tellfix` instance. */
interface DraftContext {
  transport: Transport;
  identity(): Identity | undefined;
  fields(): ReportField[] | undefined;
  consoleErrors(): string[];
  /** Holds the page's console messages and requests up to `until` (epoch ms,
   *  default now) and gives a reader for them, or undefined when the
   *  instance keeps no trail. */
  trail?(until?: number): (() => TrailSnapshot) | undefined;
  /** Holds the interactions the page was slow to answer that were over by
   *  `until` (epoch ms, default now) and gives a reader for them, or
   *  undefined when the instance keeps none. */
  slowInteractions?(until?: number): (() => SlowInteraction[] | undefined) | undefined;
  /** The page's Sentry ids right now, if it runs Sentry. */
  sentry?(): SentryContext | undefined;
  /** Called with each report the transport accepted, to file it in Sentry's
   *  User Feedback too. */
  sentryFeedback?(report: Report, result: SubmitResult): void;
  privacy?: PrivacyOptions;
  screenshot?: ScreenshotOptions;
  recording?: RecordingOptions;
  /** The buffer that is running, if any. */
  replayBuffer?: () => ReplayBuffer | null;
  loader?: CaptureLoader;
  beforeSend?: BeforeSend;
  onSubmitted?: (result: SubmitResult) => void;
}

/** Sees every report before the transport does. Return it, changed or not, to
 *  send it, or null to send nothing. */
export type BeforeSend = (report: Report) => Report | null | Promise<Report | null>;

export function createDraft(ctx: DraftContext, { exclude }: DraftOptions = {}): Draft {
  const { privacy, screenshot, recording: recordingOptions, loader } = ctx;
  const shoot = (options?: CaptureScreenshotOptions) =>
    options?.fullPage
      ? captureFullPage({
          ...screenshot,
          exclude,
          privacy,
          loader,
          signal: shooting.signal,
          onLandmark: (l) => landmarks.push(l),
        })
      : captureViewport({ ...screenshot, exclude, privacy, loader });
  const bake = (blob: Blob, marks: Mark[], crop?: Box | null) =>
    bakeMarks(blob, marks, { maxBytes: screenshot?.maxBytes, pageWidth: state.pageWidth ?? undefined, crop });
  const listeners = new Set<() => void>();
  let state = EMPTY;
  /** Stops the full-page capture under way: it scrolls the page, which a
   *  cancelled report must give back at once. */
  let shooting = new AbortController();
  const set = (patch: Partial<DraftState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  /** Bumped on every cancel. A capture started for an abandoned run can still
   *  be seconds from settling, and without this its `then` would revive a dead
   *  run's screenshot and strand an object URL nobody is looking at. */
  let run = 0;
  /** The last screenshot that landed - what a preview is already showing. */
  let shot: Blob | null = null;
  /** The freshest screenshot promise. Submit awaits this, not `shot`: leaving
   *  the markup step swaps in the bake while `shot` still holds the plain
   *  capture, and sending that would drop every mark the user drew. */
  let pending: Promise<Blob> | null = null;
  /** The unmarked capture the marks are baked onto. Every `markUp` bakes onto
   *  this, never onto an earlier bake, so marking up twice doesn't stack the
   *  first set of marks under the second. */
  let base: Promise<Blob> | null = null;
  /** The settled unmarked screenshot blob, kept so `baseScreenshotUrl` can
   *  stay alive independently of baked `screenshotUrl` replacements. */
  let baseShot: Blob | null = null;
  let session: Blob | null = null;
  let voice: Blob | null = null;
  let region: Region | null = null;
  /** How far the page was scrolled sideways for a full-page screenshot. */
  let pageLeft = 0;
  /** Elements down a full-page screenshot, and where each is on it. */
  let landmarks: Landmark[] = [];
  /** The screenshot is only part of what `region` is measured on. */
  let cropped = false;
  /** What a comment is about, once `pointAt` has been called. */
  let comment: PageComment | null = null;
  /** The recording in progress, until its `stop()` has attached the session:
   *  the handle the UI holds and the rrweb recorder behind it, which
   *  `cancel()` has to stop directly. */
  let recording: { handle: Recording; raw: SessionRecording } | null = null;
  /** One controller per submit, so cancelling never affects the next report. */
  let submitting: AbortController | null = null;
  /** The run whose report went out. It is not sent again until `cancel()`. */
  let sent: number | null = null;
  /** When the page was captured: the first screenshot, or the end of the
   *  latest recording. The trail stops here, so what the user does in the
   *  composer, and the requests the screenshot itself makes for fonts and
   *  images, don't read as part of the bug. Null until then: submit time. */
  let until: number | null = null;
  /** The trail held at `until`, so the requests the composer makes while the
   *  user writes can't push the bug's out of the buffer. */
  let held: (() => TrailSnapshot) | undefined | null = null;
  /** The page's Sentry ids at `until`, read with the trail: the last error
   *  Sentry saw before the user started reporting, not one the composer
   *  itself causes. Null until then. */
  let heldSentry: SentryContext | undefined | null = null;
  /** The slow interactions held at `until`, like the trail: the user's
   *  clicks on a janky page while they write can't push the bug's out. */
  let heldSlow: (() => SlowInteraction[] | undefined) | undefined | null = null;
  /** Hold the trail, the slow interactions and the Sentry ids as they are now. */
  const holdPage = () => {
    until = Date.now();
    held = ctx.trail?.(until);
    heldSlow = ctx.slowInteractions?.(until);
    heldSentry = readSentryIds();
  };
  const readSentryIds = (): SentryContext | undefined => {
    try {
      return ctx.sentry?.();
    } catch {
      return undefined;
    }
  };

  /** The area `marks` cover (viewport coordinates) and the element they
   *  are drawn around (`elementIn`), with its React component on a React
   *  page, or null when there are none. Blur marks are ignored when any
   *  non-blur annotation mark exists so the region centres on the bug rather
   *  than redacted content. */
  const regionOf = (marks: Mark[]): Region | null => {
    const focus = marks.filter((m) => m.kind !== "blur");
    const bounds = unionBounds(focus.length > 0 ? focus : marks);
    if (!bounds) return null;
    return pointTo(bounds);
  };

  /** `box` as a region, with the element it is drawn around. */
  const pointTo = (box: Box): Region => {
    const el = state.pageWidth === null ? elementIn(box, exclude) : elementOnPage(box);
    const component = componentPath(el);
    return { ...box, selector: cssPath(el), ...(component && { component }) };
  };

  /** The element under a box on a full-page screenshot. Only what is on screen
   *  can be looked up, so the page goes there and back between two frames.
   *  The page may have moved since (a header out of the flow while scrolled):
   *  the nearest landmark says how far. */
  const elementOnPage = (box: Box): Element | null => {
    const { scrollX, scrollY, innerHeight } = window;
    const middle = box.y + box.height / 2;
    const onFirstScreen = box.y + box.height <= innerHeight;
    const near = landmarks
      .filter((l) => l.el.isConnected)
      .sort((a, b) => Math.abs(a.y - middle) - Math.abs(b.y - middle))[0];
    const moved = () => (near ? pageY(near.el) - near.y : 0);
    window.scrollTo({
      left: pageLeft,
      top: onFirstScreen ? 0 : middle + moved() - innerHeight / 2,
      behavior: "instant",
    });
    try {
      const at = { ...box, x: box.x + pageLeft - window.scrollX, y: box.y + moved() - window.scrollY };
      return elementIn(at, exclude);
    } finally {
      window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    }
  };

  const setShot = (blob: Blob, isBase = false) => {
    shot = blob;
    if (isBase) {
      baseShot = blob;
      const oldShot = state.screenshotUrl;
      const oldBase = state.baseScreenshotUrl;
      if (oldShot) URL.revokeObjectURL(oldShot);
      if (oldBase && oldBase !== oldShot) URL.revokeObjectURL(oldBase);
      const url = URL.createObjectURL(blob);
      set({ screenshotUrl: url, baseScreenshotUrl: url });
      return;
    }
    if (blob === baseShot && state.baseScreenshotUrl) {
      if (state.screenshotUrl && state.screenshotUrl !== state.baseScreenshotUrl) {
        URL.revokeObjectURL(state.screenshotUrl);
      }
      set({ screenshotUrl: state.baseScreenshotUrl });
      return;
    }
    const oldShot = state.screenshotUrl;
    const sharedWithBase = oldShot !== null && oldShot === state.baseScreenshotUrl;
    if (oldShot) URL.revokeObjectURL(oldShot);
    const nextUrl = URL.createObjectURL(blob);
    const nextBaseUrl = sharedWithBase && baseShot ? URL.createObjectURL(baseShot) : state.baseScreenshotUrl;
    set({ screenshotUrl: nextUrl, baseScreenshotUrl: nextBaseUrl });
  };

  /** Adopt `next` as the screenshot to send. Its result only counts while it
   *  is still the freshest promise of this run: an older capture or bake that
   *  settles late must neither replace a newer shot nor flag a failure beside
   *  one. Pending clears with the freshest promise, too. */
  const track = (next: Promise<Blob>, onFail: () => void, isBase = false) => {
    const r = run;
    const current = () => run === r && pending === next;
    pending = next;
    set({ screenshotPending: true });
    next
      .then((blob) => {
        if (current()) setShot(blob, isBase);
      })
      .catch(() => {
        if (current()) onFail();
      })
      .finally(() => {
        if (current()) set({ screenshotPending: false });
      });
  };
  const failShot = () => set({ screenshotFailed: true });

  /** Build the report and hand it to the transport. */
  const send = async (
    { text, audio, kind = "bug", importance, forAgent, email, name, formFields, attachments }: SubmitInput,
    signal: AbortSignal,
  ): Promise<SubmitResult> => {
    // A sign-in during capture must not link the guest's contact fields to a new account.
    const hostIdentity = ctx.identity();
    const screenshot = await pickScreenshot(pending, shot);
    signal.throwIfAborted();
    const body = text?.trim() || undefined;
    const voiceNote = audio ?? voice ?? undefined;
    const feature = kind === "feature";
    // A bug can be shown without a word; a feature request has to be told.
    if (feature ? !body && !voiceNote : !screenshot && !session && !body && !voiceNote) {
      throw new Error(
        feature
          ? "Nothing to send - say or type what you'd like"
          : "Nothing to send - record a note or add a description",
      );
    }
    const hostEmail = hostIdentity?.email?.trim();
    const hostName = hostIdentity?.name?.trim();
    const capturedEmail = email?.trim();
    const capturedName = name?.trim();
    const addEmail = !hostEmail && capturedEmail ? { email: capturedEmail } : undefined;
    const addName = !hostName && capturedName ? { name: capturedName } : undefined;
    const identity = addEmail || addName ? { ...hostIdentity, ...addEmail, ...addName } : hostIdentity;
    const report: Report = {
      ...(feature && { kind, importance }),
      text: body,
      region: cropped ? undefined : (region ?? undefined),
      metadata: captureMetadata({
        // Errors on the page say nothing about an idea, and would read as a bug.
        consoleErrors: feature ? [] : ctx.consoleErrors(),
        trail: feature ? undefined : (held === null ? ctx.trail?.() : held)?.(),
        slowInteractions: feature ? undefined : (heldSlow === null ? ctx.slowInteractions?.() : heldSlow)?.(),
        identity,
        fields: mergeReportFields(ctx.fields(), formFields),
        selector: region?.selector,
        comment: comment ?? undefined,
        forAgent,
        component: region?.component,
        // An idea has no error behind it.
        sentry: feature ? undefined : heldSentry === null ? readSentryIds() : heldSentry,
      }),
      screenshot: screenshot ?? undefined,
      session: session ?? undefined,
      audio: voiceNote,
      ...(attachments && attachments.length > 0 && { attachments }),
    };
    // The host's last word: scrub what it may not send, or drop the report.
    const outgoing = ctx.beforeSend ? await ctx.beforeSend(report) : report;
    if (!outgoing) throw new Error("This report was not sent");
    signal.throwIfAborted();
    // A custom transport may still finish after cancellation. Honor its result.
    const result = await ctx.transport.send(outgoing, signal);
    try {
      ctx.sentryFeedback?.(outgoing, result);
    } catch (err) {
      console.error("[tellfix] sending feedback to Sentry failed", err);
    }
    return result;
  };

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    captureScreenshot(options) {
      if (until === null) holdPage();
      shooting.abort();
      shooting = new AbortController();
      cropped = false;
      pageLeft = window.scrollX;
      landmarks = [];
      set({ screenshotFailed: false, pageWidth: options?.fullPage ? window.innerWidth : null });
      base = shoot(options);
      // A failed screenshot must not sink the report - the text and voice
      // note are still worth filing.
      track(base, failShot, true);
    },

    markUp(marks, crop) {
      const plain = base;
      cropped = Boolean(crop);
      if (marks.length === 0 && !crop) {
        region = null;
        if (!plain) return;
        set({ screenshotFailed: false });
        if (baseShot) {
          pending = plain;
          setShot(baseShot);
          set({ screenshotPending: false });
        } else {
          track(plain, failShot);
        }
        return;
      }
      // What the user drew *is* the region, computed in original uncropped
      // coordinates before baking translates and crops the output canvas.
      if (marks.length > 0) {
        region = regionOf(marks) ?? region;
      } else if (crop) {
        region = pointTo(crop);
      }
      if (!plain) return;
      // A crop takes things out of the picture as a blur does.
      const redacts = Boolean(crop) || marks.some((m) => m.kind === "blur");
      if (redacts) {
        // Fail closed for redaction: drop any settled unredacted shot so a
        // failed bake can never fall back to uploading it.
        shot = null;
        const oldShot = state.screenshotUrl;
        const sharedWithBase = oldShot !== null && oldShot === state.baseScreenshotUrl;
        if (oldShot) URL.revokeObjectURL(oldShot);
        const nextBaseUrl = sharedWithBase && baseShot ? URL.createObjectURL(baseShot) : state.baseScreenshotUrl;
        set({ screenshotUrl: null, baseScreenshotUrl: nextBaseUrl, screenshotFailed: false });
      }
      // Without a blur or a crop, a failed bake falls back to the plain shot.
      // With one, reject so the unredacted base screenshot is never sent.
      track(
        plain.then((blob) => (redacts ? bake(blob, marks, crop) : bake(blob, marks, crop).catch(() => blob))),
        failShot,
      );
    },

    clearVoice() {
      voice = null;
      if (state.hasVoice || state.voice) set({ hasVoice: false, voice: null });
    },

    pointAt(target) {
      const pointed = pointAt(target, privacy);
      if (!pointed) return null;
      region = pointed.region;
      comment = pointed.comment;
      const plain = base;
      if (plain) {
        // A box a little outside the element, so it frames it rather than
        // sitting on its edge, baked the way the markup step's marks are.
        const pad = 4;
        const box: Mark = {
          kind: "box",
          id: "comment",
          color: DEFAULT_COLOR,
          x: region.x - pad,
          y: region.y - pad,
          width: region.width + pad * 2,
          height: region.height + pad * 2,
        };
        track(
          plain.then((blob) => bake(blob, [box]).catch(() => blob)),
          failShot,
        );
      }
      return pointed;
    },

    startRecording({ onAutoStop, maxMs, audio } = {}) {
      if (recording) throw new Error("A recording is already running - stop it first");
      const annotations = createAnnotations();
      const rec = startSessionRecording({
        ...recordingOptions,
        audio: audio ?? recordingOptions?.audio,
        onAutoStop: () => onAutoStop?.(),
        maxMs,
        privacy,
        loader,
      });
      const r = run;

      const finish = async () => {
        // The marks come off the page only after the recorder has stopped,
        // so the replay ends with them on screen. The ones in view are the
        // report's annotations, as the markup step's are for a screenshot:
        // they bound its region and are baked onto its last frame.
        let marks: Mark[];
        let captured: SessionCapture;
        try {
          captured = await rec.stop();
        } finally {
          marks = annotations.inView();
          annotations.clear();
          // Stopped, one way or another: submit and a new recording may go.
          if (recording?.handle === handle) recording = null;
        }
        if (run !== r) return;
        const { session: blob, audio, events } = captured;
        if (blob.size > MAX_SESSION_BYTES) {
          throw new Error("Recording too large - try a shorter clip");
        }
        // A Stop that beat the recorder leaves an empty log: nothing to
        // replay, so not a session, and not enough on its own to send.
        const caught = events > 0;
        session = caught ? blob : null;
        voice = audio;
        set({ pageWidth: null });
        cropped = false;
        region = regionOf(marks);
        set({ hasSession: caught, hasVoice: audio !== null, voice: audio });
        // Last-frame thumbnail: shown in the composer and uploaded as the
        // report's screenshot so a list view gets a real preview. Tracked like
        // any screenshot, so submit waits for it. Best-effort, and a failed
        // bake still leaves the plain frame.
        const hasBlur = marks.some((m) => m.kind === "blur");
        const thumb = shoot().then((frame) => (hasBlur ? bake(frame, marks) : bake(frame, marks).catch(() => frame)));
        base = thumb;
        track(thumb, () => {
          /* the composer falls back to a text note */
        });
        await thumb.catch(() => {});
      };
      let stopping: Promise<void> | null = null;
      const handle: Recording = {
        maxMs: rec.maxMs,
        ready: rec.ready,
        annotations,
        micActive: rec.micActive,
        setMicMuted: rec.setMicMuted,
        pause: rec.pause,
        resume: rec.resume,
        isPaused: rec.isPaused,
        stop() {
          if (!stopping && run === r) holdPage();
          stopping ??= finish();
          return stopping;
        },
      };
      recording = { handle, raw: rec };
      return handle;
    },

    async attachReplay() {
      if (recording) throw new Error("A recording is already running - stop it first");
      const buffer = ctx.replayBuffer?.();
      if (!buffer) throw new Error("The replay buffer is not running");
      const generations = buffer.snapshot();
      if (generations.length === 0) throw new Error("No recent activity captured yet");
      const r = run;
      holdPage();
      let blob = await gzipJson(JSON.stringify({ v: 1, events: generations.flat() }));
      if (run !== r) return;
      if (blob.size > MAX_SESSION_BYTES && generations.length > 1) {
        const newest = generations[generations.length - 1] ?? [];
        blob = await gzipJson(JSON.stringify({ v: 1, events: newest }));
        if (run !== r) return;
      }
      if (blob.size > MAX_SESSION_BYTES) {
        throw new Error("Replay too large - try recording a shorter clip");
      }
      session = blob;
      voice = null;
      region = null;
      cropped = false;
      comment = null;
      set({ pageWidth: null, hasSession: true, hasVoice: false, voice: null });
      const thumb = shoot();
      base = thumb;
      track(thumb, () => {
        /* the composer falls back to a text note */
      });
      await thumb.catch(() => {});
    },

    async submit(input) {
      const r = run;
      if (recording) throw new Error("Stop the recording before sending");
      if (submitting) throw new Error("This report is already being sent");
      if (sent === r) throw new Error("This report was already sent - start a new one");
      const controller = new AbortController();
      submitting = controller;
      try {
        const result = await send(input, controller.signal);
        // Sent before anything else runs: a host hook that throws below must
        // not make the report look unsent, or a retry would file it twice.
        if (run === r) sent = r;
        try {
          ctx.onSubmitted?.(result);
        } catch (err) {
          console.error("[tellfix] onSubmitted threw", err);
        }
        return result;
      } finally {
        if (submitting === controller) submitting = null;
      }
    },

    cancel() {
      run += 1;
      shooting.abort();
      pending = null;
      base = null;
      baseShot = null;
      shot = null;
      session = null;
      voice = null;
      region = null;
      cropped = false;
      landmarks = [];
      comment = null;
      submitting?.abort(new DOMException("This report was cancelled", "AbortError"));
      submitting = null;
      sent = null;
      until = null;
      held = null;
      heldSlow = null;
      heldSentry = null;
      // an abandoned recording must release the mic and the DOM observers
      const rec = recording;
      recording = null;
      if (rec) {
        rec.handle.annotations.clear();
        void rec.raw.stop().catch(() => {});
      }
      if (state.screenshotUrl) URL.revokeObjectURL(state.screenshotUrl);
      if (state.baseScreenshotUrl && state.baseScreenshotUrl !== state.screenshotUrl) {
        URL.revokeObjectURL(state.baseScreenshotUrl);
      }
      set(EMPTY);
    },
  };
}

const MAX_REPORT_FIELDS = 30;
const MAX_REPORT_FIELD_LABEL = 60;
const MAX_REPORT_FIELD_VALUE = 500;

/** `label`, or "label (form)" when it is taken: webhooks send fields as an
 *  object by label, so two alike would leave only one of the values. */
function freeLabel(label: string, taken: Set<string>): string {
  let free = label;
  for (let n = 1; taken.has(free.toLowerCase()); n++) {
    const suffix = n === 1 ? " (form)" : ` (form ${n})`;
    free = label.slice(0, MAX_REPORT_FIELD_LABEL - suffix.length) + suffix;
  }
  return free;
}

/** Combines host-supplied `setFields()` entries with widget custom form field
 *  answers. Host fields come first and keep their labels. Past the limit the
 *  host's last fields go, not what the reporter filled in. */
function mergeReportFields(
  hostFields: ReportField[] | undefined,
  formFields: ReportField[] | undefined,
): ReportField[] | undefined {
  if (!formFields?.length) return hostFields;
  const answers = formFields
    .map((field) => ({
      ...field,
      label: field.label.trim().slice(0, MAX_REPORT_FIELD_LABEL),
      value: field.value.trim().slice(0, MAX_REPORT_FIELD_VALUE),
    }))
    .filter((field) => field.label && field.value)
    .slice(0, MAX_REPORT_FIELDS);
  const merged = (hostFields ?? []).slice(0, MAX_REPORT_FIELDS - answers.length);
  const taken = new Set(merged.map((field) => field.label.trim().toLowerCase()));
  for (const answer of answers) {
    const label = freeLabel(answer.label, taken);
    taken.add(label.toLowerCase());
    merged.push({ ...answer, label });
  }
  return merged.length > 0 ? merged : undefined;
}
