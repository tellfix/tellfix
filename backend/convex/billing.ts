import { v } from "convex/values";

import { serverQuery, strip } from "./lib/server.ts";

// Store.billing. See src/store/types.ts for the contract.

export const subscriptionFor = serverQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("subscriptions")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    return row && strip(row);
  },
});

export const countUsageForUser = serverQuery({
  args: { userId: v.string(), since: v.number(), until: v.optional(v.number()) },
  handler: async (ctx, { userId, since, until }) => {
    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const ownedTeamIds = memberships.filter((m) => m.role === "owner").map((m) => m.teamId);
    let total = 0;
    for (const teamId of ownedTeamIds) {
      const teamProjects = await ctx.db
        .query("projects")
        .withIndex("by_team", (q) => q.eq("teamId", teamId))
        .collect();
      for (const project of teamProjects) {
        const rows = await ctx.db
          .query("issues")
          .withIndex("by_project_created", (q) => {
            const base = q.eq("projectId", project.id).gte("createdAt", since);
            return until !== undefined ? base.lt("createdAt", until) : base;
          })
          .collect();
        total += rows.filter((row) => row.importSource == null).length;
      }
    }
    return total;
  },
});
