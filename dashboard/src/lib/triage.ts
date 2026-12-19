import type {
  Issue,
  IssueCloseReason,
  IssueEvent,
  IssuePriority,
  IssueStatus,
  IssueTriagePatch,
  TeamMember,
} from "@tellfix/shared";

export const MAX_ISSUE_TAGS = 10;
export const MAX_TAG_LENGTH = 32;
export const MAX_TRIAGE_NOTE_LENGTH = 500;
export const TAG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Normalizes a single user-entered tag to lowercase trimmed form. */
export function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Returns an error message when a tag is invalid, or null when valid. */
export function validateTag(raw: string): string | null {
  const tag = normalizeTag(raw);
  if (!tag) return "Enter a tag";
  if (tag.length > MAX_TAG_LENGTH) return `Tags must be ${MAX_TAG_LENGTH} characters or fewer`;
  if (!TAG_PATTERN.test(tag)) return "Use lowercase letters, numbers, hyphens, or underscores";
  return null;
}

/** Display label for a team member: their name, falling back to email. */
export function memberLabel(member: Pick<TeamMember, "name" | "email">): string {
  return member.name?.trim() || member.email;
}

/** Two-character initials for a team member avatar. */
export function memberInitials(member: Pick<TeamMember, "name" | "email">): string {
  const source = member.name?.trim() || member.email.split("@")[0] || "?";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

/** Every status in workflow order, with how the dashboard names and marks it.
 *  The mark is a shade of the one neutral (no status colours): the brightest
 *  for what nobody has looked at, the dimmest for what is done. Of two
 *  statuses that share a shade, the later one is a ring, not a dot. Where it
 *  stands alone the status is named beside it or on hover. */
export const STATUSES: ReadonlyArray<{ value: IssueStatus; label: string; dot: string }> = [
  { value: "new", label: "New", dot: "text-emphasis" },
  { value: "open", label: "Open", dot: "text-default" },
  { value: "in_progress", label: "In progress", dot: "text-default bg-transparent ring-2 ring-current ring-inset" },
  { value: "resolved", label: "Resolved", dot: "text-muted" },
  { value: "closed", label: "Closed", dot: "text-muted bg-transparent ring-2 ring-current ring-inset" },
];

/** Most urgent first, so a menu reads top-down by importance. */
export const PRIORITIES: ReadonlyArray<{ value: IssuePriority; label: string }> = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
  { value: "none", label: "No priority" },
];

export const CLOSE_REASONS: ReadonlyArray<{ value: IssueCloseReason; label: string }> = [
  { value: "wont_fix", label: "Won't fix" },
  { value: "duplicate", label: "Duplicate" },
  { value: "not_reproducible", label: "Can't reproduce" },
  { value: "spam", label: "Spam" },
];

export const statusLabel = (s: IssueStatus): string => STATUSES.find((o) => o.value === s)?.label ?? s;
export const priorityLabel = (p: IssuePriority): string => PRIORITIES.find((o) => o.value === p)?.label ?? p;
export const closeReasonLabel = (r: IssueCloseReason): string =>
  CLOSE_REASONS.find((o) => o.value === r)?.label ?? r;

/** The Reports page's triage views. Inbox is what nobody has looked at yet;
 *  Done holds both outcomes, fixed and not acted on. */
export const TRIAGE_TABS = [
  { key: "inbox", label: "Inbox", match: (i: Issue) => i.status === "new" },
  { key: "open", label: "Open", match: (i: Issue) => i.status === "open" || i.status === "in_progress" },
  { key: "done", label: "Done", match: (i: Issue) => i.status === "resolved" || i.status === "closed" },
  { key: "all", label: "All", match: () => true },
] as const;

export type TriageTabKey = (typeof TRIAGE_TABS)[number]["key"];

/** Where the Reports page opens: the inbox when there's something in it,
 *  otherwise the open work. */
export function defaultTab(issues: readonly Issue[]): TriageTabKey {
  return issues.some((i) => i.status === "new") ? "inbox" : "open";
}

const RANK: Record<IssuePriority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

/** Most urgent first; newest first within a priority. Doesn't mutate. */
export function byPriority<T extends Pick<Issue, "priority" | "createdAt">>(issues: readonly T[]): T[] {
  return [...issues].sort(
    (a, b) => RANK[a.priority] - RANK[b.priority] || b.createdAt.localeCompare(a.createdAt),
  );
}

/** The issue as it will be once the server applies `patch`, for updating the
 *  screen before the response arrives. Mirrors the backend's rule: a close
 *  reason only survives on a closed issue. */
