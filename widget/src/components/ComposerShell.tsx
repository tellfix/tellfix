import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { EmailCaptureMode, ReportField, WidgetFormField } from "@tellfix/shared";
import { CustomFormFields } from "./CustomFormFields.tsx";
import { DiscardStrip } from "./DiscardStrip.tsx";
import { EmailField, NameField } from "./EmailField.tsx";
import { Send } from "./icons.tsx";
import { PanelHeader } from "./PanelHeader.tsx";
import { focusInvalidEmail, isEmailReady } from "../lib/email.ts";
import {
  findFirstInvalidFormField,
  focusInvalidFormField,
  toReportFormFields,
  type FormFieldValues,
} from "../lib/form-fields.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { panelClass, type Position } from "../lib/position.ts";
import { useReporterContact } from "../lib/reporter-contact.ts";
import { getSubmitBlocker } from "../lib/submit-validation.ts";
import type { ComposerDraftState } from "../lib/use-composer-draft.ts";
import type { SubmitBlock } from "../lib/use-submit-block.ts";

/** Props shared by the bug and feature composers. */
export interface ComposerBaseProps {
  /** The screenshot could not be taken. The report still goes out with words. */
  captureFailed?: boolean;
  /** Retry capturing the screenshot when `captureFailed` is true. */
  onRetryCapture?: () => void;
  /** The viewport corner it sits in. */
  position: Position;
  /** Throw the draft away and close. */
  onCancel: () => void;
  /** Return to the markup overlay to adjust screenshot annotations. */
  onEditMarkup?: () => void;
  /** Project-configured custom form fields. */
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
  /** Whether the form holds something the user typed, said or picked, each time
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

interface ComposerShellProps {
  title: string;
  submitLabel: string;
  position: Position;
  caption?: string;
  emailMode?: EmailCaptureMode;
  defaultEmail?: string;
  showName?: boolean;
  defaultName?: string;
  formFields?: WidgetFormField[];
  formValues?: FormFieldValues;
  onFormFieldChange?: (id: string, value: string | boolean) => void;
  draft: ComposerDraftState;
  canSend: boolean;
  /** Shared with the composer, which says under its text box what is missing. */
  block: SubmitBlock;
  onContentBlocked?: () => void;
  onSubmit: (email: string | undefined, name: string | undefined, formFields?: ReportField[]) => void;
  children: ReactNode;
}

const EMPTY_FORM_FIELDS: WidgetFormField[] = [];
const EMPTY_FORM_VALUES: FormFieldValues = {};

export function ComposerShell({
  title,
  submitLabel,
  position,
  caption,
  emailMode = "off",
  defaultEmail = "",
  showName = false,
  defaultName = "",
  formFields = EMPTY_FORM_FIELDS,
  formValues = EMPTY_FORM_VALUES,
  onFormFieldChange,
  draft,
  canSend,
  block,
  onContentBlocked,
  onSubmit,
  children,
}: ComposerShellProps) {
  const m = useWidgetMessages();
  const { email, setEmail, name, setName } = useReporterContact(defaultEmail, defaultName);
  const [emailSubmitAttempted, setEmailSubmitAttempted] = useState(false);
  const [formSubmitAttempted, setFormSubmitAttempted] = useState(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const formControlRefs = useRef(new Map<string, HTMLElement>());
  const registerFormControl = useCallback((id: string, el: HTMLElement | null) => {
    if (el) formControlRefs.current.set(id, el);
    else formControlRefs.current.delete(id);
  }, []);
  const emailErrorId = useId();

  const emailAlertActive = emailMode !== "off" && emailSubmitAttempted && !isEmailReady(emailMode, email);
  const submitDescribedBy = block.on ? block.id : emailAlertActive ? emailErrorId : undefined;

  const submit = () => {
    const blocker = getSubmitBlocker({ voiceBusy: draft.voiceBusy, hasContent: canSend, emailMode, email });
    if (blocker === "voice") {
      block.set("voice");
      return;
    }
    if (blocker === "content") {
      // Rendered now, so the text box is where it stays when focus scrolls to it.
      flushSync(() => block.set("content"));
      onContentBlocked?.();
      return;
    }
    if (blocker === "email") {
      // Rendered now, so the message is there to scroll to.
      flushSync(() => {
        if (draft.showConfirm) draft.keepEditing();
        block.set(null);
        setEmailSubmitAttempted(true);
      });
      focusInvalidEmail(emailInputRef.current);
      return;
    }
    const invalidFieldId = findFirstInvalidFormField(formFields, formValues);
    if (invalidFieldId) {
      flushSync(() => {
        if (draft.showConfirm) draft.keepEditing();
        block.set(null);
        setEmailSubmitAttempted(false);
        setFormSubmitAttempted(true);
      });
      focusInvalidFormField(formControlRefs.current.get(invalidFieldId) ?? null);
      return;
    }
    block.set(null);
    setEmailSubmitAttempted(false);
    setFormSubmitAttempted(false);
    if (draft.showConfirm) draft.keepEditing();
    draft.dropMicRequest();
    const trimmedEmail = emailMode !== "off" ? email.trim() || undefined : undefined;
    const trimmedName = showName ? name.trim() || undefined : undefined;
    const reportFormFields = toReportFormFields(formFields, formValues);
    onSubmit(trimmedEmail, trimmedName, reportFormFields.length > 0 ? reportFormFields : undefined);
  };

  return (
    <div
      className={`${panelClass(position)} w-96 rounded-2xl bg-elevated p-4 shadow-3xl`}
      onKeyDown={(e) => {
        // On "Discard", Enter answers the question rather than sending.
        const asking = e.target instanceof Element && e.target.closest('[role="alertdialog"]') !== null;
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && !asking) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <PanelHeader title={title} onClose={draft.requestClose} />
      {caption && (
        <p title={caption} className="-mt-2 mb-3 truncate text-xs text-muted">
          {caption}
        </p>
      )}
      {draft.showConfirm && (
        <DiscardStrip message={m.discardDraft} onKeep={draft.keepEditing} onDiscard={draft.handleConfirmDiscard} />
      )}

      {children}

      {emailMode !== "off" && (
        <EmailField
          ref={emailInputRef}
          mode={emailMode}
          value={email}
          onChange={setEmail}
          showError={emailSubmitAttempted}
          errorId={emailErrorId}
        />
      )}
      {showName && <NameField value={name} onChange={setName} />}
      {onFormFieldChange && (
        <CustomFormFields
          fields={formFields}
          values={formValues}
          onChange={onFormFieldChange}
          showErrors={formSubmitAttempted}
          registerControl={registerFormControl}
        />
      )}

      {block.on === "voice" && (
        <p id={block.id} role="alert" aria-live="assertive" className="mt-2 text-xs text-error">
          {m.voiceBusyError}
        </p>
      )}

      <button
        type="button"
        onMouseDown={(e) => {
          if (!isEmailReady(emailMode, email) || findFirstInvalidFormField(formFields, formValues)) {
            e.preventDefault();
          }
        }}
        onClick={submit}
        aria-describedby={submitDescribedBy}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-2 text-sm font-bold text-on-brand shadow-button focus-ring hover:bg-brand-hover active:bg-brand-hover"
      >
        <Send className="h-4 w-4" /> {submitLabel}
      </button>
    </div>
  );
}
