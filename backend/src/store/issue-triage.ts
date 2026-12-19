import type { IssueEvent, IssueTriagePatch } from "@tellfix/shared";

import type { IssueRecord } from "./types.ts";

export const MAX_ISSUE_TAGS = 10;
export const MAX_TAG_LENGTH = 32;
const TAG_PATTERN = /^[a-z0-9-]+$/;

/** Normalizes and deduplicates tags (trimmed, lowercased). */
export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase();
    if (!seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

/** Validates a tag list against the normalization, character, length and count rules. */
export function tagsError(tags: readonly string[]): string | null {
  const normalized = normalizeTags(tags);
  if (normalized.length > MAX_ISSUE_TAGS) {
    return `At most ${MAX_ISSUE_TAGS} tags are allowed`;
  }
  for (const tag of normalized) {
    if (tag.length === 0 || tag.length > MAX_TAG_LENGTH || !TAG_PATTERN.test(tag)) {
      return `Tags must be 1-${MAX_TAG_LENGTH} lowercase letters, numbers, or hyphens`;
    }
  }
  return null;
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, i) => tag === b[i]);
}

type TriageFields = Pick<IssueRecord, "id" | "status" | "priority" | "closeReason" | "duplicateOf" | "assigneeId" | "tags">;

/** What a store writes for one triage change: the new field values, and one
 *  activity event per field that actually changed. */
interface TriageWrite {
  values: Omit<TriageFields, "id"> & { statusChangedAt?: Date };
  events: Array<{ kind: IssueEvent["kind"]; from: string | null; to: string | null }>;
}

/** The status and close reason a patch leaves: naming a report to merge
 *  into closes this one as a duplicate unless the patch says otherwise
 *  (which `triageError` refuses). */
function closing(current: Pick<TriageFields, "status" | "priority" | "closeReason">, patch: IssueTriagePatch) {
  const merging = typeof patch.duplicateOf === "string";
  const status = patch.status ?? (merging ? "closed" : current.status);
  const reason =
    patch.closeReason !== undefined ? patch.closeReason : merging ? "duplicate" : current.closeReason;
  return { status, reason };
}

/**
 * Why `patch` can't be applied to an issue in this state, or null when it can.
 * A close reason lives exactly on closed issues: closing needs one, and any
 * other status can't have one. A merge (`duplicateOf`) closes as a duplicate,
 * so it can't go with another status or reason, nor name the issue itself.
 * The route answers this with a 400; the stores check it again inside their
 * write, so a race can't slip past. Whether the issue merged into exists, and
 * in the same project, is the route's to check.
 */
export function triageError(
  current: Pick<TriageFields, "id" | "status" | "priority" | "closeReason">,
  patch: IssueTriagePatch,
): string | null {
  if (patch.tags !== undefined) {
    const tagErr = tagsError(patch.tags);
    if (tagErr) return tagErr;
  }
  if (typeof patch.duplicateOf === "string") {
    if (patch.duplicateOf === current.id) return "A report can't be merged into itself";
    if (patch.status !== undefined && patch.status !== "closed") return "Merging closes the report: status closed";
    if (patch.closeReason !== undefined && patch.closeReason !== "duplicate") {
      return "Merging closes the report as a duplicate";
    }
  }
  const { status, reason } = closing(current, patch);
  if (status !== "closed") {
    return patch.closeReason != null ? "A close reason needs status closed" : null;
  }
  return reason == null ? "Closing needs a reason: wont_fix, duplicate, not_reproducible or spam" : null;
}

/**
 * How a store applies a triage patch, decided the same way by every store.
 * Returns null when nothing changes, so a repeated click writes no event.
 * Throws on a patch `triageError` rejects, which rolls back the store's write.
 */
export function planTriageWrite(current: TriageFields, patch: IssueTriagePatch, now: Date): TriageWrite | null {
  const error = triageError(current, patch);
  if (error) throw new Error(error);

  const { status, reason } = closing(current, patch);
  const priority = patch.priority ?? current.priority;
  // leaving closed clears the reason (triageError guarantees one when closed)
  const closeReason = status !== "closed" ? null : reason;
  // and a merge lives only on an issue closed as a duplicate
  const duplicateOf =
    closeReason !== "duplicate" ? null : patch.duplicateOf !== undefined ? patch.duplicateOf : current.duplicateOf;
  const assigneeId = patch.assigneeId !== undefined ? patch.assigneeId : current.assigneeId;
  const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags;

  const events: TriageWrite["events"] = [];
  if (status !== current.status) events.push({ kind: "status", from: current.status, to: status });
  if (closeReason !== current.closeReason) {
    events.push({ kind: "close_reason", from: current.closeReason, to: closeReason });
  }
  if (duplicateOf !== current.duplicateOf) {
    events.push({ kind: "duplicate_of", from: current.duplicateOf, to: duplicateOf });
  }
  if (priority !== current.priority) events.push({ kind: "priority", from: current.priority, to: priority });
  if (assigneeId !== current.assigneeId) {
    events.push({ kind: "assignee", from: current.assigneeId, to: assigneeId });
  }
  if (!sameTags(current.tags, tags)) {
    events.push({
      kind: "tags",
      from: current.tags.length > 0 ? current.tags.join(",") : null,
      to: tags.length > 0 ? tags.join(",") : null,
    });
  }
  if (events.length === 0) return null;

  return {
    values: {
      status,
      priority,
      closeReason,
      duplicateOf,
      assigneeId,
      tags,
      ...(status !== current.status && { statusChangedAt: now }),
    },
    events,
  };
}
