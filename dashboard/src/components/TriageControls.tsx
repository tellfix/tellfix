import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Minus,
  OctagonAlert,
  Plus,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Tag,
  User,
  X,
} from "lucide-react";
import type { IssueCloseReason, IssuePriority, IssueStatus, IssueTriagePatch, TeamMember } from "@tellfix/shared";

import { menuDigit, useShortcut } from "../lib/keys";
import {
  CLOSE_REASONS,
  MAX_ISSUE_TAGS,
  MAX_TAG_LENGTH,
  PRIORITIES,
  STATUSES,
  memberInitials,
  memberLabel,
  normalizeTag,
  priorityLabel,
  statusLabel,
  validateTag,
} from "../lib/triage";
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
function ItemEnd({ current, n }: { current: boolean; n?: number }) {
  return (
    <span className="ml-auto flex items-center gap-2 pl-3">
      {current && <Check aria-label="Current" className="size-3.5 text-emphasis" />}
      {n !== undefined && n <= 9 && <Kbd className="w-2 text-center">{n}</Kbd>}
    </span>
  );
}

/** Compact monochrome initials circle for a team member. */
export function MemberAvatar({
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
        "grid size-5 shrink-0 place-items-center rounded-full bg-interactive-hover text-xs leading-none text-emphasis ring-1 ring-inset ring-interactive",
        className,
      )}
    >
      {memberInitials(member)}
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

/** Assignee picker: Unassigned plus every member of the project's team. */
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
      tip={label ?? (current ? `Assigned to ${memberLabel(current)}` : "Assign report")}
      shortcut={shortcut}
      disabled={disabled}
      className="min-w-52 max-h-72 overflow-y-auto"
      triggerContent={
        current ? (
          <>
            <MemberAvatar member={current} />
            <span className="max-w-28 truncate">{memberLabel(current)}</span>
          </>
        ) : (
          <>
            <User aria-hidden className="size-3.5 shrink-0 text-muted" />
            <span className={label ? undefined : "text-muted"}>{label ?? "Unassigned"}</span>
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
          <MemberAvatar member={m} />
          <span className="min-w-0 truncate">{memberLabel(m)}</span>
          <ItemEnd current={!label && assigneeId === m.userId} n={i + 2} />
        </DropdownMenuItem>
      ))}
    </TriageMenu>
  );
}

/** Freeform tag picker: add/remove lowercase slug tags (up to 10 per issue). */
export function TagsMenu({
  tags,
  existingTags = [],
  onChange,
  disabled,
  label,
  shortcut,
}: {
  /** Current tags on the issue; omitted in bulk edit mode. */
  tags?: readonly string[];
  /** Existing tags in scope offered as one-click suggestions. */
  existingTags?: readonly string[];
  onChange: (patch: IssueTriagePatch) => void;
  disabled?: boolean;
  label?: string;
  shortcut?: string;
}) {
  const isBulk = tags === undefined;
  const [open, setOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const closedAt = useRef(0);
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string[]>([]);

  const show = useCallback(() => setOpen(true), []);
  useShortcut(shortcut, show, !disabled);

  const activeTags = isBulk ? draft : tags;
  const suggestions = existingTags.filter((t) => !activeTags.includes(t));

  function updateTags(next: string[]) {
    if (isBulk) {
      setDraft(next);
    } else {
      onChange({ tags: next });
    }
  }

  function addTag(raw: string) {
    const err = validateTag(raw);
    if (err) {
      setInputError(err);
      return;
    }
    const tag = normalizeTag(raw);
    if (activeTags.includes(tag)) {
      setInput("");
      setInputError(null);
      return;
    }
    if (activeTags.length >= MAX_ISSUE_TAGS) {
      setInputError(`At most ${MAX_ISSUE_TAGS} tags per report`);
      return;
    }
    updateTags([...activeTags, tag]);
    setInput("");
    setInputError(null);
  }

  function removeTag(tag: string) {
    setInputError(null);
    updateTags(activeTags.filter((t) => t !== tag));
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      closedAt.current = performance.now();
      setInput("");
      setInputError(null);
      setDraft([]);
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <Tip
        label={label ?? (tags && tags.length > 0 ? `Tags: ${tags.join(", ")}` : "Add tags")}
        keys={shortcut?.toUpperCase()}
        open={tipOpen && !open}
        onOpenChange={(next) => setTipOpen(next && performance.now() - closedAt.current > 300)}
      >
        <DropdownMenuTrigger className={trigger} disabled={disabled}>
          <Tag aria-hidden className="size-3.5 shrink-0 text-muted" />
          {tags && tags.length > 0 ? (
            <span className="max-w-44 truncate">{tags.join(", ")}</span>
          ) : (
            <span className={label ? undefined : "text-muted"}>{label ?? "Tags"}</span>
          )}
          <ChevronDown className="size-3 text-muted" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent
        align="start"
        className="w-64 p-2"
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addTag(input);
          }}
          className="flex items-center gap-1.5"
        >
          <input
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (inputError) setInputError(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Escape") e.stopPropagation();
            }}
            maxLength={MAX_TAG_LENGTH}
            placeholder="Add tag…"
            aria-label="Add tag"
            className="h-7 w-full min-w-0 rounded-md border border-interactive bg-background px-2 text-xs text-emphasis outline-none placeholder:text-muted focus:ring-2 focus:ring-focus"
          />
          <button
            type="submit"
            disabled={!input.trim()}
            aria-label="Add tag"
            className="grid size-7 shrink-0 place-items-center rounded-md border border-interactive text-muted hover:bg-interactive-hover hover:text-emphasis disabled:opacity-40"
          >
            <Plus className="size-3.5" />
          </button>
        </form>
        {inputError && <p className="mt-1.5 px-0.5 text-xs text-error">{inputError}</p>}

        {activeTags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {activeTags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded border border-interactive bg-interactive-hover px-1.5 py-0.5 text-xs text-emphasis"
              >
                {tag}
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  aria-label={`Remove tag ${tag}`}
                  className="text-muted hover:text-emphasis"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {suggestions.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 px-0.5 text-xs text-muted">Existing tags</p>
            <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
              {suggestions.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => addTag(tag)}
                  className="rounded border border-interactive px-1.5 py-0.5 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis"
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        )}

        {isBulk && (
          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                onChange({ tags: [] });
                handleOpenChange(false);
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
                handleOpenChange(false);
              }}
              className="rounded-md bg-brand px-2.5 py-1 text-xs text-on-brand hover:opacity-90 disabled:opacity-40"
            >
              Apply
            </button>
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
