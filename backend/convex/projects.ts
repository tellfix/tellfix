import { ConvexError, v } from "convex/values";

import { deleteSearchEntry, emptyIssueIndex } from "./lib/issueIndex.ts";
import { clearDuplicatesOf, newestFirst, removeDestination, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { emailCaptureMode, nullable } from "./validators.ts";

// Store.projects. See src/store/types.ts for the contract.

export const listForTeams = serverQuery({
  args: { teamIds: v.array(v.string()) },
  handler: async (ctx, { teamIds }) => {
    const rows = [];
    for (const teamId of teamIds) {
      rows.push(
        ...(await ctx.db
          .query("projects")
          .withIndex("by_team", (q) => q.eq("teamId", teamId))
          .collect()),
      );
    }
    return newestFirst(rows).map(strip);
  },
});

export const create = serverMutation({
  args: {
    teamId: v.string(),
    name: v.string(),
    key: v.string(),
    allowedOrigins: v.array(v.string()),
    allowedApps: v.optional(v.array(v.string())),
    emailCapture: v.optional(emailCaptureMode),
    nameCapture: v.optional(v.boolean()),
    sendReceiptEmail: v.optional(v.boolean()),
    sendResolutionEmail: v.optional(v.boolean()),
    replyToEmail: v.optional(nullable(v.string())),
    showFixedNotice: v.optional(v.boolean()),
    resolutionMessage: v.optional(nullable(v.string())),
    teamAlertEmails: v.optional(v.array(v.string())),
    portalEnabled: v.optional(v.boolean()),
    portalSlug: v.optional(nullable(v.string())),
    portalShowDeclined: v.optional(v.boolean()),
    portalAllowSubmissions: v.optional(v.boolean()),
    portalAllowComments: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    {
      allowedApps,
      emailCapture,
      nameCapture,
      sendReceiptEmail,
      sendResolutionEmail,
      replyToEmail,
      showFixedNotice,
      resolutionMessage,
      teamAlertEmails,
      portalEnabled,
      portalSlug,
      portalShowDeclined,
      portalAllowSubmissions,
      portalAllowComments,
      ...input
    },
  ) => {
    const taken = await ctx.db
      .query("projects")
      .withIndex("by_key", (q) => q.eq("key", input.key))
      .unique();
    if (taken) throw new Error("project key already in use");
    const normalizedSlug = portalSlug ? portalSlug.trim().toLowerCase() : null;
    if (normalizedSlug) {
      const slugTaken = await ctx.db
        .query("projects")
        .withIndex("by_portal_slug", (q) => q.eq("portalSlug", normalizedSlug))
        .unique();
      if (slugTaken) throw new ConvexError({ code: "portal_slug_taken", slug: normalizedSlug });
    }
    const record = {
      ...input,
      allowedApps: allowedApps ?? [],
      emailCapture: emailCapture ?? ("off" as const),
      nameCapture: nameCapture ?? false,
      sendReceiptEmail: sendReceiptEmail ?? false,
      sendResolutionEmail: sendResolutionEmail ?? false,
      replyToEmail: replyToEmail ?? null,
      showFixedNotice: showFixedNotice ?? false,
      resolutionMessage: resolutionMessage ?? null,
      teamAlertEmails: teamAlertEmails ?? [],
      portalEnabled: portalEnabled ?? false,
      portalSlug: normalizedSlug,
      portalShowDeclined: portalShowDeclined ?? false,
      portalAllowSubmissions: portalAllowSubmissions ?? false,
      portalAllowComments: portalAllowComments ?? false,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      issueCount: 0,
      issueIndex: emptyIssueIndex(),
    };
    await ctx.db.insert("projects", record);
    return record;
  },
});

export const get = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row && strip(row);
  },
});

export const getByKey = serverQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const row = await ctx.db
      .query("projects")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    return row && strip(row);
  },
});

export const getByPortalSlug = serverQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const normalized = slug.trim().toLowerCase();
    if (!normalized) return null;
    const row = await ctx.db
      .query("projects")
      .withIndex("by_portal_slug", (q) => q.eq("portalSlug", normalized))
      .unique();
    return row && strip(row);
  },
});

