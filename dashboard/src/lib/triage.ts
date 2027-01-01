import type {
  Issue,
  IssueCloseReason,
  IssueEvent,
  IssuePriority,
  IssueStatus,
  IssueTriagePatch,
} from "@tellfix/shared";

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
export const closeReasonLabel = (r: IssueCloseReason): string => CLOSE_REASONS.find((o) => o.value === r)?.label ?? r;

/** The Reports page's triage views. Inbox is what nobody has looked at yet;
 *  Done holds both outcomes, fixed and not acted on. */
export const TRIAGE_TABS = [
  { key: "inbox", label: "Inbox", statuses: ["new"] as const, match: (i: Pick<Issue, "status">) => i.status === "new" },
  {
    key: "open",
    label: "Open",
    statuses: ["open", "in_progress"] as const,
    match: (i: Pick<Issue, "status">) => i.status === "open" || i.status === "in_progress",
  },
  {
    key: "done",
    label: "Done",
    statuses: ["resolved", "closed"] as const,
    match: (i: Pick<Issue, "status">) => i.status === "resolved" || i.status === "closed",
  },
  { key: "all", label: "All", statuses: undefined, match: () => true },
] as const;

export type TriageTabKey = (typeof TRIAGE_TABS)[number]["key"];

/** Where the Reports page opens: the inbox when there's something in it,
 *  otherwise the open work. */
export function defaultTab(issues: readonly Pick<Issue, "status">[]): TriageTabKey {
  return issues.some((i) => i.status === "new") ? "inbox" : "open";
}

const RANK: Record<IssuePriority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

/** Most urgent first; newest first within a priority. Doesn't mutate. */
export function byPriority<T extends Pick<Issue, "priority" | "createdAt">>(issues: readonly T[]): T[] {
  return [...issues].sort((a, b) => RANK[a.priority] - RANK[b.priority] || b.createdAt.localeCompare(a.createdAt));
}

/** The issue as it will be once the server applies `patch`, for updating the
 *  screen before the response arrives. Mirrors the backend's rule: a close
 *  reason only survives on a closed issue. */
export function applyTriage(issue: Issue, patch: IssueTriagePatch): Issue {
  // a merge closes it as a duplicate
  const merging = typeof patch.duplicateOf === "string";
  const status = patch.status ?? (merging ? "closed" : issue.status);
  const reason =
    patch.closeReason !== undefined ? (patch.closeReason ?? undefined) : merging ? "duplicate" : issue.closeReason;
  const closeReason = status !== "closed" ? undefined : reason;
  const duplicateOf =
    closeReason !== "duplicate"
      ? undefined
      : patch.duplicateOf !== undefined
        ? (patch.duplicateOf ?? undefined)
        : issue.duplicateOf;
  const duplicateTarget = duplicateOf === issue.duplicateOf ? issue.duplicateTarget : undefined;
  const assigneeId = patch.assigneeId !== undefined ? (patch.assigneeId ?? undefined) : issue.assigneeId;
  const assignee = patch.assigneeId === null ? undefined : issue.assignee;
  return {
    ...issue,
    status,
    priority: patch.priority ?? issue.priority,
    closeReason,
    duplicateOf,
    duplicateTarget,
    assigneeId,
    assignee,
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
  before: Pick<
    Issue,
    "status" | "priority" | "closeReason" | "duplicateOf" | "duplicateTarget" | "assigneeId" | "assignee"
  >,
  patch: IssueTriagePatch,
): Issue {
  const next = { ...current };
  if (touchesStatus(patch)) next.status = before.status;
  if (patch.priority !== undefined) next.priority = before.priority;
  if (touchesClosing(patch)) {
    next.closeReason = before.closeReason;
    next.duplicateOf = before.duplicateOf;
    next.duplicateTarget = before.duplicateTarget;
  }
  if (patch.assigneeId !== undefined) {
    next.assigneeId = before.assigneeId;
    next.assignee = before.assignee;
  }
  return next;
}

/** The patch that puts back what `patch` changed, for an Undo after the
 *  screen has moved on. Same fields as `revertTriage`, plus tags when `before`
 *  says which it had: only the tags the patch itself added or removed go back,
 *  so a tag someone else changed meanwhile is kept. */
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
  if (patch.assigneeId !== undefined) {
    undo.assigneeId = before.assigneeId ?? null;
  }
  if (before.tags) {
    const had = new Set(before.tags.map((t) => t.id));
    if (patch.tagIds !== undefined) {
      undo.tagIds = [...had];
    } else {
      const added = (patch.addTagIds ?? []).filter((id) => !had.has(id));
      const removed = (patch.removeTagIds ?? []).filter((id) => had.has(id));
      if (added.length > 0) undo.removeTagIds = added;
      if (removed.length > 0) undo.addTagIds = removed;
    }
  }
  return undo;
}

/** Whether a patch changes anything (an Undo of a no-op change sends nothing). */
function isEmptyPatch(patch: IssueTriagePatch): boolean {
  return Object.values(patch).every((v) => v === undefined);
}

/** Max issues accepted by a single PATCH /api/issues call. */
const TRIAGE_BATCH_LIMIT = 100;

/** Max bulk triage or delete batches kept in flight at once. */
export const BULK_BATCH_CONCURRENCY = 4;

interface BatchRunResult<R> {
  results: R[];
  error?: unknown;
}

/**
 * Runs `run` over `batches` with at most `concurrency` calls in flight.
 * Stops starting queued batches once one rejects, waits for any already
 * in-flight batches to settle, and returns all succeeded results in input
 * order alongside the first error.
 */
