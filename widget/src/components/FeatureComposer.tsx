import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Importance } from "@tellfix/core";
import type { ReportField } from "@tellfix/shared";
import { AttachmentPicker } from "./AttachmentPicker.tsx";
import { CompactActionButton } from "./Buttons.tsx";
import { CaptureFailedNotice } from "./CaptureFailedNotice.tsx";
import { type ComposerBaseProps, ComposerShell } from "./ComposerShell.tsx";
import { Camera, Pencil } from "./icons.tsx";
import { VoiceNote } from "./VoiceNote.tsx";
import { loadStoredDraft, saveStoredDraft } from "../lib/draft-storage.ts";
import { filterFormFields, hasAnyFormValues, type FormFieldValues } from "../lib/form-fields.ts";
import { deepActiveElement } from "../lib/modal-focus.ts";
import { useCaptureRetryFocus } from "../lib/use-capture-retry-focus.ts";
import { useComposerDraftState } from "../lib/use-composer-draft.ts";
import { useSubmitBlock } from "../lib/use-submit-block.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { ContentError } from "./ContentError.tsx";

const IMPORTANCE_VALUES: readonly Importance[] = ["nice", "important", "critical"];

export interface FeatureComposerProps extends ComposerBaseProps {
  /** The attached screenshot, marked up, as an object URL. */
  screenshotUrl?: string;
  /** The attached screenshot is still rasterising or baking. */
  capturePending?: boolean;
  /** Take a screenshot to mark up. The built-in flow keeps this form mounted,
   *  hidden, until the markup is done, so what was typed survives. */
  onScreenshot: () => void;
  /** Drop the attached screenshot and stay on the form. */
  onRemoveScreenshot: () => void;
  /** Send it. A feature request needs text or a voice note. Send is held
   *  while a voice note is still recording. */
  onSubmit: (
    text: string,
    audio: Blob | null,
    importance: Importance | undefined,
    email?: string,
    name?: string,
    attachments?: File[],
    formFields?: ReportField[],
  ) => void;
}

/** The feature-request form. Words lead, typed or spoken: an idea is told, not
 *  shown. How much it matters and a screenshot are both optional. */