export const update = serverMutation({
  args: {
    id: v.string(),
    name: v.optional(v.string()),
    allowedOrigins: v.optional(v.array(v.string())),
    allowedApps: v.optional(v.array(v.string())),
    sentryOrg: v.optional(v.union(v.string(), v.null())),
    aiKey: v.optional(nullable(v.string())),
    widgetBrand: v.optional(nullable(v.string())),
    emailCapture: v.optional(emailCaptureMode),
    nameCapture: v.optional(v.boolean()),
    sendReceiptEmail: v.optional(v.boolean()),
    sendResolutionEmail: v.optional(v.boolean()),
    replyToEmail: v.optional(nullable(v.string())),
    showFixedNotice: v.optional(v.boolean()),
    resolutionMessage: v.optional(nullable(v.string())),
    teamAlertEmails: v.optional(v.array(v.string())),
    portalEnabled: v.optional(v.boolean()),
    portalSlug: v.optional(nullable(v.string())),
    portalShowDeclined: v.optional(v.boolean()),
    portalAllowSubmissions: v.optional(v.boolean()),
    portalAllowComments: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    {
      id,
      name,
      allowedOrigins,
      allowedApps,
      sentryOrg,
      aiKey,
      widgetBrand,
      emailCapture,
      nameCapture,
      sendReceiptEmail,
      sendResolutionEmail,
      replyToEmail,
      showFixedNotice,
      resolutionMessage,
      teamAlertEmails,
      portalEnabled,
      portalSlug,
      portalShowDeclined,
      portalAllowSubmissions,
      portalAllowComments,
    },
  ) => {
    const row = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return null;
    const normalizedSlug = portalSlug === undefined ? undefined : portalSlug ? portalSlug.trim().toLowerCase() : null;
    if (normalizedSlug) {
      const taken = await ctx.db
        .query("projects")
        .withIndex("by_portal_slug", (q) => q.eq("portalSlug", normalizedSlug))
        .unique();
      if (taken && taken.id !== id) {
        throw new ConvexError({ code: "portal_slug_taken", slug: normalizedSlug });
      }
    }
    await ctx.db.patch("projects", row._id, {
      ...(name !== undefined && { name }),
      ...(allowedOrigins !== undefined && { allowedOrigins }),
      ...(allowedApps !== undefined && { allowedApps }),
      ...(sentryOrg !== undefined && { sentryOrg }),
      ...(aiKey !== undefined && { aiKey }),
      ...(widgetBrand !== undefined && { widgetBrand }),
      ...(emailCapture !== undefined && { emailCapture }),
      ...(nameCapture !== undefined && { nameCapture }),
      ...(sendReceiptEmail !== undefined && { sendReceiptEmail }),
      ...(sendResolutionEmail !== undefined && { sendResolutionEmail }),
      ...(replyToEmail !== undefined && { replyToEmail }),
      ...(showFixedNotice !== undefined && { showFixedNotice }),
      ...(resolutionMessage !== undefined && { resolutionMessage }),
      ...(teamAlertEmails !== undefined && { teamAlertEmails }),
      ...(portalEnabled !== undefined && { portalEnabled }),
      ...(normalizedSlug !== undefined && { portalSlug: normalizedSlug }),
      ...(portalShowDeclined !== undefined && { portalShowDeclined }),
      ...(portalAllowSubmissions !== undefined && { portalAllowSubmissions }),
      ...(portalAllowComments !== undefined && { portalAllowComments }),
    });
    const updated = await ctx.db.get("projects", row._id);
    return updated && strip(updated);
  },
});

export const isEmailUnsubscribed = serverQuery({
  args: { projectId: v.string(), email: v.string() },
  handler: async (ctx, { projectId, email }) => {
    const normalized = email.trim().toLowerCase();
    const row = await ctx.db
      .query("emailUnsubscribes")
      .withIndex("by_project_email", (q) => q.eq("projectId", projectId).eq("email", normalized))
      .unique();
    return row !== null;
  },
});

export const listUnsubscribedEmails = serverQuery({
  args: { projectId: v.string(), emails: v.array(v.string()) },
  handler: async (ctx, { projectId, emails }) => {
    const unique = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
    if (unique.length === 0) return [];
    const matches = await Promise.all(
      unique.map(async (email) => {
        const row = await ctx.db
          .query("emailUnsubscribes")
          .withIndex("by_project_email", (q) => q.eq("projectId", projectId).eq("email", email))
          .unique();
        return row ? email : null;
      }),
    );
    return matches.filter((email): email is string => email !== null);
  },
});

