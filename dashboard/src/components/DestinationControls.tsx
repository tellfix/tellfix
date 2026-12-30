import { type ReactNode, type Ref, useId } from "react";
import { ExternalLink } from "lucide-react";
import type { IntegrationConnection } from "@tellfix/shared";

import type { DestinationAction } from "../lib/use-destination-action";
import { cn } from "../lib/utils";
import { InlineConfirm } from "./InlineConfirm";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

export { InlineConfirm };

// Shared destination card primitives (GitHub, Azure DevOps, Linear, Shortcut, Slack, Webhook).

export const DESTINATION_SELECT_CLASS =
  "h-10 w-full min-w-0 rounded-lg border border-interactive px-3 text-sm text-emphasis";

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

/** Wraps a destination card's settings body so confirmation dims and inerts it together. */
export function InertDimmedSection({
  inactive,
  className,
  children,
}: {
  inactive: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn(className, inactive && "select-none opacity-60") || undefined} inert={inactive}>
      {children}
    </div>
  );
}

export function DisconnectButton({
  ref,
  disabled,
  onDisconnect,
  label = "Disconnect",
  armed = false,
}: {
  ref?: Ref<HTMLButtonElement>;
  disabled: boolean;
  onDisconnect: () => void;
  label?: string;
  /** Its confirmation is open below. */
  armed?: boolean;
}) {
  return (
    <Button
      ref={ref}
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
  disconnectRef,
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
  disconnectRef?: Ref<HTMLButtonElement>;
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
      <DisconnectButton
        ref={disconnectRef}
        disabled={busy || !connection}
        onDisconnect={onDisconnect}
        armed={disconnectArmed}
      />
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
    <StatusBanner variant="status" className="text-xs">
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
    </StatusBanner>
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
  description,
  descriptionClassName = "mt-0.5 pl-6 text-xs text-muted",
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  description?: ReactNode;
  descriptionClassName?: string;
  children: ReactNode;
}) {
  const descriptionId = useId();
  const hasDescription = Boolean(description);
  // The wrapper stays when there is no description: without it, a description
  // that comes and goes as the box is ticked would remount the input and drop
  // keyboard focus.
  return (
    <div>
      <label className="flex items-center gap-2 text-sm text-default">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          disabled={disabled}
          aria-describedby={hasDescription ? descriptionId : undefined}
          className="size-4 accent-[var(--bg-brand)]"
        />
        {children}
      </label>
      {hasDescription && (
        <p id={descriptionId} className={descriptionClassName}>
          {description}
        </p>
      )}
    </div>
  );
}

/** For a destination that is saved: take it away. */
function StopSending({ disabled, onStop }: { disabled: boolean; onStop: () => void }) {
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