export function FeatureComposer({
  screenshotUrl,
  capturePending,
  captureFailed,
  onRetryCapture,
  position,
  onScreenshot,
  onEditMarkup,
  onRemoveScreenshot,
  onCancel,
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
}: FeatureComposerProps) {
  const m = useWidgetMessages();
  const importanceLabels: Record<Importance, string> = {
    nice: m.importanceNice,
    important: m.importanceImportant,
    critical: m.importanceCritical,
  };
  const [restored] = useState(() => (draftScope === undefined ? null : loadStoredDraft(draftScope, "feature")));
  const [text, setText] = useState(restored?.text ?? "");
  const [formValues, setFormValues] = useState<FormFieldValues>(() => restored?.formValues ?? {});
  const [audio, setAudio] = useState<Blob | null>(null);
  const [importance, setImportance] = useState<Importance | undefined>(restored?.importance);
  const visibleFormFields = useMemo(() => filterFormFields(formFields, "feature"), [formFields]);
  const [attachments, setAttachments] = useState<File[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const addScreenshotRef = useRef<HTMLButtonElement>(null);
  const removedFocusRef = useRef(false);
  const hasShot = !!screenshotUrl || !!capturePending;
  const { pendingRef, retryButtonRef, editMarkupRef, handleRetryCapture } = useCaptureRetryFocus({
    capturePending,
    captureFailed,
    screenshotUrl,
    onRetryCapture,
    fallbackRef: textareaRef,
  });

  const handleRemoveScreenshot = () => {
    removedFocusRef.current = true;
    onRemoveScreenshot();
  };

  useLayoutEffect(() => {
    if (!removedFocusRef.current || captureFailed || hasShot) return;
    removedFocusRef.current = false;
    const active = deepActiveElement();
    if (!active || active === document.body || active === document.documentElement) {
      addScreenshotRef.current?.focus();
    }
  }, [captureFailed, hasShot]);

  const draft = useComposerDraftState({
    hasContent:
      text.trim().length > 0 ||
      audio !== null ||
      importance !== undefined ||
      attachments.length > 0 ||
      hasAnyFormValues(visibleFormFields, formValues),
    hasStandaloneContent: hasShot,
    onDirtyChange,
    onCancel,
    confirmDiscard,
    onKeepEditing,
    onConfirmDiscard,
  });

  const canSend = !!text.trim() || !!audio;
  const block = useSubmitBlock(draft.voiceBusy, canSend);

  const handleTextChange = (next: string) => {
    setText(next);
    if (draft.showConfirm) draft.keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "feature", text: next, importance, formValues });
  };

  const toggleImportance = (value: Importance) => {
    const next = importance === value ? undefined : value;
    setImportance(next);
    if (draft.showConfirm) draft.keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "feature", text, importance: next, formValues });
  };

  const handleFormFieldChange = (id: string, value: string | boolean) => {
    const next = { ...formValues, [id]: value };
    setFormValues(next);
    if (draft.showConfirm) draft.keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "feature", text, importance, formValues: next });
  };

  return (
    <ComposerShell
      title={m.featureTitle}
      submitLabel={m.featureSubmitLabel}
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
      onContentBlocked={() => textareaRef.current?.focus()}
      onSubmit={(trimmedEmail, trimmedName, reportFormFields) => {
        const files = attachments.length > 0 ? attachments : undefined;
        if (reportFormFields) onSubmit(text, audio, importance, trimmedEmail, trimmedName, files, reportFormFields);
        else if (files) onSubmit(text, audio, importance, trimmedEmail, trimmedName, files);
        else if (trimmedName) onSubmit(text, audio, importance, trimmedEmail, trimmedName);
        else if (trimmedEmail) onSubmit(text, audio, importance, trimmedEmail);
        else onSubmit(text, audio, importance);
      }}
    >
      <div className="overflow-hidden rounded-xl border border-default bg-background focus-within:border-interactive">
        <textarea
          ref={textareaRef}
          value={text}
          maxLength={10000}
          autoFocus
          data-autofocus=""
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder={m.featurePlaceholder}
          aria-label={m.featureAriaLabel}
          {...block.field}
          className="h-24 w-full resize-none bg-transparent p-3 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring focus-ring-inset placeholder:text-muted"
        />
        <VoiceNote
          key={draft.voiceKey}
          onChange={setAudio}
          prompt={m.featureVoicePrompt}
          onPhaseChange={draft.setVoicePhase}
          active={active}
        />
      </div>
      <ContentError block={block} message={m.featureContentRequired} />

      <p className="mb-1.5 mt-3 text-xs text-muted">{m.importancePrompt}</p>
      <div className="flex gap-1.5" role="group" aria-label={m.importanceGroupLabel}>
        {IMPORTANCE_VALUES.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={importance === value}
            onClick={() => toggleImportance(value)}
            // The chosen one is filled; the others only take a darker label on
            // hover, so a hovered option never looks chosen.
            className={`flex-1 rounded-lg border px-2 py-1.5 text-xs focus-ring ${
              importance === value
                ? "border-interactive bg-interactive-hover text-emphasis active:opacity-80"
                : "border-default text-default hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
            }`}
          >
            {importanceLabels[value]}
          </button>
        ))}
      </div>

      {captureFailed ? (
        <CaptureFailedNotice
          className="mt-3"
          message={m.captureFailedFeature}
          onRetry={handleRetryCapture}
          onDismiss={handleRemoveScreenshot}
          retryButtonRef={retryButtonRef}
        />
      ) : hasShot ? (
        <div
          ref={pendingRef}
          tabIndex={capturePending ? -1 : undefined}
          className={`mt-3 flex items-center gap-2.5${capturePending ? " rounded-md focus-ring" : ""}`}
        >
          {screenshotUrl ? (
            <img
              src={screenshotUrl}
              alt={m.attachedScreenshotAlt}
              className="h-12 w-20 shrink-0 rounded-md bg-background object-cover object-top"
            />
          ) : (
            // Still baking: a static ellipsis, not a spinner.
            <span className="flex h-12 w-20 shrink-0 items-center justify-center rounded-md bg-background text-xs text-muted">
              …
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
            <span className="text-xs text-default">{m.screenshotAttached}</span>
            <div className="flex items-center gap-3">
              {onEditMarkup && screenshotUrl && (
                <CompactActionButton
                  ref={editMarkupRef}
                  onClick={onEditMarkup}
                  className="text-default hover:text-emphasis"
                >
                  <Pencil className="h-3 w-3" /> {m.editMarkup}
                </CompactActionButton>
              )}
              <CompactActionButton onClick={handleRemoveScreenshot} className="text-muted hover:text-emphasis">
                {m.removeScreenshot}
              </CompactActionButton>
            </div>
          </div>
        </div>
      ) : (
        <CompactActionButton
          ref={addScreenshotRef}
          onClick={onScreenshot}
          className="mt-3 text-default hover:text-emphasis"
        >
          <Camera className="h-3.5 w-3.5" /> {m.addScreenshot}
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
