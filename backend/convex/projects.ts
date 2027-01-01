import { ConvexError, v } from "convex/values";

import { emptyIssueIndex, searchEntry } from "./lib/issueIndex.ts";
import {
  clearDuplicatesOfBounded,
  createMutationBudget,
  newestFirst,
  removeDestinationBounded,
  serverMutation,
  serverQuery,
  strip,
} from "./lib/server.ts";
import { emptyUsageIndex } from "./lib/usageBuckets.ts";
import { emailCaptureMode, nullable, widgetFormField, widgetLauncherStyle, widgetTargeting } from "./validators.ts";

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
    widgetTargeting: v.optional(nullable(widgetTargeting)),
    emailCapture: v.optional(emailCaptureMode),
    nameCapture: v.optional(v.boolean()),
    widgetFormFields: v.optional(v.array(widgetFormField)),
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
      widgetTargeting: targeting,
      emailCapture,
      nameCapture,
      widgetFormFields,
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
      widgetTargeting: targeting ?? null,
      emailCapture: emailCapture ?? ("off" as const),
      nameCapture: nameCapture ?? false,
      widgetFormFields: widgetFormFields ?? [],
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
      usageIndex: emptyUsageIndex(),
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
    widgetTargeting: v.optional(nullable(widgetTargeting)),
    sentryOrg: v.optional(v.union(v.string(), v.null())),
    aiKey: v.optional(nullable(v.string())),
    widgetBrand: v.optional(nullable(v.string())),
    widgetLocale: v.optional(
      v.union(
        v.literal("auto"),
        v.literal("en"),
        v.literal("es"),
        v.literal("fr"),
        v.literal("de"),
        v.literal("pt"),
        v.literal("ja"),
        v.literal("nl"),
        v.literal("it"),
      ),
    ),
    widgetCopy: v.optional(
      v.object({
        panelTitle: v.optional(v.string()),
        screenshotLabel: v.optional(v.string()),
        submitLabel: v.optional(v.string()),
        confirmationMessage: v.optional(v.string()),
      }),
    ),
    widgetColor: v.optional(nullable(v.string())),
    widgetLauncherStyle: v.optional(widgetLauncherStyle),
    widgetLauncherLabel: v.optional(nullable(v.string())),
    widgetLogoKey: v.optional(nullable(v.string())),
    emailCapture: v.optional(emailCaptureMode),
    nameCapture: v.optional(v.boolean()),
    widgetFormFields: v.optional(v.array(widgetFormField)),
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
      widgetTargeting: targeting,
      sentryOrg,
      aiKey,
      widgetBrand,
      widgetLocale,
      widgetCopy,
      widgetColor,
      widgetLauncherStyle: nextWidgetLauncherStyle,
      widgetLauncherLabel,
      widgetLogoKey,
      emailCapture,
      nameCapture,
      widgetFormFields,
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
      ...(targeting !== undefined && { widgetTargeting: targeting }),
      ...(sentryOrg !== undefined && { sentryOrg }),
      ...(aiKey !== undefined && { aiKey }),
      ...(widgetBrand !== undefined && { widgetBrand }),
      ...(widgetLocale !== undefined && { widgetLocale }),
      ...(widgetCopy !== undefined && { widgetCopy }),
      ...(widgetColor !== undefined && { widgetColor }),
      ...(nextWidgetLauncherStyle !== undefined && { widgetLauncherStyle: nextWidgetLauncherStyle }),
      ...(widgetLauncherLabel !== undefined && { widgetLauncherLabel }),
      ...(widgetLogoKey !== undefined && { widgetLogoKey }),
      ...(emailCapture !== undefined && { emailCapture }),
      ...(nameCapture !== undefined && { nameCapture }),
      ...(widgetFormFields !== undefined && { widgetFormFields }),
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
 *  destinations, and unsets it on any Shopify store that reported to it.
 *  Runs in bounded, resumable batches; callers loop until `{ done: true }`. */
