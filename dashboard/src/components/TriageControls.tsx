import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Minus, OctagonAlert, Plus, SignalHigh, SignalLow, SignalMedium, Tag, User, X } from "lucide-react";
import type { IssueCloseReason, IssuePriority, IssueStatus, IssueTriagePatch, TeamMember } from "@tellfix/shared";

import { menuDigit, useShortcut } from "../lib/keys";
import {
  CLOSE_REASONS,
  PRIORITIES,
  STATUSES,
  normalizeTagInput,
  priorityLabel,
  statusLabel,
} from "../lib/triage";
import { memberInitials, memberLabel } from "../lib/use-team-members";
import { cn } from "../lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Kbd, Tip } from "./ui/tooltip";

export function StatusDot({ status, className }: { status: IssueStatus; className?: string }) {
  const dot = STATUSES.find((s) => s.value === status)?.dot;
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full bg-current", dot, className)} />;
}

const PRIORITY_ICON = {
  urgent: OctagonAlert,
  high: SignalHigh,
  medium: SignalMedium,
  low: SignalLow,
  none: Minus,
} as const;

export function PriorityIcon({ priority, className }: { priority: IssuePriority; className?: string }) {
  const Icon = PRIORITY_ICON[priority];
  return (
    <Icon
      aria-hidden
      className={cn("size-3.5 shrink-0", priority === "urgent" ? "text-error" : "text-muted", className)}
    />
  );
}

const trigger =
  "flex h-7 items-center gap-1.5 rounded-md border border-interactive px-2 text-xs text-emphasis hover:bg-interactive-hover data-[state=open]:bg-interactive-hover disabled:opacity-50";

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
  children,
}: {
  tip: string;
  shortcut?: string;
  disabled?: boolean;
  triggerContent: ReactNode;
  className: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  useShortcut(shortcut, show, !disabled);

  // Closing hands focus back to the trigger, and focus opens a tooltip: not
  // for the moment the menu was just used.
  const [tipOpen, setTipOpen] = useState(false);
  const closedAt = useRef(0);

  function pickByNumber(e: KeyboardEvent<HTMLDivElement>) {
    const items = e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]');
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
        <DropdownMenuTrigger className={trigger} disabled={disabled}>
          {triggerContent}
          <ChevronDown className="size-3 text-muted" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="start" className={className} onKeyDown={pickByNumber}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The end of a menu item: a check on the current one, then its number key. */
function ItemEnd({ current, n }: { current: boolean; n: number }) {
  return (
    <span className="ml-auto flex items-center gap-2 pl-3">
      {current && <Check aria-label="Current" className="size-3.5 text-emphasis" />}
      <Kbd className="w-2 text-center">{n}</Kbd>
    </span>
  );
}

/** Status picker. Closing goes through a reason, so "closed" is never bare. */
export function StatusMenu({
  status,
  closeReason,
  onChange,
  disabled,
  label,
  shortcut,
}: {
  status?: IssueStatus;
  closeReason?: IssueCloseReason;
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  /** Trigger text when there is no single current status (bulk edit). */
  label?: string;
  /** The key that opens it, while it's on screen. */
  shortcut?: string;
}) {
  const open = STATUSES.filter((s) => s.value !== "closed");
  return (
    <TriageMenu
      tip={status ? "Change status" : (label ?? "Set status")}
      shortcut={shortcut}
      disabled={disabled}
      className="min-w-52"
      triggerContent={
        <>
          {status && <StatusDot status={status} />}
          {status ? statusLabel(status) : label}
        </>
      }
    >
      {open.map((s, i) => (
        <DropdownMenuItem key={s.value} onSelect={() => onChange({ status: s.value })}>
          <StatusDot status={s.value} />
          {s.label}
          <ItemEnd current={status === s.value} n={i + 1} />
        </DropdownMenuItem>
      ))}
      <DropdownMenuLabel className="mt-2 text-xs text-muted">Close as</DropdownMenuLabel>
      {CLOSE_REASONS.map((r, i) => (
        <DropdownMenuItem key={r.value} onSelect={() => onChange({ status: "closed", closeReason: r.value })}>
          <StatusDot status="closed" />
          {r.label}
          <ItemEnd current={status === "closed" && closeReason === r.value} n={open.length + i + 1} />
        </DropdownMenuItem>
      ))}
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
      {PRIORITIES.map((p, i) => (
        <DropdownMenuItem key={p.value} onSelect={() => onChange({ priority: p.value })}>
          <PriorityIcon priority={p.value} />
          {p.label}
          <ItemEnd current={priority === p.value} n={i + 1} />
        </DropdownMenuItem>
      ))}
    </TriageMenu>
  );
}

/** Compact monochrome initials badge for a team member. */
export function AssigneeAvatar({
  member,
  className,
}: {
  member: Pick<TeamMember, "name" | "email">;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-full bg-interactive-hover text-xs font-bold text-emphasis",
        className,
      )}
    >
      {memberInitials(member)}
    </span>
  );
}

