import { v } from "convex/values";

import type { DatabaseReader } from "./_generated/server";
import { newestFirst, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { nullable } from "./validators.ts";

// Store.reviewLinks: review links and the project setting that shows the
// widget only to visitors who came through one. See src/store/types.ts for
// the contract. Times are epoch milliseconds.

async function linkById(db: DatabaseReader, id: string) {
  return db
    .query("reviewLinks")
    .withIndex("with_id", (q) => q.eq("id", id))
    .unique();
}

async function projectById(db: DatabaseReader, id: string) {
  return db
    .query("projects")
    .withIndex("with_id", (q) => q.eq("id", id))
    .unique();
}

export const create = serverMutation({
  args: {
    projectId: v.string(),
    name: v.string(),
    email: nullable(v.string()),
    tokenHash: v.string(),
    createdBy: nullable(v.string()),
    expiresAt: nullable(v.number()),
  },
  handler: async (ctx, input) => {
    const record = {
      ...input,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      revokedAt: null,
      lastUsedAt: null,
    };
    await ctx.db.insert("reviewLinks", record);
    return record;
  },
});

export const find = serverQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const row = await ctx.db
      .query("reviewLinks")
      .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    return row ? strip(row) : null;
  },
});

export const listForProject = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db
      .query("reviewLinks")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    return newestFirst(rows.map(strip));
  },
});

/** Stamps the link revoked, unless it already is. Null when the project has
 *  no link with this id. */
export const revoke = serverMutation({
  args: { projectId: v.string(), id: v.string(), at: v.number() },
  handler: async (ctx, { projectId, id, at }) => {
    const row = await linkById(ctx.db, id);
    if (!row || row.projectId !== projectId) return null;
    if (row.revokedAt !== null) return strip(row);
    await ctx.db.patch("reviewLinks", row._id, { revokedAt: at });
    return { ...strip(row), revokedAt: at };
  },
});

export const touch = serverMutation({
  args: { id: v.string(), at: v.number() },
  handler: async (ctx, { id, at }) => {
    const row = await linkById(ctx.db, id);
    if (row) await ctx.db.patch("reviewLinks", row._id, { lastUsedAt: at });
  },
});

export const required = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const project = await projectById(ctx.db, projectId);
    return project?.reviewLinksOnly ?? false;
  },
});

export const setRequired = serverMutation({
  args: { projectId: v.string(), required: v.boolean() },
  handler: async (ctx, { projectId, required }) => {
    const project = await projectById(ctx.db, projectId);
    if (project) await ctx.db.patch("projects", project._id, { reviewLinksOnly: required });
  },
});