export const unsubscribeEmail = serverMutation({
  args: { projectId: v.string(), email: v.string() },
  handler: async (ctx, { projectId, email }) => {
    const normalized = email.trim().toLowerCase();
    const existing = await ctx.db
      .query("emailUnsubscribes")
      .withIndex("by_project_email", (q) => q.eq("projectId", projectId).eq("email", normalized))
      .unique();
    if (existing) return;
    await ctx.db.insert("emailUnsubscribes", { projectId, email: normalized, createdAt: Date.now() });
  },
});

export const recordInstallSignal = serverMutation({
  args: {
    id: v.string(),
    origin: nullable(v.string()),
    outcome: v.union(v.literal("ok"), v.literal("origin_blocked")),
    seenAt: v.number(),
  },
  handler: async (ctx, { id, origin, outcome, seenAt }) => {
    const row = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return;
    await ctx.db.patch(
      "projects",
      row._id,
      outcome === "ok"
        ? { installOkOrigin: origin, installOkAt: seenAt }
        : { installBlockedOrigin: origin, installBlockedAt: seenAt },
    );
  },
});

/** Removes the project with its issues, their deliveries and events, and its
 *  destinations, and unsets it on any Shopify store that reported to it. */
export const remove = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return;

    const issues = await ctx.db
      .query("issues")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const issue of issues) {
      const deliveries = await ctx.db
        .query("deliveries")
        .withIndex("by_issue_destination", (q) => q.eq("issueId", issue.id))
        .collect();
      for (const delivery of deliveries) await ctx.db.delete("deliveries", delivery._id);
      const events = await ctx.db
        .query("issueEvents")
        .withIndex("by_issue", (q) => q.eq("issueId", issue.id))
        .collect();
      for (const event of events) await ctx.db.delete("issueEvents", event._id);
      const shares = await ctx.db
        .query("issueShares")
        .withIndex("by_issue", (q) => q.eq("issueId", issue.id))
        .collect();
      for (const share of shares) await ctx.db.delete("issueShares", share._id);
      const tags = await ctx.db
        .query("issueTags")
        .withIndex("by_issue", (q) => q.eq("issueId", issue.id))
        .collect();
      for (const tag of tags) await ctx.db.delete("issueTags", tag._id);
      const comments = await ctx.db
        .query("issueComments")
        .withIndex("by_issue", (q) => q.eq("issueId", issue.id))
        .collect();
      for (const comment of comments) {
        const mentions = await ctx.db
          .query("commentMentions")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))
          .collect();
        for (const m of mentions) await ctx.db.delete("commentMentions", m._id);
        const links = await ctx.db
          .query("issueCommentLinks")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))
          .collect();
        for (const l of links) await ctx.db.delete("issueCommentLinks", l._id);
        await ctx.db.delete("issueComments", comment._id);
      }
      await clearDuplicatesOf(ctx.db, issue.id);
      await deleteSearchEntry(ctx.db, issue._id);
      await ctx.db.delete("issues", issue._id);
    }

    const projectTags = await ctx.db
      .query("projectTags")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const tag of projectTags) {
      const links = await ctx.db
        .query("issueTags")
        .withIndex("by_tag", (q) => q.eq("tagId", tag.id))
        .collect();
      for (const link of links) await ctx.db.delete("issueTags", link._id);
      await ctx.db.delete("projectTags", tag._id);
    }

    const featureVotes = await ctx.db
      .query("featureVotes")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const vote of featureVotes) await ctx.db.delete("featureVotes", vote._id);

    const featureComments = await ctx.db
      .query("featureComments")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const comment of featureComments) await ctx.db.delete("featureComments", comment._id);

    const features = await ctx.db
      .query("features")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const feature of features) await ctx.db.delete("features", feature._id);

    const destinations = await ctx.db
      .query("destinations")
      .withIndex("by_project_provider", (q) => q.eq("projectId", id))
      .collect();
    for (const destination of destinations) await removeDestination(ctx.db, destination.id);

    const keys = await ctx.db
      .query("ingestKeys")
      .withIndex("by_project_key", (q) => q.eq("projectId", id))
      .collect();
    for (const key of keys) await ctx.db.delete("ingestKeys", key._id);
    // A Shopify store reporting to it keeps its link, with no project.
    const shops = await ctx.db
      .query("shopifyShops")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const shop of shops) await ctx.db.patch("shopifyShops", shop._id, { projectId: null });
    const reviewLinks = await ctx.db
      .query("reviewLinks")
      .withIndex("by_project", (q) => q.eq("projectId", id))
      .collect();
    for (const link of reviewLinks) await ctx.db.delete("reviewLinks", link._id);

    await ctx.db.delete("projects", row._id);
  },
});
