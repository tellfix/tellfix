import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Importance } from "@tellfix/core";
import type { EmailCaptureMode, ReportField, WidgetFormField } from "@tellfix/shared";
import { CompactActionButton } from "./Buttons.tsx";
import { CustomFormFields } from "./CustomFormFields.tsx";
import { Camera, ImageOff, Pencil, Send } from "./icons.tsx";
import { DiscardStrip } from "./DiscardStrip.tsx";
import { EmailField, NameField } from "./EmailField.tsx";
import { useReporterContact } from "../lib/reporter-contact.ts";
import { PanelHeader } from "./PanelHeader.tsx";
import { VoiceNote, type VoiceNotePhase } from "./VoiceNote.tsx";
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

const IMPORTANCE: Array<{ value: Importance; label: string }> = [
  { value: "nice", label: "Nice to have" },
  { value: "important", label: "Important" },
  { value: "critical", label: "Blocking me" },
];

export interface FeatureComposerProps {
  /** The attached screenshot, marked up, as an object URL. */
  screenshotUrl?: string;
  /** The attached screenshot is still rasterising or baking. */
  capturePending?: boolean;
  /** The screenshot could not be taken. The request still goes out. */
  captureFailed?: boolean;
  /** The viewport corner it sits in. */
  position: Position;
  /** Take a screenshot to mark up. The built-in flow keeps this form mounted,
   *  hidden, until the markup is done, so what was typed survives. */
  onScreenshot: () => void;
  /** Return to the markup overlay to adjust screenshot annotations. */
  onEditMarkup?: () => void;
  /** Drop the attached screenshot and stay on the form. */
  onRemoveScreenshot: () => void;
  /** Throw the request away and close. */
  onCancel: () => void;
  /** Send it. A feature request needs text or a voice note. Send is held
   *  while a voice note is still recording. */
  onSubmit: (
    text: string,
    audio: Blob | null,
    importance: Importance | undefined,
    email?: string,
    name?: string,
    formFields?: ReportField[],
  ) => void;
  /** Project-configured custom form fields (filtered to `feature` and `both`). */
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
  /** Whether the form holds something the user typed, said or picked, each
   *  time that changes. */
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

/** The feature-request form. Words lead, typed or spoken: an idea is told, not
 *  shown. How much it matters and a screenshot are both optional. */
export function FeatureComposer({
  screenshotUrl,
  capturePending,
  captureFailed,
  position,
  onScreenshot,
  onEditMarkup,
  onRemoveScreenshot,
  onCancel,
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
}: FeatureComposerProps) {
  const [restored] = useState(() => (draftScope === undefined ? null : loadStoredDraft(draftScope, "feature")));
  const [text, setText] = useState(restored?.text ?? "");
  const [formValues, setFormValues] = useState<FormFieldValues>(() => restored?.formValues ?? {});
  const [audio, setAudio] = useState<Blob | null>(null);
  const [importance, setImportance] = useState<Importance | undefined>(restored?.importance);
  const { email, setEmail, name, setName } = useReporterContact(defaultEmail, defaultName);
  const [emailSubmitAttempted, setEmailSubmitAttempted] = useState(false);
  const [formSubmitAttempted, setFormSubmitAttempted] = useState(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const formControlRefs = useRef(new Map<string, HTMLElement>());
  const registerFormControl = useCallback((id: string, el: HTMLElement | null) => {
    if (el) formControlRefs.current.set(id, el);
    else formControlRefs.current.delete(id);
  }, []);
  const visibleFormFields = useMemo(() => filterFormFields(formFields, "feature"), [formFields]);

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
    text.trim().length > 0 || audio !== null || importance !== undefined || voiceBusy || hasAnyFormValues(formValues);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const hasShot = !!screenshotUrl || !!capturePending;
  const [localConfirm, setLocalConfirm] = useState(false);
  const controlledConfirm = confirmDiscard !== undefined;
  const standaloneDirty = dirty || hasShot;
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
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "feature", text: next, importance, formValues });
  };

  const toggleImportance = (value: Importance) => {
    const next = importance === value ? undefined : value;
    setImportance(next);
    if (showConfirm) keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "feature", text, importance: next, formValues });
  };

  const handleFormFieldChange = (id: string, value: string | boolean) => {
    const next = { ...formValues, [id]: value };
    setFormValues(next);
    if (showConfirm) keepEditing();
    if (draftScope !== undefined) saveStoredDraft(draftScope, { kind: "feature", text, importance, formValues: next });
  };
  const canSend = !voiceBusy && (!!text.trim() || !!audio);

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
    if (reportFormFields.length > 0) onSubmit(text, audio, importance, trimmedEmail, trimmedName, reportFormFields);
    else if (trimmedName) onSubmit(text, audio, importance, trimmedEmail, trimmedName);
    else if (trimmedEmail) onSubmit(text, audio, importance, trimmedEmail);
    else onSubmit(text, audio, importance);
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
      <PanelHeader title="Suggest a feature" onClose={requestClose} />
      {caption && <p className="-mt-2 mb-3 truncate text-xs text-muted">{caption}</p>}
      {showConfirm && (
        <DiscardStrip message="Discard this draft?" onKeep={keepEditing} onDiscard={handleConfirmDiscard} />
      )}

      <div className="overflow-hidden rounded-xl border border-default bg-background focus-within:border-interactive">
        <textarea
          value={text}
          maxLength={10000}
          autoFocus
          data-autofocus=""
          onChange={(e) => handleTextChange(e.target.value)}
          placeholder="What are you trying to do, and what's in the way?"
          aria-label="Your idea"
          className="h-24 w-full resize-none bg-transparent p-3 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring focus-ring-inset placeholder:text-muted"
        />
        <VoiceNote
          key={voiceKey}
          onChange={setAudio}
          prompt="Or say it out loud"
          onPhaseChange={setVoicePhase}
          active={active}
        />
      </div>

      <p className="mb-1.5 mt-3 text-xs text-muted">How much does it matter to you?</p>
      <div className="flex gap-1.5" role="group" aria-label="How much it matters">
        {IMPORTANCE.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={importance === option.value}
            onClick={() => toggleImportance(option.value)}
            // The chosen one is filled; the others only take a darker label on
            // hover, so a hovered option never looks chosen.
            className={`flex-1 rounded-lg border px-2 py-1.5 text-xs focus-ring ${
              importance === option.value
                ? "border-interactive bg-interactive-hover text-emphasis"
                : "border-default text-default hover:text-emphasis"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      {captureFailed ? (
        <p
          role="alert"
          aria-live="assertive"
          className="mt-3 flex items-center gap-2 rounded-lg bg-background p-2 text-xs text-default"
        >
          <ImageOff className="h-3.5 w-3.5 shrink-0" /> Couldn&apos;t grab the screenshot - your idea still gets
          through.
        </p>
      ) : hasShot ? (
        <div className="mt-3 flex items-center gap-2.5">
          {screenshotUrl ? (
            <img
              src={screenshotUrl}
              alt="Attached screenshot"
              className="h-12 w-20 shrink-0 rounded-md bg-background object-cover object-top"
            />
          ) : (
            // Still baking: a static ellipsis, not a spinner.
            <span className="flex h-12 w-20 shrink-0 items-center justify-center rounded-md bg-background text-xs text-muted">
              …
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
            <span className="text-xs text-default">Screenshot attached</span>
            <div className="flex items-center gap-3">
              {onEditMarkup && screenshotUrl && (
                <CompactActionButton onClick={onEditMarkup} className="text-default hover:text-emphasis">
                  <Pencil className="h-3 w-3" /> Edit markup
                </CompactActionButton>
              )}
              <CompactActionButton onClick={onRemoveScreenshot} className="text-muted hover:text-emphasis">
                Remove
              </CompactActionButton>
            </div>
          </div>
        </div>
      ) : (
        <CompactActionButton onClick={onScreenshot} className="mt-3 text-default hover:text-emphasis">
          <Camera className="h-3.5 w-3.5" /> Add a screenshot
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
        <Send className="h-4 w-4" /> Send idea
      </button>
    </div>
  );
}
