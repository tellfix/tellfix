import type {
  Issue,
  IssueCloseReason,
  IssueEvent,
  IssuePriority,
  IssueStatus,
  IssueTriagePatch,
  TeamMember,
} from "@tellfix/shared";

import { memberLabel } from "./use-team-members";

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

/** Normalize a single tag input into `[a-z0-9-]`, max 32 chars. */
export function normalizeTagInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

/** Normalize and deduplicate a tag list, mirroring the backend's rules. */
export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim().toLowerCase();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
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
  const assigneeId = patch.assigneeId !== undefined ? (patch.assigneeId ?? undefined) : issue.assigneeId;
  const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : issue.tags;
  return {
    ...issue,
    status,
    priority: patch.priority ?? issue.priority,
    closeReason,
    duplicateOf,
    assigneeId,
    tags: tags && tags.length > 0 ? tags : undefined,
  };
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
export function describeEvent(
  event: IssueEvent,
  membersById?: ReadonlyMap<string, Pick<TeamMember, "name" | "email">>,
): string {
  const who = event.actor ? (event.actor.name ?? "Someone") : "Tellfix";
  if (event.kind === "assignee") {
    const nameOf = (id: string) => {
      const m = membersById?.get(id);
      return m ? memberLabel(m) : "a teammate";
    };
    if (event.to === null) return `${who} unassigned ${event.from ? nameOf(event.from) : "it"}`;
    return `${who} assigned to ${nameOf(event.to)}`;
  }
  if (event.kind === "tags") {
    const toList = event.to ? event.to.split(",").filter(Boolean) : [];
    const fromList = event.from ? event.from.split(",").filter(Boolean) : [];
    if (toList.length === 0) return `${who} cleared tags`;
    const added = toList.filter((t) => !fromList.includes(t));
    const removed = fromList.filter((t) => !toList.includes(t));
    if (added.length > 0 && removed.length === 0) return `${who} added ${added.join(", ")}`;
    if (removed.length > 0 && added.length === 0) return `${who} removed ${removed.join(", ")}`;
    return `${who} updated tags to ${toList.join(", ")}`;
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
