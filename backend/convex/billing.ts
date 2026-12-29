import { getDocumentSize, v, type ObjectType } from "convex/values";

import type { QueryCtx } from "./_generated/server";
import { serverMutation, serverQuery, strip } from "./lib/server.ts";
import { DAY_MS, utcDayStart } from "./lib/usageBuckets.ts";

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

const MAX_USAGE_SCAN_DOCS = 256;
const MAX_USAGE_SCAN_BYTES = 4 * 1024 * 1024;

const usagePosition = v.object({ createdAt: v.number(), id: v.string() });
const usageScanTaskFields = {
  projectId: v.string(),
  since: v.number(),
  until: v.optional(v.number()),
  after: v.optional(usagePosition),
};
const usageScanTask = v.object(usageScanTaskFields);
type UsageScanTask = ObjectType<typeof usageScanTaskFields>;

// Two disjoint ranges in ascending (createdAt, id) order avoid re-reading or
// skipping timestamp ties across page boundaries, even if the boundary issue
// is deleted between continuation calls.
async function* orderedIssuesInWindow(ctx: QueryCtx, { projectId, since, until, after }: UsageScanTask) {
  if (until !== undefined && since >= until) return;
  if (after) {
    if (until !== undefined && after.createdAt >= until) return;
    if (after.createdAt >= since) {
      yield* ctx.db
        .query("issues")
        .withIndex("by_project_created", (q) =>
          q.eq("projectId", projectId).eq("createdAt", after.createdAt).gt("id", after.id),
        )
        .order("asc");
    }
    yield* ctx.db
      .query("issues")
      .withIndex("by_project_created", (q) => {
        const lower = Math.max(since, after.createdAt);
        const base =
          after.createdAt >= since
            ? q.eq("projectId", projectId).gt("createdAt", after.createdAt)
            : q.eq("projectId", projectId).gte("createdAt", lower);
        return until !== undefined ? base.lt("createdAt", until) : base;
      })
      .order("asc");
    return;
  }
  yield* ctx.db
    .query("issues")
    .withIndex("by_project_created", (q) => {
      const base = q.eq("projectId", projectId).gte("createdAt", since);
      return until !== undefined ? base.lt("createdAt", until) : base;
    })
    .order("asc");
}

async function scanUsageTasks(ctx: QueryCtx, tasks: UsageScanTask[], initialBytes = 0) {
  let count = 0;
  let read = 0;
  let bytes = initialBytes;
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (!task) continue;
    if (bytes >= MAX_USAGE_SCAN_BYTES) {
      return { count, pending: tasks.slice(i) };
    }
    for await (const row of orderedIssuesInWindow(ctx, task)) {
      read++;
      bytes += getDocumentSize(row);
      if (row.importSource == null) count++;
      if (read >= MAX_USAGE_SCAN_DOCS || bytes >= MAX_USAGE_SCAN_BYTES) {
        return {
          count,
          pending: [{ ...task, after: { createdAt: row.createdAt, id: row.id } }, ...tasks.slice(i + 1)],
        };
      }
    }
  }
  return { count, pending: [] as UsageScanTask[] };
}

export const countUsageForUser = serverQuery({
  args: { userId: v.string(), since: v.number(), until: v.optional(v.number()) },
  handler: async (ctx, { userId, since, until }) => {
    if (until !== undefined && until <= since) return { total: 0, pending: [] as UsageScanTask[] };

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const ownedTeamIds = memberships.filter((m) => m.role === "owner").map((m) => m.teamId);

    const sinceDay = utcDayStart(since);
    const firstFullDay = since === sinceDay ? since : sinceDay + DAY_MS;
    const lastFullDayEnd = until !== undefined ? utcDayStart(until) : undefined;
    const hasInterior = lastFullDayEnd === undefined ? true : firstFullDay < lastFullDayEnd;

    let total = 0;
    let bytes = 0;
    const tasks: UsageScanTask[] = [];

    for (const teamId of ownedTeamIds) {
      const teamProjects = await ctx.db
        .query("projects")
        .withIndex("by_team", (q) => q.eq("teamId", teamId))
        .collect();
      for (const project of teamProjects) {
        bytes += getDocumentSize(project);
        if (project.usageIndex?.cursor !== null || !hasInterior) {
          tasks.push({
            projectId: project.id,
            since,
            ...(until !== undefined && { until }),
          });
          continue;
        }
        for await (const bucket of ctx.db.query("usageBuckets").withIndex("by_project_day", (q) => {
          const base = q.eq("projectId", project.id).gte("dayStart", firstFullDay);
          return lastFullDayEnd !== undefined ? base.lt("dayStart", lastFullDayEnd) : base;
        })) {
          total += bucket.count;
          bytes += getDocumentSize(bucket);
        }
        if (since < firstFullDay) {
          tasks.push({ projectId: project.id, since, until: firstFullDay });
        }
        if (until !== undefined && lastFullDayEnd !== undefined && lastFullDayEnd < until) {
          tasks.push({ projectId: project.id, since: lastFullDayEnd, until });
        }
      }
    }

    const scanned = await scanUsageTasks(ctx, tasks, bytes);
    return { total: total + scanned.count, pending: scanned.pending };
  },
});

export const countUsageScanPage = serverQuery({
  args: { tasks: v.array(usageScanTask) },
  handler: async (ctx, { tasks }) => scanUsageTasks(ctx, tasks),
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
