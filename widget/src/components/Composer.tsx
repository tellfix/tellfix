import { useEffect, useMemo, useRef, useState } from "react";
import type { ReportField } from "@tellfix/shared";
import { AttachmentPicker } from "./AttachmentPicker.tsx";
import { CompactActionButton } from "./Buttons.tsx";
import { CaptureFailedNotice } from "./CaptureFailedNotice.tsx";
import { type ComposerBaseProps, ComposerShell } from "./ComposerShell.tsx";
import { Pencil } from "./icons.tsx";
import { useLiveAnnouncer } from "../lib/live-announcer-context.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { VoiceNote, type VoiceNoteErrorKind } from "./VoiceNote.tsx";
import { loadStoredDraft, saveStoredDraft } from "../lib/draft-storage.ts";
import { filterFormFields, hasAnyFormValues, type FormFieldValues } from "../lib/form-fields.ts";
import { useComposerDraftState } from "../lib/use-composer-draft.ts";
import { useCaptureRetryFocus } from "../lib/use-capture-retry-focus.ts";
import { useSubmitBlock } from "../lib/use-submit-block.ts";
import { ContentError } from "./ContentError.tsx";

/** The bug report's last step: the capture, and what the user says about it. */
export interface ComposerProps extends ComposerBaseProps {
  /** The screenshot, or a recording's last frame, as an object URL. Already
   *  carries the user's marks once their bake lands. */
  screenshotUrl?: string;
  /** Screenshot still rasterising - the composer opens without waiting for it. */
  capturePending?: boolean;
  /** A session recording is attached. */
  sessionReady?: boolean;
  /** How the session was captured: live recording or attached rolling replay. */
  sessionSource?: "recording" | "replay";
  /** The recording caught the user's voice, so the composer needn't ask for it. */
  voiceCaptured?: boolean;
  /** That voice, played back in the form so the user can hear what goes out,
   *  and delete it to record a note in its place. Unset, the form only says a
   *  voice was caught. */
  voiceClip?: Blob;
  /** The user deleted `voiceClip`: leave it out of the report. */
  onDeleteVoice?: () => void;
  /** Send the report with what the user typed, the voice note, their optional
   *  email and name, any attached files, and any custom form field answers.
   *  Send is held while a voice note is still recording. */
  onSubmit: (
    text: string,
    audio: Blob | null,
    email?: string,
    name?: string,
    attachments?: File[],
    formFields?: ReportField[],
  ) => void;
}

