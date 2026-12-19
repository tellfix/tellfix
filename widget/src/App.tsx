import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  canSessionRecord,
  type CommentTarget,
  type FixedReports,
  type Tellfix,
  type Mark,
  type Pointed,
  type Recording,
  type SubmitInput,
} from "@tellfix/core";
import { useDraft } from "@tellfix/react";
import type { EmailCaptureMode, TriggerMode } from "@tellfix/shared";
import { loadReporterEmail, saveReporterEmail } from "./lib/email.ts";
import {
  canStart,
  formMounted,
  initialFlow,
  reduceFlow,
  type Flow,
  type FlowAction,
} from "./lib/flow.ts";
import { pageOf, pinStore } from "./lib/comment-pins.ts";
import { clearStoredDraft } from "./lib/draft-storage.ts";
import { panelClass, type Position } from "./lib/position.ts";
import { DismissLayerProvider } from "./lib/dismiss-stack.tsx";
import { loadCorner, saveCorner } from "./lib/launcher-corner.ts";
import { useModalDialog } from "./lib/modal-focus.ts";
import { FormHiddenContext, useDismissLayer } from "./lib/use-dismiss-layer.ts";
import { widgetStore } from "./lib/widget-store.ts";
import type { WidgetComponents } from "./slots.ts";
import * as builtIn from "./components/screens.ts";
import { CommentPins } from "./components/CommentPins.tsx";
import { FixedNotice } from "./components/FixedNotice.tsx";

/** The longest a recording runs. Given to `startRecording` and to the
 *  recording bar, so the clock's cap is the one that actually stops it. */
const RECORDING_MAX_MS = 60_000;

const reason = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

