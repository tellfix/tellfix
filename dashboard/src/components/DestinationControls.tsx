import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import type { IntegrationConnection } from "@tellfix/shared";

import type { DestinationAction } from "../lib/use-destination-action";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

// Shared destination card primitives (GitHub, Azure DevOps, Linear, Shortcut, Slack, Webhook).

export const DESTINATION_SELECT_CLASS =
  "h-10 w-full min-w-0 rounded-lg border border-interactive px-3 text-sm text-emphasis focus-ring disabled:opacity-50 data-[state=open]:ring-[3px] data-[state=open]:ring-focus";

export function DestinationStatusBadge({
  errorLabel,
  active,
  enabled = true,
}: {
  errorLabel?: string | null;
  active: boolean;
  enabled?: boolean;
}) {
  if (errorLabel) return <span className="text-xs text-error">{errorLabel}</span>;
  return active ? <span className="text-xs text-default">{enabled ? "Sending" : "Paused"}</span> : null;
}

export function DisconnectButton({
  disabled,
  onDisconnect,
  label = "Disconnect",
  armed = false,
}: {
  disabled: boolean;
  onDisconnect: () => void;
  label?: string;
  /** Its confirmation is open below. */
  armed?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      className={armed ? "bg-interactive-hover font-bold text-error hover:text-error" : "text-error hover:text-error"}
      onClick={onDisconnect}
    >
      {label}
    </Button>
  );
}

export function OAuthConnectionHeader({
  icon,
  connections,
  connectionId,
  onSelectConnection,
  selectLabel,
  status,
  addLabel,
  showAdd = true,
  busy,
  connecting,
  onConnect,
  onDisconnect,
  disconnectArmed = false,
  wrap = true,
}: {
  icon: ReactNode;
  connections: IntegrationConnection[];
  connectionId: string;
  onSelectConnection: (id: string) => void;
  selectLabel: string;
  status?: ReactNode;
  addLabel: string;
  showAdd?: boolean;
  busy: boolean;
  connecting: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  /** Disconnect's confirmation is open. */
  disconnectArmed?: boolean;
  /** Whether the row may wrap; GitHub's header never did. */
  wrap?: boolean;
}) {
  const connection = connections.find((c) => c.id === connectionId);
  return (
    <div className={wrap ? "flex flex-wrap items-center gap-2" : "flex items-center gap-2"}>
      {icon}
      {connections.length > 1 ? (
        <Select
          aria-label={selectLabel}
          value={connectionId}
          onValueChange={onSelectConnection}
          disabled={busy}
          className={DESTINATION_SELECT_CLASS}
          options={connections.map((c) => ({ value: c.id, label: c.label }))}
        />
      ) : (
        <span className="text-sm text-emphasis">{connection?.label}</span>
      )}
      {status}
      <span className="flex-1" />
      {showAdd && (
        <Button type="button" variant="ghost" size="sm" disabled={busy || connecting} onClick={onConnect}>
          {addLabel}
        </Button>
      )}
      <DisconnectButton disabled={busy || !connection} onDisconnect={onDisconnect} armed={disconnectArmed} />
    </div>
  );
}

export function TestReportLink({
  sent,
  draftKey,
  prefix,
  linkText,
  suffix,
}: {
  sent: { url: string; draft: string } | null;
  draftKey: string;
  prefix: string;
  linkText: string;
  suffix: string;
}) {
  if (!sent || sent.draft !== draftKey) return null;
  return (
    <p className="text-xs text-default">
      {prefix}{" "}
      <a
        href={sent.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-emphasis underline underline-offset-4"
      >
        {linkText} <ExternalLink className="h-3 w-3" />
      </a>
      {suffix}
    </p>
  );
}

/** Whether new reports are sent at all. Off is paused, with the settings kept. */
export function SendToggle({
  enabled,
  onChange,
  disabled,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  disabled: boolean;
}) {
  return (
    <Checkbox checked={enabled} onChange={onChange} disabled={disabled}>
      Send every new report
    </Checkbox>
  );
}

/** A setting the destination keeps, as one checkbox with its label. */
export function Checkbox({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-default">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="size-4 accent-[var(--bg-brand)]"
      />
      {children}
    </label>
  );
}

/** For a destination that is saved: take it away. */
export function StopSending({ disabled, onStop }: { disabled: boolean; onStop: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onStop}>
      Stop sending
    </Button>
  );
}

