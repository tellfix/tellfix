import type { IssueEvent } from "@tellfix/shared";

/** Minimal tag shape needed for sorting, diffing, and activity event formatting. */
export interface TagRef {
  id: string;
  name: string;
}

/** One `(issueId, tagId)` link to remove or insert. */
export interface IssueTagLink {
  issueId: string;
  tagId: string;
}

/** Activity event payload emitted when an issue's tags change. */
export interface IssueTagEvent {
  issueId: string;
  actorId: string | null;
  kind: Extract<IssueEvent["kind"], "tags">;
  from: string | null;
  to: string | null;
}

export interface SetIssueTagsPlan<T extends TagRef> {
  changed: boolean;
  inserts: IssueTagLink[];
  afterTags: T[];
  event: IssueTagEvent | null;
}

export interface BulkSetIssueTagsPlan<T extends TagRef> {
  changedIssueIds: string[];
  targetTags: T[];
  inserts: IssueTagLink[];
  events: IssueTagEvent[];
}

export interface BulkUpdateIssueTagsPlan {
  removes: IssueTagLink[];
  inserts: IssueTagLink[];
  events: IssueTagEvent[];
}

/** Orders tags by name, then id, so every store writes the same activity text.
 *  Postgres's own `ORDER BY name, id` follows the database's collation, which
 *  can place upper and lower case differently. */
export function compareTags(a: TagRef, b: TagRef): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/** Returns a new array of tags sorted by name, then id. */
export function sortTags<T extends TagRef>(tags: readonly T[]): T[] {
  return [...tags].sort(compareTags);
}

/** True when two tag-id lists contain the same IDs regardless of order. */
export function sameTagIds(beforeIds: readonly string[], afterIds: readonly string[]): boolean {
  if (beforeIds.length !== afterIds.length) return false;
  const left = [...beforeIds].sort();
  const right = [...afterIds].sort();
  return left.every((id, i) => id === right[i]);
}

/** Formats sorted tags for an `issueEvents` `from`/`to` column, or null when empty. */
export function formatTagNames(tags: readonly TagRef[]): string | null {
  return tags.length > 0 ? tags.map((t) => t.name).join(", ") : null;
}

/**
 * Plans a single-issue tag replacement (`setIssueTags`), decided the same way
 * by every store. Compares `beforeIds` against the raw deduplicated input IDs
 * so a repeated set short-circuits with no writes or events.
 */
export function planSetIssueTags<T extends TagRef>(params: {
  issueId: string;
  beforeTags: readonly T[];
  tagIds: readonly string[];
  tagsById: ReadonlyMap<string, T>;
  actorId: string | null;
}): SetIssueTagsPlan<T> {
  const uniqueTagIds = [...new Set(params.tagIds)];
  const beforeTags = sortTags(params.beforeTags);
  if (
    sameTagIds(
      beforeTags.map((t) => t.id),
      uniqueTagIds,
    )
  ) {
    return { changed: false, inserts: [], afterTags: beforeTags, event: null };
  }

  const afterTags: T[] = [];
  const inserts: IssueTagLink[] = [];
  for (const tagId of uniqueTagIds) {
    const tag = params.tagsById.get(tagId);
    if (tag) {
      afterTags.push(tag);
      inserts.push({ issueId: params.issueId, tagId: tag.id });
    }
  }
  afterTags.sort(compareTags);

  return {
    changed: true,
    inserts,
    afterTags,
    event: {
      issueId: params.issueId,
      actorId: params.actorId,
      kind: "tags",
      from: formatTagNames(beforeTags),
      to: formatTagNames(afterTags),
    },
  };
}

/**
 * Plans a bulk tag replacement (`bulkSetIssueTags`). Compares each issue's
 * current tag IDs against the resolved `targetTags` IDs and skips unchanged
 * issues so no redundant writes or events are emitted.
 */
export function planBulkSetIssueTags<T extends TagRef>(params: {
  issueIds: readonly string[];
  beforeByIssue: ReadonlyMap<string, readonly T[]>;
  targetTags: readonly T[];
  actorId: string | null;
}): BulkSetIssueTagsPlan<T> {
  const uniqueIssues = [...new Set(params.issueIds)];
  const targetTags = sortTags(params.targetTags);
  const afterIds = targetTags.map((t) => t.id);
  const toVal = formatTagNames(targetTags);

  const changedIssueIds: string[] = [];
  const inserts: IssueTagLink[] = [];
  const events: IssueTagEvent[] = [];

  for (const issueId of uniqueIssues) {
    const beforeTags = sortTags(params.beforeByIssue.get(issueId) ?? []);
    if (
      sameTagIds(
        beforeTags.map((t) => t.id),
        afterIds,
      )
    ) {
      continue;
    }
    changedIssueIds.push(issueId);
    for (const tag of targetTags) {
      inserts.push({ issueId, tagId: tag.id });
    }
    events.push({
      issueId,
      actorId: params.actorId,
      kind: "tags",
      from: formatTagNames(beforeTags),
      to: toVal,
    });
  }

  return { changedIssueIds, targetTags, inserts, events };
}

/**
 * Plans a bulk tag add/remove update (`bulkUpdateIssueTags`). Applies removals
 * before additions on `nextMap` so overlapping tag IDs stay attached under
 * delete-before-insert execution and still mark the issue as changed.
 */
export function planBulkUpdateIssueTags<T extends TagRef>(params: {
  issueIds: readonly string[];
  beforeByIssue: ReadonlyMap<string, readonly T[]>;
  addTagIds?: readonly string[];
  removeTagIds?: readonly string[];
  addedById: ReadonlyMap<string, T>;
  actorId: string | null;
}): BulkUpdateIssueTagsPlan {
  const uniqueIssues = [...new Set(params.issueIds)];
  const toAdd = [...new Set(params.addTagIds ?? [])];
  const toRemove = new Set(params.removeTagIds ?? []);

  const removes: IssueTagLink[] = [];
  const inserts: IssueTagLink[] = [];
  const events: IssueTagEvent[] = [];

  if (uniqueIssues.length === 0 || (toAdd.length === 0 && toRemove.size === 0)) {
    return { removes, inserts, events };
  }

  for (const issueId of uniqueIssues) {
    const before = sortTags(params.beforeByIssue.get(issueId) ?? []);
    const nextMap = new Map(before.map((t) => [t.id, t]));
    let changed = false;

    for (const tagId of toRemove) {
      if (nextMap.delete(tagId)) {
        removes.push({ issueId, tagId });
        changed = true;
      }
    }
    for (const tagId of toAdd) {
      const tag = params.addedById.get(tagId);
      if (tag && !nextMap.has(tagId)) {
        nextMap.set(tagId, tag);
        inserts.push({ issueId, tagId });
        changed = true;
      }
    }

    if (changed) {
      const after = sortTags([...nextMap.values()]);
      events.push({
        issueId,
        actorId: params.actorId,
        kind: "tags",
        from: formatTagNames(before),
        to: formatTagNames(after),
      });
    }
  }

  return { removes, inserts, events };
}
