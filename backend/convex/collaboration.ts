import { v } from "convex/values";

import {
  compareTags,
  planBulkSetIssueTags,
  planBulkUpdateIssueTags,
  planSetIssueTags,
} from "../src/store/issue-tags.ts";
import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { serverMutation, serverQuery, strip } from "./lib/server.ts";
import { commentSyncErrorCode, nullable, provider } from "./validators.ts";

// Store.collaboration. See src/store/types.ts for the contract.

type StrippedTag = Omit<Doc<"projectTags">, "_id" | "_creationTime">;

/** Caches `projectTags` lookups by tag id within a single query or mutation. */
function createTagLookup(db: DatabaseReader) {
  const cache = new Map<string, StrippedTag | null>();
  return async (tagId: string): Promise<StrippedTag | null> => {
    const cached = cache.get(tagId);
    if (cached !== undefined) return cached;
    const found = await db
      .query("projectTags")
      .withIndex("with_id", (q) => q.eq("id", tagId))
      .unique();
    const tag = found ? strip(found) : null;
    cache.set(tagId, tag);
    return tag;
  };
}

/** A comment as the store returns it: without Convex's fields or the
 *  projectId kept only for the unresolved-threads index. */
function toComment(row: Doc<"issueComments">, mentionedUserIds: string[]) {
  const { projectId: _projectId, ...comment } = strip(row);
  return {
    ...comment,
    visibility: comment.visibility ?? ("internal" as const),
    guestName: comment.guestName ?? null,
    guestEmail: comment.guestEmail ?? null,
    externalProvider: comment.externalProvider ?? null,
    externalDestinationId: comment.externalDestinationId ?? null,
    externalCommentId: comment.externalCommentId ?? null,
    externalAuthorName: comment.externalAuthorName ?? null,
    mentionedUserIds,
  };
}

export const listTags = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db
      .query("projectTags")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    return rows.sort(compareTags).map(strip);
  },
});

export const createTag = serverMutation({
  args: {
    projectId: v.string(),
    name: v.string(),
    slug: v.string(),
    description: nullable(v.string()),
  },
  handler: async (ctx, { projectId, name, slug, description }) => {
    const existing = await ctx.db
      .query("projectTags")
      .withIndex("by_project_slug", (q) => q.eq("projectId", projectId).eq("slug", slug))
      .unique();
    // a result, not a throw: production Convex hides a thrown Error's message,
    // so the store (src/store/convex.ts) could not tell a conflict from a crash
    if (existing) return { conflict: true as const };
    const record = {
      id: crypto.randomUUID(),
      projectId,
      name,
      slug,
      description,
      createdAt: Date.now(),
    };
    await ctx.db.insert("projectTags", record);
    return { conflict: false as const, tag: record };
  },
});

export const updateTag = serverMutation({
  args: {
    projectId: v.string(),
    tagId: v.string(),
    name: v.optional(v.string()),
    slug: v.optional(v.string()),
    description: v.optional(nullable(v.string())),
  },
  handler: async (ctx, { projectId, tagId, name, slug, description }) => {
    const row = await ctx.db
      .query("projectTags")
      .withIndex("with_id", (q) => q.eq("id", tagId))
      .unique();
    if (!row || row.projectId !== projectId) return { conflict: false as const, tag: null };
    if (slug !== undefined && slug !== row.slug) {
      const conflict = await ctx.db
        .query("projectTags")
        .withIndex("by_project_slug", (q) => q.eq("projectId", projectId).eq("slug", slug))
        .unique();
      if (conflict && conflict.id !== tagId) return { conflict: true as const };
    }
    await ctx.db.patch("projectTags", row._id, {
      ...(name !== undefined && { name }),
      ...(slug !== undefined && { slug }),
      ...(description !== undefined && { description }),
    });
    const updated = await ctx.db.get("projectTags", row._id);
    return { conflict: false as const, tag: updated && strip(updated) };
  },
});

