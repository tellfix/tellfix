import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EmailCaptureMode, ReportField, WidgetFormField } from "@tellfix/shared";
import { CompactActionButton } from "./Buttons.tsx";
import { CustomFormFields } from "./CustomFormFields.tsx";
import { ImageOff, Pencil, Play, Send } from "./icons.tsx";
import { DiscardStrip } from "./DiscardStrip.tsx";
import { EmailField, NameField } from "./EmailField.tsx";
import { useReporterContact } from "../lib/reporter-contact.ts";
import { useLiveAnnouncer } from "../lib/live-announcer-context.ts";
import { PanelHeader } from "./PanelHeader.tsx";
import { VoiceNote, type VoiceNoteErrorKind, type VoiceNotePhase } from "./VoiceNote.tsx";
import { loadStoredDraft, saveStoredDraft } from "../lib/draft-storage.ts";
import { focusInvalidEmail, isEmailReady } from "../lib/email.ts";
import {
  filterFormFields,
  findFirstInvalidFormField,
  focusInvalidFormField,
  hasAnyFormValues,
  toReportFormFields,
  type FormFieldValues,
} from "../lib/form-fields.ts";
import { panelClass, type Position } from "../lib/position.ts";

/** The bug report's last step: the capture, and what the user says about it. */
export interface ComposerProps {
  /** The screenshot, or a recording's last frame, as an object URL. Already
   *  carries the user's marks once their bake lands. */
  screenshotUrl?: string;
  /** A session recording is attached. */
  sessionReady?: boolean;
  /** The recording caught the user's voice, so the composer needn't ask for it. */
  voiceCaptured?: boolean;
  /** That voice, played back in the form so the user can hear what goes out,
   *  and delete it to record a note in its place. Unset, the form only says a
   *  voice was caught. */
  voiceClip?: Blob;
  /** The user deleted `voiceClip`: leave it out of the report. */
  onDeleteVoice?: () => void;
  /** Screenshot still rasterising - the composer opens without waiting for it. */
  capturePending?: boolean;
  /** The screenshot could not be taken. The report still goes out with words. */
  captureFailed?: boolean;
  /** The viewport corner it sits in. */
  position: Position;
  /** Throw the report away and close. */
  onCancel: () => void;
  /** Return to the markup overlay to adjust screenshot annotations. */
  onEditMarkup?: () => void;
  /** Send the report with what the user typed, the voice note, their
   *  optional email and name, and any custom form field answers. Send is held
   *  while a voice note is still recording. */
  onSubmit: (text: string, audio: Blob | null, email?: string, name?: string, formFields?: ReportField[]) => void;
  /** Project-configured custom form fields (filtered to `bug` and `both`). */
  formFields?: WidgetFormField[];
  /** A line under the panel's title, such as which project reports go to.
   *  The browser extension sets it; a page's own widget has none. */
  caption?: string;
  /** Whether to collect the reporter's email address in this composer. */
  emailMode?: EmailCaptureMode;
  /** Prefilled email remembered from an earlier report for this project. */
  defaultEmail?: string;
  /** Whether to collect an optional guest name in this composer. */
  showName?: boolean;
  /** Prefilled guest name remembered from an earlier report for this project. */
  defaultName?: string;
  /** Whether the form holds something the user typed or said, each time
   *  that changes. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Keep what the user types in this tab's `sessionStorage` under this name
   *  (the widget passes the project key), so a reload on the same page brings
   *  it back. Unset, the default, keeps it in memory only. Only the words are
   *  kept; whoever sends the report calls `clearStoredDraft(draftScope)`. */
  draftScope?: string;
  /** False while the form is put away with its draft: a voice note being
   *  recorded stops and keeps its clip. */
  active?: boolean;
  /** Controlled inline discard confirmation state when managed by App. */
  confirmDiscard?: boolean;
  /** Dismiss the controlled inline confirmation and keep editing. */
  onKeepEditing?: () => void;
  /** Confirm discarding the draft when managed by App. */
  onConfirmDiscard?: () => void;
}

