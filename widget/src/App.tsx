import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  canSessionRecord,
  captureShortcut,
  type Box,
  type CommentTarget,
  type FixedReports,
  type Tellfix,
  type Mark,
  type Pointed,
  type Recording,
  type SubmitInput,
} from "@tellfix/core";
import { useDraft } from "@tellfix/react";
import type { EmailCaptureMode, TriggerMode, WidgetFormField, WidgetLauncherStyle } from "@tellfix/shared";
import { loadReporterEmail, loadReporterName, saveReporterEmail, saveReporterName } from "./lib/email.ts";
import {
  canStart,
  formMounted,
  initialFlow,
  reduceFlow,
  type Flow,
  type FlowAction,
  type StepName,
  losesOnClose,
} from "./lib/flow.ts";
import { BUSY_ATTRIBUTE } from "./lib/shadow-host.ts";
import { pageOf, pinStore } from "./lib/comment-pins.ts";
import { clearStoredDraft } from "./lib/draft-storage.ts";
import { panelClass, type Position } from "./lib/position.ts";
import { DismissLayerProvider } from "./lib/dismiss-stack.tsx";
import { loadCorner, saveCorner } from "./lib/launcher-corner.ts";
import { useModalDialog } from "./lib/modal-focus.ts";
import { useShortcutMode } from "./lib/shortcut-mode.ts";
import { FormHiddenContext, useDismissLayer } from "./lib/use-dismiss-layer.ts";
import { widgetStore } from "./lib/widget-store.ts";
import type { WidgetComponents } from "./slots.ts";
import * as builtIn from "./components/screens.ts";
import { CommentPins } from "./components/CommentPins.tsx";
import { ReporterScope } from "./lib/reporter-contact.ts";
import { useWidgetMessages } from "./lib/i18n/context.ts";
import type { WidgetMessages } from "./lib/i18n/types.ts";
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
  pageShortcuts = true,
  components = {},
  caption,
  emailCapture = "off",
  nameCapture = false,
  formFields,
  widgetBrand,
  widgetLauncherStyle,
  widgetLauncherLabel,
  widgetLogoUrl,
  accessPending = false,
  reviewerEmail,
  reviewerName,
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
  /** Whether the end user may move the launcher to another corner. */
  draggable?: boolean;
  /** Whether Alt+Shift+F, S and R may open the widget or start a capture
   *  from the page: false for a user who hasn't opted in. The mode they are
   *  in (`useShortcutMode`, off when the host says so) decides as well. */
  pageShortcuts?: boolean;
  /** The host's own screens, in place of ours, step by step. */
  components?: WidgetComponents;
  /** A line under each panel's title: which project reports go to. */
  caption?: string;
  /** Whether to ask unauthenticated visitors for an email address. */
  emailCapture?: EmailCaptureMode;
  /** Whether to ask unauthenticated visitors for an optional name. */
  nameCapture?: boolean;
  /** Project-configured custom form fields for bug and feature composers. */
  formFields?: WidgetFormField[];
  widgetBrand?: string;
  widgetLauncherStyle?: WidgetLauncherStyle;
  widgetLauncherLabel?: string;
  widgetLogoUrl?: string;
  /** A pending review link may still identify the reporter. */
  accessPending?: boolean;
  /** Verified email from a review link, when present (suppresses prompt). */
  reviewerEmail?: string;
  /** Verified name from a review link, when present (suppresses name prompt). */
  reviewerName?: string;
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
  const m = useWidgetMessages();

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
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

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
  /** The latest screenshot marks and crop, kept so re-editing from Composer restores them. */
  const [marks, setMarks] = useState<Mark[]>([]);
  const [crop, setCrop] = useState<Box | null>(null);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [commentPicked, setCommentPicked] = useState(false);

  // Closing the store notifies the listener below, which resets: the guard
  // keeps a reset from running itself a second time on the way.
  const resetting = useRef(false);
  /** Drop this report and be ready for the next one. */
  const clear = useCallback(() => {
    setConfirmingDiscard(false);
    draft.cancel();
    pointed.current = null;
    setMarks([]);
    setCrop(null);
    setRecordingPaused(false);
    setCommentPicked(false);
    formDirty.current = false;
    marked.current = false;
    park(false);
    dispatch({ type: "reset" });
  }, [draft, dispatch, park]);
  const reset = useCallback(() => {
    if (resetting.current) return;
    resetting.current = true;
    try {
      clear();
      ui.close();
    } finally {
      resetting.current = false;
    }
  }, [clear, ui]);

  /** Whether the report holds work of the user's that a close would lose:
   *  words or a voice note in the form, marks, a recording, a screenshot
   *  they attached to a feature request. A bug report's screenshot alone
   *  doesn't count: the flow took it. Not while sending. */
  const holdsWork = useCallback(() => {
    const f = flowRef.current;
    if (f.step.name === "submitting" || !formMounted(f)) return false;
    if (f.comment) return formDirty.current;
    const s = draft.getState();
    return (
      formDirty.current ||
      marked.current ||
      s.hasSession ||
      s.hasVoice ||
      (f.kind === "feature" && (!!s.screenshotUrl || s.screenshotPending))
    );
  }, [draft]);

  // Says on the host element that this is no time to close the widget, for the
  // browser extension. Before paint: it may ask right after the step changes.
  const busy = !parked && (losesOnClose(flow) || (step.name === "commenting" && commentPicked));
  useLayoutEffect(() => {
    hostEl.toggleAttribute(BUSY_ATTRIBUTE, busy);
    return () => hostEl.removeAttribute(BUSY_ATTRIBUTE);
  }, [hostEl, busy]);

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
    open && step.name !== "recording" && (step.name !== "commenting" || (commentPicked && !components.CommentOverlay));
  // "Sent" waits to be closed, so it leaves the page usable meanwhile.
  const trap = modal && step.name !== "done";

  const startMarkup = useCallback(() => {
    if (dispatch({ type: "mark" })) {
      setConfirmingDiscard(false);
      setMarks([]);
      setCrop(null);
      draft.captureScreenshot();
    }
  }, [draft, dispatch]);

  const startFullPageMarkup = useCallback(() => {
    if (dispatch({ type: "mark" })) {
      setConfirmingDiscard(false);
      setMarks([]);
      setCrop(null);
      draft.captureScreenshot({ fullPage: true });
    }
  }, [draft, dispatch]);

  const editMarkup = useCallback(() => {
    if (dispatch({ type: "mark", reEdit: true })) setConfirmingDiscard(false);
  }, [dispatch]);

  const cancelEditMarkup = useCallback(() => {
    dispatch({ type: "cancelMark" });
  }, [dispatch]);

  const clearVoice = useCallback(() => draft.clearVoice(), [draft]);

  const retryCapture = useCallback(() => {
    draft.captureScreenshot(report.pageWidth === null ? undefined : { fullPage: true });
  }, [draft, report.pageWidth]);

  const onMarksDone = useCallback(
    (nextMarks: Mark[], nextCrop?: Box | null) => {
      if (!dispatch({ type: "marked" })) return;
      const resolvedCrop = nextCrop ?? null;
      marked.current = nextMarks.length > 0 || resolvedCrop !== null;
      setMarks(nextMarks);
      setCrop(resolvedCrop);
      if (resolvedCrop) draft.markUp(nextMarks, resolvedCrop);
      else draft.markUp(nextMarks);
    },
    [draft, dispatch],
  );

  // The form's own retry. The form shows no marks, so a new picture without
  // them would send what the user blurred or cropped out.
  const retryFormCapture = useCallback(() => {
    if (marks.length === 0 && !crop) return retryCapture();
    // The picture landed and only baking the marks failed: bake them again.
    const landed = report.baseScreenshotUrl !== null;
    if (!landed) retryCapture();
    if (crop) draft.markUp(marks, crop);
    else draft.markUp(marks);
    // The page may have scrolled since the marks were drawn on it: show where
    // they fall on the new picture.
    if (!landed) editMarkup();
  }, [draft, marks, crop, report.baseScreenshotUrl, retryCapture, editMarkup]);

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
    marked.current = false;
    setMarks([]);
    setCrop(null);
    draft.cancel();
  }, [draft, dispatch]);

  const finishRecording = useCallback(
    async (rec: Recording) => {
      const { run } = flowRef.current;
      // Once: the cap and the user's click can both get here.
      if (!dispatch({ type: "stop", recording: rec })) return;
      setRecordingPaused(false);
      try {
        await rec.stop();
        dispatch({ type: "stopped", run });
      } catch (e) {
        dispatch({ type: "failed", run, message: reason(e, m.recordingFailed), retry: false });
      }
    },
    [dispatch, m.recordingFailed],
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
    setRecordingPaused(false);
    dispatch({ type: "record", recording: rec });
    const { run } = flowRef.current;
    // A recorder that never loads says so now, not after a minute of clock.
    rec.ready.catch((e: unknown) => {
      dispatch({ type: "failed", run, message: reason(e, m.couldntStartRecording), retry: false });
    });
  }, [draft, dispatch, finishRecording, m.couldntStartRecording]);

  const subscribeReplay = useCallback((cb: () => void) => tellfix.subscribeReplay?.(cb) ?? noopUnsubscribe, [tellfix]);
  const getHasReplay = useCallback(() => tellfix.hasReplay?.() ?? false, [tellfix]);
  const replayReady = useSyncExternalStore(subscribeReplay, getHasReplay, getFalseOnServer);
  const replayWindowMs = replayReady ? tellfix.replayWindowMs?.() : undefined;
  const replayWindowSeconds = replayWindowMs && Math.max(1, Math.round(replayWindowMs / 1_000));

  const attachReplay = useCallback(async () => {
    if (!dispatch({ type: "attachReplay" })) return;
    const { run } = flowRef.current;
    try {
      await draft.attachReplay();
      dispatch({ type: "attached", run });
    } catch (e) {
      dispatch({ type: "failed", run, message: reason(e, m.couldntAttachReplay), retry: false });
    }
  }, [draft, dispatch, m.couldntAttachReplay]);

  // Page-wide capture shortcuts: Alt+Shift+F (chooser), Alt+Shift+S
  // (screenshot), Alt+Shift+R (record), in any mode but off (the host's or
  // the user's). They start a report only from idle or the chooser, and bring
  // back one a host's close() put away, as the launcher would.
  const [shortcutMode] = useShortcutMode();
  const captureMode = pageShortcuts ? shortcutMode : "off";
  useEffect(() => {
    if (captureMode === "off") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const action = captureShortcut(e, captureMode);
      if (!action || (action === "record" && !canSessionRecord())) return;
      if (parkedRef.current) {
        e.preventDefault();
        ui.open();
        return;
      }
      const { name } = flowRef.current.step;
      if (!canStart(flowRef.current) && name !== "done") return;
      if (action === "open") {
        if (name === "choosing") return;
        e.preventDefault();
        ui.open();
      } else {
        e.preventDefault();
        ui.start(action);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [captureMode, ui]);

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
      // The last report is sent, and only its thanks are still up.
      if (flowRef.current.step.name === "done") clear();
      if (!mode) {
        if (flowRef.current.step.name === "error" && flowRef.current.step.retry) setConfirmingDiscard(false);
        return void dispatch({ type: "open" });
      }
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
      if (live && ui.isOpen() && flowRef.current.step.name !== "done") sync();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [ui, clear, reset, holdsWork, park, dispatch, startMarkup, startRecord, startFeature, startComment]);

  // Only anonymous visitors share the project's saved guest contact. An
  // ID-only account or named reviewer may still enter a fresh email.
  const subscribeIdentity = useCallback(
    (cb: () => void) => tellfix.subscribeIdentity?.(cb) ?? noopUnsubscribe,
    [tellfix],
  );
  const getIdentity = useCallback(() => tellfix.getIdentity?.(), [tellfix]);
  const identity = useSyncExternalStore(subscribeIdentity, getIdentity, getNoIdentityOnServer);
  const hasEmail = !!(identity?.email?.trim() || reviewerEmail?.trim());
  const effectiveEmailMode: EmailCaptureMode = hasEmail ? "off" : emailCapture;
  const effectiveNameCapture = nameCapture && !hasEmail && !identity?.name?.trim() && !reviewerName?.trim();
  const guest = !accessPending && !identity && !reviewerEmail && !reviewerName;
  const reporterScope = JSON.stringify([
    draftScope,
    accessPending,
    identity?.id,
    identity?.name,
    identity?.email,
    identity?.phone,
    reviewerName,
    reviewerEmail,
    guest,
  ]);

  const send = useCallback(
    async (input: SubmitInput, onSent?: (id: string) => void) => {
      // An identify() in the same tick can precede React's next render.
      if (getIdentity() !== identity) return;
      const { run, comment } = flowRef.current;
      if (!dispatch({ type: "submit" })) return;
      const trimmedEmail = effectiveEmailMode !== "off" ? input.email?.trim() : undefined;
      const trimmedName = effectiveNameCapture ? input.name?.trim() : undefined;
      try {
        const { id, url } = await draft.submit({
          ...input,
          ...(trimmedEmail ? { email: trimmedEmail } : { email: undefined }),
          ...(trimmedName ? { name: trimmedName } : { name: undefined }),
        });
        // A comment's words were never kept: a bug or feature draft saved
        // for later stays.
        if (!comment) clearStoredDraft(draftScope);
        formDirty.current = false;
        if (guest && effectiveEmailMode !== "off") saveReporterEmail(trimmedEmail ?? "", draftScope);
        if (guest && effectiveNameCapture) saveReporterName(trimmedName ?? "", draftScope);
        onSent?.(id ?? "");
        dispatch({ type: "sent", run, issueId: id ?? "", ...(url ? { url } : {}) });
      } catch (e) {
        // Kept: the form, what is in it and the draft, for "Try again".
        dispatch({ type: "failed", run, message: reason(e, m.uploadFailed), retry: true });
      }
    },
    [
      draft,
      dispatch,
      effectiveEmailMode,
      effectiveNameCapture,
      draftScope,
      guest,
      getIdentity,
      identity,
      m.uploadFailed,
    ],
  );

  const sendComment = useCallback(
    (text: string, audio: Blob | null, email?: string, name?: string) => {
      const at = pointed.current;
      const page = pageOf();
      // The site's call, not the visitor's: they may not know an agent exists.
      void send({ text, audio, forAgent: commentsForAgent, email, name }, (id) => {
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
    // Comments and recorder failures before the form opens own no saved draft.
    const current = flowRef.current;
    if (!current.comment && formMounted(current)) clearStoredDraft(draftScope);
    reset();
  }, [draftScope, reset]);

  // The form stays mounted, hidden, through the steps that come back to it
  // (the feature request's markup, sending, a failed send, or custom-slot
  // discard confirm) and while it is put away, so what the user typed or said
  // is still there. Built-in forms stay visible and render the discard strip
  // inline inside the panel.
  const showForm = formMounted(flow);
  const savedEmail = showForm && guest && effectiveEmailMode !== "off" ? loadReporterEmail(draftScope) : "";
  const savedName = showForm && guest && effectiveNameCapture ? loadReporterName(draftScope) : "";
  const formStep = flow.comment ? "commenting" : kind === "feature" ? "requesting" : "composing";
  const inlineConfirm =
    (step.name === "composing" && !components.Composer) || (step.name === "requesting" && !components.FeatureComposer);
  const formHidden = step.name !== formStep || parked || (confirmingDiscard && !inlineConfirm);

  const { onBeforeCommit } = useModalDialog({
    hostEl,
    open,
    modal,
    trap,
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
  const reEditingMarkup = step.name === "marking" && Boolean(step.fromComposing || step.reEdit);
  const onModalDismiss = reEditingMarkup
    ? cancelEditMarkup
    : step.name === "marking" && kind === "feature"
      ? dropScreenshot
      : step.name === "error" && step.retry
        ? retry
        : requestDismiss;

  const dialogLabel = dialogLabelFor(step.name, kind, m);

  return (
    <DismissLayerProvider hostEl={hostEl}>
      {/* First, so it commits before any panel below autofocuses. */}
      <DialogMark
        hostEl={hostEl}
        active={modal}
        modal={trap}
        label={dialogLabel}
        onBeforeCommit={onBeforeCommit}
        commitKey={`${open}:${modal}:${step.name}:${formHidden}:${confirmingDiscard}`}
      />
      <ModalDismissLayer active={modalDismissible} onDismiss={onModalDismiss} />
      {trigger === "floating" && (step.name === "idle" || parked) && (
        <Launcher
          position={corner}
          onClick={ui.open}
          onMove={movable ? moveLauncher : undefined}
          launcherStyle={widgetLauncherStyle}
          launcherLabel={widgetLauncherLabel}
        />
      )}
      {/* Under every panel, and gone while the page is a frozen screenshot.
          After the launcher, so an open card lies over it: the launcher would
          cover the card's Remove button otherwise. Keyed by step, so a card
          left open closes when a panel opens and never takes that panel's
          Escape. */}
      {step.name !== "marking" && pinned.length > 0 && (
        <CommentPins key={step.name} pins={pinned} onRemove={pins.remove} />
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
          widgetBrand={widgetBrand}
          widgetLogoUrl={widgetLogoUrl}
          position={corner}
          canRecord={canSessionRecord()}
          onScreenshot={startMarkup}
          onFullPageScreenshot={startFullPageMarkup}
          onRecord={startRecord}
          onAttachReplay={replayReady ? () => void attachReplay() : undefined}
          replayWindowSeconds={replayWindowSeconds}
          onFeature={featureRequests ? startFeature : undefined}
          onComment={startComment}
          onCancel={reset}
          onMove={movable && !components.Launcher ? moveLauncher : undefined}
          shortcuts={captureMode !== "off"}
          caption={caption}
        />
      )}
      {step.name === "marking" && !parked && (
        <MarkupOverlay
          screenshotUrl={report.baseScreenshotUrl ?? report.screenshotUrl ?? undefined}
          capturePending={report.screenshotPending}
          captureFailed={report.screenshotFailed}
          initialMarks={reEditingMarkup ? marks : undefined}
          initialCrop={reEditingMarkup ? crop : undefined}
          pageWidth={report.pageWidth}
          onRetryCapture={retryCapture}
          onDone={onMarksDone}
          onCancel={reEditingMarkup ? cancelEditMarkup : kind === "feature" ? dropScreenshot : reset}
        />
      )}
      {step.name === "recording" && (
        <RecordOverlay
          annotations={step.recording.annotations}
          onStop={() => void finishRecording(step.recording)}
          onCancel={reset}
          maxMs={step.recording.maxMs}
          micActive={step.recording.micActive}
          onMuteChange={step.recording.setMicMuted}
          paused={recordingPaused}
          onPauseToggle={() => {
            const rec = step.recording;
            if (rec.isPaused()) rec.resume();
            else rec.pause();
            // what the recording says: neither does anything once it is finishing
            setRecordingPaused(rec.isPaused());
          }}
        />
      )}
      <ReporterScope value={reporterScope}>
        {flow.comment && showForm && (
          <FormHiddenContext value={formHidden}>
            <div hidden={formHidden}>
              <CommentOverlay
                // Afresh for each comment: picking again, its form empty.
                key={JSON.stringify([components.CommentOverlay ? reporterScope : draftScope, flow.commentsSent ?? 0])}
                sent={flow.commentsSent ?? 0}
                onPick={pickForComment}
                onUnpick={unpickComment}
                onSubmit={sendComment}
                onCancel={reset}
                onDirtyChange={setFormDirty}
                emailMode={effectiveEmailMode}
                defaultEmail={savedEmail}
                showName={effectiveNameCapture}
                defaultName={savedName}
              />
            </div>
          </FormHiddenContext>
        )}
        {kind === "bug" && !flow.comment && showForm && (
          <FormHiddenContext value={formHidden}>
            <div hidden={formHidden}>
              <Composer
                key={components.Composer ? reporterScope : draftScope}
                screenshotUrl={report.screenshotUrl ?? undefined}
                sessionReady={report.hasSession}
                sessionSource={flow.sessionSource}
                voiceCaptured={report.hasVoice}
                voiceClip={report.voice ?? undefined}
                onDeleteVoice={clearVoice}
                capturePending={report.screenshotPending}
                captureFailed={report.screenshotFailed}
                onRetryCapture={!report.hasSession ? retryFormCapture : undefined}
                position={corner}
                onCancel={requestDismiss}
                onEditMarkup={!report.hasSession ? editMarkup : undefined}
                onSubmit={(text, audio, email, name, attachments, submittedFields) =>
                  void send({
                    text,
                    audio,
                    email,
                    name,
                    attachments,
                    ...(submittedFields && { formFields: submittedFields }),
                  })
                }
                formFields={formFields}
                onDirtyChange={setFormDirty}
                draftScope={draftScope}
                active={!parked}
                confirmDiscard={confirmingDiscard && step.name === "composing"}
                onKeepEditing={cancelDiscard}
                onConfirmDiscard={confirmDiscard}
                caption={caption}
                emailMode={effectiveEmailMode}
                defaultEmail={savedEmail}
                showName={effectiveNameCapture}
                defaultName={savedName}
              />
            </div>
          </FormHiddenContext>
        )}
        {kind === "feature" && showForm && (
          <FormHiddenContext value={formHidden}>
            <div hidden={formHidden}>
              <FeatureComposer
                key={components.FeatureComposer ? reporterScope : draftScope}
                screenshotUrl={report.screenshotUrl ?? undefined}
                capturePending={report.screenshotPending}
                captureFailed={report.screenshotFailed}
                onRetryCapture={retryFormCapture}
                position={corner}
                onScreenshot={startMarkup}
                onEditMarkup={editMarkup}
                onRemoveScreenshot={dropScreenshot}
                onCancel={requestDismiss}
                onSubmit={(text, audio, importance, email, name, attachments, submittedFields) =>
                  void send({
                    text,
                    audio,
                    kind: "feature",
                    importance,
                    email,
                    name,
                    attachments,
                    ...(submittedFields && { formFields: submittedFields }),
                  })
                }
                formFields={formFields}
                onDirtyChange={setFormDirty}
                draftScope={draftScope}
                active={!parked}
                confirmDiscard={confirmingDiscard && step.name === "requesting"}
                onKeepEditing={cancelDiscard}
                onConfirmDiscard={confirmDiscard}
                caption={caption}
                emailMode={effectiveEmailMode}
                defaultEmail={savedEmail}
                showName={effectiveNameCapture}
                defaultName={savedName}
              />
            </div>
          </FormHiddenContext>
        )}
      </ReporterScope>
      {confirmingDiscard && !parked && !inlineConfirm && (
        <DiscardConfirmPanel position={corner} onKeep={cancelDiscard} onDiscard={confirmDiscard} />
      )}
      {/* One slot for every result, so "Sending…" turning into "Thanks" is
          the same panel changing its words, not a second one popping in over
          the corner the first just left. */}
      {parked ? null : step.name === "stopping" ? (
        <Result kind="loading" message={m.finishingRecording} position={corner} />
      ) : step.name === "attaching" ? (
        <Result kind="loading" message={m.attachingReplay} position={corner} />
      ) : step.name === "submitting" ? (
        <Result kind="loading" position={corner} />
      ) : step.name === "done" ? (
        <Result
          kind="success"
          id={step.issueId}
          url={step.url}
          thanks={kind === "feature" ? m.featureConfirmationMessage : undefined}
          position={corner}
          onClose={reset}
        />
      ) : step.name === "error" && !confirmingDiscard ? (
        <Result
          kind="error"
          message={step.message}
          position={corner}
          onClose={components.Result ? requestDismiss : confirmDiscard}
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
  const m = useWidgetMessages();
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
        {m.discardDraft}
      </p>
      <p id={`${id}-body`} className="mt-1 text-xs text-default">
        {m.discardDraftBody}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          autoFocus
          data-autofocus=""
          onClick={onKeep}
          className="rounded-lg border border-interactive px-3 py-1.5 text-xs text-emphasis focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          {m.keepEditing}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          className="rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-on-brand shadow-button focus-ring hover:bg-brand-hover active:bg-brand-hover"
        >
          {m.discard}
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
const getNoIdentityOnServer = () => undefined;
const getFalseOnServer = () => false;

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
/** What a screen reader calls the widget's dialog at each step. */
function dialogLabelFor(step: StepName, kind: Flow["kind"], m: WidgetMessages): string {
  switch (step) {
    case "choosing":
    case "composing":
      return m.panelTitle;
    case "marking":
      return m.dialogMarkup;
    case "requesting":
      return m.featureTitle;
    case "stopping":
      return m.dialogFinishingRecording;
    case "attaching":
      return m.dialogAttachingReplay;
    case "submitting":
      return kind === "feature" ? m.dialogSendingIdea : m.dialogSendingFeedback;
    case "done":
      return kind === "feature" ? m.dialogIdeaSent : m.dialogFeedbackSent;
    case "error":
      return m.dialogError;
    default:
      return m.dialogFeedback;
  }
}

function DialogMark({
  hostEl,
  active,
  modal,
  label,
  onBeforeCommit,
  commitKey,
}: {
  hostEl: HTMLElement;
  active: boolean;
  modal: boolean;
  label: string;
  onBeforeCommit: () => void;
  commitKey: string;
}) {
  useLayoutEffect(() => {
    onBeforeCommit();
  }, [onBeforeCommit, commitKey]);

  useLayoutEffect(() => {
    if (!active) return;
    hostEl.setAttribute("role", "dialog");
    if (modal) hostEl.setAttribute("aria-modal", "true");
    hostEl.setAttribute("aria-label", label);
    return () => {
      hostEl.removeAttribute("role");
      hostEl.removeAttribute("aria-modal");
      hostEl.removeAttribute("aria-label");
    };
  }, [hostEl, active, modal, label]);
  return null;
}