/** Deletes a project tag and cascades deletion to all issueTags links. */
export const deleteTag = serverMutation({
  args: { projectId: v.string(), tagId: v.string() },
  handler: async (ctx, { projectId, tagId }) => {
    const row = await ctx.db
      .query("projectTags")
      .withIndex("with_id", (q) => q.eq("id", tagId))
      .unique();
    if (!row || row.projectId !== projectId) return false;
    const links = await ctx.db
      .query("issueTags")
      .withIndex("by_tag", (q) => q.eq("tagId", tagId))
      .collect();
    for (const link of links) await ctx.db.delete("issueTags", link._id);
    await ctx.db.delete("projectTags", row._id);
    return true;
  },
});

export const tagsForIssues = serverQuery({
  args: { issueIds: v.array(v.string()) },
  handler: async (ctx, { issueIds }) => {
    const unique = [...new Set(issueIds)];
    if (unique.length === 0) return [];
    const linkGroups = await Promise.all(
      unique.map(async (issueId) => ({
        issueId,
        links: await ctx.db
          .query("issueTags")
          .withIndex("by_issue", (q) => q.eq("issueId", issueId))
          .collect(),
      })),
    );
    const distinctTagIds = [...new Set(linkGroups.flatMap(({ links }) => links.map((link) => link.tagId)))];
    const tagRows = await Promise.all(
      distinctTagIds.map((tagId) =>
        ctx.db
          .query("projectTags")
          .withIndex("with_id", (q) => q.eq("id", tagId))
          .unique(),
      ),
    );
    const tagById = new Map<string, StrippedTag>();
    for (const row of tagRows) {
      if (row) tagById.set(row.id, strip(row));
    }
    const out: Array<{ issueId: string; tags: StrippedTag[] }> = [];
    for (const { issueId, links } of linkGroups) {
      const tags: StrippedTag[] = [];
      for (const link of links) {
        const tag = tagById.get(link.tagId);
        if (tag) tags.push(tag);
      }
      tags.sort(compareTags);
      if (tags.length > 0) out.push({ issueId, tags });
    }
    return out;
  },
});

export const setIssueTags = serverMutation({
  args: {
    issueId: v.string(),
    tagIds: v.array(v.string()),
    actorId: nullable(v.string()),
    ruleName: v.optional(nullable(v.string())),
  },
  handler: async (ctx, { issueId, tagIds, actorId, ruleName }) => {
    const unique = [...new Set(tagIds)];
    const getTag = createTagLookup(ctx.db);
    const existingLinks = await ctx.db
      .query("issueTags")
      .withIndex("by_issue", (q) => q.eq("issueId", issueId))
      .collect();
    const beforeTags: StrippedTag[] = [];
    for (const link of existingLinks) {
      const tag = await getTag(link.tagId);
      if (tag) beforeTags.push(tag);
    }
    const tagsById = new Map<string, StrippedTag>();
    for (const tagId of unique) {
      const tag = await getTag(tagId);
      if (tag) tagsById.set(tag.id, tag);
    }

    const plan = planSetIssueTags({ issueId, beforeTags, tagIds: unique, tagsById, actorId });
    if (!plan.changed) return plan.afterTags;

    for (const link of existingLinks) await ctx.db.delete("issueTags", link._id);
    const now = Date.now();
    for (const link of plan.inserts) {
      await ctx.db.insert("issueTags", { issueId: link.issueId, tagId: link.tagId, createdAt: now });
    }
    if (plan.event) {
      await ctx.db.insert("issueEvents", {
        id: crypto.randomUUID(),
        ...plan.event,
        ...(ruleName != null && { ruleName }),
        createdAt: now,
      });
    }
    return plan.afterTags;
  },
});

