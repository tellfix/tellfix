import { v } from "convex/values";

import { emptyIssueIndex, indexIssue, searchEntry } from "./lib/issueIndex.ts";
import { serverMutation } from "./lib/server.ts";
import { nullable } from "./validators.ts";

/**
 * Moves projects and connections from Accounts to Teams, as drizzle/0012
 * does for Postgres. Every Account that owns one gets a Team of its own, with
 * the Account's user id as the Team id and the Account as Owner. Safe to run
 * again: rows already moved are skipped.
 *
 *   npx convex run migrations:teams '{"secret":"<TELLFIX_SERVER_SECRET>"}'
 */
export const teams = serverMutation({
  args: {},
  handler: async (ctx) => {
    const owners = new Set<string>();
    const projects = (await ctx.db.query("projects").collect()).filter((p) => p.teamId === undefined);
    const connections = (await ctx.db.query("connections").collect()).filter((c) => c.teamId === undefined);
    for (const row of [...projects, ...connections]) {
      if (row.ownerId !== undefined) owners.add(row.ownerId);
    }

    for (const ownerId of owners) {
      const team = await ctx.db
        .query("teams")
        .withIndex("with_id", (q) => q.eq("id", ownerId))
        .unique();
      if (team) continue;
      const user = await ctx.db
        .query("users")
        .withIndex("with_id", (q) => q.eq("id", ownerId))
        .unique();
      const name = user?.name?.trim() || user?.email || "My";
      const now = Date.now();
      await ctx.db.insert("teams", { id: ownerId, name: `${name}'s team`, createdAt: now });
      await ctx.db.insert("teamMembers", { teamId: ownerId, userId: ownerId, role: "owner", createdAt: now });
    }

    for (const row of projects) {
      if (row.ownerId !== undefined)
        await ctx.db.patch("projects", row._id, { teamId: row.ownerId, ownerId: undefined });
    }
    for (const row of connections) {
      if (row.ownerId !== undefined)
        await ctx.db.patch("connections", row._id, { teamId: row.ownerId, ownerId: undefined });
    }
    return { teams: owners.size, projects: projects.length, connections: connections.length };
  },
});

/** One resumable batch per call. Until the final batch, reads still use
 * the ordered issues index. Concurrent inserts are indexed immediately,
 * including imports on either side of the cursor. */
export const issueIndex = serverMutation({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const project = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", projectId))
      .unique();
    if (!project) throw new Error(`no project ${projectId}`);
    if (project.issueIndex?.cursor === null) return { done: true, added: 0 };
    const index = project.issueIndex ?? emptyIssueIndex();
    const page = await ctx.db
      .query("issues")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .paginate({ cursor: index.cursor, numItems: 64, maximumBytesRead: 2 * 1024 * 1024 });
    let added = 0;
    for (const row of page.page) {
      if (await searchEntry(ctx.db, row._id)) continue;
      await indexIssue(ctx.db, index, row._id, row);
      added++;
    }
    index.cursor = page.isDone ? null : page.continueCursor;
    await ctx.db.patch("projects", project._id, { issueIndex: index });
    return { done: page.isDone, added };
  },
});

/**
 * Populates the denormalized `voteCount` on existing features that lack it.
 * One resumable batch per call; pass the returned `cursor` back until `done`
 * is true. Safe to re-run: features that already have `voteCount` are skipped.
 *
 *   npx convex run migrations:featureVoteCounts '{"secret":"<TELLFIX_SERVER_SECRET>"}'
 */
export const featureVoteCounts = serverMutation({
  args: {
    cursor: v.optional(nullable(v.string())),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, { cursor = null, batchSize = 32 }) => {
    const page = await ctx.db.query("features").paginate({ cursor, numItems: Math.max(1, Math.min(batchSize, 128)) });
    let updated = 0;
    let skipped = 0;
    for (const feature of page.page) {
      if (feature.voteCount !== undefined) {
        skipped++;
        continue;
      }
      const votes = await ctx.db
        .query("featureVotes")
        .withIndex("by_feature", (q) => q.eq("featureId", feature.id))
        .collect();
      await ctx.db.patch("features", feature._id, { voteCount: votes.length });
      updated++;
    }
    return {
      done: page.isDone,
      cursor: page.isDone ? null : page.continueCursor,
      updated,
      skipped,
    };
  },
});