/** For a destination that is saved: see where a report lands. */
export function SendTest({
  disabled,
  pending = false,
  onTest,
}: {
  disabled: boolean;
  pending?: boolean;
  onTest: () => void;
}) {
  return (
    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onTest}>
      {pending ? "Sending test…" : "Send a test report"}
    </Button>
  );
}

/** Inline confirmation strip for destructive actions inside a destination card. */
export function InlineConfirm({
  message,
  confirmLabel,
  busyLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  message: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-3 rounded-lg bg-error px-3.5 py-3" role="alert">
      <p className="text-sm text-error">{message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          className="border-error font-bold text-error hover:bg-error-hover hover:text-error active:bg-error-hover"
          onClick={onConfirm}
        >
          {busy ? busyLabel : confirmLabel}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Section heading inside a destination's settings form. */
export function DestinationHeading({ children }: { children: ReactNode }) {
  return <div className="pt-3 pb-1 text-xs font-bold text-default">{children}</div>;
}

/** Shared action row, stop confirmation, error display, and test report link for destination settings forms. */
export function DestinationSettingsFooter({
  leading,
  flush = false,
  saved,
  ready,
  busy,
  pending,
  createLabel,
  busyLabel = "Saving…",
  stopDisabled = false,
  onTest,
  confirmingStop,
  stopMessage,
  onRequestStop,
  onConfirmStop,
  onCancelStop,
  error,
  notice,
  sent,
  draftKey,
  testLinkPrefix = "Test report created:",
  testLinkText,
  testLinkSuffix = ". It's safe to close.",
}: {
  leading?: ReactNode;
  /** For a form whose rows are already spaced apart: adds no space of its own. */
  flush?: boolean;
  saved: boolean;
  ready: boolean;
  busy: boolean;
  pending?: DestinationAction | null;
  createLabel: string;
  busyLabel?: string;
  stopDisabled?: boolean;
  onTest: () => void;
  confirmingStop: boolean;
  stopMessage: ReactNode;
  onRequestStop: () => void;
  onConfirmStop: () => void;
  onCancelStop: () => void;
  error: string | null;
  notice?: ReactNode;
  sent: { url: string; draft: string } | null;
  draftKey: string;
  testLinkPrefix?: string;
  testLinkText: string;
  testLinkSuffix?: string;
}) {
  const showBusyLabel = pending === undefined ? busy : pending === "save";
  const stopBusy = pending === undefined ? busy : pending === "stop";
  const actions = (
    <>
      {saved && (
        <>
          <StopSending disabled={busy || stopDisabled} onStop={onRequestStop} />
          <SendTest disabled={busy} pending={pending === "test"} onTest={onTest} />
        </>
      )}
      <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
        {showBusyLabel ? busyLabel : saved ? "Save" : createLabel}
      </Button>
    </>
  );

  return (
    <>
      {leading ? (
        <div className={cn("flex flex-wrap items-center justify-between gap-2", !flush && "pt-3")}>
          {leading}
          <div className="flex items-center gap-2">{actions}</div>
        </div>
      ) : (
        <div className={cn("flex flex-wrap items-center justify-end gap-2", !flush && "pt-3")}>{actions}</div>
      )}
      {confirmingStop && saved && (
        <div className={flush ? undefined : "pt-2"}>
          <InlineConfirm
            message={stopMessage}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={stopBusy}
            onConfirm={onConfirmStop}
            onCancel={onCancelStop}
          />
        </div>
      )}
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
      {notice && (
        <StatusBanner variant="status" className="text-xs">
          {notice}
        </StatusBanner>
      )}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix={testLinkPrefix}
        linkText={testLinkText}
        suffix={testLinkSuffix}
      />
    </>
  );
}
