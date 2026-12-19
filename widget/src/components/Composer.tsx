import { useCallback, useEffect, useState } from "react";
import { ImageOff, Pencil, Play, Send, X } from "./icons.tsx";
import { VoiceNote, type VoiceNotePhase } from "./VoiceNote.tsx";
import { panelClass, type Position } from "../lib/position.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";

/** The bug report's last step: the capture, and what the user says about it. */
export interface ComposerProps {
  /** The screenshot, or a recording's last frame, as an object URL. Already
   *  carries the user's marks once their bake lands. */
  screenshotUrl?: string;
  /** A session recording is attached. */
  sessionReady?: boolean;
  /** The recording caught the user's voice, so the composer needn't ask for it. */
  voiceCaptured?: boolean;
  /** Screenshot still rasterising - the composer opens without waiting for it. */
  capturePending?: boolean;
  /** The screenshot could not be taken. The report still goes out with words. */
  captureFailed?: boolean;
  /** The viewport corner it sits in. */
  position: Position;
  /** Throw the report away and close. */
  onCancel: () => void;
  /** Send the report with what the user typed and the voice note, if any.
   *  Send is held while a voice note is still recording. */
  onSubmit: (text: string, audio: Blob | null) => void;
  /** A line under the panel's title, such as which project reports go to.
   *  The browser extension sets it; a page's own widget has none. */
  caption?: string;
  /** Return to MarkupOverlay to edit annotations on the screenshot. */
  onEditMarkup?: () => void;
  /** Whether the user drew annotations on the screenshot. */
  hasMarks?: boolean;
  /** Reports whether this composer currently holds unsaved draft work. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Whether this panel is currently visible and accepting Escape dismissal. */
  active?: boolean;
}

