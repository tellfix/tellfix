import { v } from "convex/values";

import { leaseCutoff, mayReclaimDelivery, SCHEDULED_RETRIES } from "../src/store/delivery-rules.ts";
import {
  mayAlertWebhookFailure,
  nextWebhookHealth,
  savedWebhookHealth,
  type WebhookAutoPause,
  type WebhookHealth,
} from "../src/store/webhook-health.ts";
import type { Doc } from "./_generated/dataModel";
import { newestFirst, removeConnection, removeDestination, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { connectionAuth, connectionStatus, destinationConfig, nullable, provider } from "./validators.ts";

// Store.integrations. See src/store/types.ts for the contract.

export const listConnections = serverQuery({
  args: { teamId: v.string() },
  handler: async (ctx, { teamId }) => {
    const rows = newestFirst(
      await ctx.db
        .query("connections")
        .withIndex("by_team", (q) => q.eq("teamId", teamId))
        .collect(),
    );
    if (rows.length === 0) return [];
    const teamProjects = await ctx.db
      .query("projects")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .collect();
    const projectById = new Map(teamProjects.map((p) => [p.id, { id: p.id, name: p.name }]));
    return Promise.all(
      rows.map(async (row) => {
        const dests = await ctx.db
          .query("destinations")
          .withIndex("by_connection", (q) => q.eq("connectionId", row.id))
          .collect();
        const seen = new Set<string>();
        const usedByProjects: Array<{ id: string; name: string }> = [];
        for (const dest of dests) {
          if (seen.has(dest.projectId)) continue;
          const project = projectById.get(dest.projectId);
          if (!project) continue;
          seen.add(dest.projectId);
          usedByProjects.push(project);
        }
        usedByProjects.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        return { ...strip(row), usedByProjects };
      }),
    );
  },
});

export const getConnection = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("connections")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row && strip(row);
  },
});

/** Insert, or replace the label, auth and credentials of the same (team,
 *  provider, externalId). Either way it ends up active. */
export const saveConnection = serverMutation({
  args: {
    teamId: v.string(),
    provider,
    externalId: v.string(),
    label: v.string(),
    auth: connectionAuth,
    credentials: nullable(v.string()),
  },
  handler: async (ctx, input) => {
    const existing = await ctx.db
      .query("connections")
      .withIndex("by_team_provider_external", (q) =>
        q.eq("teamId", input.teamId).eq("provider", input.provider).eq("externalId", input.externalId),
      )
      .unique();
    if (existing) {
      await ctx.db.patch("connections", existing._id, {
        label: input.label,
        auth: input.auth,
        credentials: input.credentials,
        status: "active",
      });
      const updated = await ctx.db.get("connections", existing._id);
      if (!updated) throw new Error("connection vanished during save");
      return strip(updated);
    }
    const record = { ...input, status: "active" as const, id: crypto.randomUUID(), createdAt: Date.now() };
    await ctx.db.insert("connections", record);
    return record;
  },
});

/** With `expectedCredentials`, only while the connection still holds them:
 *  a rejection of a token since replaced leaves the new one alone. True when
 *  the connection was there to change. */
export const setConnectionStatus = serverMutation({
  args: { id: v.string(), status: connectionStatus, expectedCredentials: v.optional(nullable(v.string())) },
  handler: async (ctx, { id, status, expectedCredentials }) => {
    const row = await ctx.db
      .query("connections")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return false;
    // Connections from before Azure DevOps have no credentials field: none.
    if (expectedCredentials !== undefined && (row.credentials ?? null) !== expectedCredentials) return false;
    await ctx.db.patch("connections", row._id, { status });
    return true;
  },
});

/** Swaps refreshed credentials in, only while the connection still holds
 *  `expected`. Status is left as it is. True when it swapped. */
export const replaceCredentials = serverMutation({
  args: { id: v.string(), expected: nullable(v.string()), next: v.string() },
  handler: async (ctx, { id, expected, next }) => {
    const row = await ctx.db
      .query("connections")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row || (row.credentials ?? null) !== expected) return false;
    await ctx.db.patch("connections", row._id, { credentials: next });
    return true;
  },
});

/** Every Team's connections to one tool, oldest first. */
export const listConnectionsByProvider = serverQuery({
  args: { provider },
  handler: async (ctx, { provider }) => {
    const rows = await ctx.db
      .query("connections")
      .withIndex("by_provider_external", (q) => q.eq("provider", provider))
      .collect();
    // Oldest first; two made in the same millisecond by when Convex wrote them.
    return rows.sort((a, b) => a.createdAt - b.createdAt || a._creationTime - b._creationTime).map(strip);
  },
});

export const setConnectionLabel = serverMutation({
  args: { id: v.string(), label: v.string() },
  handler: async (ctx, { id, label }) => {
    const row = await ctx.db
      .query("connections")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (row) await ctx.db.patch("connections", row._id, { label });
  },
});