export const bulkSetIssueTags = serverMutation({
  args: {
    issueIds: v.array(v.string()),
    tagIds: v.array(v.string()),
    actorId: nullable(v.string()),
  },
  handler: async (ctx, { issueIds, tagIds, actorId }) => {
    const uniqueIssues = [...new Set(issueIds)];
    if (uniqueIssues.length === 0) return;
    const uniqueTags = [...new Set(tagIds)];
    const getTag = createTagLookup(ctx.db);

    const targetTags: StrippedTag[] = [];
    for (const tagId of uniqueTags) {
      const tag = await getTag(tagId);
      if (tag) targetTags.push(tag);
    }

    const linksByIssue = new Map<string, Doc<"issueTags">[]>();
    const beforeByIssue = new Map<string, StrippedTag[]>();
    for (const issueId of uniqueIssues) {
      const links = await ctx.db
        .query("issueTags")
        .withIndex("by_issue", (q) => q.eq("issueId", issueId))
        .collect();
      linksByIssue.set(issueId, links);
      const before: StrippedTag[] = [];
      for (const link of links) {
        const tag = await getTag(link.tagId);
        if (tag) before.push(tag);
      }
      beforeByIssue.set(issueId, before);
    }

    const plan = planBulkSetIssueTags({ issueIds: uniqueIssues, beforeByIssue, targetTags, actorId });
    if (plan.changedIssueIds.length === 0) return;

    const now = Date.now();
    for (const issueId of plan.changedIssueIds) {
      for (const link of linksByIssue.get(issueId) ?? []) {
        await ctx.db.delete("issueTags", link._id);
      }
    }
    for (const link of plan.inserts) {
      await ctx.db.insert("issueTags", { issueId: link.issueId, tagId: link.tagId, createdAt: now });
    }
    for (const event of plan.events) {
      await ctx.db.insert("issueEvents", { id: crypto.randomUUID(), ...event, createdAt: now });
    }
  },
});

export const bulkUpdateIssueTags = serverMutation({
  args: {
    issueIds: v.array(v.string()),
    addTagIds: v.optional(v.array(v.string())),
    removeTagIds: v.optional(v.array(v.string())),
    actorId: nullable(v.string()),
  },
  handler: async (ctx, { issueIds, addTagIds = [], removeTagIds = [], actorId }) => {
    const uniqueIssues = [...new Set(issueIds)];
    const toAdd = [...new Set(addTagIds)];
    const toRemove = new Set(removeTagIds);
    if (uniqueIssues.length === 0 || (toAdd.length === 0 && toRemove.size === 0)) return;

    const getTag = createTagLookup(ctx.db);
    const addedById = new Map<string, StrippedTag>();
    for (const tagId of toAdd) {
      const tag = await getTag(tagId);
      if (tag) addedById.set(tag.id, tag);
    }

    const linksByIssue = new Map<string, Doc<"issueTags">[]>();
    const beforeByIssue = new Map<string, StrippedTag[]>();
    for (const issueId of uniqueIssues) {
      const links = await ctx.db
        .query("issueTags")
        .withIndex("by_issue", (q) => q.eq("issueId", issueId))
        .collect();
      linksByIssue.set(issueId, links);
      const before: StrippedTag[] = [];
      for (const link of links) {
        const tag = await getTag(link.tagId);
        if (tag) before.push(tag);
      }
      beforeByIssue.set(issueId, before);
    }

    const plan = planBulkUpdateIssueTags({
      issueIds: uniqueIssues,
      beforeByIssue,
      addTagIds: toAdd,
      removeTagIds: [...toRemove],
      addedById,
      actorId,
    });

    const now = Date.now();
    const removalsByIssue = new Map<string, Set<string>>();
    for (const { issueId, tagId } of plan.removes) {
      let set = removalsByIssue.get(issueId);
      if (!set) {
        set = new Set();
        removalsByIssue.set(issueId, set);
      }
      set.add(tagId);
    }
    for (const [issueId, tagIds] of removalsByIssue) {
      for (const link of linksByIssue.get(issueId) ?? []) {
        if (tagIds.has(link.tagId)) await ctx.db.delete("issueTags", link._id);
      }
    }
    for (const link of plan.inserts) {
      await ctx.db.insert("issueTags", { issueId: link.issueId, tagId: link.tagId, createdAt: now });
    }
    for (const event of plan.events) {
      await ctx.db.insert("issueEvents", { id: crypto.randomUUID(), ...event, createdAt: now });
    }
  },
});

