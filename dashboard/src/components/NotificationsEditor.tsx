import { useState } from "react";
import { X } from "lucide-react";
import type { EmailCaptureMode, Project } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const MAX_TEAM_ALERT_EMAILS = 20;
/** The backend's limit (RESOLUTION_MESSAGE_MAX). */
const RESOLUTION_MESSAGE_MAX = 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const CAPTURE_OPTIONS: Array<{ value: EmailCaptureMode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "optional", label: "Optional" },
  { value: "required", label: "Required" },
];

function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 254 && EMAIL_PATTERN.test(trimmed);
}

/** Unified project notifications editor: widget email capture mode, automated
 *  reporter lifecycle emails, and team alert email recipients. */
export function NotificationsEditor({
  project,
  admin,
  onChange,
}: {
  project: Project;
  admin: boolean;
  onChange: (next: Project) => void;
}) {
  const [input, setInput] = useState("");
  const [replyTo, setReplyTo] = useState(project.replyToEmail ?? "");
  const replyToDirty = replyTo.trim().toLowerCase() !== (project.replyToEmail ?? "");
  const [message, setMessage] = useState(project.resolutionMessage ?? "");
  const messageDirty = message.trim() !== (project.resolutionMessage ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const atLimit = project.teamAlertEmails.length >= MAX_TEAM_ALERT_EMAILS;

  async function patch(
    body: Partial<
      Pick<
        Project,
        | "emailCapture"
        | "nameCapture"
        | "sendReceiptEmail"
        | "sendResolutionEmail"
        | "replyToEmail"
        | "showFixedNotice"
        | "resolutionMessage"
        | "teamAlertEmails"
      >
    >,
  ) {
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProject(project.id, body);
      onChange(updated);
      if (body.resolutionMessage !== undefined) setMessage(updated.resolutionMessage ?? "");
      if (body.replyToEmail !== undefined) setReplyTo(updated.replyToEmail ?? "");
    } catch (err) {
      if (!isAuthRedirect(err)) setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  function saveReplyTo(e: React.FormEvent) {
    e.preventDefault();
    const normalized = replyTo.trim().toLowerCase();
    if (normalized && !isValidEmail(normalized)) {
      setError("Enter a valid reply-to email address.");
      return;
    }
    void patch({ replyToEmail: normalized || null });
  }

  function addEmail(e: React.FormEvent) {
    e.preventDefault();
    const normalized = input.trim().toLowerCase();
    if (!normalized) return;
    if (!isValidEmail(normalized)) {
      setError("Enter a valid email address.");
      return;
    }
    if (project.teamAlertEmails.includes(normalized)) {
      setInput("");
      setError(null);
      return;
    }
    if (atLimit) {
      setError(`You can add up to ${MAX_TEAM_ALERT_EMAILS} team alert emails.`);
      return;
    }
    setInput("");
    void patch({ teamAlertEmails: [...project.teamAlertEmails, normalized] });
  }

  function removeEmail(email: string) {
    void patch({ teamAlertEmails: project.teamAlertEmails.filter((item) => item !== email) });
  }

  return (
    <div className="space-y-6 rounded-xl bg-elevated p-5">
      {/* 1. Widget reporter email */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-bold text-emphasis">Widget reporter email</p>
          <p className="mt-1 text-xs text-muted">Ask unauthenticated visitors for their email before sending.</p>
        </div>
        <div
          role="radiogroup"
          aria-label="Widget reporter email"
          className="inline-flex shrink-0 items-center self-start rounded-lg border border-default bg-background p-1 sm:self-auto"
        >
          {CAPTURE_OPTIONS.map((option) => {
            const active = project.emailCapture === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={!admin || saving}
                onClick={() => {
                  if (!active) void patch({ emailCapture: option.value });
                }}
                className={`rounded-md px-3 py-1 text-xs focus-ring disabled:opacity-50 ${
                  active ? "bg-brand font-bold text-on-brand" : "text-muted hover:text-emphasis"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <ToggleRow
        label="Ask for visitor name (optional)"
        description="Show an optional name field for unauthenticated visitors"
        checked={project.nameCapture}
        disabled={!admin || saving}
        onChange={(nameCapture) => void patch({ nameCapture })}
      />

      {/* 2. Reporter emails */}
      <div className="space-y-4">
        <p className="text-sm font-bold text-emphasis">Reporter emails</p>

        <ToggleRow
          label="Send receipt email"
          description="Confirm submission with a summary link"
          checked={project.sendReceiptEmail}
          disabled={!admin || saving}
          onChange={(sendReceiptEmail) => void patch({ sendReceiptEmail })}
        />

        <ToggleRow
          label="Email reporter when resolved"
          description="Notify the visitor when an issue resolves or a requested feature ships"
          checked={project.sendResolutionEmail}
          disabled={!admin || saving}
          onChange={(sendResolutionEmail) => void patch({ sendResolutionEmail })}
        />

        <form noValidate onSubmit={saveReplyTo}>
          <label className="block text-sm text-emphasis" htmlFor={`reply-to-email-${project.id}`}>
            Reply-to email
          </label>
          <p className="mt-0.5 text-xs text-muted">Optional address used as Reply-To on automated reporter emails.</p>
          <div className="mt-2 flex items-center gap-2">
            <Input
              id={`reply-to-email-${project.id}`}
              type="email"
              value={replyTo}
              disabled={!admin || saving}
              onChange={(e) => {
                setReplyTo(e.target.value);
                setError(null);
              }}
              placeholder="support@company.com"
              className="flex-1"
            />
            {admin && (
              <Button type="submit" variant="outline" size="sm" disabled={saving || !replyToDirty}>
                Save
              </Button>
            )}
          </div>
        </form>

        <ToggleRow
          label="Show fixed notice in the widget"
          description={'Say "Fixed since you reported it" on the reporter\'s next visit'}
          checked={project.showFixedNotice}
          disabled={!admin || saving}
          onChange={(showFixedNotice) => void patch({ showFixedNotice })}
        />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void patch({ resolutionMessage: message.trim() || null });
          }}
        >
          <label className="block text-sm text-emphasis" htmlFor={`resolution-message-${project.id}`}>
            Message when resolved
          </label>
          <p className="mt-0.5 text-xs text-muted">
            Added to the resolution email. The fixed notice shows it in place of its own words.
          </p>
          <textarea
            id={`resolution-message-${project.id}`}
            value={message}
            maxLength={RESOLUTION_MESSAGE_MAX}
            rows={3}
            disabled={!admin || saving}
            onChange={(e) => {
              setMessage(e.target.value);
              setError(null);
            }}
            className="mt-2 block w-full resize-y rounded-md border border-interactive bg-background px-3 py-2 text-sm text-emphasis placeholder:text-muted focus-ring disabled:opacity-50"
          />
          {admin && (
            <div className="mt-2 flex justify-end">
              <Button type="submit" variant="outline" size="sm" disabled={saving || !messageDirty}>
                Save message
              </Button>
            </div>
          )}
        </form>
      </div>

      {/* 3. Team alert emails */}
      <div>
        <p className="text-sm font-bold text-emphasis">Team alert emails</p>
        <p className="mt-1 text-xs text-muted">Send an email alert when a new report arrives.</p>

        {project.teamAlertEmails.length > 0 ? (
          <ul className="mt-3 space-y-1.5">
            {project.teamAlertEmails.map((email) => (
              <li
                key={email}
                className="flex items-center justify-between gap-3 rounded-lg bg-background px-3.5 py-2.5 text-sm text-emphasis"
              >
                <span className="truncate" title={email}>
                  {email}
                </span>
                {admin && (
                  <button
                    type="button"
                    aria-label={`Remove ${email}`}
                    disabled={saving}
                    onClick={() => removeEmail(email)}
                    className="rounded-md p-1 text-muted focus-ring hover:bg-interactive-hover hover:text-error disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          !admin && <p className="mt-3 text-xs text-muted">No team alert emails configured.</p>
        )}

        {admin && (
          <form onSubmit={addEmail} className="mt-3 flex items-center gap-2">
            <Input
              type="email"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setError(null);
              }}
              placeholder="teammate@company.com"
              aria-label="Team alert email"
              disabled={saving || atLimit}
              className="flex-1"
            />
            <Button type="submit" disabled={saving || !input.trim() || atLimit}>
              Add
            </Button>
          </form>
        )}

        {atLimit && admin && (
          <p className="mt-2 text-xs text-muted">Maximum of {MAX_TEAM_ALERT_EMAILS} team alert emails reached.</p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm text-emphasis">{label}</p>
        <p className="mt-0.5 text-xs text-muted">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 focus-ring disabled:opacity-50 ${
          checked ? "justify-end bg-brand" : "justify-start bg-interactive-hover"
        }`}
      >
        <span aria-hidden className={`block h-4 w-4 rounded-full ${checked ? "bg-background" : "bg-elevated"}`} />
      </button>
    </div>
  );
}