/** Assignee picker (shortcut U). Sources teammates from the owning team. */
export function AssigneeMenu({
  assigneeId,
  members,
  onChange,
  disabled,
  label,
  shortcut,
}: {
  assigneeId?: string;
  members: readonly TeamMember[];
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  /** Trigger text when there is no single current assignee (bulk edit). */
  label?: string;
  shortcut?: string;
}) {
  const current = assigneeId ? members.find((m) => m.userId === assigneeId) : undefined;
  return (
    <TriageMenu
      tip={label ?? "Assign"}
      shortcut={shortcut}
      disabled={disabled}
      className="min-w-52"
      triggerContent={
        current ? (
          <>
            <AssigneeAvatar member={current} />
            <span className="max-w-28 truncate">{memberLabel(current)}</span>
          </>
        ) : (
          <>
            <User aria-hidden className="size-3.5 shrink-0 text-muted" />
            {label ?? "Unassigned"}
          </>
        )
      }
    >
      <DropdownMenuItem onSelect={() => onChange({ assigneeId: null })}>
        <User aria-hidden className="size-3.5 shrink-0 text-muted" />
        Unassigned
        <ItemEnd current={!label && !assigneeId} n={1} />
      </DropdownMenuItem>
      {members.map((m, i) => (
        <DropdownMenuItem key={m.userId} onSelect={() => onChange({ assigneeId: m.userId })}>
          <AssigneeAvatar member={m} />
          <span className="truncate">{memberLabel(m)}</span>
          {i + 2 <= 9 ? (
            <ItemEnd current={assigneeId === m.userId} n={i + 2} />
          ) : (
            assigneeId === m.userId && <Check aria-label="Current" className="ml-auto size-3.5 text-emphasis" />
          )}
        </DropdownMenuItem>
      ))}
    </TriageMenu>
  );
}

const MAX_TAGS = 10;

/** Tags picker (shortcut T). In single-issue mode (`tags` given), renders inline
 *  tag chips with remove buttons next to a "+ Tag" trigger. In bulk mode
 *  (`tags` omitted), lets the user pick a set of tags and apply them at once. */