export const deleteConnection = serverMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => removeConnection(ctx.db, id),
});

export const listDestinations = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db
      .query("destinations")
      .withIndex("by_project_provider", (q) => q.eq("projectId", projectId))
      .collect();
    return rows.map(strip);
  },
});

/** The destinations, in any project, that send through one connection. */
export const listDestinationsByConnection = serverQuery({
  args: { connectionId: v.string() },
  handler: async (ctx, { connectionId }) => {
    const rows = await ctx.db
      .query("destinations")
      .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
      .collect();
    return rows.map(strip);
  },
});

/** Insert or replace: one destination per (project, provider), except
 *  webhooks, one per (project, connection). */
export const saveDestination = serverMutation({
  args: {
    projectId: v.string(),
    provider,
    connectionId: v.string(),
    config: destinationConfig,
    enabled: v.boolean(),
  },
  handler: async (ctx, input) => {
    const now = Date.now();
    const same = await ctx.db
      .query("destinations")
      .withIndex("by_project_provider", (q) => q.eq("projectId", input.projectId).eq("provider", input.provider))
      .collect();
    const existing = input.provider === "webhook" ? same.find((d) => d.connectionId === input.connectionId) : same[0];
    if (existing) {
      const health = savedWebhookHealth(healthOf(existing), input.enabled);
      await ctx.db.patch("destinations", existing._id, {
        connectionId: input.connectionId,
        config: input.config,
        enabled: input.enabled,
        failureStreak: health.failureStreak,
        autoPaused: autoPauseDoc(health.autoPaused),
        updatedAt: now,
      });
      const updated = await ctx.db.get("destinations", existing._id);
      if (!updated) throw new Error("destination vanished during save");
      return strip(updated);
    }
    const record = {
      ...input,
      id: crypto.randomUUID(),
      failureStreak: 0,
      autoPaused: null,
      failureAlertAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("destinations", record);
    return record;
  },
});

/** The project's destinations for the provider; with `destinationId`, only that one. */
export const deleteDestination = serverMutation({
  args: { projectId: v.string(), provider, destinationId: v.optional(v.string()) },
  handler: async (ctx, { projectId, provider, destinationId }) => {
    const rows = await ctx.db
      .query("destinations")
      .withIndex("by_project_provider", (q) => q.eq("projectId", projectId).eq("provider", provider))
      .collect();
    for (const row of rows) {
      if (destinationId === undefined || row.id === destinationId) await removeDestination(ctx.db, row.id);
    }
  },
});

/** A project's destinations with their connections; paused ones only on request. */
export const deliveryTargets = serverQuery({
  args: { projectId: v.string(), includePaused: v.boolean() },
  handler: async (ctx, { projectId, includePaused }) => {
    const destinations = await ctx.db
      .query("destinations")
      .withIndex("by_project_provider", (q) => q.eq("projectId", projectId))
      .collect();
    const targets = [];
    for (const destination of destinations) {
      if (!includePaused && !destination.enabled) continue;
      const connection = await ctx.db
        .query("connections")
        .withIndex("with_id", (q) => q.eq("id", destination.connectionId))
        .unique();
      if (connection) targets.push({ destination: strip(destination), connection: strip(connection) });
    }
    return targets;
  },
});

export const listDeliveries = serverQuery({
  args: { issueId: v.string() },
  handler: async (ctx, { issueId }) => {
    const rows = await ctx.db
      .query("deliveries")
      .withIndex("by_issue_destination", (q) => q.eq("issueId", issueId))
      .collect();
    return rows.map(strip);
  },
});

export const listDeliveriesForIssues = serverQuery({
  args: { issueIds: v.array(v.string()) },
  handler: async (ctx, { issueIds }) => {
    const unique = [...new Set(issueIds)];
    const groups = await Promise.all(
      unique.map((issueId) =>
        ctx.db
          .query("deliveries")
          .withIndex("by_issue_destination", (q) => q.eq("issueId", issueId))
          .collect(),
      ),
    );
    return groups.flat().map(strip);
  },
});

/** The sent delivery whose ticket lives at `externalUrl`; null when none. */
export const findSentDelivery = serverQuery({
  args: { provider, externalUrl: v.string() },
  handler: async (ctx, { provider, externalUrl }) => {
    const rows = await ctx.db
      .query("deliveries")
      .withIndex("by_provider_url", (q) => q.eq("provider", provider).eq("externalUrl", externalUrl))
      .collect();
    const sent = rows.find((r) => r.status === "sent");
    return sent ? strip(sent) : null;
  },
});

/** All sent deliveries for `provider` whose ticket lives at one of `externalUrls`. */
export const findSentDeliveries = serverQuery({
  args: { provider, externalUrls: v.array(v.string()) },
  handler: async (ctx, { provider, externalUrls }) => {
    const unique = [...new Set(externalUrls)];
    const groups = await Promise.all(
      unique.map((externalUrl) =>
        ctx.db
          .query("deliveries")
          .withIndex("by_provider_url", (q) => q.eq("provider", provider).eq("externalUrl", externalUrl))
          .collect(),
      ),
    );
    return groups
      .flat()
      .filter((r) => r.status === "sent")
      .map(strip);
  },
});

/** The sent delivery the tool knows as `externalId`, of `destinationId`'s
 *  when given; null when none. */
export const findSentDeliveryByExternalId = serverQuery({
  args: { provider, externalId: v.string(), destinationId: v.optional(v.string()) },
  handler: async (ctx, { provider, externalId, destinationId }) => {
    const rows = await ctx.db
      .query("deliveries")
      .withIndex("by_provider_external_id", (q) => q.eq("provider", provider).eq("externalId", externalId))
      .collect();
    const sent = rows.find(
      (r) => r.status === "sent" && (destinationId === undefined || r.destinationId === destinationId),
    );
    return sent ? strip(sent) : null;
  },
});

/** All sent deliveries for `provider` whose ticket has one of `externalIds`,
 *  of `destinationId`'s when given. */
export const findSentDeliveriesByExternalIds = serverQuery({
  args: { provider, externalIds: v.array(v.string()), destinationId: v.optional(v.string()) },
  handler: async (ctx, { provider, externalIds, destinationId }) => {
    const unique = [...new Set(externalIds)];
    const groups = await Promise.all(
      unique.map((externalId) =>
        ctx.db
          .query("deliveries")
          .withIndex("by_provider_external_id", (q) => q.eq("provider", provider).eq("externalId", externalId))
          .collect(),
      ),
    );
    return groups
      .flat()
      .filter((r) => r.status === "sent" && (destinationId === undefined || r.destinationId === destinationId))
      .map(strip);
  },
});

/**
 * Start one attempt at a delivery: pending, counted, stamped `now`. Null when
 * this (issue, destination) already has one; with `retry` that one is claimed
 * again instead when mayReclaimDelivery allows it: failed, or pending past its
 * lease. Never one that was sent, nor one still in flight. `scheduled` (the
 * retry job) never starts one, takes a failed one only once it is due, and
 * counts it in `autoAttempts`; any other claim sets that back to 0.
 */
export const claimDelivery = serverMutation({
  // `now` is optional so a backend older than it keeps working while the two
  // are deployed at different times.
  args: {
    issueId: v.string(),
    destinationId: v.string(),
    provider,
    retry: v.boolean(),
    scheduled: v.optional(v.boolean()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, { issueId, destinationId, provider, retry, scheduled = false, now = Date.now() }) => {
    const existing = await ctx.db
      .query("deliveries")
      .withIndex("by_issue_destination", (q) => q.eq("issueId", issueId).eq("destinationId", destinationId))
      .unique();
    if (existing) {
      if (!retry && !scheduled) return null;
      const current = {
        status: existing.status,
        updatedAt: new Date(existing.updatedAt),
        nextAttemptAt: existing.nextAttemptAt == null ? null : new Date(existing.nextAttemptAt),
      };
      if (!mayReclaimDelivery(current, new Date(now), { scheduled })) return null;
      await ctx.db.patch("deliveries", existing._id, {
        status: "pending",
        error: null,
        attempts: existing.attempts + 1,
        autoAttempts: scheduled ? (existing.autoAttempts ?? 0) + 1 : 0,
        nextAttemptAt: null,
        updatedAt: now,
      });
      const reset = await ctx.db.get("deliveries", existing._id);
      return reset && strip(reset);
    }
    if (scheduled) return null;
    const record = {
      id: crypto.randomUUID(),
      issueId,
      destinationId,
      provider,
      status: "pending" as const,
      externalId: null,
      externalUrl: null,
      error: null,
      attempts: 1,
      nextAttemptAt: null,
      autoAttempts: 0,
      createdAt: Date.now(),
      updatedAt: now,
    };
    await ctx.db.insert("deliveries", record);
    return record;
  },
});

/** Deliveries the retry job should try at `now`, soonest due first: failed
 *  ones that are due, and pending ones past their lease that haven't used up
 *  the schedule. Only to destinations still there and not paused. */
export const dueDeliveries = serverQuery({
  args: { now: v.number(), limit: v.number() },
  handler: async (ctx, { now, limit }) => {
    // gte(0) leaves out the null and missing ones, which sort before numbers.
    const failed = await ctx.db
      .query("deliveries")
      .withIndex("by_status_next_attempt", (q) =>
        q.eq("status", "failed").gte("nextAttemptAt", 0).lte("nextAttemptAt", now),
      )
      .take(limit * 4);
    const cutoff = leaseCutoff(new Date(now)).getTime();
    const stale = (
      await ctx.db
        .query("deliveries")
        .withIndex("by_status_next_attempt", (q) => q.eq("status", "pending"))
        .collect()
    ).filter((d) => d.updatedAt <= cutoff && (d.autoAttempts ?? 0) < SCHEDULED_RETRIES);
    const due = [...failed, ...stale].sort(
      (a, b) => (a.nextAttemptAt ?? a.updatedAt) - (b.nextAttemptAt ?? b.updatedAt),
    );
    const out: Array<{ issueId: string; destinationId: string }> = [];
    for (const row of due) {
      if (out.length >= limit) break;
      if (row.destinationId === null) continue;
      const destinationId = row.destinationId;
      const destination = await ctx.db
        .query("destinations")
        .withIndex("with_id", (q) => q.eq("id", destinationId))
        .unique();
      if (destination?.enabled) out.push({ issueId: row.issueId, destinationId });
    }
    return out;
  },
});

/** Record the outcome of the attempt numbered `attempts`, only while it is
 *  still the delivery's own and pending; null otherwise. A failure keeps any
 *  earlier link. Without `attempts` (a backend older than it, while the two
 *  are deployed at different times) only "still pending" is checked. */
export const finishDelivery = serverMutation({
  args: {
    id: v.string(),
    attempts: v.optional(v.number()),
    outcome: v.union(
      v.object({ ok: v.literal(true), externalId: v.string(), url: v.optional(v.string()) }),
      v.object({ ok: v.literal(false), error: v.string(), retryAt: v.optional(nullable(v.number())) }),
    ),
  },
  handler: async (ctx, { id, attempts, outcome }) => {
    const row = await ctx.db
      .query("deliveries")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row || row.status !== "pending") return null;
    if (attempts !== undefined && row.attempts !== attempts) return null;
    await ctx.db.patch("deliveries", row._id, {
      status: outcome.ok ? "sent" : "failed",
      ...(outcome.ok && { externalId: outcome.externalId, externalUrl: outcome.url ?? null }),
      error: outcome.ok ? null : outcome.error,
      nextAttemptAt: outcome.ok ? null : (outcome.retryAt ?? null),
      updatedAt: Date.now(),
    });
    const updated = await ctx.db.get("deliveries", row._id);
    return updated && strip(updated);
  },
});

/** Count a report's final outcome at a webhook: `nextWebhookHealth`. Null
 *  when the destination is gone. */
export const recordWebhookOutcome = serverMutation({
  args: {
    destinationId: v.string(),
    outcome: v.union(v.object({ ok: v.literal(true) }), v.object({ ok: v.literal(false), error: v.string() })),
    pauseAfter: v.number(),
    now: v.number(),
  },
  handler: async (ctx, { destinationId, outcome, pauseAfter, now }) => {
    const row = await ctx.db
      .query("destinations")
      .withIndex("with_id", (q) => q.eq("id", destinationId))
      .unique();
    if (!row) return null;
    const before = healthOf(row);
    const { paused, ...health } = nextWebhookHealth(before, outcome, { pauseAfter, now: new Date(now) });
    // Only a pause changes more than the count: most sends change nothing.
    if (!paused && health.failureStreak === before.failureStreak) return { ...strip(row), paused };
    await ctx.db.patch("destinations", row._id, {
      enabled: health.enabled,
      failureStreak: health.failureStreak,
      autoPaused: autoPauseDoc(health.autoPaused),
      ...(paused && { updatedAt: now }),
    });
    const updated = await ctx.db.get("destinations", row._id);
    return updated && { ...strip(updated), paused };
  },
});

/** Stamp when the admins were emailed about a failing destination, only when
 *  they weren't in the last day. True when this call stamped it. */
export const claimFailureAlert = serverMutation({
  args: { destinationId: v.string(), now: v.number() },
  handler: async (ctx, { destinationId, now }) => {
    const row = await ctx.db
      .query("destinations")
      .withIndex("with_id", (q) => q.eq("id", destinationId))
      .unique();
    if (!row) return false;
    const last = row.failureAlertAt ?? null;
    if (!mayAlertWebhookFailure(last === null ? null : new Date(last), new Date(now))) return false;
    await ctx.db.patch("destinations", row._id, { failureAlertAt: now });
    return true;
  },
});

function healthOf(row: Doc<"destinations">): WebhookHealth {
  const auto = row.autoPaused ?? null;
  return {
    enabled: row.enabled,
    failureStreak: row.failureStreak ?? 0,
    autoPaused: auto && { ...auto, at: new Date(auto.at) },
  };
}

function autoPauseDoc(auto: WebhookAutoPause | null) {
  return auto && { ...auto, at: auto.at.getTime() };
}