export const listComments = serverQuery({
  args: {
    issueId: v.string(),
    visibility: v.optional(v.union(v.literal("internal"), v.literal("public"))),
  },
  handler: async (ctx, { issueId, visibility }) => {
    const allRows = await ctx.db
      .query("issueComments")
      .withIndex("by_issue", (q) => q.eq("issueId", issueId))
      .collect();
    const rows = visibility ? allRows.filter((r) => (r.visibility ?? "internal") === visibility) : allRows;
    rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return Promise.all(
      rows.map(async (row) => {
        const mentions = await ctx.db
          .query("commentMentions")
          .withIndex("by_comment", (q) => q.eq("commentId", row.id))
          .collect();
        return toComment(
          row,
          mentions.map((m) => m.mentionedUserId),
        );
      }),
    );
  },
});

export const getComment = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("issueComments")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return null;
    const mentions = await ctx.db
      .query("commentMentions")
      .withIndex("by_comment", (q) => q.eq("commentId", id))
      .collect();
    return toComment(
      row,
      mentions.map((m) => m.mentionedUserId),
    );
  },
});

export const createComment = serverMutation({
  args: {
    issueId: v.string(),
    authorId: nullable(v.string()),
    guestName: v.optional(nullable(v.string())),
    guestEmail: v.optional(nullable(v.string())),
    parentCommentId: nullable(v.string()),
    visibility: v.optional(v.union(v.literal("internal"), v.literal("public"))),
    body: v.string(),
    mentionedUserIds: v.array(v.string()),
  },
  handler: async (
    ctx,
    {
      issueId,
      authorId,
      guestName = null,
      guestEmail = null,
      parentCommentId,
      visibility = "internal",
      body,
      mentionedUserIds,
    },
  ) => {
    let effectiveVisibility: "internal" | "public" = visibility;
    if (parentCommentId !== null) {
      const parent = await ctx.db
        .query("issueComments")
        .withIndex("with_id", (q) => q.eq("id", parentCommentId))
        .unique();
      if (!parent || parent.issueId !== issueId) {
        throw new Error("Parent comment not found");
      }
      if (parent.parentCommentId !== null) {
        throw new Error("Replies cannot be nested more than one level");
      }
      effectiveVisibility = parent.visibility ?? "internal";
    }
    const issue = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", issueId))
      .unique();
    if (!issue) throw new Error("Issue not found");
    const now = Date.now();
    const record = {
      id: crypto.randomUUID(),
      issueId,
      authorId,
      guestName,
      guestEmail,
      parentCommentId,
      visibility: effectiveVisibility,
      body,
      resolvedAt: null,
      resolvedBy: null,
      externalProvider: null,
      externalDestinationId: null,
      externalCommentId: null,
      externalAuthorName: null,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("issueComments", { ...record, projectId: issue.projectId });
    const uniqueMentions = [...new Set(mentionedUserIds)];
    for (const mentionedUserId of uniqueMentions) {
      await ctx.db.insert("commentMentions", { commentId: record.id, mentionedUserId, createdAt: now });
    }
    return { ...record, mentionedUserIds: uniqueMentions };
  },
});

export const createSyncedComment = serverMutation({
  args: {
    issueId: v.string(),
    body: v.string(),
    provider,
    destinationId: v.string(),
    externalCommentId: v.string(),
    externalAuthorName: v.string(),
  },
  handler: async (
    ctx,
    { issueId, body, provider: extProvider, destinationId, externalCommentId, externalAuthorName },
  ) => {
    const existing = await ctx.db
      .query("issueCommentLinks")
      .withIndex("by_provider_dest_external_id", (q) =>
        q.eq("provider", extProvider).eq("destinationId", destinationId).eq("externalCommentId", externalCommentId),
      )
      .first();
    if (existing) return null;
    const issue = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", issueId))
      .unique();
    if (!issue) throw new Error("Issue not found");
    const now = Date.now();
    const record = {
      id: crypto.randomUUID(),
      issueId,
      authorId: null,
      guestName: null,
      guestEmail: null,
      parentCommentId: null,
      visibility: "internal" as const,
      body,
      resolvedAt: null,
      resolvedBy: null,
      externalProvider: extProvider,
      externalDestinationId: destinationId,
      externalCommentId,
      externalAuthorName,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("issueComments", { ...record, projectId: issue.projectId });
    await ctx.db.insert("issueCommentLinks", {
      commentId: record.id,
      provider: extProvider,
      destinationId,
      externalCommentId,
      createdAt: now,
    });
    return { ...record, mentionedUserIds: [] as string[] };
  },
});

export const recordExternalCommentLink = serverMutation({
  args: {
    commentId: v.string(),
    provider,
    destinationId: v.string(),
    externalCommentId: v.string(),
  },
  handler: async (ctx, { commentId, provider: extProvider, destinationId, externalCommentId }) => {
    const existing = await ctx.db
      .query("issueCommentLinks")
      .withIndex("by_provider_dest_external_id", (q) =>
        q.eq("provider", extProvider).eq("destinationId", destinationId).eq("externalCommentId", externalCommentId),
      )
      .first();
    if (existing) return false;
    await ctx.db.insert("issueCommentLinks", {
      commentId,
      provider: extProvider,
      destinationId,
      externalCommentId,
      createdAt: Date.now(),
    });
    return true;
  },
});

export const hasExternalComment = serverQuery({
  args: {
    provider,
    destinationId: v.string(),
    externalCommentId: v.string(),
  },
  handler: async (ctx, { provider: extProvider, destinationId, externalCommentId }) => {
    const existing = await ctx.db
      .query("issueCommentLinks")
      .withIndex("by_provider_dest_external_id", (q) =>
        q.eq("provider", extProvider).eq("destinationId", destinationId).eq("externalCommentId", externalCommentId),
      )
      .first();
    return Boolean(existing);
  },
});

export const claimCommentSync = serverMutation({
  args: {
    commentId: v.string(),
    destinationId: v.string(),
    provider,
    staleBefore: v.number(),
  },
  handler: async (ctx, { commentId, destinationId, provider: extProvider, staleBefore }) => {
    const existing = await ctx.db
      .query("issueCommentSyncs")
      .withIndex("by_comment_dest", (q) => q.eq("commentId", commentId).eq("destinationId", destinationId))
      .unique();
    const links = await ctx.db
      .query("issueCommentLinks")
      .withIndex("by_comment", (q) => q.eq("commentId", commentId))
      .collect();
    const linked = links.some((l) => l.destinationId === destinationId);
    if (!linked && existing?.status === "synced") return false;
    if (!linked && existing?.status === "pending" && existing.updatedAt >= staleBefore) return false;
    const next = {
      status: linked ? ("synced" as const) : ("pending" as const),
      error: null,
      errorCode: null,
      updatedAt: Date.now(),
    };
    if (existing) {
      const attempts = linked ? existing.attempts : existing.attempts + 1;
      await ctx.db.patch("issueCommentSyncs", existing._id, { ...next, attempts });
      return !linked;
    }
    // Deleted before its push began: a row for it would never be cleaned up.
    const comment = await ctx.db
      .query("issueComments")
      .withIndex("with_id", (q) => q.eq("id", commentId))
      .unique();
    if (!comment) return false;
    await ctx.db.insert("issueCommentSyncs", {
      commentId,
      destinationId,
      provider: extProvider,
      attempts: 1,
      ...next,
    });
    return !linked;
  },
});

export const finishCommentSync = serverMutation({
  args: {
    commentId: v.string(),
    destinationId: v.string(),
    status: v.union(v.literal("synced"), v.literal("failed")),
    error: nullable(v.string()),
    errorCode: nullable(commentSyncErrorCode),
  },
  handler: async (ctx, { commentId, destinationId, status, error, errorCode }) => {
    const existing = await ctx.db
      .query("issueCommentSyncs")
      .withIndex("by_comment_dest", (q) => q.eq("commentId", commentId).eq("destinationId", destinationId))
      .unique();
    if (!existing) return;
    await ctx.db.patch("issueCommentSyncs", existing._id, { status, error, errorCode, updatedAt: Date.now() });
  },
});

export const listCommentSyncs = serverQuery({
  args: { commentIds: v.array(v.string()) },
  handler: async (ctx, { commentIds }) => {
    const perComment = await Promise.all(
      [...new Set(commentIds)].map(async (commentId) => {
        const rows = await ctx.db
          .query("issueCommentSyncs")
          .withIndex("by_comment", (q) => q.eq("commentId", commentId))
          .collect();
        return rows.sort((a, b) => a.destinationId.localeCompare(b.destinationId)).map(strip);
      }),
    );
    return perComment.flat();
  },
});

export const updateComment = serverMutation({
  args: {
    id: v.string(),
    body: v.string(),
    mentionedUserIds: v.array(v.string()),
  },
  handler: async (ctx, { id, body, mentionedUserIds }) => {
    const row = await ctx.db
      .query("issueComments")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return null;
    const now = Date.now();
    await ctx.db.patch("issueComments", row._id, { body, updatedAt: now });
    const oldMentions = await ctx.db
      .query("commentMentions")
      .withIndex("by_comment", (q) => q.eq("commentId", id))
      .collect();
    for (const m of oldMentions) await ctx.db.delete("commentMentions", m._id);
    const uniqueMentions = [...new Set(mentionedUserIds)];
    for (const mentionedUserId of uniqueMentions) {
      await ctx.db.insert("commentMentions", { commentId: id, mentionedUserId, createdAt: now });
    }
    const updated = await ctx.db.get("issueComments", row._id);
    return updated ? toComment(updated, uniqueMentions) : null;
  },
});

/** Deletes a comment, its replies (if root), and all their mentions. */
export const deleteComment = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("issueComments")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return false;
    const replies = await ctx.db
      .query("issueComments")
      .withIndex("by_parent", (q) => q.eq("parentCommentId", id))
      .collect();
    for (const reply of replies) {
      const replyMentions = await ctx.db
        .query("commentMentions")
        .withIndex("by_comment", (q) => q.eq("commentId", reply.id))
        .collect();
      for (const m of replyMentions) await ctx.db.delete("commentMentions", m._id);
      const replyLinks = await ctx.db
        .query("issueCommentLinks")
        .withIndex("by_comment", (q) => q.eq("commentId", reply.id))
        .collect();
      for (const l of replyLinks) await ctx.db.patch("issueCommentLinks", l._id, { commentId: null });
      const replySyncs = await ctx.db
        .query("issueCommentSyncs")
        .withIndex("by_comment", (q) => q.eq("commentId", reply.id))
        .collect();
      for (const s of replySyncs) await ctx.db.delete("issueCommentSyncs", s._id);
      await ctx.db.delete("issueComments", reply._id);
    }
    const mentions = await ctx.db
      .query("commentMentions")
      .withIndex("by_comment", (q) => q.eq("commentId", id))
      .collect();
    for (const m of mentions) await ctx.db.delete("commentMentions", m._id);
    const links = await ctx.db
      .query("issueCommentLinks")
      .withIndex("by_comment", (q) => q.eq("commentId", id))
      .collect();
    // Preserve tombstones so webhook redeliveries never recreate deleted comments.
    for (const l of links) await ctx.db.patch("issueCommentLinks", l._id, { commentId: null });
    const syncs = await ctx.db
      .query("issueCommentSyncs")
      .withIndex("by_comment", (q) => q.eq("commentId", id))
      .collect();
    for (const s of syncs) await ctx.db.delete("issueCommentSyncs", s._id);
    await ctx.db.delete("issueComments", row._id);
    return true;
  },
});

