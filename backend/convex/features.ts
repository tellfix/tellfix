import { v } from "convex/values";

import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { newestFirst, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { featureStatus, nullable } from "./validators.ts";

// Store.features. See src/store/types.ts for the contract. Convex has no
// foreign keys, so deleting or merging a feature moves its requests by hand,
// as Postgres's ON DELETE SET NULL and the merge transaction do there.

const voteAction = v.union(v.literal("toggle"), v.literal("vote"), v.literal("unvote"));

async function resolveVoteCount(db: DatabaseReader, feature: { id: string; voteCount?: number }): Promise<number> {
  if (feature.voteCount !== undefined) return feature.voteCount;
  const votes = await db
    .query("featureVotes")
    .withIndex("by_feature", (q) => q.eq("featureId", feature.id))
    .collect();
  return votes.length;
}

export const listForProject = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db
      .query("features")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    return Promise.all(
      newestFirst(rows).map(async (row) => ({
        ...strip(row),
        voteCount: await resolveVoteCount(ctx.db, row),
      })),
    );
  },
});

export const listPublicForProject = serverQuery({
  args: { projectId: v.string(), voterHash: v.optional(nullable(v.string())) },
  handler: async (ctx, { projectId, voterHash }) => {
    const rows = (
      await ctx.db
        .query("features")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .collect()
    ).filter((r) => r.isPublic === true);
    return Promise.all(
      newestFirst(rows).map(async (row) => {
        const [voteCount, mine] = await Promise.all([
          resolveVoteCount(ctx.db, row),
          voterHash
            ? ctx.db
                .query("featureVotes")
                .withIndex("by_feature_voter", (q) => q.eq("featureId", row.id).eq("voterHash", voterHash))
                .unique()
            : Promise.resolve(null),
        ]);
        return { ...strip(row), voteCount, commentCount: row.commentCount ?? 0, voted: mine !== null };
      }),
    );
  },
});

export const get = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row && strip(row);
  },
});

export const countVotes = serverQuery({
  args: { featureId: v.string() },
  handler: async (ctx, { featureId }) => {
    const feature = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", featureId))
      .unique();
    if (!feature) return 0;
    return resolveVoteCount(ctx.db, feature);
  },
});

export const toggleVote = serverMutation({
  args: {
    featureId: v.string(),
    projectId: v.string(),
    voterHash: v.string(),
    voterEmail: nullable(v.string()),
    action: v.optional(voteAction),
  },
  handler: async (ctx, { featureId, projectId, voterHash, voterEmail, action = "toggle" }) => {
    const feature = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", featureId))
      .unique();
    if (!feature) return null;
    const email = voterEmail?.trim().toLowerCase() || null;
    const mine = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature_voter", (q) => q.eq("featureId", featureId).eq("voterHash", voterHash))
      .unique();
    const voted = action === "vote" || (action === "toggle" && !mine);
    let delta = 0;
    if (mine && !voted) {
      await ctx.db.delete("featureVotes", mine._id);
      delta = -1;
    } else if (mine && email && !mine.voterEmail) {
      await ctx.db.patch("featureVotes", mine._id, { voterEmail: email });
    } else if (!mine && voted) {
      await ctx.db.insert("featureVotes", {
        id: crypto.randomUUID(),
        featureId,
        projectId,
        voterHash,
        voterEmail: email,
        shippedEmailSentAt: null,
        createdAt: Date.now(),
      });
      delta = 1;
    }

    let voteCount: number;
    if (feature.voteCount !== undefined) {
      voteCount = Math.max(0, feature.voteCount + delta);
      if (delta !== 0) {
        await ctx.db.patch("features", feature._id, { voteCount });
      }
    } else {
      const votes = await ctx.db
        .query("featureVotes")
        .withIndex("by_feature", (q) => q.eq("featureId", featureId))
        .collect();
      voteCount = votes.length;
      await ctx.db.patch("features", feature._id, { voteCount });
    }
    return { voted, voteCount };
  },
});

export const hasVoted = serverQuery({
  args: { featureId: v.string(), voterHash: v.string() },
  handler: async (ctx, { featureId, voterHash }) => {
    const mine = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature_voter", (q) => q.eq("featureId", featureId).eq("voterHash", voterHash))
      .unique();
    return mine !== null;
  },
});

export const listEmailVotes = serverQuery({
  args: { featureId: v.string() },
  handler: async (ctx, { featureId }) => {
    const rows = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature_email", (q) => q.eq("featureId", featureId).gt("voterEmail", null))
      .collect();
    return rows.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).map(strip);
  },
});

export const claimVoteShippedEmail = serverMutation({
  args: { ids: v.array(v.string()), at: v.number() },
  handler: async (ctx, { ids, at }) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return false;
    const docs = [];
    for (const id of uniqueIds) {
      const doc = await ctx.db
        .query("featureVotes")
        .withIndex("with_id", (q) => q.eq("id", id))
        .unique();
      if (!doc || doc.shippedEmailSentAt != null) return false;
      docs.push(doc);
    }
    for (const doc of docs) await ctx.db.patch("featureVotes", doc._id, { shippedEmailSentAt: at });
    return true;
  },
});

export const releaseVoteShippedEmail = serverMutation({
  args: { ids: v.array(v.string()), at: v.number() },
  handler: async (ctx, { ids, at }) => {
    for (const id of new Set(ids)) {
      const doc = await ctx.db
        .query("featureVotes")
        .withIndex("with_id", (q) => q.eq("id", id))
        .unique();
      if (doc && doc.shippedEmailSentAt === at) {
        await ctx.db.patch("featureVotes", doc._id, { shippedEmailSentAt: null });
      }
    }
  },
});

