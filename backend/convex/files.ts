import { v } from "convex/values";

import { serverMutation, serverQuery } from "./lib/server.ts";

// The Convex storage driver (src/storage/convex.ts): bytes live in Convex file
// storage, addressed by Tellfix's own "<project>/<issue>/<file>" keys.

/** A one-time URL the backend POSTs the bytes to. */
export const generateUploadUrl = serverMutation({
  args: {},
  handler: async (ctx) => ctx.storage.generateUploadUrl(),
});

/** Points `key` at an uploaded file, replacing (and deleting) any earlier one. */
export const save = serverMutation({
  args: { key: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { key, storageId }) => {
    const existing = await ctx.db
      .query("files")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (existing) {
      await ctx.storage.delete(existing.storageId);
      await ctx.db.patch("files", existing._id, { storageId });
      return;
    }
    await ctx.db.insert("files", { key, storageId });
  },
});

/** A URL that serves the file, or null when nothing is stored under `key`. */
export const url = serverQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const file = await ctx.db
      .query("files")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    return file ? ctx.storage.getUrl(file.storageId) : null;
  },
});

/** URLs for many keys in one query; `url` is null when nothing is stored under `key`. */
export const urls = serverQuery({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, { keys }) =>
    Promise.all(
      keys.map(async (key) => {
        const file = await ctx.db
          .query("files")
          .withIndex("by_key", (q) => q.eq("key", key))
          .unique();
        return { key, url: file ? await ctx.storage.getUrl(file.storageId) : null };
      }),
    ),
});

/** Deletes the files stored under these keys. A key with nothing stored is skipped. */
export const remove = serverMutation({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, { keys }) => {
    for (const key of keys) {
      const file = await ctx.db
        .query("files")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();
      if (!file) continue;
      await ctx.storage.delete(file.storageId);
      await ctx.db.delete("files", file._id);
    }
  },
});