export const setCommentResolved = serverMutation({
  args: { id: v.string(), resolved: v.boolean(), actorId: nullable(v.string()) },
  handler: async (ctx, { id, resolved, actorId }) => {
    const row = await ctx.db
      .query("issueComments")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return null;
    if (row.parentCommentId !== null) {
      throw new Error("Only root comment threads can be resolved");
    }
    await ctx.db.patch("issueComments", row._id, {
      resolvedAt: resolved ? Date.now() : null,
      resolvedBy: resolved ? actorId : null,
    });
    const updated = await ctx.db.get("issueComments", row._id);
    if (!updated) return null;
    const mentions = await ctx.db
      .query("commentMentions")
      .withIndex("by_comment", (q) => q.eq("commentId", id))
      .collect();
    return toComment(
      updated,
      mentions.map((m) => m.mentionedUserId),
    );
  },
});

export const unresolvedThreadCounts = serverQuery({
  args: { issueIds: v.array(v.string()) },
  handler: async (ctx, { issueIds }) => {
    const unique = [...new Set(issueIds)];
    if (unique.length === 0) return [];
    const counts = await Promise.all(
      unique.map(async (issueId) => ({
        issueId,
        count: (
          await ctx.db
            .query("issueComments")
            .withIndex("by_issue_open", (q) =>
              q.eq("issueId", issueId).eq("parentCommentId", null).eq("resolvedAt", null),
            )
            .collect()
        ).length,
      })),
    );
    return counts.filter((entry) => entry.count > 0);
  },
});

