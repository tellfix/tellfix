import { v } from "convex/values";

import type { DatabaseWriter } from "./_generated/server";
import { newestFirst, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { featureStatus, nullable } from "./validators.ts";

// Store.features. See src/store/types.ts for the contract. Convex has no
// foreign keys, so deleting or merging a feature moves its requests by hand,
// as Postgres's ON DELETE SET NULL and the merge transaction do there.

const voteAction = v.union(v.literal("toggle"), v.literal("vote"), v.literal("unvote"));

export const listForProject = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db
      .query("features")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    return Promise.all(
      newestFirst(rows).map(async (row) => {
        const [requests, votes] = await Promise.all([
          ctx.db
            .query("issues")
            .withIndex("by_feature", (q) => q.eq("featureId", row.id))
            .collect(),
          ctx.db
            .query("featureVotes")
            .withIndex("by_feature", (q) => q.eq("featureId", row.id))
            .collect(),
        ]);
        return { ...strip(row), requestCount: requests.length, voteCount: votes.length };
      }),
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
        const [requests, votes] = await Promise.all([
          ctx.db
            .query("issues")
            .withIndex("by_feature", (q) => q.eq("featureId", row.id))
            .collect(),
          ctx.db
            .query("featureVotes")
            .withIndex("by_feature", (q) => q.eq("featureId", row.id))
            .collect(),
        ]);
        const voted = Boolean(voterHash && votes.some((vote) => vote.voterHash === voterHash));
        return { ...strip(row), requestCount: requests.length, voteCount: votes.length, voted };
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
    const votes = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature", (q) => q.eq("featureId", featureId))
      .collect();
    return votes.length;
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
    const normalizedEmail = voterEmail ? voterEmail.trim().toLowerCase() : null;
    const byHash = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature_voter", (q) => q.eq("featureId", featureId).eq("voterHash", voterHash))
      .unique();
    const byEmail = normalizedEmail
      ? await ctx.db
          .query("featureVotes")
          .withIndex("by_feature_email", (q) => q.eq("featureId", featureId).eq("voterEmail", normalizedEmail))
          .unique()
      : null;

    let voted: boolean;
    if (byHash) {
      if (action === "vote") {
        if (normalizedEmail && !byHash.voterEmail && !byEmail) {
          await ctx.db.patch(byHash._id, { voterEmail: normalizedEmail });
        }
        voted = true;
      } else {
        await ctx.db.delete(byHash._id);
        voted = false;
      }
    } else if (action === "unvote") {
      voted = false;
    } else if (byEmail) {
      // Another browser already voted with this normalized email; never double-count.
      voted = true;
    } else {
      await ctx.db.insert("featureVotes", {
        id: crypto.randomUUID(),
        featureId,
        projectId,
        voterHash,
        voterEmail: normalizedEmail,
        shippedEmailSentAt: null,
        createdAt: Date.now(),
      });
      voted = true;
    }

    const votes = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature", (q) => q.eq("featureId", featureId))
      .collect();
    return { voted, voteCount: votes.length };
  },
});

export const listVotesForFeature = serverQuery({
  args: { featureId: v.string() },
  handler: async (ctx, { featureId }) => {
    const rows = await ctx.db
      .query("featureVotes")
      .withIndex("by_feature", (q) => q.eq("featureId", featureId))
      .collect();
    return rows.map(strip);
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
    for (const doc of docs) await ctx.db.patch(doc._id, { shippedEmailSentAt: at });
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
        await ctx.db.patch(doc._id, { shippedEmailSentAt: null });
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
    await ctx.db.patch(row._id, { ...patch, updatedAt: Date.now() });
    const updated = await ctx.db.get(row._id);
    return updated && strip(updated);
  },
});

/** Points every request of `fromId` at `intoId` (null: back to waiting). */
async function moveRequests(db: DatabaseWriter, fromId: string, intoId: string | null): Promise<void> {
  const requests = await db
    .query("issues")
    .withIndex("by_feature", (q) => q.eq("featureId", fromId))
    .collect();
  for (const request of requests) await db.patch(request._id, { featureId: intoId });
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
    for (const vote of votes) await ctx.db.delete(vote._id);
    await ctx.db.delete(row._id);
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
    const existingHashes = new Set(intoVotes.map((vote) => vote.voterHash));
    const existingEmails = new Set(intoVotes.map((vote) => vote.voterEmail).filter((e): e is string => e !== null));
    for (const vote of fromVotes) {
      if (existingHashes.has(vote.voterHash) || (vote.voterEmail !== null && existingEmails.has(vote.voterEmail))) {
        await ctx.db.delete(vote._id);
      } else {
        await ctx.db.patch(vote._id, { featureId: intoId });
        existingHashes.add(vote.voterHash);
        if (vote.voterEmail !== null) existingEmails.add(vote.voterEmail);
      }
    }
    await ctx.db.delete(from._id);
    await ctx.db.patch(into._id, { updatedAt: Date.now() });
  },
});