export function TagsMenu({
  tags,
  availableTags = [],
  onChange,
  disabled,
  label,
  shortcut,
}: {
  tags?: readonly string[];
  availableTags?: readonly string[];
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  label?: string;
  shortcut?: string;
}) {
  const bulk = tags === undefined;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string[]>([]);
  const [tipOpen, setTipOpen] = useState(false);
  const closedAt = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const openMenu = useCallback(() => {
    setQuery("");
    if (bulk) setDraft([]);
    setOpen(true);
  }, [bulk]);
  useShortcut(shortcut, openMenu, !disabled);

  const activeTags = bulk ? draft : tags;
  const activeSet = useMemo(() => new Set(activeTags), [activeTags]);
  const normalizedQuery = normalizeTagInput(query);

  const options = useMemo(() => {
    const all = [...new Set([...activeTags, ...availableTags])].sort();
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((t) => t.includes(q) || (normalizedQuery && t.includes(normalizedQuery)));
  }, [activeTags, availableTags, query, normalizedQuery]);

  const canCreate = Boolean(normalizedQuery) && !activeSet.has(normalizedQuery) && !options.includes(normalizedQuery);
  const atLimit = activeTags.length >= MAX_TAGS;

  function toggleTag(tag: string) {
    if (activeSet.has(tag)) {
      const next = activeTags.filter((t) => t !== tag);
      if (bulk) setDraft(next);
      else onChange({ tags: next });
      return;
    }
    if (atLimit) return;
    const next = [...activeTags, tag];
    if (bulk) setDraft(next);
    else onChange({ tags: next });
  }

  function addFromInput() {
    if (!normalizedQuery || atLimit) return;
    if (!activeSet.has(normalizedQuery)) {
      const next = [...activeTags, normalizedQuery];
      if (bulk) setDraft(next);
      else onChange({ tags: next });
    }
    setQuery("");
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!bulk &&
        tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-interactive bg-elevated px-2 text-xs text-default"
          >
            {tag}
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove tag ${tag}`}
              onClick={() => onChange({ tags: tags.filter((t) => t !== tag) })}
              className="rounded text-muted hover:text-emphasis disabled:opacity-50"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setQuery("");
            if (bulk) setDraft([]);
          } else {
            closedAt.current = performance.now();
          }
        }}
      >
        <Tip
          label={label ?? "Add or edit tags"}
          keys={shortcut?.toUpperCase()}
          open={tipOpen && !open}
          onOpenChange={(next) => setTipOpen(next && performance.now() - closedAt.current > 300)}
        >
          <DropdownMenuTrigger className={trigger} disabled={disabled}>
            {label ? (
              <>
                <Tag aria-hidden className="size-3.5 shrink-0 text-muted" />
                {label}
                <ChevronDown className="size-3 text-muted" />
              </>
            ) : (
              <>
                <Plus aria-hidden className="size-3 shrink-0 text-muted" />
                Tag
              </>
            )}
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="start" className="w-56 p-1.5">
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                addFromInput();
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
            placeholder="Filter or create tag…"
            aria-label="Filter or create tag"
            className="mb-1.5 w-full rounded-md border border-interactive bg-background px-2 py-1 text-xs text-emphasis outline-none placeholder:text-muted focus:ring-[3px] focus:ring-focus"
          />
          <div className="max-h-48 overflow-y-auto">
            {canCreate && (
              <button
                type="button"
                disabled={atLimit}
                onClick={addFromInput}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-emphasis hover:bg-interactive-hover disabled:opacity-50"
              >
                <Plus className="size-3 text-muted" />
                Create &ldquo;{normalizedQuery}&rdquo;
              </button>
            )}
            {options.map((tag) => {
              const checked = activeSet.has(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  disabled={!checked && atLimit}
                  onClick={() => toggleTag(tag)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-default hover:bg-interactive-hover hover:text-emphasis disabled:opacity-50"
                >
                  <span className="truncate">{tag}</span>
                  {checked && <Check aria-label="Selected" className="ml-auto size-3.5 text-emphasis" />}
                </button>
              );
            })}
            {!canCreate && options.length === 0 && (
              <p className="px-2 py-1.5 text-xs text-muted">Type a tag name and press Enter</p>
            )}
          </div>
          {atLimit && (
            <p className="mt-1 px-2 text-xs text-muted">Maximum {MAX_TAGS} tags per report</p>
          )}
          {bulk && (
            <div className="mt-1.5 flex items-center justify-between gap-2 px-1 pt-1">
              <button
                type="button"
                onClick={() => {
                  onChange({ tags: [] });
                  setOpen(false);
                }}
                className="rounded-md px-2 py-1 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis"
              >
                Clear tags
              </button>
              <button
                type="button"
                disabled={draft.length === 0}
                onClick={() => {
                  onChange({ tags: draft });
                  setOpen(false);
                }}
                className="rounded-md bg-brand px-2.5 py-1 text-xs text-on-brand hover:bg-brand-hover disabled:opacity-50"
              >
                Apply ({draft.length})
              </button>
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
