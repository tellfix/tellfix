import { useState } from "react";
import { X } from "lucide-react";
import type { EmailCaptureMode, Project } from "@tellfix/shared";

import { api } from "../lib/api";
import { useSaveFeedback, type SaveFeedback } from "../lib/use-save-feedback";
import { Button } from "./ui/button";
import { FormField } from "./ui/form-field";
import { Input } from "./ui/input";
import { StatusBanner } from "./ui/status-banner";

const MAX_TEAM_ALERT_EMAILS = 20;
/** The backend's limit (RESOLUTION_MESSAGE_MAX). */
const RESOLUTION_MESSAGE_MAX = 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const CAPTURE_OPTIONS: Array<{ value: EmailCaptureMode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "optional", label: "Optional" },
  { value: "required", label: "Required" },
];

type NotificationPatch = Partial<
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
>;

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
  const [teamAlertAction, setTeamAlertAction] = useState<"add" | "remove" | null>(null);

  const captureFeedback = useSaveFeedback();
  const reporterFeedback = useSaveFeedback();
  const replyToFeedback = useSaveFeedback();
  const messageFeedback = useSaveFeedback();
  const teamAlertsFeedback = useSaveFeedback();

  const anyPending =
    captureFeedback.pending ||
    reporterFeedback.pending ||
    replyToFeedback.pending ||
    messageFeedback.pending ||
    teamAlertsFeedback.pending;

  const atLimit = project.teamAlertEmails.length >= MAX_TEAM_ALERT_EMAILS;

  async function patch(feedback: SaveFeedback, body: NotificationPatch, onSuccess?: (updated: Project) => void) {
    await feedback.run(async () => {
      const updated = await api.updateProject(project.id, body);
      onChange(updated);
      onSuccess?.(updated);
    }, "Saved");
  }

  function saveReplyTo(e: React.FormEvent) {
    e.preventDefault();
    const normalized = replyTo.trim().toLowerCase();
    if (normalized && !isValidEmail(normalized)) {
      replyToFeedback.fail("Enter a valid reply-to email address.");
      return;
    }
    void patch(replyToFeedback, { replyToEmail: normalized || null }, (updated) => {
      setReplyTo(updated.replyToEmail ?? "");
    });
  }

  async function addEmail(e: React.FormEvent) {
    e.preventDefault();
    const normalized = input.trim().toLowerCase();
    if (!normalized) return;
    if (!isValidEmail(normalized)) {
      teamAlertsFeedback.fail("Enter a valid email address.");
      return;
    }
    if (project.teamAlertEmails.includes(normalized)) {
      teamAlertsFeedback.fail("That email address is already in the alert list.");
      return;
    }
    if (atLimit) {
      teamAlertsFeedback.fail(`You can add up to ${MAX_TEAM_ALERT_EMAILS} team alert emails.`);
      return;
    }
    setTeamAlertAction("add");
    try {
      await patch(teamAlertsFeedback, { teamAlertEmails: [...project.teamAlertEmails, normalized] }, () => {
        setInput("");
      });
    } finally {
      setTeamAlertAction(null);
    }
  }

  async function removeEmail(email: string) {
    setTeamAlertAction("remove");
    try {
      await patch(teamAlertsFeedback, {
        teamAlertEmails: project.teamAlertEmails.filter((item) => item !== email),
      });
    } finally {
      setTeamAlertAction(null);
    }
  }

  return (
    <div className="space-y-6 rounded-xl bg-elevated p-5">
      {/* 1. Widget reporter email */}
      <div className="space-y-4">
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
                  disabled={!admin || anyPending}
                  onClick={() => {
                    if (!active) void patch(captureFeedback, { emailCapture: option.value });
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
          disabled={!admin || anyPending}
          onChange={(nameCapture) => void patch(captureFeedback, { nameCapture })}
        />

        {captureFeedback.saved && (
          <StatusBanner variant="status" className="text-xs">
            {captureFeedback.saved}
          </StatusBanner>
        )}
        {captureFeedback.error && <StatusBanner className="text-xs">{captureFeedback.error}</StatusBanner>}
      </div>

      {/* 2. Reporter emails */}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-emphasis">Reporter emails</p>
          {reporterFeedback.saved && (
            <StatusBanner variant="status" as="span" className="text-xs">
              {reporterFeedback.saved}
            </StatusBanner>
          )}
        </div>

        {reporterFeedback.error && <StatusBanner className="text-xs">{reporterFeedback.error}</StatusBanner>}

        <ToggleRow
          label="Send receipt email"
          description="Confirm submission with a summary link"
          checked={project.sendReceiptEmail}
          disabled={!admin || anyPending}
          onChange={(sendReceiptEmail) => void patch(reporterFeedback, { sendReceiptEmail })}
        />

        <ToggleRow
          label="Email reporter when resolved"
          description="Notify the visitor when an issue resolves or a requested feature ships"
          checked={project.sendResolutionEmail}
          disabled={!admin || anyPending}
          onChange={(sendResolutionEmail) => void patch(reporterFeedback, { sendResolutionEmail })}
        />

        <form noValidate onSubmit={saveReplyTo}>
          <FormField
            id={`reply-to-email-${project.id}`}
            label="Reply-to email"
            hint="Optional address used as Reply-To on automated reporter emails."
            error={replyToFeedback.error}
          >
            {(control) => (
              <div className="mt-2 flex items-center gap-2">
                <Input
                  {...control}
                  type="email"
                  value={replyTo}
                  disabled={!admin || anyPending}
                  onChange={(e) => {
                    setReplyTo(e.target.value);
                    replyToFeedback.clear();
                  }}
                  placeholder="support@company.com"
                  className="flex-1"
                />
                {admin && (
                  <Button type="submit" variant="outline" size="sm" disabled={anyPending || !replyToDirty}>
                    {replyToFeedback.pending ? "Saving…" : "Save"}
                  </Button>
                )}
              </div>
            )}
          </FormField>
          {replyToFeedback.saved && (
            <StatusBanner variant="status" className="mt-2 text-xs">
              {replyToFeedback.saved}
            </StatusBanner>
          )}
        </form>

        <ToggleRow
          label="Show fixed notice in the widget"
          description={'Say "Fixed since you reported it" on the reporter\'s next visit'}
          checked={project.showFixedNotice}
          disabled={!admin || anyPending}
          onChange={(showFixedNotice) => void patch(reporterFeedback, { showFixedNotice })}
        />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void patch(messageFeedback, { resolutionMessage: message.trim() || null }, (updated) => {
              setMessage(updated.resolutionMessage ?? "");
            });
          }}
        >
          <FormField
            id={`resolution-message-${project.id}`}
            label="Message when resolved"
            hint="Added to the resolution email. The fixed notice shows it in place of its own words."
            error={messageFeedback.error}
          >
            {(control) => (
              <textarea
                {...control}
                value={message}
                maxLength={RESOLUTION_MESSAGE_MAX}
                rows={3}
                disabled={!admin || anyPending}
                onChange={(e) => {
                  setMessage(e.target.value);
                  messageFeedback.clear();
                }}
                className="mt-2 block w-full resize-y rounded-md border border-interactive bg-background px-3 py-2 text-sm text-emphasis placeholder:text-muted focus-ring aria-invalid:border-error disabled:opacity-50"
              />
            )}
          </FormField>
          {admin && (
            <div className="mt-2 flex items-center justify-between gap-2">
              {messageFeedback.saved ? (
                <StatusBanner variant="status" className="text-xs">
                  {messageFeedback.saved}
                </StatusBanner>
              ) : (
                <span />
              )}
              <Button type="submit" variant="outline" size="sm" disabled={anyPending || !messageDirty}>
                {messageFeedback.pending ? "Saving…" : "Save message"}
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
                <span className="truncate">{email}</span>
                {admin && (
                  <button
                    type="button"
                    aria-label={`Remove ${email}`}
                    disabled={anyPending}
                    onClick={() => void removeEmail(email)}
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
          <form noValidate onSubmit={(e) => void addEmail(e)} className="mt-3">
            <FormField label="Team alert email" hideLabel error={teamAlertsFeedback.error}>
              {(control) => (
                <div className="flex items-center gap-2">
                  <Input
                    {...control}
                    type="email"
                    value={input}
                    onChange={(e) => {
                      setInput(e.target.value);
                      teamAlertsFeedback.clear();
                    }}
                    placeholder="teammate@company.com"
                    aria-label="Team alert email"
                    disabled={anyPending || atLimit}
                    className="flex-1"
                  />
                  <Button type="submit" disabled={anyPending || !input.trim() || atLimit}>
                    {teamAlertsFeedback.pending && teamAlertAction === "add" ? "Adding…" : "Add"}
                  </Button>
                </div>
              )}
            </FormField>
          </form>
        )}

        {teamAlertsFeedback.saved && (
          <StatusBanner variant="status" className="mt-2 text-xs">
            {teamAlertsFeedback.saved}
          </StatusBanner>
        )}

        {atLimit && admin && (
          <p className="mt-2 text-xs text-muted">Maximum of {MAX_TEAM_ALERT_EMAILS} team alert emails reached.</p>
        )}
      </div>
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
