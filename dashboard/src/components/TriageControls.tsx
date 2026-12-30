import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, Minus, OctagonAlert, SignalHigh, SignalLow, SignalMedium, Tag, User, UserX } from "lucide-react";
import type {
  IssueCloseReason,
  IssuePriority,
  IssueStatus,
  IssueTriagePatch,
  ProjectTag,
  TeamMember,
} from "@tellfix/shared";

import { formatAriaKeyShortcuts, menuDigit, useShortcut, useShortcutMode } from "../lib/keys";
import { CLOSE_REASONS, PRIORITIES, STATUSES, priorityLabel, statusLabel } from "../lib/triage";
import { cn } from "../lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { StatusBanner } from "./ui/status-banner";
import { Kbd, Tip } from "./ui/tooltip";

export function StatusDot({
  status,
  className,
  srLabel,
}: {
  status: IssueStatus;
  className?: string;
  srLabel?: boolean | string;
}) {
  const dot = STATUSES.find((s) => s.value === status)?.dot;
  const label = typeof srLabel === "string" ? srLabel : srLabel ? `Status: ${statusLabel(status)}` : null;
  return (
    <>
      <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full bg-current", dot, className)} />
      {label && <span className="sr-only">{label}</span>}
    </>
  );
}

const PRIORITY_ICON = {
  urgent: OctagonAlert,
  high: SignalHigh,
  medium: SignalMedium,
  low: SignalLow,
  none: Minus,
} as const;

export function PriorityIcon({
  priority,
  className,
  srLabel,
}: {
  priority: IssuePriority;
  className?: string;
  srLabel?: boolean | string;
}) {
  const Icon = PRIORITY_ICON[priority];
  const label = typeof srLabel === "string" ? srLabel : srLabel ? `${priorityLabel(priority)} priority` : null;
  return (
    <>
      <Icon
        aria-hidden
        className={cn("size-3.5 shrink-0", priority === "urgent" ? "text-error" : "text-muted", className)}
      />
      {label && <span className="sr-only">{label}</span>}
    </>
  );
}

const trigger =
  "flex h-7 items-center gap-1.5 rounded-md border border-interactive px-2 text-xs text-emphasis enabled:hover:bg-interactive-hover data-[state=open]:bg-interactive-hover disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted";

/**
 * A triage picker: a trigger that says what it does and its key on hover, the
 * key itself (S, P) to open it, and inside, a number for each item, so a
 * change is two key presses.
 */
function TriageMenu({
  tip,
  shortcut,
  disabled,
  triggerContent,
  className,
  onCloseAutoFocus,
  children,
}: {
  tip: string;
  shortcut?: string;
  disabled?: boolean;
  triggerContent: ReactNode;
  className: string;
  /** The menu has closed; focus goes back to the trigger right after. */
  onCloseAutoFocus?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const shortcutMode = useShortcutMode();
  const show = useCallback(() => setOpen(true), []);
  useShortcut(shortcut, show, !disabled);

  // Closing hands focus back to the trigger, and focus opens a tooltip: not
  // for the moment the menu was just used.
  const [tipOpen, setTipOpen] = useState(false);
  const closedAt = useRef(0);

  function pickByNumber(e: KeyboardEvent<HTMLDivElement>) {
    const items = e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]');
    const index = menuDigit(e.key, items.length);
    if (index === null) return;
    e.preventDefault();
    items[index]?.click();
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) closedAt.current = performance.now();
      }}
    >
      <Tip
        label={tip}
        keys={shortcut?.toUpperCase()}
        open={tipOpen && !open}
        onOpenChange={(next) => setTipOpen(next && performance.now() - closedAt.current > 300)}
      >
        <DropdownMenuTrigger
          className={trigger}
          disabled={disabled}
          aria-keyshortcuts={shortcut ? formatAriaKeyShortcuts(shortcut.toUpperCase(), shortcutMode) : undefined}
        >
          {triggerContent}
          <ChevronDown className="size-3 text-muted" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent
        align="start"
        className={className}
        onKeyDown={pickByNumber}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The end of a menu item: its number key. */
function ItemEnd({ n }: { n: number }) {
  return (
    <span className="ml-auto flex items-center pl-3">
      <Kbd className="w-2 text-center">{n}</Kbd>
    </span>
  );
}