export const create = serverMutation({
  args: {
    projectId: v.string(),
    title: v.string(),
    description: nullable(v.string()),
    status: v.optional(featureStatus),
    isPublic: v.optional(v.boolean()),
  },
  handler: async (ctx, { status, isPublic, ...input }) => {
    const now = Date.now();
    const record = {
      ...input,
      id: crypto.randomUUID(),
      status: status ?? "under_review",
      isPublic: isPublic ?? false,
      voteCount: 0,
      commentCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("features", record);
    return record;
  },
});

export const update = serverMutation({
  args: {
    id: v.string(),
    title: v.optional(v.string()),
    description: v.optional(nullable(v.string())),
    status: v.optional(featureStatus),
    isPublic: v.optional(v.boolean()),
  },
  handler: async (ctx, { id, ...patch }) => {
    const row = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return null;
    await ctx.db.patch("features", row._id, { ...patch, updatedAt: Date.now() });
    const updated = await ctx.db.get("features", row._id);
    return updated && strip(updated);
  },
});

/** Points every request of `fromId` at `intoId` (null: back to waiting). */
async function moveRequests(db: DatabaseWriter, fromId: string, intoId: string | null): Promise<void> {
  const requests = await db
    .query("issues")
    .withIndex("by_feature", (q) => q.eq("featureId", fromId))
    .collect();
  for (const request of requests) await db.patch("issues", request._id, { featureId: intoId });
}

export const remove = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return;
    await moveRequests(ctx.db, id, null);
    const votes = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature", (q) => q.eq("featureId", id))
      .collect();
    for (const vote of votes) await ctx.db.delete("featureVotes", vote._id);
    const comments = await ctx.db
      .query("featureComments")
      .withIndex("by_feature", (q) => q.eq("featureId", id))
      .collect();
    for (const comment of comments) await ctx.db.delete("featureComments", comment._id);
    await ctx.db.delete("features", row._id);
  },
});

export const merge = serverMutation({
  args: { fromId: v.string(), intoId: v.string() },
  handler: async (ctx, { fromId, intoId }) => {
    const from = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", fromId))
      .unique();
    const into = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", intoId))
      .unique();
    if (!from || !into) return;
    await moveRequests(ctx.db, fromId, intoId);
    const [fromVotes, intoVotes] = await Promise.all([
      ctx.db
        .query("featureVotes")
        .withIndex("by_feature", (q) => q.eq("featureId", fromId))
        .collect(),
      ctx.db
        .query("featureVotes")
        .withIndex("by_feature", (q) => q.eq("featureId", intoId))
        .collect(),
    ]);
    const voters = new Set(intoVotes.map((vote) => vote.voterHash));
    let added = 0;
    for (const vote of fromVotes) {
      if (voters.has(vote.voterHash)) {
        await ctx.db.delete("featureVotes", vote._id);
      } else {
        voters.add(vote.voterHash);
        await ctx.db.patch("featureVotes", vote._id, { featureId: intoId });
        added++;
      }
    }
    const fromComments = await ctx.db
      .query("featureComments")
      .withIndex("by_feature", (q) => q.eq("featureId", fromId))
      .collect();
    for (const comment of fromComments) await ctx.db.patch("featureComments", comment._id, { featureId: intoId });
    await ctx.db.delete("features", from._id);
    await ctx.db.patch("features", into._id, {
      voteCount: intoVotes.length + added,
      commentCount: (into.commentCount ?? 0) + fromComments.length,
      updatedAt: Date.now(),
    });
  },
});

export const listComments = serverQuery({
  args: { featureId: v.string() },
  handler: async (ctx, { featureId }) => {
    const rows = await ctx.db
      .query("featureComments")
      .withIndex("by_feature", (q) => q.eq("featureId", featureId))
      .collect();
    return rows.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).map(strip);
  },
});

export const getComment = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("featureComments")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row && strip(row);
  },
});

export const createComment = serverMutation({
  args: {
    featureId: v.string(),
    projectId: v.string(),
    authorId: nullable(v.string()),
    guestName: nullable(v.string()),
    guestEmail: nullable(v.string()),
    parentCommentId: nullable(v.string()),
    body: v.string(),
  },
  handler: async (ctx, input) => {
    const feature = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", input.featureId))
      .unique();
    // As Postgres's foreign key refuses it: the feature went in the meantime.
    if (!feature) throw new Error("the comment's feature no longer exists");
    const now = Date.now();
    const record = {
      id: crypto.randomUUID(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("featureComments", record);
    await ctx.db.patch("features", feature._id, { commentCount: (feature.commentCount ?? 0) + 1 });
    return record;
  },
});

export const deleteComment = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("featureComments")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return false;
    const replies = await ctx.db
      .query("featureComments")
      .withIndex("by_parent", (q) => q.eq("parentCommentId", id))
      .collect();
    for (const reply of replies) await ctx.db.delete("featureComments", reply._id);
    await ctx.db.delete("featureComments", row._id);
    const feature = await ctx.db
      .query("features")
      .withIndex("with_id", (q) => q.eq("id", row.featureId))
      .unique();
    if (feature) {
      const commentCount = Math.max(0, (feature.commentCount ?? 0) - 1 - replies.length);
      await ctx.db.patch("features", feature._id, { commentCount });
    }
    return true;
  },
});