export function Composer({
  screenshotUrl,
  sessionReady,
  voiceCaptured,
  capturePending,
  captureFailed,
  position,
  onCancel,
  onSubmit,
  caption,
  onEditMarkup,
  hasMarks = false,
  onDirtyChange,
  active = true,
}: ComposerProps) {
  const [text, setText] = useState("");
  const [audio, setAudio] = useState<Blob | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The record flow already captures voice, so the composer only offers a mic
  // when there isn't one attached already.
  const voiceDone = !!voiceCaptured;
  const [typing, setTyping] = useState(voiceDone);

  // Held while a voice note is recording or handing over its clip: sending
  // then would leave out what the user is in the middle of saying. Not while
  // the mic prompt is up - that can wait forever - and Send then gives up on
  // the prompt by remounting the voice note.
  const [voicePhase, setVoicePhase] = useState<VoiceNotePhase>("idle");
  const [voiceKey, setVoiceKey] = useState(0);
  const voiceBusy = voicePhase === "recording" || voicePhase === "stopping";
  const dropMicRequest = () => {
    if (voicePhase === "requesting") setVoiceKey((k) => k + 1);
  };

  const dirty =
    !!text.trim() || !!audio || voiceBusy || voiceDone || !!sessionReady || hasMarks;
  const confirming = confirmDiscard && dirty && active;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const requestClose = useCallback(() => {
    if (dirty) setConfirmDiscard(true);
    else onCancel();
  }, [dirty, onCancel]);

  useDismissLayer(active && !confirming, requestClose, 10);
  useDismissLayer(confirming, () => setConfirmDiscard(false), 20);

  const canSend =
    !voiceBusy && (!captureFailed || !!text.trim() || !!audio || voiceDone || !!sessionReady);

  return (
    <div
      className={`${panelClass(position)} w-96 rounded-2xl bg-elevated p-4 shadow-3xl`}
    >
      <div className="mb-3 flex items-center justify-between">
        <span className="text-sm font-bold text-emphasis">Send feedback</span>
        <button
          onClick={requestClose}
          aria-label="Close"
          className="rounded-md text-muted outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {caption && <p className="-mt-2 mb-3 truncate text-xs text-muted">{caption}</p>}

      {confirming && (
        <div
          role="region"
          aria-label="Discard confirmation"
          className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-default bg-background px-3 py-2"
        >
          <span className="text-xs text-muted">Discard this draft?</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmDiscard(false)}
              className="rounded-md border border-default bg-interactive px-2.5 py-1 text-xs text-default outline-none hover:bg-interactive-hover hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
            >
              Keep editing
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmDiscard(false);
                onCancel();
              }}
              className="rounded-md border border-error bg-error px-2.5 py-1 text-xs font-bold text-error outline-none hover:bg-error-hover focus-visible:ring-[3px] focus-visible:ring-error"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {capturePending ? (
        // Static words, not a spinner: nothing in the widget moves.
        <div className="mb-3 flex h-40 items-center justify-center rounded-lg bg-background">
          <span className="text-xs text-muted">Grabbing the screenshot…</span>
        </div>
      ) : captureFailed ? (
        <p
          role="alert"
          aria-live="assertive"
          className="mb-3 flex items-center gap-2 rounded-lg bg-background p-3 text-xs text-default"
        >
          <ImageOff className="h-3.5 w-3.5 shrink-0" /> Couldn&apos;t grab the screenshot - your
          note still gets through.
        </p>
      ) : sessionReady && screenshotUrl ? (
        <>
          <div className="relative mb-3 overflow-hidden rounded-lg">
            <img
              src={screenshotUrl}
              alt="Recording preview"
              className="max-h-44 w-full bg-background object-contain"
            />
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-brand">
                <Play className="h-4 w-4 text-on-brand" />
              </span>
            </span>
          </div>
          {/* What was captured, voice included, is said in the body rather
              than in a caption laid over the preview. */}
          <SessionNote voice={voiceCaptured} />
        </>
      ) : screenshotUrl ? (
        <div className="relative mb-3 overflow-hidden rounded-lg bg-background">
          <img
            src={screenshotUrl}
            alt="Captured screenshot"
            className="max-h-44 w-full object-contain"
          />
          {onEditMarkup && (
            <button
              type="button"
              onClick={onEditMarkup}
              className="absolute bottom-2 right-2 flex items-center gap-1.5 rounded-md border border-default bg-elevated px-2.5 py-1 text-xs text-default shadow-button outline-none hover:bg-interactive-hover hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
            >
              <Pencil className="h-3 w-3" /> Edit markup
            </button>
          )}
        </div>
      ) : sessionReady ? (
        <SessionNote voice={voiceCaptured} />
      ) : null}

      {/* Voice leads and is the only thing on screen by default - an empty
          textarea sitting above it made the panel look inert and buried the mic.
          Typing is one click away for whoever wants it. */}
      <div className="overflow-hidden rounded-xl border border-default bg-background focus-within:border-interactive">
        {!voiceDone && (
          <VoiceNote
            key={voiceKey}
            onChange={setAudio}
            onPhaseChange={setVoicePhase}
            autoFocus={!typing}
          />
        )}
        {typing && (
          <div>
            <textarea
              value={text}
              maxLength={10000}
              autoFocus
              data-autofocus=""
              onChange={(e) => setText(e.target.value)}
              placeholder={voiceDone ? "Anything to add?" : "Describe what went wrong"}
              className="h-20 w-full resize-none bg-transparent p-3 text-sm text-default pointer-coarse:text-[16px] outline-none placeholder:text-muted"
            />
          </div>
        )}
      </div>

      {!typing && (
        <button
          onClick={() => setTyping(true)}
          className="mt-2 flex items-center gap-1.5 rounded-md text-xs text-default outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          <Pencil className="h-3 w-3" /> Prefer to type?
        </button>
      )}

      <button
        onClick={() => {
          dropMicRequest();
          onSubmit(text, audio);
        }}
        disabled={!canSend}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2 text-sm font-bold text-on-brand shadow-button outline-none hover:bg-brand-hover focus-visible:ring-[3px] focus-visible:ring-focus disabled:opacity-40"
      >
        <Send className="h-4 w-4" /> Send
      </button>
    </div>
  );
}

/** What a recording attached, in the panel's own words. */
function SessionNote({ voice }: { voice?: boolean }) {
  return (
    <p className="mb-3 text-sm text-default">
      ✓ Session recorded{voice ? " with voice" : ""} - it will replay in the dashboard.
    </p>
  );
}