export function Composer({
  screenshotUrl,
  sessionReady,
  sessionSource,
  voiceCaptured,
  voiceClip,
  onDeleteVoice,
  capturePending,
  captureFailed,
  onRetryCapture,
  position,
  onCancel,
  onEditMarkup,
  onSubmit,
  formFields,
  caption,
  emailMode,
  defaultEmail,
  showName,
  defaultName,
  onDirtyChange,
  draftScope,
  active = true,
  confirmDiscard,
  onKeepEditing,
  onConfirmDiscard,
}: ComposerProps) {
  const m = useWidgetMessages();
  const [restored] = useState(() => (draftScope === undefined ? null : loadStoredDraft(draftScope, "bug")));
  const initialText = restored?.text ?? "";
  const [text, setText] = useState(initialText);
  const [formValues, setFormValues] = useState<FormFieldValues>(() => restored?.formValues ?? {});
  const [audio, setAudio] = useState<Blob | null>(null);
  const visibleFormFields = useMemo(() => filterFormFields(formFields, "bug"), [formFields]);
  const [attachments, setAttachments] = useState<File[]>([]);
  // The record flow already captures voice, so the composer only offers a mic
  // when there isn't one attached already, or plays back the one there is.
  const voiceDone = !!voiceCaptured;
  const [typing, setTyping] = useState(voiceDone || initialText.length > 0 || !!captureFailed);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Whether the textarea takes focus when it opens. Not when it opens beside
  // a voice error the mic is worth retrying (focus stays on the mic), nor
  // while the form is put away (focus belongs to the host page then).
  const [focusTyping, setFocusTyping] = useState(true);
  const openTyping = (focus: boolean) => {
    if (typing) return;
    setFocusTyping(focus);
    setTyping(true);
  };
  // Without a screenshot the note is all there is, so the box opens for it. A
  // capture that fails late leaves the focus where the user already is.
  if (captureFailed && !typing) openTyping(false);
  const onVoiceError = (_message: string, kind: VoiceNoteErrorKind) => {
    const toTyping = kind === "mic" && active;
    openTyping(toTyping);
    if (toTyping && captureFailed && !text) textareaRef.current?.focus();
  };

  const draft = useComposerDraftState({
    hasContent:
      text.trim().length > 0 ||
      audio !== null ||
      attachments.length > 0 ||
      hasAnyFormValues(visibleFormFields, formValues),
    hasStandaloneContent: !!sessionReady || voiceDone,
    onDirtyChange,
    onCancel,
    confirmDiscard,
    onKeepEditing,
    onConfirmDiscard,
  });

  const { announce } = useLiveAnnouncer();
  useEffect(
    () => (capturePending ? announce(m.grabbingScreenshotAnnounce, "polite") : undefined),
    [capturePending, announce, m.grabbingScreenshotAnnounce],
  );
  const { pendingRef, retryButtonRef, editMarkupRef, handleRetryCapture } = useCaptureRetryFocus({
    capturePending,
    captureFailed,
    screenshotUrl,
    onRetryCapture,
    fallbackRef: textareaRef,
  });

  const canSend = !captureFailed || !!text.trim() || !!audio || voiceDone || !!sessionReady;
  const block = useSubmitBlock(draft.voiceBusy, canSend);

  const handleTextChange = (next: string) => {
    setText(next);
    if (draft.showConfirm) draft.keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "bug", text: next, formValues });
  };

  const handleFormFieldChange = (id: string, value: string | boolean) => {
    const next = { ...formValues, [id]: value };
    setFormValues(next);
    if (draft.showConfirm) draft.keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "bug", text, formValues: next });
  };

  return (
    <ComposerShell
      title={m.panelTitle}
      submitLabel={m.submitLabel}
      position={position}
      caption={caption}
      emailMode={emailMode}
      defaultEmail={defaultEmail}
      showName={showName}
      defaultName={defaultName}
      formFields={visibleFormFields}
      formValues={formValues}
      onFormFieldChange={handleFormFieldChange}
      draft={draft}
      canSend={canSend}
      block={block}
      onContentBlocked={() => {
        openTyping(true);
        textareaRef.current?.focus();
      }}
      onSubmit={(trimmedEmail, trimmedName, reportFormFields) => {
        const files = attachments.length > 0 ? attachments : undefined;
        if (reportFormFields) onSubmit(text, audio, trimmedEmail, trimmedName, files, reportFormFields);
        else if (files) onSubmit(text, audio, trimmedEmail, trimmedName, files);
        else if (trimmedName) onSubmit(text, audio, trimmedEmail, trimmedName);
        else if (trimmedEmail) onSubmit(text, audio, trimmedEmail);
        else onSubmit(text, audio);
      }}
    >
      {capturePending ? (
        // Static words, not a spinner: nothing in the widget moves.
        <div
          key="capture-pending"
          ref={pendingRef}
          tabIndex={-1}
          className="mb-3 flex h-40 items-center justify-center rounded-lg bg-background focus-ring"
        >
          <span className="text-xs text-muted">{m.grabbingScreenshot}</span>
        </div>
      ) : captureFailed ? (
        <CaptureFailedNotice
          className="mb-3"
          message={m.captureFailedBug}
          onRetry={handleRetryCapture}
          retryButtonRef={retryButtonRef}
        />
      ) : sessionReady && screenshotUrl ? (
        <>
          <div className="mb-3 overflow-hidden rounded-lg">
            <img
              src={screenshotUrl}
              alt={sessionSource === "replay" ? m.replayPreviewAlt : m.recordingPreviewAlt}
              className="max-h-44 w-full bg-background object-contain"
            />
          </div>
          {/* What was captured, voice included, is said in the body rather
              than in a caption laid over the preview. */}
          <SessionNote voice={voiceCaptured} source={sessionSource} />
        </>
      ) : screenshotUrl ? (
        <div className="relative mb-3 overflow-hidden rounded-lg">
          <img
            src={screenshotUrl}
            alt={m.capturedScreenshotAlt}
            className="max-h-44 w-full bg-background object-contain"
          />
          {onEditMarkup && (
            <button
              ref={editMarkupRef}
              type="button"
              onClick={onEditMarkup}
              className="absolute bottom-2 right-2 flex items-center gap-1 rounded-md border border-default bg-elevated px-2 py-1 text-xs text-emphasis shadow-3xl focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
            >
              <Pencil className="h-3 w-3" /> {m.editMarkup}
            </button>
          )}
        </div>
      ) : sessionReady ? (
        <SessionNote voice={voiceCaptured} source={sessionSource} />
      ) : null}

      {/* Voice leads and is the only thing on screen by default - an empty
          textarea sitting above it made the panel look inert and buried the mic.
          Typing is one click away for whoever wants it. */}
      <div className="overflow-hidden rounded-xl border border-default bg-background focus-within:border-interactive">
        {(!voiceDone || voiceClip) && (
          <VoiceNote
            key={draft.voiceKey}
            clip={voiceDone ? voiceClip : undefined}
            onDeleteClip={onDeleteVoice}
            onChange={setAudio}
            onPhaseChange={draft.setVoicePhase}
            onError={onVoiceError}
            autoFocus={!typing || !focusTyping}
            active={active}
          />
        )}
        {typing && (
          <div>
            <textarea
              ref={textareaRef}
              value={text}
              maxLength={10000}
              autoFocus={focusTyping}
              data-autofocus={focusTyping ? "" : undefined}
              aria-label={voiceDone ? m.additionalDetailsLabel : m.describeIssueLabel}
              {...block.field}
              onChange={(e) => handleTextChange(e.target.value)}
              placeholder={voiceDone ? m.anythingToAddPlaceholder : m.describeIssuePlaceholder}
              className="h-20 w-full resize-none bg-transparent p-3 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring focus-ring-inset placeholder:text-muted"
            />
          </div>
        )}
      </div>

      <ContentError block={block} message={m.bugContentRequired} />

      {!typing && (
        <CompactActionButton onClick={() => openTyping(true)} className="mt-2 text-default hover:text-emphasis">
          <Pencil className="h-3 w-3" /> {m.preferToType}
        </CompactActionButton>
      )}

      <AttachmentPicker
        files={attachments}
        onChange={(next) => {
          setAttachments(next);
          if (draft.showConfirm) draft.keepEditing();
        }}
      />
    </ComposerShell>
  );
}

/** What a recording or replay attached, in the panel's own words. */
function SessionNote({ voice, source }: { voice?: boolean; source?: "recording" | "replay" }) {
  const m = useWidgetMessages();
  return (
    <p className="mb-3 text-sm text-default">
      {source === "replay" ? m.replayAttached : voice ? m.sessionRecordedWithVoice : m.sessionRecorded}
    </p>
  );
}
