import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { CommentTarget, PageComment } from "@tellfix/core";
import type { EmailCaptureMode } from "@tellfix/shared";
import { isTellfixEvent } from "../lib/shadow-host.ts";
import { boxOf, placePopover, useViewportTick, type Rect } from "../lib/anchor.ts";
import { focusInvalidEmail, isEmailReady } from "../lib/email.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { getSubmitBlocker } from "../lib/submit-validation.ts";
import { useSubmitBlock } from "../lib/use-submit-block.ts";
import { ContentError } from "./ContentError.tsx";
import { EnsureDismissLayerProvider } from "../lib/dismiss-stack.tsx";
import { deepActiveElement } from "../lib/modal-focus.ts";
import { FormHiddenContext, useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { MessageSquarePlus, Send, X } from "./icons.tsx";
import { DiscardStrip } from "./DiscardStrip.tsx";
import { PanelHeader } from "./PanelHeader.tsx";
import { ScrollRegion } from "./ScrollRegion.tsx";
import { visibleName } from "../lib/comment-pins.ts";
import { EmailField, NameField } from "./EmailField.tsx";
import { popoverFitClass } from "../lib/position.ts";
import { useReporterContact } from "../lib/reporter-contact.ts";
import { VoiceNote, type VoiceNotePhase } from "./VoiceNote.tsx";

/** Comment mode: pick something on the live page, then say what is wrong
 *  with it in a popover anchored to it. */
export interface CommentOverlayProps {
  /** The user picked an element, or a selection of the page's text. Point
   *  the report at it (the built-in flow takes the screenshot here) and say
   *  what the popover should show, or null when it can't be pointed at. */
  onPick: (target: CommentTarget) => PageComment | null;
  /** The user went back to picking: drop what was picked. */
  onUnpick: () => void;
  /** Send the comment: what was typed, the voice note if one was recorded,
   *  and the optional reporter email and name. */
  onSubmit: (text: string, audio: Blob | null, email?: string, name?: string) => void;
  /** Leave comment mode. */
  onCancel: () => void;
  /** Comments already sent in this go: the pick bar says so, and offers
   *  to finish. */
  sent?: number;
  /** Whether to collect the reporter's email address in the comment popover. */
  emailMode?: EmailCaptureMode;
  /** Prefilled email remembered from an earlier report for this project. */
  defaultEmail?: string;
  /** Whether to collect an optional guest name in the comment popover. */
  showName?: boolean;
  /** Prefilled guest name remembered from an earlier report for this project. */
  defaultName?: string;
  /** Called when the comment draft becomes dirty or clean (typed text or voice note). */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Events the page's own handlers don't get while the user is picking, so a
 *  click on a link or a menu only picks it. Their default actions still
 *  happen (except the click's), so text can still be selected. */
const HELD = ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "auxclick"] as const;

/** The page's text selection, unless it is empty or the widget's own. */
function pageSelection(): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return range.toString().trim() ? range.cloneRange() : null;
}

/** What keyboard focus is on in the page, if anything worth commenting on. */
function focusedElement(): Element | null {
  const el = document.activeElement;
  return el && el !== document.body && el !== document.documentElement ? el : null;
}

export function CommentOverlay({
  onPick,
  onUnpick,
  onSubmit,
  onCancel,
  sent = 0,
  emailMode = "off",
  defaultEmail = "",
  showName = false,
  defaultName = "",
  onDirtyChange,
}: CommentOverlayProps) {
  const hidden = useContext(FormHiddenContext);
  const [picked, setPicked] = useState<{ target: CommentTarget; comment: PageComment } | null>(null);
  const [hover, setHover] = useState<Element | null>(null);
  const [text, setText] = useState("");
  const [audio, setAudio] = useState<Blob | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [confirmDropVoice, setConfirmDropVoice] = useState(false);
  const [confirmDiscardDraft, setConfirmDiscardDraft] = useState(false);
  const { email, setEmail, name, setName } = useReporterContact(defaultEmail, defaultName);
  const lastPickedRef = useRef<CommentTarget | null>(null);
  const pickBarButtonRef = useRef<HTMLButtonElement>(null);
  useViewportTick();

  const hasText = text.trim().length > 0;
  const hasVoice = audio !== null || voiceBusy;
  const hasDraft = hasText || hasVoice;
  const confirmingDropVoice = confirmDropVoice && hasVoice && !hidden;
  const confirmingDiscardDraft = confirmDiscardDraft && hasDraft && !hidden;

  useEffect(() => {
    onDirtyChange?.(hasDraft);
  }, [hasDraft, onDirtyChange]);

  // Put away by the host: it comes back as the draft, not as a question about
  // throwing it out.
  if (hidden && confirmDropVoice) setConfirmDropVoice(false);
  if (hidden && confirmDiscardDraft) setConfirmDiscardDraft(false);

  const unpick = () => {
    if (picked) lastPickedRef.current = picked.target;
    setPicked(null);
    setConfirmDropVoice(false);
    setVoiceBusy(false);
    // The voice note was about what was picked; the words can stay.
    setAudio(null);
    onUnpick();
  };

  const requestUnpick = () => {
    if (hasVoice) setConfirmDropVoice(true);
    else unpick();
  };

  const requestCancel = () => {
    if (hasDraft) setConfirmDiscardDraft(true);
    else onCancel();
  };

  // App passes inline arrows: keep them out of the listeners' deps.
  const handlers = useRef({ onPick, onCancel, requestUnpick });
  useEffect(() => {
    handlers.current = { onPick, onCancel, requestUnpick };
  });

  // Picking. Listening on window in the capture phase, ahead of anything the
  // page listens with, so the page's handlers don't act on what is a pick.
  useEffect(() => {
    if (hidden) return;
    if (picked) {
      // Backstop for clicks that reach host elements past the backdrop while
      // the popover is open: absorb them. Only a click the user made goes
      // back to picking; one the page's own script fires must not throw away
      // what the user picked and said.
      const hold = (e: Event) => {
        if (isTellfixEvent(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const onClick = (e: MouseEvent) => {
        if (isTellfixEvent(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.isTrusted) handlers.current.requestUnpick();
      };
      for (const type of HELD) window.addEventListener(type, hold, true);
      window.addEventListener("click", onClick, true);
      return () => {
        for (const type of HELD) window.removeEventListener(type, hold, true);
        window.removeEventListener("click", onClick, true);
      };
    }
    const pick = (target: CommentTarget) => {
      const comment = handlers.current.onPick(target);
      if (!comment) return;
      setHover(null);
      setConfirmDiscardDraft(false);
      setPicked({ target, comment });
    };
    const hold = (e: Event) => {
      if (!isTellfixEvent(e)) e.stopPropagation();
    };
    const onClick = (e: MouseEvent) => {
      if (isTellfixEvent(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const range = pageSelection();
      if (range) return pick(range);
      if (e.target instanceof Element && e.target !== document.documentElement) pick(e.target);
    };
    const onMove = (e: Event) => {
      if (isTellfixEvent(e)) return;
      setHover(e.target instanceof Element && e.target !== document.documentElement ? e.target : null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || isTellfixEvent(e)) return;
      // Tab to an element, or select text with the keyboard, then Enter.
      const target = pageSelection() ?? focusedElement();
      if (!target) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pick(target);
    };
    for (const type of HELD) window.addEventListener(type, hold, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("focusin", onMove, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      for (const type of HELD) window.removeEventListener(type, hold, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("focusin", onMove, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [picked, hidden]);

  // Restore focus when returning from Popover to picking: target the previously
  // picked host element if focusable, otherwise the pick bar control.
  useLayoutEffect(() => {
    if (picked || hidden) return;
    const prev = lastPickedRef.current;
    if (!prev) return;
    lastPickedRef.current = null;
    if ("nodeType" in prev && prev instanceof HTMLElement && prev.isConnected) {
      prev.focus({ preventScroll: true });
      if (deepActiveElement() === prev) return;
    }
    pickBarButtonRef.current?.focus();
  }, [picked, hidden]);

  const outlined = picked ? boxOf(picked.target) : hover ? boxOf(hover) : null;

  return (
    <EnsureDismissLayerProvider>
      {/* Picking is page-wide, so Escape pressed on the page stops it too. */}
      <CommentDismissLayer active={!hidden} onDismiss={requestCancel} priority={10} />
      {outlined && <Outline rect={outlined} />}
      {picked ? (
        <Popover
          anchor={boxOf(picked.target)}
          comment={picked.comment}
          text={text}
          audio={audio}
          emailMode={emailMode}
          email={email}
          showName={showName}
          name={name}
          hidden={hidden}
          onText={setText}
          onAudio={setAudio}
          onVoiceBusyChange={setVoiceBusy}
          onEmail={setEmail}
          onName={setName}
          confirmDropVoice={confirmingDropVoice}
          onKeepVoice={() => setConfirmDropVoice(false)}
          onBack={requestUnpick}
          onConfirmBack={unpick}
          onSubmit={() => {
            if ((text.trim() || audio) && isEmailReady(emailMode, email)) {
              const trimmedEmail = emailMode !== "off" ? email.trim() || undefined : undefined;
              const trimmedName = showName ? name.trim() || undefined : undefined;
              if (trimmedName) onSubmit(text.trim(), audio, trimmedEmail, trimmedName);
              else if (trimmedEmail) onSubmit(text.trim(), audio, trimmedEmail);
              else onSubmit(text.trim(), audio);
            }
          }}
        />
      ) : (
        <PickBar
          sent={sent}
          hasDraft={hasDraft}
          confirmDiscard={confirmingDiscardDraft}
          hidden={hidden}
          onCancel={requestCancel}
          onKeepDraft={() => setConfirmDiscardDraft(false)}
          onConfirmDiscard={onCancel}
          buttonRef={pickBarButtonRef}
        />
      )}
    </EnsureDismissLayerProvider>
  );
}

function CommentDismissLayer({
  active,
  onDismiss,
  priority,
}: {
  active: boolean;
  onDismiss: () => void;
  priority: number;
}) {
  useDismissLayer(active, onDismiss, priority, { claimsPage: true });
  return null;
}

/** The red frame around what is under the pointer, or what was picked. */
function Outline({ rect }: { rect: Rect }) {
  return (
    <div
      aria-hidden="true"
      data-tellfix-outline=""
      className="pointer-events-none fixed z-[2147483646] rounded-sm border-2 border-error bg-error"
      style={{ left: rect.x - 4, top: rect.y - 4, width: rect.width + 8, height: rect.height + 8 }}
    />
  );
}

/** What to do, while picking. Bottom-centre, where the drawing bars sit. */
function PickBar({
  sent,
  hasDraft,
  confirmDiscard,
  hidden,
  onCancel,
  onKeepDraft,
  onConfirmDiscard,
  buttonRef,
}: {
  sent: number;
  hasDraft: boolean;
  confirmDiscard: boolean;
  hidden: boolean;
  onCancel: () => void;
  onKeepDraft: () => void;
  onConfirmDiscard: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const m = useWidgetMessages();
  const wasConfirmingRef = useRef(false);
  useLayoutEffect(() => {
    if (wasConfirmingRef.current && !confirmDiscard && !hidden) {
      buttonRef.current?.focus();
    }
    wasConfirmingRef.current = confirmDiscard;
  }, [confirmDiscard, buttonRef, hidden]);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] z-[2147483647] flex justify-center">
      <div className="pointer-events-auto flex max-w-[calc(100%-1rem)] flex-col gap-2 rounded-2xl bg-elevated px-4 py-2 shadow-3xl">
        {confirmDiscard && (
          <DiscardStrip
            message={m.commentDiscardDraft}
            keepLabel={m.commentKeepDraft}
            onKeep={onKeepDraft}
            onDiscard={onConfirmDiscard}
            dismissPriority={30}
            className="w-full"
          />
        )}
        <div role="status" className="flex items-center gap-3">
          <MessageSquarePlus className="h-4 w-4 shrink-0 text-emphasis" />
          {hasDraft ? (
            sent > 0 ? (
              <span className="text-sm text-default">
                <span className="text-emphasis">
                  {m.commentDraftKept}{" "}
                  {sent === 1 ? m.commentSentOne : formatMessage(m.commentSentMany, { count: sent })}{" "}
                  {m.commentPickNext}
                </span>{" "}
                <span className="text-muted">{m.commentOrDone}</span>
              </span>
            ) : (
              <span className="text-sm text-default">
                <span className="text-emphasis">
                  {m.commentDraftKept} {m.commentPickSomething}
                </span>{" "}
                <span className="text-muted">{m.commentKeysHint}</span>
              </span>
            )
          ) : sent > 0 ? (
            <span className="text-sm text-default">
              <span className="text-emphasis">
                {sent === 1 ? m.commentSent : formatMessage(m.commentSentMany, { count: sent })} {m.commentPickNext}
              </span>{" "}
              <span className="text-muted">{m.commentOrDone}</span>
            </span>
          ) : (
            <span className="text-sm text-default">
              <span className="text-emphasis">{m.commentPrompt}</span>{" "}
              <span className="text-muted">{m.commentKeysHint}</span>
            </span>
          )}
          {sent > 0 ? (
            <button
              ref={buttonRef}
              type="button"
              onClick={onCancel}
              aria-label={m.commentDoneLabel}
              className="shrink-0 rounded-xl bg-brand px-3 py-1.5 text-sm font-bold text-on-brand shadow-button focus-ring hover:bg-brand-hover active:bg-brand-hover"
            >
              {m.commentDone}
            </button>
          ) : (
            <button
              ref={buttonRef}
              type="button"
              onClick={onCancel}
              aria-label={m.commentStop}
              title={m.commentStop}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-default focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Popover({
  anchor,
  comment,
  text,
  audio,
  emailMode,
  email,
  showName,
  name,
  hidden,
  onText,
  onAudio,
  onVoiceBusyChange,
  onEmail,
  onName,
  confirmDropVoice,
  onKeepVoice,
  onBack,
  onConfirmBack,
  onSubmit,
}: {
  anchor: Rect;
  comment: PageComment;
  text: string;
  audio: Blob | null;
  emailMode: EmailCaptureMode;
  email: string;
  showName: boolean;
  name: string;
  hidden: boolean;
  onText: (text: string) => void;
  onAudio: (audio: Blob | null) => void;
  onVoiceBusyChange: (busy: boolean) => void;
  onEmail: (email: string) => void;
  onName: (name: string) => void;
  confirmDropVoice: boolean;
  onKeepVoice: () => void;
  onBack: () => void;
  onConfirmBack: () => void;
  onSubmit: () => void;
}) {
  const m = useWidgetMessages();
  const ref = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const wasConfirmingRef = useRef(false);
  const pressedRef = useRef(false);
  // Send waits while the voice note is recording or handing over its clip,
  // or what the user is still saying would be left out. Not while the mic
  // prompt is up: Send gives up on it by remounting the voice note.
  const [voice, setVoice] = useState<VoiceNotePhase>("idle");
  const [voiceKey, setVoiceKey] = useState(0);
  const emailErrorId = useId();
  const [emailSubmitted, setEmailSubmitted] = useState(false);
  // Measured before paint and tracked via ResizeObserver so dynamic content
  // (validation errors, DiscardStrip) keeps the popover inside viewport bounds.
  const [size, setSize] = useState({ width: 320, height: 240 });
  // Its height when it opened picks the side of the target it is on, so a
  // message that makes it taller never sends it to the other side.
  const [openedHeight, setOpenedHeight] = useState(240);
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Leaving the email field shows its message while the button that was
    // pressed is still down. Moving then would take it from under the pointer
    // and lose the click, so wait for the pointer to come up.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      if (pressedRef.current) return;
      const r = el.getBoundingClientRect();
      if (r.width && r.height) {
        setSize((prev) =>
          prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height },
        );
      }
    };
    measure();
    const opened = el.getBoundingClientRect().height;
    if (opened) setOpenedHeight(opened);
    if (typeof ResizeObserver !== "function") return;
    const press = () => {
      clearTimeout(settle);
      pressedRef.current = true;
    };
    const release = () => {
      if (!pressedRef.current) return;
      // After the click, which comes right behind the pointer.
      clearTimeout(settle);
      settle = setTimeout(() => {
        pressedRef.current = false;
        measure();
      }, 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      clearTimeout(settle);
      pressedRef.current = false;
      observer.disconnect();
      el.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (pressedRef.current) return;
    const r = ref.current?.getBoundingClientRect();
    if (r?.width && r.height) {
      setSize((prev) =>
        prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height },
      );
    }
    // Re-measure before paint when viewport bounds or dynamic sections change height.
  }, [viewportWidth, viewportHeight, confirmDropVoice, voice, emailMode, showName, comment.quote]);
  useLayoutEffect(() => {
    if (wasConfirmingRef.current && !confirmDropVoice) {
      textareaRef.current?.focus();
    }
    wasConfirmingRef.current = confirmDropVoice;
  }, [confirmDropVoice]);
  const { left, top } = placePopover(anchor, size, { width: viewportWidth, height: viewportHeight }, openedHeight);
  const title = useId();
  const voiceBusy = voice === "recording" || voice === "stopping";
  useEffect(() => {
    onVoiceBusyChange(voiceBusy);
  }, [voiceBusy, onVoiceBusyChange]);
  const hasContent = !!text.trim() || !!audio;
  const block = useSubmitBlock(voiceBusy, hasContent);
  const emailAlertActive = emailMode !== "off" && emailSubmitted && !isEmailReady(emailMode, email);
  const submitDescribedBy = block.on ? block.id : emailAlertActive ? emailErrorId : undefined;
  const dropMicRequest = () => {
    if (voice === "requesting") setVoiceKey((k) => k + 1);
  };
  const submit = () => {
    const blocker = getSubmitBlocker({ voiceBusy, hasContent, emailMode, email });
    if (blocker === "voice") {
      block.set("voice");
      return;
    }
    if (blocker === "content") {
      // Rendered now, so the text box is where it stays when focus scrolls to it.
      flushSync(() => block.set("content"));
      textareaRef.current?.focus();
      return;
    }
    if (blocker === "email") {
      // Rendered now: the message is there to scroll to, and keeping the voice
      // note has already put focus back in the comment.
      flushSync(() => {
        if (confirmDropVoice) onKeepVoice();
        block.set(null);
        setEmailSubmitted(true);
      });
      focusInvalidEmail(emailRef.current);
      return;
    }
    block.set(null);
    setEmailSubmitted(false);
    if (confirmDropVoice) onKeepVoice();
    dropMicRequest();
    onSubmit();
  };

  useDismissLayer(!hidden, onBack, 20);

  const absorb = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <div
        aria-hidden="true"
        data-tellfix-backdrop=""
        className="fixed inset-0 z-[2147483646]"
        onPointerDown={absorb}
        onPointerUp={absorb}
        onMouseDown={absorb}
        onMouseUp={absorb}
        // Not touchstart/touchend: cancelling touchend cancels the click the
        // tap makes, and the host element already stops both at its edge.
        onClick={(e) => {
          absorb(e);
          // The rest of a double or triple click whose first click picked:
          // the user meant the word or line, not "go back".
          if (e.detail <= 1) onBack();
        }}
      />
      <div
        ref={ref}
        role="dialog"
        aria-labelledby={title}
        className={`fixed z-[2147483647] flex ${popoverFitClass()} w-80 flex-col rounded-2xl bg-elevated p-4 shadow-3xl`}
        style={{ left, top }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <PanelHeader
          title={m.commentTitle}
          titleId={title}
          onClose={onBack}
          closeLabel={m.commentPickElse}
          className="mb-2 shrink-0"
        />

        {confirmDropVoice && (
          <DiscardStrip
            message={m.commentDropVoice}
            keepLabel={m.keep}
            discardLabel={m.drop}
            onKeep={onKeepVoice}
            onDiscard={onConfirmBack}
            dismissPriority={30}
            className="mb-2 shrink-0"
          />
        )}

        {/* The margin and padding leave room for the fields' focus outlines.
            Never squeezed to nothing: in a very short window the whole dialog
            scrolls instead. */}
        <div className="-m-1 min-h-20 flex-1 overflow-y-auto overscroll-contain p-1">
          {comment.quote ? (
            <ScrollRegion
              label={m.commentQuotedText}
              className="mb-2 max-h-20 overflow-y-auto rounded-lg bg-background p-2"
            >
              <blockquote className="text-xs text-default [overflow-wrap:anywhere]">
                &ldquo;{comment.quote}&rdquo;
              </blockquote>
            </ScrollRegion>
          ) : (
            visibleName(comment.element, m) && (
              <p className="mb-2 text-xs text-muted [overflow-wrap:anywhere]">{visibleName(comment.element, m)}</p>
            )
          )}

          <div className="overflow-hidden rounded-xl border border-default bg-background focus-within:border-interactive">
            <textarea
              ref={textareaRef}
              value={text}
              maxLength={10000}
              autoFocus
              aria-label={m.commentAriaLabel}
              {...block.field}
              onChange={(e) => onText(e.target.value)}
              placeholder={m.commentPlaceholder}
              className="h-20 w-full resize-none bg-transparent p-3 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring focus-ring-inset placeholder:text-muted"
            />
            {/* Saying it instead of typing it, or as well. */}
            <VoiceNote
              key={voiceKey}
              onChange={onAudio}
              onPhaseChange={setVoice}
              prompt={m.commentVoicePrompt}
              active={!hidden}
            />
          </div>
          <ContentError block={block} message={m.commentContentRequired} />

          {emailMode !== "off" && (
            <EmailField
              ref={emailRef}
              mode={emailMode}
              value={email}
              onChange={onEmail}
              showError={emailSubmitted}
              errorId={emailErrorId}
            />
          )}
          {showName && <NameField value={name} onChange={onName} />}
        </div>

        {block.on === "voice" && (
          <p id={block.id} role="alert" aria-live="assertive" className="mt-2 shrink-0 text-xs text-error">
            {m.voiceBusyError}
          </p>
        )}

        <button
          type="button"
          onMouseDown={(e) => {
            if (!isEmailReady(emailMode, email)) e.preventDefault();
          }}
          onClick={submit}
          aria-describedby={submitDescribedBy}
          className="mt-3 flex w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-brand py-2 text-sm font-bold text-on-brand shadow-button focus-ring hover:bg-brand-hover active:bg-brand-hover"
        >
          <Send className="h-4 w-4" /> {m.commentSubmit}
        </button>
      </div>
    </>
  );
}