/** Status picker. Closing goes through a reason, so "closed" is never bare. */
export function StatusMenu({
  status,
  closeReason,
  onChange,
  onPickDuplicate,
  disabled,
  label,
  shortcut,
}: {
  status?: IssueStatus;
  closeReason?: IssueCloseReason;
  onChange: (patch: IssueTriagePatch) => void;
  /** Intercepts "Close as -> Duplicate" to prompt for a canonical target report. */
  onPickDuplicate?: () => void;
  disabled?: boolean;
  /** Trigger text when there is no single current status (bulk edit). */
  label?: string;
  /** The key that opens it, while it's on screen. */
  shortcut?: string;
}) {
  const open = STATUSES.filter((s) => s.value !== "closed");
  const radioValue = status === "closed" ? (closeReason ? `closed:${closeReason}` : "") : status;
  // The picker opens once the menu has closed: opened sooner, the menu's
  // closing would take the focus back off it, and the picker couldn't return
  // it to the trigger when it closes.
  const duplicatePicked = useRef(false);
  function selectCloseReason(reason: IssueCloseReason) {
    if (reason === "duplicate" && onPickDuplicate) {
      duplicatePicked.current = true;
    } else {
      onChange({ status: "closed", closeReason: reason });
    }
  }
  return (
    <TriageMenu
      tip={status ? "Change status" : (label ?? "Set status")}
      shortcut={shortcut}
      disabled={disabled}
      className="min-w-52"
      onCloseAutoFocus={() => {
        if (!duplicatePicked.current) return;
        duplicatePicked.current = false;
        onPickDuplicate?.();
      }}
      triggerContent={
        <>
          {status && <StatusDot status={status} />}
          {status ? statusLabel(status) : label}
        </>
      }
    >
      {status !== undefined ? (
        <DropdownMenuRadioGroup value={radioValue}>
          {open.map((s, i) => (
            <DropdownMenuRadioItem key={s.value} value={s.value} onSelect={() => onChange({ status: s.value })}>
              <StatusDot status={s.value} />
              {s.label}
              <ItemEnd n={i + 1} />
            </DropdownMenuRadioItem>
          ))}
          <DropdownMenuLabel className="mt-2 text-xs text-muted">Close as</DropdownMenuLabel>
          {CLOSE_REASONS.map((r, i) => (
            <DropdownMenuRadioItem
              key={r.value}
              value={`closed:${r.value}`}
              onSelect={() => selectCloseReason(r.value)}
            >
              <StatusDot status="closed" />
              {r.label}
              <ItemEnd n={open.length + i + 1} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      ) : (
        <>
          {open.map((s, i) => (
            <DropdownMenuItem key={s.value} onSelect={() => onChange({ status: s.value })}>
              <StatusDot status={s.value} />
              {s.label}
              <ItemEnd n={i + 1} />
            </DropdownMenuItem>
          ))}
          <DropdownMenuLabel className="mt-2 text-xs text-muted">Close as</DropdownMenuLabel>
          {CLOSE_REASONS.map((r, i) => (
            <DropdownMenuItem key={r.value} onSelect={() => selectCloseReason(r.value)}>
              <StatusDot status="closed" />
              {r.label}
              <ItemEnd n={open.length + i + 1} />
            </DropdownMenuItem>
          ))}
        </>
      )}
    </TriageMenu>
  );
}

export function PriorityMenu({
  priority,
  onChange,
  disabled,
  label,
  shortcut,
}: {
  priority?: IssuePriority;
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  label?: string;
  /** The key that opens it, while it's on screen. */
  shortcut?: string;
}) {
  return (
    <TriageMenu
      tip={priority ? "Change priority" : (label ?? "Set priority")}
      shortcut={shortcut}
      disabled={disabled}
      className="min-w-48"
      triggerContent={
        <>
          {priority && <PriorityIcon priority={priority} />}
          {priority ? priorityLabel(priority) : label}
        </>
      }
    >
      {priority !== undefined ? (
        <DropdownMenuRadioGroup value={priority}>
          {PRIORITIES.map((p, i) => (
            <DropdownMenuRadioItem key={p.value} value={p.value} onSelect={() => onChange({ priority: p.value })}>
              <PriorityIcon priority={p.value} />
              {p.label}
              <ItemEnd n={i + 1} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      ) : (
        PRIORITIES.map((p, i) => (
          <DropdownMenuItem key={p.value} onSelect={() => onChange({ priority: p.value })}>
            <PriorityIcon priority={p.value} />
            {p.label}
            <ItemEnd n={i + 1} />
          </DropdownMenuItem>
        ))
      )}
    </TriageMenu>
  );
}

const UNASSIGNED_RADIO_VALUE = "unassigned";

/** Monochrome assignee picker for single-issue Properties card and BulkBar. */
export function AssigneeMenu({
  assigneeId,
  members,
  membersLoading = false,
  membersError = null,
  onRetryMembers,
  onChange,
  disabled,
  label = "Unassigned",
  shortcut,
}: {
  assigneeId?: string | null;
  members: readonly TeamMember[];
  membersLoading?: boolean;
  membersError?: string | null;
  onRetryMembers?: () => void;
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  label?: string;
  shortcut?: string;
}) {
  const current = assigneeId ? members.find((m) => m.userId === assigneeId) : undefined;
  const triggerLabel = current ? (current.name ?? current.email) : label;
  const radioValue = assigneeId === null ? UNASSIGNED_RADIO_VALUE : assigneeId ? `member:${assigneeId}` : undefined;
  return (
    <TriageMenu
      tip={current ? `Assigned to ${triggerLabel}` : "Assign teammate"}
      shortcut={shortcut}
      disabled={disabled}
      className="min-w-52 max-h-64 overflow-y-auto"
      triggerContent={
        <>
          <User aria-hidden className="size-3.5 shrink-0 text-muted" />
          {/* truncate-ok: TriageMenu wraps triggerContent in <Tip label={tip}> */}
          <span className="max-w-36 truncate">{triggerLabel}</span>
        </>
      }
    >
      {assigneeId !== undefined ? (
        <DropdownMenuRadioGroup value={radioValue}>
          <DropdownMenuRadioItem value={UNASSIGNED_RADIO_VALUE} onSelect={() => onChange({ assigneeId: null })}>
            <UserX aria-hidden className="size-3.5 shrink-0 text-muted" />
            Unassigned
          </DropdownMenuRadioItem>
          {members.map((m) => (
            <DropdownMenuRadioItem
              key={m.userId}
              value={`member:${m.userId}`}
              onSelect={() => onChange({ assigneeId: m.userId })}
            >
              <User aria-hidden className="size-3.5 shrink-0 text-muted" />
              <span className="truncate" title={m.name ?? m.email}>
                {m.name ?? m.email}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      ) : (
        <>
          <DropdownMenuItem onSelect={() => onChange({ assigneeId: null })}>
            <UserX aria-hidden className="size-3.5 shrink-0 text-muted" />
            Unassigned
          </DropdownMenuItem>
          {members.map((m) => (
            <DropdownMenuItem key={m.userId} onSelect={() => onChange({ assigneeId: m.userId })}>
              <User aria-hidden className="size-3.5 shrink-0 text-muted" />
              <span className="truncate" title={m.name ?? m.email}>
                {m.name ?? m.email}
              </span>
            </DropdownMenuItem>
          ))}
        </>
      )}
      {membersLoading && members.length === 0 && (
        <div className="px-2.5 py-1.5 text-xs text-muted">Loading teammates...</div>
      )}
      {membersError && (
        <>
          <StatusBanner className="px-2.5 py-1.5 text-xs wrap-anywhere">{`Couldn't load teammates: ${membersError}`}</StatusBanner>
          {/* An item, not a button: a menu's arrow keys reach only its items. */}
          {onRetryMembers && (
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                // This item goes away as it is chosen; the menu keeps the arrow keys.
                (e.currentTarget as HTMLElement).closest<HTMLElement>('[role="menu"]')?.focus();
                onRetryMembers();
              }}
            >
              Retry
            </DropdownMenuItem>
          )}
        </>
      )}
    </TriageMenu>
  );
}

/** Bulk governed-tag attach/detach menu for BulkBar. */
export function BulkTagMenu({
  tags,
  onChange,
  disabled,
  label = "Tags",
}: {
  tags: readonly ProjectTag[];
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <TriageMenu
      tip="Add or remove governed tags"
      disabled={disabled || tags.length === 0}
      className="min-w-52 max-h-72 overflow-y-auto"
      triggerContent={
        <>
          <Tag aria-hidden className="size-3.5 shrink-0 text-muted" />
          {label}
        </>
      }
    >
      <DropdownMenuLabel className="text-xs text-muted">Add tag</DropdownMenuLabel>
      {tags.map((t) => (
        <DropdownMenuItem key={`add:${t.id}`} onSelect={() => onChange({ addTagIds: [t.id] })}>
          <Tag aria-hidden className="size-3 shrink-0 text-muted" />
          <span className="truncate" title={t.name}>
            {t.name}
          </span>
        </DropdownMenuItem>
      ))}
      <DropdownMenuLabel className="mt-2 text-xs text-muted">Remove tag</DropdownMenuLabel>
      {tags.map((t) => (
        <DropdownMenuItem key={`rm:${t.id}`} onSelect={() => onChange({ removeTagIds: [t.id] })}>
          <Minus aria-hidden className="size-3 shrink-0 text-muted" />
          <span className="truncate" title={t.name}>
            {t.name}
          </span>
        </DropdownMenuItem>
      ))}
    </TriageMenu>
  );
}