export function App({
  tellfix,
  hostEl,
  trigger,
  position,
  featureRequests,
  commentsForAgent = true,
  draggable = true,
  components = {},
  caption,
  emailCapture = "off",
  reviewerEmail,
  fixed = null,
  onFixedClose,
  draftScope,
}: {
  tellfix: Tellfix;
  /** The shadow host: left out of screenshots. */
  hostEl: HTMLElement;
  trigger: TriggerMode;
  position: Position;
  /** Whether the chooser offers "Suggest a feature". */
  featureRequests: boolean;
  /** Mark comments from the page for coding agents (`metadata.forAgent`),
   *  so `--for-agent` and MCP `for_agent` list them. The site decides this,
   *  not the visitor: there is no checkbox for it. Default `true`. */
  commentsForAgent?: boolean;
  /** Whether the end user may drag the launcher to another corner. */
  draggable?: boolean;
  /** The host's own screens, in place of ours, step by step. */
  components?: WidgetComponents;
  /** A line under each panel's title: which project reports go to. */
  caption?: string;
  /** Whether to ask unauthenticated visitors for an email address. */
  emailCapture?: EmailCaptureMode;
  /** Verified email from a review link, when present (suppresses prompt). */
  reviewerEmail?: string;
  /** Reports of this browser's fixed since, for the notice; null for none. */
  fixed?: FixedReports | null;
  onFixedClose?: () => void;
  /** Names the bug or feature draft kept in this tab's `sessionStorage`, so
   *  a reload doesn't lose what the user typed: the project key, so two
   *  projects on one site keep their own. Unset keeps drafts in memory only. */
  draftScope?: string;
}) {
  const Launcher = components.Launcher ?? builtIn.Launcher;
  const Chooser = components.Chooser ?? builtIn.Chooser;
  const MarkupOverlay = components.MarkupOverlay ?? builtIn.MarkupOverlay;
  const RecordOverlay = components.RecordOverlay ?? builtIn.RecordOverlay;
  const Composer = components.Composer ?? builtIn.Composer;
  const FeatureComposer = components.FeatureComposer ?? builtIn.FeatureComposer;
  const CommentOverlay = components.CommentOverlay ?? builtIn.CommentOverlay;
  const Result = components.Result ?? builtIn.Result;

  // Open/closed is shared with the host (`useTellfixWidget`, `mount().open()`),
  // so it lives outside this component and the flow follows it: the store
  // opening moves the flow off idle, and the flow going back to idle closes
  // the store. Nothing else changes either.
  const ui = useMemo(() => widgetStore(tellfix), [tellfix]);

  // The corner the end user dragged our launcher to, remembered for the site.
  // It wins over the host's `position` while our launcher is shown and
  // dragging is on; otherwise the host's corner is the only one. The panels
  // open from the same corner.
  const [moved, setMoved] = useState<Position | null>(loadCorner);
  const movable = draggable && trigger === "floating";
  const corner = movable ? (moved ?? position) : position;
  const moveLauncher = useCallback(
    (to: Position) => {
      // Dropped back on the host's own corner: forget the choice, so the host
      // moving its default later moves this visitor's button too.
      const choice = to === position ? null : to;
      setMoved(choice);
      saveCorner(choice);
    },
    [position],
  );

  // The flow is state for rendering, and a ref for deciding: a check made in
  // a click or a store notification must see a step changed earlier in the
  // same tick, which state only shows on the next render.
  const [flow, setFlow] = useState<Flow>(() => initialFlow(ui.isOpen()));
  const flowRef = useRef(flow);
  /** Apply `action`; false when it doesn't apply where the flow is. */
  const dispatch = useCallback((action: FlowAction): boolean => {
    const next = reduceFlow(flowRef.current, action);
    if (next === flowRef.current) return false;
    flowRef.current = next;
    setFlow(next);
    return true;
  }, []);
  const { step, kind } = flow;

  // One draft for the lifetime of the widget; `cancel()` resets it between runs.
  const draft = useMemo(() => tellfix.draft({ exclude: hostEl }), [tellfix, hostEl]);
  const report = useDraft(draft);
  const [marks, setMarks] = useState<Mark[]>([]);
  const editingMarkup = step.name === "marking" && Boolean(step.editing);
  const [editBaseUrl, setEditBaseUrl] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  useEffect(() => {
    if (!editingMarkup) return;
    let active = true;
    let created: string | null = null;
    void draft.baseScreenshot().then((blob) => {
      if (!active || !blob) return;
      created = URL.createObjectURL(blob);
      setEditBaseUrl(created);
    });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [editingMarkup, draft]);

  // A host's `close()` with the user's work in the form puts the panel away
  // instead of throwing the report out, and its next `open()` brings it back
  // as it was. The form says whether it holds words or a voice note; marks
  // are known here, once drawn.
  const formDirty = useRef(false);
  const setFormDirty = useCallback((dirty: boolean) => {
    formDirty.current = dirty;
  }, []);
  const marked = useRef(false);
  const [parked, setParked] = useState(false);
  const parkedRef = useRef(false);
  const park = useCallback((next: boolean) => {
    parkedRef.current = next;
    setParked(next);
    if (next) setConfirmingDiscard(false);
  }, []);

  // Comments sent this session, pinned to the page. Per instance, like the
  // open state, so they outlive this component.
  const pins = useMemo(() => pinStore(tellfix), [tellfix]);
  const pinned = useSyncExternalStore(pins.subscribe, pins.list);
  /** What the comment in progress points at, for its pin once it is sent. */
  const pointed = useRef<Pointed | null>(null);
  const [commentPicked, setCommentPicked] = useState(false);

  // Closing the store notifies the listener below, which resets: the guard
  // keeps a reset from running itself a second time on the way.
  const resetting = useRef(false);
  const reset = useCallback(() => {
    if (resetting.current) return;
    resetting.current = true;
    try {
      setConfirmingDiscard(false);
      draft.cancel();
      setMarks([]);
      setEditBaseUrl(null);
      pointed.current = null;
      setCommentPicked(false);
      formDirty.current = false;
      marked.current = false;
      park(false);
      dispatch({ type: "reset" });
      ui.close();
    } finally {
      resetting.current = false;
    }
  }, [draft, dispatch, park, ui]);

  /** Whether the report holds work of the user's that a close would lose:
   *  words or a voice note in the form, marks, a recording, a screenshot
   *  they attached to a feature request. A bug report's screenshot alone
   *  doesn't count: the flow took it. Not while sending, nor for comments,
   *  which close as before. */
  const holdsWork = useCallback(() => {
    const f = flowRef.current;
    if (f.comment || f.step.name === "submitting" || !formMounted(f)) return false;
    const s = draft.getState();
    return (
      formDirty.current ||
      marked.current ||
      s.hasSession ||
      s.hasVoice ||
      (f.kind === "feature" && (!!s.screenshotUrl || s.screenshotPending))
    );
  }, [draft]);

  // Fetch the capture libraries while the user is still choosing, so the
  // screenshot or recording they pick isn't waiting on the network.
  const open = step.name !== "idle" && !parked;
  useEffect(() => {
    if (open) tellfix.preloadCapture();
  }, [open, tellfix]);

  // Not a dialog while recording, or while picking a comment target on the
  // host page. Once a target is picked, the built-in comment popover is modal
  // (it covers the page with its backdrop). A host's own CommentOverlay keeps
  // the page usable after a pick, as it always has.
  const modal =
    open &&
    step.name !== "recording" &&
    (step.name !== "commenting" || (commentPicked && !components.CommentOverlay));

  const startMarkup = useCallback(() => {
    if (dispatch({ type: "mark" })) {
      setMarks([]);
      draft.captureScreenshot();
    }
  }, [draft, dispatch]);

  const editMarkup = useCallback(() => {
    if (report.hasSession) return;
    setEditBaseUrl(null);
    dispatch({ type: "mark" });
  }, [report.hasSession, dispatch]);

  const cancelMarkupEdit = useCallback(() => {
    setEditBaseUrl(null);
    dispatch({ type: "cancelMark" });
  }, [dispatch]);

  const retryCapture = useCallback(() => {
    draft.captureScreenshot();
  }, [draft]);

  const onMarksDone = useCallback(
    (nextMarks: Mark[]) => {
      if (!dispatch({ type: "marked" })) return;
      setEditBaseUrl(null);
      setMarks(nextMarks);
      marked.current = nextMarks.length > 0;
      draft.markUp(nextMarks);
    },
    [draft, dispatch],
  );

  const startFeature = useCallback(() => {
    dispatch({ type: "feature" });
  }, [dispatch]);

  const startComment = useCallback(() => {
    dispatch({ type: "comment" });
  }, [dispatch]);

  // The page as the user picked it: the screenshot is taken now, before the
  // popover opens, and the report pointed at what they picked.
  const pickForComment = useCallback(
    (target: CommentTarget) => {
      draft.captureScreenshot();
      const at = draft.pointAt(target);
      if (!at) draft.cancel();
      pointed.current = at;
      setCommentPicked(!!at);
      return at?.comment ?? null;
    },
    [draft],
  );

  const unpickComment = useCallback(() => {
    draft.cancel();
    pointed.current = null;
    setCommentPicked(false);
  }, [draft]);

  // Back to the form without the screenshot. The draft holds nothing else of a
  // feature request; its words live in the form.
  const dropScreenshot = useCallback(() => {
    if (!dispatch({ type: "dropScreenshot" })) return;
    setMarks([]);
    marked.current = false;
    draft.cancel();
  }, [draft, dispatch]);

  const finishRecording = useCallback(
    async (rec: Recording) => {
      const { run } = flowRef.current;
      // Once: the cap and the user's click can both get here.
      if (!dispatch({ type: "stop", recording: rec })) return;
      try {
        await rec.stop();
        dispatch({ type: "stopped", run });
      } catch (e) {
        dispatch({ type: "failed", run, message: reason(e, "Recording failed"), retry: false });
      }
    },
    [dispatch],
  );

  // rrweb DOM recording - starts instantly, no permission prompt, captures only the app.
  const startRecord = useCallback(() => {
    if (!canStart(flowRef.current)) return;
    let rec: Recording;
    try {
      rec = draft.startRecording({
        maxMs: RECORDING_MAX_MS,
        onAutoStop: () => void finishRecording(rec),
      });
    } catch {
      dispatch({ type: "open" });
      return;
    }
    dispatch({ type: "record", recording: rec });
    const { run } = flowRef.current;
    // A recorder that never loads says so now, not after a minute of clock.
    rec.ready.catch((e: unknown) => {
      dispatch({ type: "failed", run, message: reason(e, "Couldn't start recording"), retry: false });
    });
  }, [draft, dispatch, finishRecording]);

  // The fixed notice counts as told once it is on screen, so the next page
  // view doesn't repeat it, and it goes once the widget opens over it. One
  // that never showed (the widget opened first) is kept for a later visit.
  const fixedShown = fixed !== null && step.name === "idle";
  const fixedWasShown = useRef(false);
  useEffect(() => {
    if (fixedShown) {
      fixed?.dismiss();
      fixedWasShown.current = true;
    } else if (fixed && fixedWasShown.current) {
      fixedWasShown.current = false;
      onFixedClose?.();
    }
  }, [fixedShown, fixed, onFixedClose]);

  // The screen follows the shared open state. `open()` lands on the chooser;
  // a host's `start(mode)` goes straight into a screenshot, a recording or a
  // feature request, unless a report is already under way.
  useEffect(() => {
    const sync = () => {
      if (!ui.isOpen()) {
        if (resetting.current) return;
        return holdsWork() ? park(true) : reset();
      }
      if (parkedRef.current) {
        // Back as it was. A `start(mode)` doesn't begin another report over
        // this one, as it wouldn't while the panel was up.
        ui.takeStart();
        return park(false);
      }
      const mode = ui.takeStart();
      if (!mode) return void dispatch({ type: "open" });
      if (!canStart(flowRef.current)) return;
      if (mode === "screenshot") startMarkup();
      else if (mode === "feature") startFeature();
      else if (mode === "comment") startComment();
      else if (canSessionRecord()) startRecord();
      else dispatch({ type: "open" });
    };
    const unsubscribe = ui.subscribe(sync);
    // A start() made before this subscription, e.g. `mount()` then `start()`
    // in one tick, notified no one. Pick it up once, as a store notification
    // would: deferred, and skipped if this effect was torn down meanwhile.
    let live = true;
    queueMicrotask(() => {
      if (live && ui.isOpen()) sync();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [ui, reset, holdsWork, park, dispatch, startMarkup, startRecord, startFeature, startComment]);

  // Track whether the host app has identified the visitor with an email.
  // When either `Tellfix.identify({ email })` or a verified review link email
  // is present, the widget hides its own email input.
  const subscribeIdentity = useCallback(
    (cb: () => void) => tellfix.subscribeIdentity?.(cb) ?? noopUnsubscribe,
    [tellfix],
  );
  const getHostEmail = useCallback(() => tellfix.getIdentity?.()?.email?.trim() || undefined, [tellfix]);
  const hostEmail = useSyncExternalStore(subscribeIdentity, getHostEmail, getNoEmailOnServer);
  const effectiveEmailMode: EmailCaptureMode = hostEmail || reviewerEmail?.trim() ? "off" : emailCapture;
  const [savedEmail, setSavedEmail] = useState<string>(loadReporterEmail);

  const send = useCallback(
    async (input: SubmitInput, onSent?: (id: string) => void) => {
      const { run, comment } = flowRef.current;
      if (!dispatch({ type: "submit" })) return;
      const trimmedEmail = effectiveEmailMode !== "off" ? input.email?.trim() : undefined;
      try {
        const { id } = await draft.submit({
          ...input,
          ...(trimmedEmail ? { email: trimmedEmail } : { email: undefined }),
        });
        // A comment's words were never kept: a bug or feature draft saved
        // for later stays.
        if (!comment) clearStoredDraft(draftScope);
        formDirty.current = false;
        if (trimmedEmail) {
          saveReporterEmail(trimmedEmail);
          setSavedEmail(trimmedEmail);
        }
        onSent?.(id ?? "");
        dispatch({ type: "sent", run, issueId: id ?? "" });
      } catch (e) {
        // Kept: the form, what is in it and the draft, for "Try again".
        dispatch({ type: "failed", run, message: reason(e, "Upload failed"), retry: true });
      }
    },
    [draft, dispatch, effectiveEmailMode, draftScope],
  );

  const sendComment = useCallback(
    (text: string, audio: Blob | null, email?: string) => {
      const at = pointed.current;
      const page = pageOf();
      // The site's call, not the visitor's: they may not know an agent exists.
      void send({ text, audio, forAgent: commentsForAgent, email }, (id) => {
        // Sent: a fresh draft for the next comment, which the user picks now.
        draft.cancel();
        pointed.current = null;
        setCommentPicked(false);
        if (!at) return;
        pins.add({
          id: id || `local-${pins.list().length + 1}`,
          text: text || "Voice note",
          comment: at.comment,
          element: at.element,
          selector: at.region.selector,
          page,
        });
      });
    },
    [send, pins, draft, commentsForAgent],
  );

  const retry = useCallback(() => {
    dispatch({ type: "retry" });
  }, [dispatch]);

  // Close or Escape on a form, or dismissing a failed send: the same work a
  // host's `close()` would put away is asked about before it is thrown out.
  const requestDismiss = useCallback(() => {
    if (holdsWork()) setConfirmingDiscard(true);
    else reset();
  }, [holdsWork, reset]);

  const cancelDiscard = useCallback(() => {
    setConfirmingDiscard(false);
  }, []);

  const confirmDiscard = useCallback(() => {
    clearStoredDraft(draftScope);
    reset();
  }, [draftScope, reset]);

  // The form stays mounted, hidden, through the steps that come back to it
  // (the feature request's markup, sending, a failed send, discard confirm)
  // and while it is put away, so what the user typed or said is still there.
  const showForm = formMounted(flow);
  const formStep = flow.comment ? "commenting" : kind === "feature" ? "requesting" : "composing";
  const formHidden = step.name !== formStep || parked || confirmingDiscard;

  const { onBeforeCommit } = useModalDialog({
    hostEl,
    open,
    modal,
    // Put away reads as closed: focus goes back where it came from.
    stepName: parked ? "idle" : step.name,
    formHidden,
    confirming: confirmingDiscard,
    trigger,
  });

  const modalDismissible =
    !parked &&
    (step.name === "choosing" ||
      step.name === "composing" ||
      step.name === "requesting" ||
      step.name === "done" ||
      step.name === "error" ||
      step.name === "marking");
  const onModalDismiss =
    step.name === "marking" && kind === "feature"
      ? dropScreenshot
      : editingMarkup
        ? cancelMarkupEdit
        : requestDismiss;

  return (
    <DismissLayerProvider hostEl={hostEl}>
      {/* First, so it commits before any panel below autofocuses. */}
      <DialogMark
        hostEl={hostEl}
        active={modal}
        onBeforeCommit={onBeforeCommit}
        commitKey={`${open}:${modal}:${step.name}:${formHidden}:${confirmingDiscard}`}
      />
      <ModalDismissLayer active={modalDismissible} onDismiss={onModalDismiss} />
      {/* Under every panel, and gone while the page is a frozen screenshot.
          Keyed by step, so a card left open closes when a panel opens and
          never takes that panel's Escape. */}
      {step.name !== "marking" && pinned.length > 0 && <CommentPins key={step.name} pins={pinned} onRemove={pins.remove} />}
      {trigger === "floating" && (step.name === "idle" || parked) && (
        <Launcher
          position={corner}
          onClick={ui.open}
          onMove={movable ? moveLauncher : undefined}
        />
      )}
      {fixed && step.name === "idle" && (
        <FixedNotice
          count={fixed.count}
          message={fixed.message}
          position={corner}
          aboveLauncher={trigger === "floating"}
          onClose={() => onFixedClose?.()}
        />
      )}
      {step.name === "choosing" && (
        <Chooser
          position={corner}
          canRecord={canSessionRecord()}
          onScreenshot={startMarkup}
          onRecord={startRecord}
          onFeature={featureRequests ? startFeature : undefined}
          onComment={startComment}
          onCancel={reset}
          caption={caption}
        />
      )}
      {step.name === "marking" && !parked && (
        <MarkupOverlay
          screenshotUrl={(editingMarkup ? editBaseUrl : report.screenshotUrl) ?? undefined}
          initialMarks={editingMarkup ? marks : undefined}
          capturePending={editingMarkup ? !editBaseUrl && !report.screenshotFailed : report.screenshotPending}
          captureFailed={report.screenshotFailed}
          onRetryCapture={retryCapture}
          onDone={onMarksDone}
          onCancel={kind === "feature" ? dropScreenshot : editingMarkup ? cancelMarkupEdit : reset}
        />
      )}
      {step.name === "recording" && (
        <RecordOverlay
          annotations={step.recording.annotations}
          onStop={() => void finishRecording(step.recording)}
          onCancel={reset}
          maxMs={RECORDING_MAX_MS}
          micActive={step.recording.micActive}
          onMuteChange={step.recording.setMicMuted}
        />
      )}
      {flow.comment && showForm && (
        <FormHiddenContext.Provider value={formHidden}>
          <div hidden={formHidden}>
            <CommentOverlay
              // Afresh for each comment: picking again, its form empty.
              key={flow.commentsSent ?? 0}
              sent={flow.commentsSent ?? 0}
              onPick={pickForComment}
              onUnpick={unpickComment}
              onSubmit={sendComment}
              onCancel={reset}
              emailMode={effectiveEmailMode}
              defaultEmail={savedEmail}
            />
          </div>
        </FormHiddenContext.Provider>
      )}
      {kind === "bug" && !flow.comment && showForm && (
        <div hidden={formHidden}>
          <Composer
            screenshotUrl={report.screenshotUrl ?? undefined}
            sessionReady={report.hasSession}
            voiceCaptured={report.hasVoice}
            voiceUrl={report.voiceUrl ?? undefined}
            onClearVoice={draft.clearVoice}
            onEditMarkup={!report.hasSession ? editMarkup : undefined}
            capturePending={report.screenshotPending}
            captureFailed={report.screenshotFailed}
            position={corner}
            onCancel={requestDismiss}
            onSubmit={(text, audio, email) => void send({ text, audio, email })}
            onDirtyChange={setFormDirty}
            draftScope={draftScope}
            active={!parked}
            caption={caption}
            emailMode={effectiveEmailMode}
            defaultEmail={savedEmail}
          />
        </div>
      )}
      {kind === "feature" && showForm && (
        <div hidden={formHidden}>
          <FeatureComposer
            screenshotUrl={report.screenshotUrl ?? undefined}
            capturePending={report.screenshotPending}
            captureFailed={report.screenshotFailed}
            position={corner}
            onScreenshot={startMarkup}
            onRemoveScreenshot={dropScreenshot}
            onCancel={requestDismiss}
            onSubmit={(text, audio, importance, email) =>
              void send({ text, audio, kind: "feature", importance, email })
            }
            onDirtyChange={setFormDirty}
            draftScope={draftScope}
            active={!parked}
            caption={caption}
            emailMode={effectiveEmailMode}
            defaultEmail={savedEmail}
          />
        </div>
      )}
      {confirmingDiscard && !parked && (
        <DiscardConfirmPanel
          position={corner}
          onKeep={cancelDiscard}
          onDiscard={confirmDiscard}
        />
      )}
      {/* One slot for every result, so "Sending…" turning into "Thanks" is
          the same panel changing its words, not a second one popping in over
          the corner the first just left. */}
      {parked ? null : step.name === "stopping" ? (
        <Result kind="loading" message="Finishing the recording…" position={corner} />
      ) : step.name === "submitting" ? (
        <Result kind="loading" position={corner} />
      ) : step.name === "done" ? (
        <Result
          kind="success"
          id={step.issueId}
          thanks={kind === "feature" ? "Thanks! Your idea was sent." : undefined}
          position={corner}
          onClose={reset}
        />
      ) : step.name === "error" && !confirmingDiscard ? (
        <Result
          kind="error"
          message={step.message}
          position={corner}
          onClose={requestDismiss}
          onRetry={step.retry ? retry : undefined}
        />
      ) : null}
    </DismissLayerProvider>
  );
}

function DiscardConfirmPanel({
  position,
  onKeep,
  onDiscard,
}: {
  position: Position;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  useDismissLayer(true, onKeep, 10);
  const id = useId();
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      className={`${panelClass(position)} w-80 rounded-2xl bg-elevated p-4 shadow-3xl`}
    >
      <p id={`${id}-title`} className="text-sm font-bold text-emphasis">
        Discard this draft?
      </p>
      <p id={`${id}-body`} className="mt-1 text-xs text-default">
        Your unsaved report will be lost if you close now.
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          autoFocus
          data-autofocus=""
          onClick={onKeep}
          className="rounded-lg border border-default px-3 py-1.5 text-xs text-emphasis outline-none hover:bg-interactive-hover focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          Keep editing
        </button>
        <button
          type="button"
          onClick={onDiscard}
          className="rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-on-brand shadow-button outline-none hover:bg-brand-hover focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          Discard
        </button>
      </div>
    </div>
  );
}

function ModalDismissLayer({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  useDismissLayer(active, onDismiss, 0);
  return null;
}

const noopUnsubscribe = () => {};
const getNoEmailOnServer = () => undefined;

/**
 * While a panel is up the widget is a dialog over the page, and says so on the
 * shadow host, the one element the host's document can see. Many focus traps
 * already let events from another dialog through, so a host modal left open
 * behind the composer stops eating its spaces, Enters and Tabs.
 *
 * The timing matters. A trap that pulls focus back on `focusin` judges the
 * composer's `autoFocus`, which React applies while committing the textarea,
 * before any passive effect, and before its ancestors' layout effects too. A
 * layout effect in an earlier sibling is committed ahead of it, so this
 * renders before every panel.
 */
function DialogMark({
  hostEl,
  active,
  onBeforeCommit,
  commitKey,
}: {
  hostEl: HTMLElement;
  active: boolean;
  onBeforeCommit: () => void;
  commitKey: string;
}) {
  useLayoutEffect(() => {
    onBeforeCommit();
  }, [onBeforeCommit, commitKey]);

  useLayoutEffect(() => {
    if (!active) return;
    hostEl.setAttribute("role", "dialog");
    hostEl.setAttribute("aria-modal", "true");
    hostEl.setAttribute("aria-label", "Tellfix feedback");
    return () => {
      hostEl.removeAttribute("role");
      hostEl.removeAttribute("aria-modal");
      hostEl.removeAttribute("aria-label");
    };
  }, [hostEl, active]);
  return null;
}