export const remove = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }): Promise<{ done: boolean }> => {
    const budget = createMutationBudget();
    budget.query();
    const row = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return { done: true };
    budget.read(row);

    budget.query();
    for await (const issue of ctx.db.query("issues").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(issue);

      budget.query();
      for await (const delivery of ctx.db
        .query("deliveries")
        .withIndex("by_issue_destination", (q) => q.eq("issueId", issue.id))) {
        budget.read(delivery);
        await ctx.db.delete("deliveries", delivery._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }

      budget.query();
      for await (const event of ctx.db.query("issueEvents").withIndex("by_issue", (q) => q.eq("issueId", issue.id))) {
        budget.read(event);
        await ctx.db.delete("issueEvents", event._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }

      budget.query();
      for await (const share of ctx.db.query("issueShares").withIndex("by_issue", (q) => q.eq("issueId", issue.id))) {
        budget.read(share);
        await ctx.db.delete("issueShares", share._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }

      budget.query();
      for await (const tag of ctx.db.query("issueTags").withIndex("by_issue", (q) => q.eq("issueId", issue.id))) {
        budget.read(tag);
        await ctx.db.delete("issueTags", tag._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }

      budget.query();
      for await (const comment of ctx.db
        .query("issueComments")
        .withIndex("by_issue", (q) => q.eq("issueId", issue.id))) {
        budget.read(comment);

        budget.query();
        for await (const mention of ctx.db
          .query("commentMentions")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))) {
          budget.read(mention);
          await ctx.db.delete("commentMentions", mention._id);
          budget.write();
          if (budget.exhausted()) return { done: false };
        }

        budget.query();
        for await (const link of ctx.db
          .query("issueCommentLinks")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))) {
          budget.read(link);
          await ctx.db.delete("issueCommentLinks", link._id);
          budget.write();
          if (budget.exhausted()) return { done: false };
        }

        budget.query();
        for await (const sync of ctx.db
          .query("issueCommentSyncs")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))) {
          budget.read(sync);
          await ctx.db.delete("issueCommentSyncs", sync._id);
          budget.write();
          if (budget.exhausted()) return { done: false };
        }

        await ctx.db.delete("issueComments", comment._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }

      if (!(await clearDuplicatesOfBounded(ctx.db, issue.id, budget))) return { done: false };

      budget.query();
      const entry = await searchEntry(ctx.db, issue._id);
      if (entry) {
        budget.read(entry);
        await ctx.db.delete("issueSearch", entry._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }

      await ctx.db.delete("issues", issue._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const tag of ctx.db.query("projectTags").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(tag);
      budget.query();
      for await (const link of ctx.db.query("issueTags").withIndex("by_tag", (q) => q.eq("tagId", tag.id))) {
        budget.read(link);
        await ctx.db.delete("issueTags", link._id);
        budget.write();
        if (budget.exhausted()) return { done: false };
      }
      await ctx.db.delete("projectTags", tag._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const view of ctx.db.query("savedViews").withIndex("by_project_creator", (q) => q.eq("projectId", id))) {
      budget.read(view);
      await ctx.db.delete("savedViews", view._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const vote of ctx.db.query("featureVotes").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(vote);
      await ctx.db.delete("featureVotes", vote._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const comment of ctx.db.query("featureComments").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(comment);
      await ctx.db.delete("featureComments", comment._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const feature of ctx.db.query("features").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(feature);
      await ctx.db.delete("features", feature._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const destination of ctx.db
      .query("destinations")
      .withIndex("by_project_provider", (q) => q.eq("projectId", id))) {
      budget.read(destination);
      if (!(await removeDestinationBounded(ctx.db, destination, budget))) return { done: false };
    }

    budget.query();
    for await (const key of ctx.db.query("ingestKeys").withIndex("by_project_key", (q) => q.eq("projectId", id))) {
      budget.read(key);
      await ctx.db.delete("ingestKeys", key._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    // A Shopify store reporting to it keeps its link, with no project.
    budget.query();
    for await (const shop of ctx.db.query("shopifyShops").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(shop);
      await ctx.db.patch("shopifyShops", shop._id, { projectId: null });
      budget.write(shop);
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const link of ctx.db.query("reviewLinks").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(link);
      await ctx.db.delete("reviewLinks", link._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const unsub of ctx.db
      .query("emailUnsubscribes")
      .withIndex("by_project_email", (q) => q.eq("projectId", id))) {
      budget.read(unsub);
      await ctx.db.delete("emailUnsubscribes", unsub._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const bucket of ctx.db.query("usageBuckets").withIndex("by_project_day", (q) => q.eq("projectId", id))) {
      budget.read(bucket);
      await ctx.db.delete("usageBuckets", bucket._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    budget.query();
    for await (const rule of ctx.db.query("triageRules").withIndex("by_project", (q) => q.eq("projectId", id))) {
      budget.read(rule);
      await ctx.db.delete("triageRules", rule._id);
      budget.write();
      if (budget.exhausted()) return { done: false };
    }

    await ctx.db.delete("projects", row._id);
    return { done: true };
  },
});