export function Composer({
  screenshotUrl,
  sessionReady,
  voiceCaptured,
  voiceClip,
  onDeleteVoice,
  capturePending,
  captureFailed,
  position,
  onCancel,
  onEditMarkup,
  onSubmit,
  formFields,
  caption,
  emailMode = "off",
  defaultEmail = "",
  showName = false,
  defaultName = "",
  onDirtyChange,
  draftScope,
  active = true,
  confirmDiscard,
  onKeepEditing,
  onConfirmDiscard,
}: ComposerProps) {
  const [restored] = useState(() => (draftScope === undefined ? null : loadStoredDraft(draftScope, "bug")));
  const initialText = restored?.text ?? "";
  const [text, setText] = useState(initialText);
  const [formValues, setFormValues] = useState<FormFieldValues>(() => restored?.formValues ?? {});
  const [audio, setAudio] = useState<Blob | null>(null);
  const { email, setEmail, name, setName } = useReporterContact(defaultEmail, defaultName);
  const [emailSubmitAttempted, setEmailSubmitAttempted] = useState(false);
  const [formSubmitAttempted, setFormSubmitAttempted] = useState(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const formControlRefs = useRef(new Map<string, HTMLElement>());
  const registerFormControl = useCallback((id: string, el: HTMLElement | null) => {
    if (el) formControlRefs.current.set(id, el);
    else formControlRefs.current.delete(id);
  }, []);
  const visibleFormFields = useMemo(() => filterFormFields(formFields, "bug"), [formFields]);
  // The record flow already captures voice, so the composer only offers a mic
  // when there isn't one attached already, or plays back the one there is.
  const voiceDone = !!voiceCaptured;
  const [typing, setTyping] = useState(voiceDone || initialText.length > 0);
  // Whether the textarea takes focus when it opens. Not when it opens beside
  // a voice error the mic is worth retrying (focus stays on the mic), nor
  // while the form is put away (focus belongs to the host page then).
  const [focusTyping, setFocusTyping] = useState(true);
  const openTyping = (focus: boolean) => {
    if (typing) return;
    setFocusTyping(focus);
    setTyping(true);
  };
  const onVoiceError = (_message: string, kind: VoiceNoteErrorKind) => openTyping(kind === "mic" && active);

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

  const { announce } = useLiveAnnouncer();
  useEffect(
    () => (capturePending ? announce("Grabbing the screenshot...", "polite") : undefined),
    [capturePending, announce],
  );

  const dirty = text.trim().length > 0 || audio !== null || voiceBusy || hasAnyFormValues(formValues);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const [localConfirm, setLocalConfirm] = useState(false);
  const controlledConfirm = confirmDiscard !== undefined;
  const standaloneDirty = dirty || !!sessionReady || voiceDone;
  const showConfirm = controlledConfirm ? confirmDiscard : localConfirm && standaloneDirty;

  const requestClose = () => {
    if (controlledConfirm) {
      onCancel();
      return;
    }
    if (standaloneDirty) setLocalConfirm(true);
    else onCancel();
  };

  const keepEditing = () => {
    if (controlledConfirm) onKeepEditing?.();
    else setLocalConfirm(false);
  };

  const handleConfirmDiscard = () => {
    if (controlledConfirm) {
      (onConfirmDiscard ?? onCancel)();
    } else {
      setLocalConfirm(false);
      onCancel();
    }
  };

  const handleTextChange = (next: string) => {
    setText(next);
    if (showConfirm) keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "bug", text: next, formValues });
  };
  const handleFormFieldChange = (id: string, value: string | boolean) => {
    const next = { ...formValues, [id]: value };
    setFormValues(next);
    if (showConfirm) keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "bug", text, formValues: next });
  };
  const canSend = !voiceBusy && (!captureFailed || !!text.trim() || !!audio || voiceDone || !!sessionReady);

  const submit = () => {
    if (!canSend) return;
    if (!isEmailReady(emailMode, email)) {
      // Rendered now, so the message is there to scroll to.
      flushSync(() => {
        if (showConfirm) keepEditing();
        setEmailSubmitAttempted(true);
      });
      focusInvalidEmail(emailInputRef.current);
      return;
    }
    const invalidFieldId = findFirstInvalidFormField(visibleFormFields, formValues);
    if (invalidFieldId) {
      flushSync(() => {
        if (showConfirm) keepEditing();
        setFormSubmitAttempted(true);
      });
      focusInvalidFormField(formControlRefs.current.get(invalidFieldId) ?? null);
      return;
    }
    if (showConfirm) keepEditing();
    dropMicRequest();
    const trimmedEmail = emailMode !== "off" ? email.trim() || undefined : undefined;
    const trimmedName = showName ? name.trim() || undefined : undefined;
    const reportFormFields = toReportFormFields(visibleFormFields, formValues);
    if (reportFormFields.length > 0) onSubmit(text, audio, trimmedEmail, trimmedName, reportFormFields);
    else if (trimmedName) onSubmit(text, audio, trimmedEmail, trimmedName);
    else if (trimmedEmail) onSubmit(text, audio, trimmedEmail);
    else onSubmit(text, audio);
  };

  return (
    <div
      className={`${panelClass(position)} w-96 rounded-2xl bg-elevated p-4 shadow-3xl`}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <PanelHeader title="Send feedback" onClose={requestClose} />
      {caption && <p className="-mt-2 mb-3 truncate text-xs text-muted">{caption}</p>}
      {showConfirm && (
        <DiscardStrip message="Discard this draft?" onKeep={keepEditing} onDiscard={handleConfirmDiscard} />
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
          <ImageOff className="h-3.5 w-3.5 shrink-0" /> Couldn&apos;t grab the screenshot - your note still gets
          through.
        </p>
      ) : sessionReady && screenshotUrl ? (
        <>
          <div className="relative mb-3 overflow-hidden rounded-lg">
            <img src={screenshotUrl} alt="Recording preview" className="max-h-44 w-full bg-background object-contain" />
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
        <div className="relative mb-3 overflow-hidden rounded-lg">
          <img src={screenshotUrl} alt="Captured screenshot" className="max-h-44 w-full bg-background object-contain" />
          {onEditMarkup && (
            <button
              type="button"
              onClick={onEditMarkup}
              className="absolute bottom-2 right-2 flex items-center gap-1 rounded-md border border-default bg-elevated px-2 py-1 text-xs text-emphasis shadow-3xl focus-ring hover:bg-interactive-hover"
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
        {(!voiceDone || voiceClip) && (
          <VoiceNote
            key={voiceKey}
            clip={voiceDone ? voiceClip : undefined}
            onDeleteClip={onDeleteVoice}
            onChange={setAudio}
            onPhaseChange={setVoicePhase}
            onError={onVoiceError}
            autoFocus={!typing || !focusTyping}
            active={active}
          />
        )}
        {typing && (
          <div>
            <textarea
              value={text}
              maxLength={10000}
              autoFocus={focusTyping}
              data-autofocus={focusTyping ? "" : undefined}
              aria-label={voiceDone ? "Additional details" : "Describe what went wrong"}
              onChange={(e) => handleTextChange(e.target.value)}
              placeholder={voiceDone ? "Anything to add?" : "Describe what went wrong"}
              className="h-20 w-full resize-none bg-transparent p-3 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring focus-ring-inset placeholder:text-muted"
            />
          </div>
        )}
      </div>

      {!typing && (
        <CompactActionButton onClick={() => openTyping(true)} className="mt-2 text-default hover:text-emphasis">
          <Pencil className="h-3 w-3" /> Prefer to type?
        </CompactActionButton>
      )}

      {emailMode !== "off" && (
        <EmailField
          ref={emailInputRef}
          mode={emailMode}
          value={email}
          onChange={setEmail}
          showError={emailSubmitAttempted}
        />
      )}
      {showName && <NameField value={name} onChange={setName} />}
      <CustomFormFields
        fields={visibleFormFields}
        values={formValues}
        onChange={handleFormFieldChange}
        showErrors={formSubmitAttempted}
        registerControl={registerFormControl}
      />

      <button
        onMouseDown={(e) => {
          if (!isEmailReady(emailMode, email) || findFirstInvalidFormField(visibleFormFields, formValues)) {
            e.preventDefault();
          }
        }}
        onClick={submit}
        disabled={!canSend}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2 text-sm font-bold text-on-brand shadow-button focus-ring hover:bg-brand-hover disabled:opacity-40"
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