export async function runBatches<T, R>(
  batches: readonly T[],
  run: (batch: T) => Promise<R>,
  concurrency = BULK_BATCH_CONCURRENCY,
): Promise<BatchRunResult<R>> {
  if (batches.length === 0) return { results: [] };
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, batches.length));
  const settled = new Map<number, { value: R }>();
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown;

  const worker = async () => {
    while (!failed && nextIndex < batches.length) {
      const index = nextIndex++;
      const batch = batches[index];
      if (batch === undefined) break;
      try {
        settled.set(index, { value: await run(batch) });
      } catch (err) {
        if (!failed) {
          failed = true;
          firstError = err;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));

  const results: R[] = [];
  for (let i = 0; i < batches.length; i++) {
    const entry = settled.get(i);
    if (entry) results.push(entry.value);
  }
  return failed ? { results, error: firstError } : { results };
}

type TriageSnapshot = Pick<Issue, "status" | "priority" | "closeReason" | "duplicateOf" | "assigneeId" | "tags">;

/** Captures the triage fields of an issue before a change, for `revertTriage` and `undoPatch`. */
export function triageSnapshot(
  issue: Pick<
    Issue,
    "status" | "priority" | "closeReason" | "duplicateOf" | "duplicateTarget" | "assigneeId" | "assignee" | "tags"
  >,
): Pick<
  Issue,
  "status" | "priority" | "closeReason" | "duplicateOf" | "duplicateTarget" | "assigneeId" | "assignee" | "tags"
> {
  return {
    status: issue.status,
    priority: issue.priority,
    closeReason: issue.closeReason,
    duplicateOf: issue.duplicateOf,
    duplicateTarget: issue.duplicateTarget,
    assigneeId: issue.assigneeId,
    assignee: issue.assignee,
    tags: issue.tags,
  };
}

/** Splits `ids` into chunks of at most `size` (defaults to `TRIAGE_BATCH_LIMIT`). */
export function chunkIds(ids: readonly string[], size = TRIAGE_BATCH_LIMIT): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

/**
 * Computes `undoPatch(before, patch)` for each issue, groups IDs that share an
 * identical inverse patch, and splits each group into chunks of up to `batchSize`.
 */
export function groupUndoPatches(
  snapshots: ReadonlyArray<{ id: string; before: TriageSnapshot }>,
  patch: IssueTriagePatch,
  batchSize = TRIAGE_BATCH_LIMIT,
): Array<{ ids: string[]; patch: IssueTriagePatch }> {
  const byKey = new Map<string, { ids: string[]; patch: IssueTriagePatch }>();
  for (const { id, before } of snapshots) {
    const inverse = undoPatch(before, patch);
    if (isEmptyPatch(inverse)) continue;
    const key = JSON.stringify([
      inverse.status ?? null,
      inverse.priority ?? null,
      inverse.closeReason ?? null,
      inverse.duplicateOf === undefined ? "__undef__" : inverse.duplicateOf,
      inverse.assigneeId === undefined ? "__undef__" : inverse.assigneeId,
      inverse.tagIds ?? null,
      inverse.addTagIds ?? null,
      inverse.removeTagIds ?? null,
    ]);
    const existing = byKey.get(key);
    if (existing) existing.ids.push(id);
    else byKey.set(key, { ids: [id], patch: inverse });
  }
  const batches: Array<{ ids: string[]; patch: IssueTriagePatch }> = [];
  for (const group of byKey.values()) {
    for (const ids of chunkIds(group.ids, batchSize)) {
      batches.push({ ids, patch: group.patch });
    }
  }
  return batches;
}

/** Concise confirmation copy for a bulk triage toast. */
export function describeBulkPatch(count: number, patch: IssueTriagePatch): string {
  const target = count === 1 ? "1 report" : `${count} reports`;
  if (typeof patch.duplicateOf === "string") {
    return `Merged ${target}`;
  }
  if (patch.status !== undefined) {
    if (patch.status === "closed" && patch.closeReason) {
      return `Closed ${target} as ${closeReasonLabel(patch.closeReason)}`;
    }
    return `Marked ${target} as ${statusLabel(patch.status)}`;
  }
  if (patch.priority !== undefined) {
    return `Set priority to ${priorityLabel(patch.priority)} for ${target}`;
  }
  if (patch.assigneeId !== undefined) {
    return patch.assigneeId === null ? `Unassigned ${target}` : `Assigned ${target}`;
  }
  if (patch.addTagIds !== undefined && patch.removeTagIds === undefined) return `Tagged ${target}`;
  if (patch.removeTagIds !== undefined && patch.addTagIds === undefined) return `Removed a tag from ${target}`;
  return `Updated ${target}`;
}

/** One activity line, e.g. "Ada changed status from New to Resolved" or
 *  "Ada set the close reason to Duplicate". */
export function describeEvent(event: IssueEvent): string {
  const who = event.actor ? (event.actor.name ?? "Someone") : event.ruleName ? `Rule "${event.ruleName}"` : "Tellfix";
  if (event.kind === "duplicate_of") {
    if (event.to === null) return `${who} unmerged it`;
    return `${who} merged it into ${event.targetTitle ?? "another report"}`;
  }
  if (event.kind === "assignee") {
    if (event.to === null) return `${who} unassigned it`;
    if (event.from === null) return `${who} assigned it to ${event.to}`;
    return `${who} reassigned it from ${event.from} to ${event.to}`;
  }
  if (event.kind === "tags") {
    if (!event.to) return `${who} cleared tags`;
    return `${who} set tags to ${event.to}`;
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
