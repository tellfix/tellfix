import { v } from "convex/values";

import { serverMutation } from "./lib/server.ts";

// Store.rateLimits. See src/store/types.ts for the contract. A mutation is one
// serializable transaction, so hits arriving together are each counted.

/** About one hit in this many also deletes ended windows, up to
 *  PRUNE_BATCH of them: reading that range on every hit would make hits
 *  arriving together conflict and retry. */
const PRUNE_EVERY = 100;
const PRUNE_BATCH = 100;

export const hit = serverMutation({
  args: { key: v.string(), windowMs: v.number(), now: v.number(), amount: v.optional(v.number()) },
  handler: async (ctx, { key, windowMs, now, amount }) => {
    const n = Math.max(1, Math.floor(amount ?? 1));
    const row = await ctx.db
      .query("rateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    let result: { count: number; resetAt: number };
    if (!row) {
      result = { count: n, resetAt: now + windowMs };
      await ctx.db.insert("rateLimits", { key, ...result });
    } else if (row.resetAt <= now) {
      result = { count: n, resetAt: now + windowMs };
      await ctx.db.patch("rateLimits", row._id, result);
    } else {
      result = { count: row.count + n, resetAt: row.resetAt };
      await ctx.db.patch("rateLimits", row._id, { count: result.count });
    }
    if (Math.random() * PRUNE_EVERY < 1) {
      const ended = await ctx.db
        .query("rateLimits")
        .withIndex("by_reset_at", (q) => q.lt("resetAt", now))
        .take(PRUNE_BATCH);
      for (const old of ended) await ctx.db.delete("rateLimits", old._id);
    }
    return result;
  },
});
