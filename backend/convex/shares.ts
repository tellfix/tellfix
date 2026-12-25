import { v } from "convex/values";

import type { DatabaseReader } from "./_generated/server";
import { newestFirst, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { nullable } from "./validators.ts";

// Store.shares: per-report revocable guest share links. See src/store/types.ts
// for the contract. Times are epoch milliseconds.

async function activeForIssue(db: DatabaseReader, issueId: string) {
  const rows = await db
    .query("issueShares")
    .withIndex("by_issue", (q) => q.eq("issueId", issueId))
    .collect();
  const active = rows.filter((r) => r.revokedAt === null);
  return newestFirst(active)[0] ?? null;
}

export const create = serverMutation({
  args: {
    issueId: v.string(),
    tokenHash: v.string(),
    includeReporter: v.boolean(),
    allowGuestComments: v.optional(v.boolean()),
    createdBy: nullable(v.string()),
    expiresAt: nullable(v.number()),
    now: v.number(),
  },
  handler: async (ctx, { now, allowGuestComments = false, ...input }) => {
    const existing = await ctx.db
      .query("issueShares")
      .withIndex("by_issue", (q) => q.eq("issueId", input.issueId))
      .collect();
    for (const row of existing) {
      if (row.revokedAt === null) {
        await ctx.db.patch("issueShares", row._id, { revokedAt: now });
      }
    }
    const record = {
      ...input,
      allowGuestComments,
      id: crypto.randomUUID(),
      createdAt: now,
      revokedAt: null,
    };
    await ctx.db.insert("issueShares", record);
    return record;
  },
});

export const getForIssue = serverQuery({
  args: { issueId: v.string() },
  handler: async (ctx, { issueId }) => {
    const row = await activeForIssue(ctx.db, issueId);
    return row ? strip(row) : null;
  },
});

export const findByTokenHash = serverQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const row = await ctx.db
      .query("issueShares")
      .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    return row ? strip(row) : null;
  },
});

export const resolveByTokenHash = serverQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const share = await ctx.db
      .query("issueShares")
      .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (!share) return null;

    const issue = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", share.issueId))
      .unique();
    if (!issue) return null;

    const project = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", issue.projectId))
      .unique();
    if (!project) return null;

    const { teamId } = project;
    const members =
      teamId === undefined
        ? []
        : await ctx.db
            .query("teamMembers")
            .withIndex("by_team_user", (q) => q.eq("teamId", teamId))
            .collect();
    const ownerUserIds = [...new Set(members.filter((row) => row.role === "owner").map((row) => row.userId))];

    const ownerUsers = await Promise.all(
      ownerUserIds.map((userId) =>
        ctx.db
          .query("users")
          .withIndex("with_id", (q) => q.eq("id", userId))
          .unique(),
      ),
    );
    const resolvedUsers = ownerUsers.filter((user): user is NonNullable<typeof user> => user !== null);

    const [subs, trialRows] = await Promise.all([
      Promise.all(
        resolvedUsers.map((user) =>
          ctx.db
            .query("subscriptions")
            .withIndex("by_user", (q) => q.eq("userId", user.id))
            .unique(),
        ),
      ),
      Promise.all(
        resolvedUsers.map((user) =>
          ctx.db
            .query("trials")
            .withIndex("by_email", (q) => q.eq("email", user.email.toLowerCase()))
            .unique(),
        ),
      ),
    ]);

    return {
      share: strip(share),
      issue: strip(issue),
      project: strip(project),
      owners: resolvedUsers.map((user, i) => ({
        userId: user.id,
        email: user.email,
        subscription: subs[i] ? strip(subs[i]) : null,
        trial: trialRows[i] ? strip(trialRows[i]) : null,
      })),
    };
  },
});

export const updateForIssue = serverMutation({
  args: {
    issueId: v.string(),
    includeReporter: v.optional(v.boolean()),
    allowGuestComments: v.optional(v.boolean()),
    hasExpiresAt: v.boolean(),
    expiresAt: nullable(v.number()),
  },
  handler: async (ctx, { issueId, includeReporter, allowGuestComments, hasExpiresAt, expiresAt }) => {
    const row = await activeForIssue(ctx.db, issueId);
    if (!row) return null;
    const patch: { includeReporter?: boolean; allowGuestComments?: boolean; expiresAt?: number | null } = {};
    if (includeReporter !== undefined) patch.includeReporter = includeReporter;
    if (allowGuestComments !== undefined) patch.allowGuestComments = allowGuestComments;
    if (hasExpiresAt) patch.expiresAt = expiresAt;
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch("issueShares", row._id, patch);
    }
    return { ...strip(row), ...patch };
  },
});

export const revokeForIssue = serverMutation({
  args: { issueId: v.string(), at: v.number() },
  handler: async (ctx, { issueId, at }) => {
    const row = await activeForIssue(ctx.db, issueId);
    if (!row) return null;
    await ctx.db.patch("issueShares", row._id, { revokedAt: at });
    return { ...strip(row), revokedAt: at };
  },
});
