import { v } from "convex/values";

import type { DatabaseReader } from "./_generated/server";
import { newestFirst, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { apiTokenKind, nullable } from "./validators.ts";

// Store.tokens: API tokens and the CLI logins that mint them. See
// src/store/types.ts for the contract. Times are epoch milliseconds. Each
// mutation is a transaction, which is what makes a grant answered once and
// redeemed once.

async function tokenByHash(db: DatabaseReader, tokenHash: string) {
  return db
    .query("apiTokens")
    .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
}

async function grantByDeviceCode(db: DatabaseReader, deviceCodeHash: string) {
  return db
    .query("deviceGrants")
    .withIndex("by_device_code", (q) => q.eq("deviceCodeHash", deviceCodeHash))
    .unique();
}

async function grantByCode(db: DatabaseReader, userCode: string) {
  return db
    .query("deviceGrants")
    .withIndex("by_user_code", (q) => q.eq("userCode", userCode))
    .unique();
}

const newToken = {
  userId: v.string(),
  kind: apiTokenKind,
  name: v.string(),
  tokenHash: v.string(),
  expiresAt: nullable(v.number()),
};

export const create = serverMutation({
  args: newToken,
  handler: async (ctx, input) => {
    const record = { ...input, id: crypto.randomUUID(), createdAt: Date.now(), lastUsedAt: null };
    await ctx.db.insert("apiTokens", record);
    return record;
  },
});

/** The token with its owner's email and name, expired or not. */
export const find = serverQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const token = await tokenByHash(ctx.db, tokenHash);
    if (!token) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("with_id", (q) => q.eq("id", token.userId))
      .unique();
    if (!user) return null;
    return { ...strip(token), email: user.email, userName: user.name ?? null };
  },
});

export const touch = serverMutation({
  args: { id: v.string(), lastUsedAt: v.number(), expiresAt: nullable(v.number()) },
  handler: async (ctx, { id, lastUsedAt, expiresAt }) => {
    const token = await ctx.db
      .query("apiTokens")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (token) await ctx.db.patch("apiTokens", token._id, { lastUsedAt, expiresAt });
  },
});

export const listForUser = serverQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const rows = await ctx.db
      .query("apiTokens")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return newestFirst(rows.map(strip));
  },
});

export const revoke = serverMutation({
  args: { userId: v.string(), id: v.string() },
  handler: async (ctx, { userId, id }) => {
    const token = await ctx.db
      .query("apiTokens")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!token || token.userId !== userId) return false;
    await ctx.db.delete("apiTokens", token._id);
    return true;
  },
});

export const revokeByHash = serverMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const token = await tokenByHash(ctx.db, tokenHash);
    if (!token) return false;
    await ctx.db.delete("apiTokens", token._id);
    return true;
  },
});

/** Starts a login and deletes the grants that had expired by `now`. Null when
 *  a grant still open has this user code. */
export const createGrant = serverMutation({
  args: {
    deviceCodeHash: v.string(),
    userCode: v.string(),
    clientName: v.string(),
    ip: nullable(v.string()),
    expiresAt: v.number(),
    now: v.number(),
  },
  handler: async (ctx, { now, ...input }) => {
    const expired = await ctx.db
      .query("deviceGrants")
      .withIndex("by_expiry", (q) => q.lte("expiresAt", now))
      .collect();
    for (const grant of expired) await ctx.db.delete("deviceGrants", grant._id);
    if (await grantByCode(ctx.db, input.userCode)) return null;
    if (await grantByDeviceCode(ctx.db, input.deviceCodeHash)) return null;
    const record = {
      ...input,
      id: crypto.randomUUID(),
      status: "pending" as const,
      userId: null,
      createdAt: Date.now(),
      lastPolledAt: null,
    };
    await ctx.db.insert("deviceGrants", record);
    return record;
  },
});

export const grantByUserCode = serverQuery({
  args: { userCode: v.string() },
  handler: async (ctx, { userCode }) => {
    const grant = await grantByCode(ctx.db, userCode);
    return grant && strip(grant);
  },
});

/** Answers a grant that is pending and not expired at `now`. */
export const decideGrant = serverMutation({
  args: {
    userCode: v.string(),
    decision: v.union(
      v.object({ status: v.literal("approved"), userId: v.string() }),
      v.object({ status: v.literal("denied") }),
    ),
    now: v.number(),
  },
  handler: async (ctx, { userCode, decision, now }) => {
    const grant = await grantByCode(ctx.db, userCode);
    if (!grant || grant.status !== "pending" || grant.expiresAt <= now) return null;
    const change =
      decision.status === "approved"
        ? { status: "approved" as const, userId: decision.userId }
        : { status: "denied" as const };
    await ctx.db.patch("deviceGrants", grant._id, change);
    return { ...strip(grant), ...change };
  },
});

/** Stamps a poll and returns the grant as it was just before. */
export const pollGrant = serverMutation({
  args: { deviceCodeHash: v.string(), now: v.number() },
  handler: async (ctx, { deviceCodeHash, now }) => {
    const grant = await grantByDeviceCode(ctx.db, deviceCodeHash);
    if (!grant) return null;
    await ctx.db.patch("deviceGrants", grant._id, { lastPolledAt: now });
    return strip(grant);
  },
});

/** Trades an approved grant for its token: the grant goes, the token is made. */
export const redeemGrant = serverMutation({
  args: { deviceCodeHash: v.string(), tokenHash: v.string(), name: v.string(), expiresAt: nullable(v.number()) },
  handler: async (ctx, { deviceCodeHash, ...token }) => {
    const grant = await grantByDeviceCode(ctx.db, deviceCodeHash);
    if (!grant || grant.status !== "approved" || grant.userId === null) return null;
    await ctx.db.delete("deviceGrants", grant._id);
    const record = {
      ...token,
      id: crypto.randomUUID(),
      userId: grant.userId,
      kind: "cli" as const,
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    await ctx.db.insert("apiTokens", record);
    return record;
  },
});