const savedViewVisibility = v.union(v.literal("personal"), v.literal("team"));

/** The saved views `userId` sees in a project, or across All projects (null):
 *  their own personal ones, and the team ones of the project or of `teamIds`. */
async function visibleSavedViews(
  db: DatabaseReader,
  projectId: string | null,
  userId: string,
  teamIds: readonly string[],
): Promise<Doc<"savedViews">[]> {
  if (projectId !== null) {
    const rows = await db
      .query("savedViews")
      .withIndex("by_project_creator", (q) => q.eq("projectId", projectId))
      .collect();
    return rows.filter((view) => view.visibility === "team" || view.createdBy === userId);
  }
  const [own, ...shared] = await Promise.all([
    db
      .query("savedViews")
      .withIndex("by_project_creator", (q) => q.eq("projectId", null).eq("createdBy", userId))
      .collect(),
    ...[...new Set(teamIds)].map((teamId) =>
      db
        .query("savedViews")
        .withIndex("by_project_team", (q) => q.eq("projectId", null).eq("teamId", teamId))
        .collect(),
    ),
  ]);
  return [
    ...own.filter((view) => view.visibility === "personal"),
    ...shared.flat().filter((view) => view.visibility === "team"),
  ];
}

export const listSavedViews = serverQuery({
  args: {
    projectId: nullable(v.string()),
    userId: v.string(),
    teamIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { projectId, userId, teamIds }) => {
    const rows = await visibleSavedViews(ctx.db, projectId, userId, teamIds ?? []);
    return rows
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          a.name.localeCompare(b.name) ||
          a.createdAt - b.createdAt ||
          a.id.localeCompare(b.id),
      )
      .map(strip);
  },
});

