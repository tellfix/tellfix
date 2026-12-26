import { v } from "convex/values";

import { serverMutation, serverQuery, strip } from "./lib/server.ts";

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

export const subscriptionsForUsers = serverQuery({
  args: { userIds: v.array(v.string()) },
  handler: async (ctx, { userIds }) => {
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0) return [];
    const rows = await Promise.all(
      uniqueUserIds.map((userId) =>
        ctx.db
          .query("subscriptions")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .unique(),
      ),
    );
    return rows.filter((row): row is NonNullable<typeof row> => row !== null).map(strip);
  },
});

// Trials are keyed by the lowercased email address, not the Account, so an
// address that has had its trial doesn't get another by signing up again.

export const trialsForEmails = serverQuery({
  args: { emails: v.array(v.string()) },
  handler: async (ctx, { emails }) => {
    const unique = [...new Set(emails.map((e) => e.toLowerCase()))];
    const rows = await Promise.all(
      unique.map((email) =>
        ctx.db
          .query("trials")
          .withIndex("by_email", (q) => q.eq("email", email))
          .unique(),
      ),
    );
    return rows.filter((row): row is NonNullable<typeof row> => row !== null).map(strip);
  },
});

export const ensureTrial = serverMutation({
  args: { userId: v.string(), email: v.string(), startedAt: v.number(), endsAt: v.number() },
  handler: async (ctx, { userId, email, startedAt, endsAt }) => {
    const key = email.toLowerCase();
    const existing = await ctx.db
      .query("trials")
      .withIndex("by_email", (q) => q.eq("email", key))
      .unique();
    if (existing) return strip(existing);
    const record = {
      id: crypto.randomUUID(),
      email: key,
      userId,
      startedAt,
      endsAt,
      transcriptionsUsed: 0,
    };
    await ctx.db.insert("trials", record);
    return record;
  },
});

export const claimTrialTranscription = serverMutation({
  args: { email: v.string(), cap: v.number() },
  handler: async (ctx, { email, cap }) => {
    const row = await ctx.db
      .query("trials")
      .withIndex("by_email", (q) => q.eq("email", email.toLowerCase()))
      .unique();
    if (!row || row.transcriptionsUsed >= cap) return false;
    await ctx.db.patch("trials", row._id, { transcriptionsUsed: row.transcriptionsUsed + 1 });
    return true;
  },
});

export const releaseTrialTranscription = serverMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const row = await ctx.db
      .query("trials")
      .withIndex("by_email", (q) => q.eq("email", email.toLowerCase()))
      .unique();
    if (!row || row.transcriptionsUsed <= 0) return;
    await ctx.db.patch("trials", row._id, { transcriptionsUsed: row.transcriptionsUsed - 1 });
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

export const countProjectsForUser = serverQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    let total = 0;
    for (const m of memberships) {
      if (m.role !== "owner") continue;
      const teamProjects = await ctx.db
        .query("projects")
        .withIndex("by_team", (q) => q.eq("teamId", m.teamId))
        .collect();
      total += teamProjects.length;
    }
    return total;
  },
});

export const spendCapFor = serverQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("billingSettings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    return row?.spendCapCents ?? null;
  },
});

export const setSpendCap = serverMutation({
  args: { userId: v.string(), cents: v.union(v.number(), v.null()) },
  handler: async (ctx, { userId, cents }) => {
    const row = await ctx.db
      .query("billingSettings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const updatedAt = Date.now();
    if (row) await ctx.db.patch("billingSettings", row._id, { spendCapCents: cents, updatedAt });
    else await ctx.db.insert("billingSettings", { userId, spendCapCents: cents, updatedAt });
  },
});

export const claimUsageAlert = serverMutation({
  args: { userId: v.string(), periodStart: v.number(), threshold: v.number() },
  handler: async (ctx, { userId, periodStart, threshold }) => {
    const existing = await ctx.db
      .query("usageAlerts")
      .withIndex("by_user_period_threshold", (q) =>
        q.eq("userId", userId).eq("periodStart", periodStart).eq("threshold", threshold),
      )
      .unique();
    if (existing) return false;
    await ctx.db.insert("usageAlerts", { userId, periodStart, threshold, sentAt: Date.now() });
    return true;
  },
});