export function applyTriage(issue: Issue, patch: IssueTriagePatch): Issue {
  // a merge closes it as a duplicate
  const merging = typeof patch.duplicateOf === "string";
  const status = patch.status ?? (merging ? "closed" : issue.status);
  const reason = patch.closeReason !== undefined ? (patch.closeReason ?? undefined) : merging ? "duplicate" : issue.closeReason;
  const closeReason = status !== "closed" ? undefined : reason;
  const duplicateOf =
    closeReason !== "duplicate"
      ? undefined
      : patch.duplicateOf !== undefined
        ? (patch.duplicateOf ?? undefined)
        : issue.duplicateOf;
  const assigneeId =
    patch.assigneeId !== undefined ? (patch.assigneeId ?? undefined) : issue.assigneeId;
  let tags = issue.tags;
  if (patch.tags !== undefined) {
    const normalized = [...new Set(patch.tags.map(normalizeTag).filter(Boolean))];
    tags = normalized.length > 0 ? normalized : undefined;
  }
  return { ...issue, status, priority: patch.priority ?? issue.priority, closeReason, duplicateOf, assigneeId, tags };
}

/** Whether `patch` can change the status: a merge closes. */
function touchesStatus(patch: IssueTriagePatch): boolean {
  return patch.status !== undefined || patch.duplicateOf !== undefined;
}

/** Whether `patch` can change the close reason and the merge: a status
 *  change can drop both, so they go back with it. */
function touchesClosing(patch: IssueTriagePatch): boolean {
  return touchesStatus(patch) || patch.closeReason !== undefined;
}

/** Undoes a refused `patch` on the issue as it is now, putting back only the
 *  fields the patch touched (from `before`, the issue it was applied to).
 *  Everything else - deliveries, a feature link, a poll's fresh transcript -
 *  may have changed while the request was out and is kept. */
export function revertTriage(
  current: Issue,
  before: Pick<Issue, "status" | "priority" | "closeReason" | "duplicateOf" | "assigneeId" | "tags">,
  patch: IssueTriagePatch,
): Issue {
  const next = { ...current };
  if (touchesStatus(patch)) next.status = before.status;
  if (patch.priority !== undefined) next.priority = before.priority;
  if (touchesClosing(patch)) {
    next.closeReason = before.closeReason;
    next.duplicateOf = before.duplicateOf;
  }
  if (patch.assigneeId !== undefined) next.assigneeId = before.assigneeId;
  if (patch.tags !== undefined) next.tags = before.tags;
  return next;
}

/** The patch that puts back what `patch` changed, for an Undo after the
 *  screen has moved on. Same fields as `revertTriage`. */
export function undoPatch(
  before: Pick<Issue, "status" | "priority" | "closeReason" | "duplicateOf" | "assigneeId" | "tags">,
  patch: IssueTriagePatch,
): IssueTriagePatch {
  const undo: IssueTriagePatch = {};
  if (touchesStatus(patch)) undo.status = before.status;
  if (patch.priority !== undefined) undo.priority = before.priority;
  if (touchesClosing(patch)) {
    undo.closeReason = before.closeReason;
    // a merge undone points back where it did, or nowhere
    if (before.duplicateOf || patch.duplicateOf !== undefined) undo.duplicateOf = before.duplicateOf ?? null;
  }
  if (patch.assigneeId !== undefined) undo.assigneeId = before.assigneeId ?? null;
  if (patch.tags !== undefined) undo.tags = before.tags ?? [];
  return undo;
}

/** One activity line, e.g. "Ada changed status from New to Resolved" or
 *  "Ada set the close reason to Duplicate". */
export function describeEvent(event: IssueEvent, memberNames?: ReadonlyMap<string, string>): string {
  const who = event.actor ? (event.actor.name ?? "Someone") : "Tellfix";
  if (event.kind === "note") {
    return `${who} noted: ${event.to ?? ""}`;
  }
  if (event.kind === "assignee") {
    if (event.to === null) return `${who} unassigned it`;
    const name = memberNames?.get(event.to) ?? "a teammate";
    return `${who} assigned to ${name}`;
  }
  if (event.kind === "tags") {
    if (event.to === null) return `${who} cleared tags`;
    return `${who} tagged ${event.to.split(",").join(", ")}`;
  }
  if (event.kind === "duplicate_of") {
    if (event.to === null) return `${who} unmerged it`;
    return `${who} merged it into another report`;
  }
  if (event.kind === "close_reason") {
    const reason = (v: string) => closeReasonLabel(v as IssueCloseReason);
    if (event.to === null) return `${who} cleared the close reason`;
    if (event.from === null) return `${who} set the close reason to ${reason(event.to)}`;
    return `${who} changed the close reason from ${reason(event.from)} to ${reason(event.to)}`;
  }
  const label = (v: string | null) =>
    v === null ? "none" : event.kind === "status" ? statusLabel(v as IssueStatus) : priorityLabel(v as IssuePriority);
  return `${who} changed ${event.kind} from ${label(event.from)} to ${label(event.to)}`;
}