export const getSavedView = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("savedViews")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row ? strip(row) : null;
  },
});

export const countSavedViews = serverQuery({
  args: {
    projectId: nullable(v.string()),
    userId: v.string(),
    teamId: nullable(v.string()),
  },
  handler: async (ctx, { projectId, userId, teamId }) =>
    (await visibleSavedViews(ctx.db, projectId, userId, teamId === null ? [] : [teamId])).length,
});

export const createSavedView = serverMutation({
  args: {
    projectId: nullable(v.string()),
    teamId: nullable(v.string()),
    createdBy: v.string(),
    name: v.string(),
    visibility: savedViewVisibility,
    pinned: v.boolean(),
    filters: v.any(),
  },
  handler: async (ctx, input) => {
    const now = Date.now();
    const record = {
      id: crypto.randomUUID(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("savedViews", record);
    return record;
  },
});

export const updateSavedView = serverMutation({
  args: {
    id: v.string(),
    name: v.optional(v.string()),
    visibility: v.optional(savedViewVisibility),
    teamId: v.optional(nullable(v.string())),
    pinned: v.optional(v.boolean()),
    filters: v.optional(v.any()),
  },
  handler: async (ctx, { id, name, visibility, teamId, pinned, filters }) => {
    const row = await ctx.db
      .query("savedViews")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return null;
    await ctx.db.patch("savedViews", row._id, {
      ...(name !== undefined && { name }),
      ...(visibility !== undefined && { visibility }),
      ...(teamId !== undefined && { teamId }),
      ...(pinned !== undefined && { pinned }),
      ...(filters !== undefined && { filters }),
      updatedAt: Date.now(),
    });
    const updated = await ctx.db.get("savedViews", row._id);
    return updated ? strip(updated) : null;
  },
});

export const deleteSavedView = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("savedViews")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return false;
    await ctx.db.delete("savedViews", row._id);
    return true;
  },
});
