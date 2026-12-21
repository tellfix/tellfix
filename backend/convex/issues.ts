import { v, type ObjectType } from "convex/values";

import { issueFilter, noStatusCounts, priorityRank } from "../src/lib/issue-search.ts";
import { planTriageWrite } from "../src/store/issue-triage.ts";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { clearDuplicatesOf, serverMutation, serverQuery, strip } from "./lib/server.ts";
import {
  issueCloseReason,
  issueContentFilter,
  issueFields,
  issueKind,
  issuePriority,
  issueSort,
  issueStatus,
  nullable,
} from "./validators.ts";

// Store.issues. See src/store/types.ts for the contract.

// Optional on the args as on Store.issues.listForProject: see IssueFilter.
const issueFilterArgs = {
  projectId: v.string(),
  status: v.optional(v.array(issueStatus)),
  priority: v.optional(v.array(issuePriority)),
  filter: v.optional(issueContentFilter),
  kind: v.optional(issueKind),
  forAgent: v.optional(v.boolean()),
  q: v.optional(v.string()),
  duplicateOf: v.optional(v.string()),
  featureId: v.optional(v.string()),
  assigneeId: v.optional(nullable(v.string())),
  tagId: v.optional(v.string()),
  unresolved: v.optional(v.boolean()),
};

/** The project's issues, newest first (or priority-sorted), that match the
 *  filter, as the backend reads them (a missing status is "open", a missing
 *  kind "bug", a missing priority "none"). */
async function* matching(
  ctx: QueryCtx,
  { projectId, tagId, unresolved, ...filter }: ObjectType<typeof issueFilterArgs>,
  after?: { createdAt: number; id: string; priorityRank?: number },
  sort?: "newest" | "priority",
) {
  const matches = issueFilter(filter);
  const taggedIds =
    tagId !== undefined
      ? new Set(
          (
            await ctx.db
              .query("issueTags")
              .withIndex("by_tag", (q) => q.eq("tagId", tagId))
              .collect()
          ).map((r) => r.issueId),
        )
      : null;

  // the issues with an open thread: one index range for the whole project
  const openThreadIds = unresolved
    ? new Set(
        (
          await ctx.db
            .query("issueComments")
            .withIndex("by_project_open_root", (q) =>
              q.eq("projectId", projectId).eq("parentCommentId", null).eq("resolvedAt", null),
            )
            .collect()
        ).map((c) => c.issueId),
      )
    : null;

  const failedDeliveryIds =
    filter.filter === "failed_delivery"
      ? new Set(
          (
            await ctx.db
              .query("deliveries")
              .withIndex("by_status_next_attempt", (q) => q.eq("status", "failed"))
              .collect()
          )
            .filter((d) => d.destinationId !== null)
            .map((d) => d.issueId),
        )
      : null;

  const matchesRow = (row: Doc<"issues">) => {
    if (taggedIds && !taggedIds.has(row.id)) return false;
    if (failedDeliveryIds && !failedDeliveryIds.has(row.id)) return false;
    if (
      !matches({
        ...row,
        status: row.status ?? "open",
        priority: row.priority ?? "none",
        kind: row.kind ?? "bug",
        duplicateOf: row.duplicateOf ?? null,
        featureId: row.featureId ?? null,
        assigneeId: row.assigneeId ?? null,
        sessionKey: row.sessionKey ?? null,
        videoKey: row.videoKey ?? null,
        crash: row.crash ?? null,
      })
    ) {
      return false;
    }
    if (openThreadIds && !openThreadIds.has(row.id)) return false;
    return true;
  };

  if (sort === "priority") {
    const raw =
      filter.featureId !== undefined
        ? (
            await ctx.db
              .query("issues")
              .withIndex("by_feature", (q) => q.eq("featureId", filter.featureId))
              .collect()
          ).filter((row) => row.projectId === projectId)
        : await ctx.db
            .query("issues")
            .withIndex("by_project_created", (q) => q.eq("projectId", projectId))
            .collect();
    const afterRank = after?.priorityRank ?? 4;
    const rows = raw.sort(
      (a, b) =>
        priorityRank(a.priority ?? "none") - priorityRank(b.priority ?? "none") ||
        b.createdAt - a.createdAt ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
    for (const row of rows) {
      if (after) {
        const rank = priorityRank(row.priority ?? "none");
        if (
          rank < afterRank ||
          (rank === afterRank &&
            (row.createdAt > after.createdAt || (row.createdAt === after.createdAt && row.id >= after.id)))
        ) {
          continue;
        }
      }
      if (matchesRow(row)) yield row;
    }
    return;
  }

  if (filter.featureId !== undefined) {
    const rows = (
      await ctx.db
        .query("issues")
        .withIndex("by_feature", (q) => q.eq("featureId", filter.featureId))
        .collect()
    )
      .filter((row) => row.projectId === projectId)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    for (const row of rows) {
      if (after && (row.createdAt > after.createdAt || (row.createdAt === after.createdAt && row.id >= after.id))) {
        continue;
      }
      if (matchesRow(row)) yield row;
    }
    return;
  }

  const rows = ctx.db
    .query("issues")
    .withIndex("by_project_created", (q) =>
      after ? q.eq("projectId", projectId).lte("createdAt", after.createdAt) : q.eq("projectId", projectId),
    )
    .order("desc");
  for await (const row of rows) {
    // of the issues as old as `after`, only those with a lower id come after it
    if (after && row.createdAt === after.createdAt && row.id >= after.id) continue;
    if (matchesRow(row)) yield row;
  }
}

export const listForProject = serverQuery({
  args: {
    ...issueFilterArgs,
    sort: v.optional(issueSort),
    unmergedOnly: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    after: v.optional(v.object({ createdAt: v.number(), id: v.string(), priorityRank: v.optional(v.number()) })),
  },
  handler: async (ctx, { limit, sort, after, unmergedOnly, ...filter }) => {
    const rows = [];
    if (limit === undefined || limit > 0) {
      // stops reading at the limit
      for await (const row of matching(ctx, filter, after, sort)) {
        if (unmergedOnly && row.duplicateOf != null) continue;
        rows.push(strip(row));
        if (rows.length === limit) break;
      }
    }
    return rows;
  },
});

export const countForProject = serverQuery({
  args: issueFilterArgs,
  handler: async (ctx, filter) => {
    let n = 0;
    for await (const _ of matching(ctx, filter)) n++;
    return n;
  },
});

/** One read of the matching issues, counted by status (a missing one is
 *  "open"): a scan, as `countForProject` is. */
export const countByStatus = serverQuery({
  args: issueFilterArgs,
  handler: async (ctx, filter) => {
    const counts = noStatusCounts();
    for await (const row of matching(ctx, filter)) counts[row.status ?? "open"] += 1;
    return counts;
  },
});

export const mergedCounts = serverQuery({
  args: { projectId: v.string(), ids: v.array(v.string()) },
  handler: async (ctx, { projectId, ids }) => {
    const unique = [...new Set(ids)];
    const entries = await Promise.all(
      unique.map(async (id) => {
        const rows = await ctx.db
          .query("issues")
          .withIndex("by_duplicate_of", (q) => q.eq("duplicateOf", id))
          .collect();
        const n = rows.filter((row) => row.projectId === projectId).length;
        return [id, n] as const;
      }),
    );
    return Object.fromEntries(entries.filter(([, n]) => n > 0));
  },
});

export const get = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row && strip(row);
  },
});

export const getMany = serverQuery({
  args: { ids: v.array(v.string()) },
  handler: async (ctx, { ids }) => {
    const rows = await Promise.all(
      [...new Set(ids)].map((id) =>
        ctx.db
          .query("issues")
          .withIndex("with_id", (q) => q.eq("id", id))
          .unique(),
      ),
    );
    return rows.filter((row) => row !== null).map(strip);
  },
});

export const findImported = serverQuery({
  args: { projectId: v.string(), source: v.string(), importId: v.string() },
  handler: async (ctx, { projectId, source, importId }) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("by_project_import", (q) =>
        q.eq("projectId", projectId).eq("importSource", source).eq("importId", importId),
      )
      .first();
    return row && strip(row);
  },
});

const {
  createdAt: _createdAt,
  audioTranscript: _audio,
  videoTranscript: _video,
  status: _status,
  priority: _priority,
  closeReason: _closeReason,
  statusChangedAt: _statusChangedAt,
  featureId: _feature,
  duplicateOf: _duplicateOf,
  assigneeId: _assigneeId,
  embedding: _embedding,
  importSource: _importSource,
  importId: _importId,
  ...newIssueFields
} = issueFields;

const idempotencyKey = v.object({ key: v.string(), since: v.number() });

/** The issue this project's upload with the key made since `since`. */
async function keyUse(ctx: QueryCtx, projectId: string, { key, since }: { key: string; since: number }) {
  const row = await ctx.db
    .query("ingestKeys")
    .withIndex("by_project_key", (q) => q.eq("projectId", projectId).eq("key", key))
    .unique();
  return { row, issueId: row && row.createdAt >= since ? row.issueId : null };
}

export const findByIdempotencyKey = serverQuery({
  args: { projectId: v.string(), once: idempotencyKey },
  handler: async (ctx, { projectId, once }) => (await keyUse(ctx, projectId, once)).issueId,
});

/** Inserts the issue and counts it on its project, and returns its id.
 *  `createdAt` defaults to now; an imported issue may bring its triage, and
 *  is refused when the project already has one imported from the same
 *  (source, id). With `once`, a key the project used since `once.since`
 *  returns that issue's id instead and stores nothing. One mutation, so two
 *  uploads with one key store one issue. */
export const create = serverMutation({
  args: {
    ...newIssueFields,
    createdAt: v.optional(v.number()),
    status: v.optional(issueStatus),
    priority: v.optional(issuePriority),
    closeReason: v.optional(nullable(issueCloseReason)),
    importSource: v.optional(nullable(v.string())),
    importId: v.optional(nullable(v.string())),
    once: v.optional(idempotencyKey),
  },
  handler: async (ctx, { createdAt, status, priority, closeReason, importSource, importId, once, ...input }) => {
    const project = await ctx.db
      .query("projects")
      .withIndex("with_id", (q) => q.eq("id", input.projectId))
      .unique();
    if (!project) throw new Error(`no project ${input.projectId}`);
    if (importSource != null) {
      const taken = await ctx.db
        .query("issues")
        .withIndex("by_project_import", (q) =>
          q
            .eq("projectId", input.projectId)
            .eq("importSource", importSource)
            .eq("importId", importId ?? null),
        )
        .first();
      if (taken) throw new Error(`issue ${importSource}:${importId} already imported`);
    }
    if (once) {
      const used = await keyUse(ctx, input.projectId, once);
      if (used.issueId) return used.issueId;
      const now = Date.now();
      if (used.row) await ctx.db.patch(used.row._id, { issueId: input.id, createdAt: now });
      else
        await ctx.db.insert("ingestKeys", {
          projectId: input.projectId,
          key: once.key,
          issueId: input.id,
          createdAt: now,
        });
    }
    await ctx.db.insert("issues", {
      ...input,
      createdAt: createdAt ?? Date.now(),
      status: status ?? "new",
      priority: priority ?? "none",
      closeReason: closeReason ?? null,
      importSource: importSource ?? null,
      importId: importId ?? null,
      statusChangedAt: null,
      audioTranscript: null,
      videoTranscript: null,
      featureId: null,
      duplicateOf: null,
      assigneeId: null,
      embedding: null,
    });
    await ctx.db.patch(project._id, {
      issueCount: project.issueCount + 1,
      ...(input.kind === "feature" && { featureRequestCount: (project.featureRequestCount ?? 0) + 1 }),
    });
    return input.id;
  },
});

export const setTranscript = serverMutation({
  args: {
    id: v.string(),
    kind: v.union(v.literal("audio"), v.literal("video")),
    status: v.union(v.literal("done"), v.literal("failed")),
    text: v.optional(v.string()),
  },
  handler: async (ctx, { id, kind, status, text }) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return;
    await ctx.db.patch(
      row._id,
      kind === "audio"
        ? { audioTranscriptStatus: status, ...(text !== undefined && { audioTranscript: text }) }
        : { videoTranscriptStatus: status, ...(text !== undefined && { videoTranscript: text }) },
    );
  },
});

export const setCropKey = serverMutation({
  args: {
    id: v.string(),
    cropKey: v.string(),
  },
  handler: async (ctx, { id, cropKey }) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return false;
    await ctx.db.patch(row._id, { cropKey });
    return true;
  },
});

export const resolutionEmailClaim = serverMutation({
  args: { ids: v.array(v.string()), at: v.number(), release: v.boolean() },
  handler: async (ctx, { ids, at, release }) => {
    if (ids.length === 0) return false;
    const rows = await Promise.all(
      [...new Set(ids)].map((id) =>
        ctx.db
          .query("issues")
          .withIndex("with_id", (q) => q.eq("id", id))
          .unique(),
      ),
    );
    if (!release && rows.some((row) => !row || row.resolutionEmailSentAt != null)) return false;
    for (const row of rows) {
      if (row && (!release || row.resolutionEmailSentAt === at)) {
        await ctx.db.patch(row._id, { resolutionEmailSentAt: release ? null : at });
      }
    }
    return true;
  },
});

export const markEmailSent = serverMutation({
  args: {
    id: v.string(),
    kind: v.union(v.literal("receipt"), v.literal("resolution")),
    at: v.number(),
  },
  handler: async (ctx, { id, kind, at }) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row) return;
    await ctx.db.patch(row._id, kind === "receipt" ? { receiptEmailSentAt: at } : { resolutionEmailSentAt: at });
  },
});

/** Applies one triage patch to every listed issue as planTriageWrite decides.
 *  One mutation, so all of it commits or (if the patch is rejected for any
 *  issue) none of it does. Returns the issues that exist, after the change. */
export const triage = serverMutation({
  args: {
    ids: v.array(v.string()),
    patch: v.object({
      status: v.optional(issueStatus),
      priority: v.optional(issuePriority),
      closeReason: v.optional(nullable(issueCloseReason)),
      duplicateOf: v.optional(nullable(v.string())),
      assigneeId: v.optional(nullable(v.string())),
    }),
    actorId: nullable(v.string()),
  },
  handler: async (ctx, { ids, patch, actorId }) => {
    const now = Date.now();
    const nowDate = new Date(now);
    const fetched = await Promise.all(
      [...new Set(ids)].map((id) =>
        ctx.db
          .query("issues")
          .withIndex("with_id", (q) => q.eq("id", id))
          .unique(),
      ),
    );
    // Reading the membership in this mutation makes a concurrent removal
    // conflict with the assignment, so Convex retries against current data.
    const assignee = patch.assigneeId;
    if (typeof assignee === "string") {
      const projects = new Set(fetched.flatMap((row) => (row ? [row.projectId] : [])));
      const members = await Promise.all(
        [...projects].map(async (id) => {
          const project = await ctx.db
            .query("projects")
            .withIndex("with_id", (q) => q.eq("id", id))
            .unique();
          const teamId = project?.teamId;
          if (!teamId) return null;
          return ctx.db
            .query("teamMembers")
            .withIndex("by_team_user", (q) => q.eq("teamId", teamId).eq("userId", assignee))
            .unique();
        }),
      );
      if (members.some((member) => !member)) return null;
    }
    const planned = [];
    const out = [];
    for (const row of fetched) {
      if (!row) continue;
      const current = {
        id: row.id,
        status: row.status ?? "open",
        priority: row.priority ?? "none",
        closeReason: row.closeReason ?? null,
        duplicateOf: row.duplicateOf ?? null,
        assigneeId: row.assigneeId ?? null,
      };
      const write = planTriageWrite(current, patch, nowDate);
      if (!write) {
        out.push(strip(row));
        continue;
      }
      const { statusChangedAt, ...values } = write.values;
      const patchValues = {
        ...values,
        ...(statusChangedAt && { statusChangedAt: statusChangedAt.getTime() }),
      };
      planned.push({ row, patchValues, events: write.events });
      out.push(strip({ ...row, ...patchValues }));
    }
    await Promise.all([
      ...planned.map(({ row, patchValues }) => ctx.db.patch(row._id, patchValues)),
      ...planned.flatMap(({ row, events }) =>
        events.map((event) =>
          ctx.db.insert("issueEvents", {
            id: crypto.randomUUID(),
            issueId: row.id,
            actorId,
            ...event,
            createdAt: now,
          }),
        ),
      ),
    ]);
    return out;
  },
});

/** Stores what the issue says as a vector; no event. */
export const setEmbedding = serverMutation({
  args: { id: v.string(), embedding: v.array(v.float64()) },
  handler: async (ctx, { id, embedding }) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (row) await ctx.db.patch(row._id, { embedding });
  },
});

/** Oldest first. */
export const listEvents = serverQuery({
  args: { issueId: v.string() },
  handler: async (ctx, { issueId }) => {
    const rows = await ctx.db
      .query("issueEvents")
      .withIndex("by_issue", (q) => q.eq("issueId", issueId))
      .collect();
    return rows.map(strip);
  },
});

/** Attach a feature request to a Feature, or with null send it back to
 *  waiting. A Feature that is gone (deleted since the caller checked) is
 *  refused, as Postgres' foreign key refuses it. */
export const setFeature = serverMutation({
  args: { id: v.string(), featureId: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, featureId }) => {
    if (featureId !== null) {
      const feature = await ctx.db
        .query("features")
        .withIndex("with_id", (q) => q.eq("id", featureId))
        .unique();
      if (!feature) throw new Error(`feature ${featureId} does not exist`);
    }
    const row = await ctx.db
      .query("issues")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (row) await ctx.db.patch(row._id, { featureId });
  },
});

/** Attach many feature requests to a Feature, or with null send them back to
 *  waiting. A Feature that is gone (deleted since the caller checked) is
 *  refused, as `setFeature` and Postgres' foreign key refuse it. */
export const setFeatureMany = serverMutation({
  args: { ids: v.array(v.string()), featureId: v.union(v.string(), v.null()) },
  handler: async (ctx, { ids, featureId }) => {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;
    if (featureId !== null) {
      const feature = await ctx.db
        .query("features")
        .withIndex("with_id", (q) => q.eq("id", featureId))
        .unique();
      if (!feature) throw new Error(`feature ${featureId} does not exist`);
    }
    const rows = await Promise.all(
      uniqueIds.map((id) =>
        ctx.db
          .query("issues")
          .withIndex("with_id", (q) => q.eq("id", id))
          .unique(),
      ),
    );
    await Promise.all(rows.filter((row) => row !== null).map((row) => ctx.db.patch(row._id, { featureId })));
  },
});

// Store.retention: deleting reports past the deployment's retention period.
// Each read goes project by project through by_project_created, so it touches
// only old issues, and in pages, so no call reads more than Convex allows.

/** Every project's id, for walking them one at a time. */
export const projectIds = serverQuery({
  args: {},
  handler: async (ctx) => (await ctx.db.query("projects").collect()).map((p) => p.id),
});

/** One page of the count of a project's issues created before `before`.
 *  `cursor` is null at the end. */
export const countExpired = serverQuery({
  args: { projectId: v.string(), before: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { projectId, before, cursor }) => {
    const page = await ctx.db
      .query("issues")
      .withIndex("by_project_created", (q) => q.eq("projectId", projectId).lt("createdAt", before))
      .paginate({ numItems: 100, cursor });
    return { count: page.page.length, cursor: page.isDone ? null : page.continueCursor };
  },
});

/** Up to `limit` issues created before `before`, oldest of each project first. */
export const listExpired = serverQuery({
  args: { before: v.number(), limit: v.number() },
  handler: async (ctx, { before, limit }) => {
    const rows = [];
    for await (const project of ctx.db.query("projects")) {
      if (rows.length >= limit) break;
      const old = await ctx.db
        .query("issues")
        .withIndex("by_project_created", (q) => q.eq("projectId", project.id).lt("createdAt", before))
        .take(limit - rows.length);
      rows.push(...old.map(strip));
    }
    return rows;
  },
});

/** Deletes the issues with their deliveries and events, and uncounts each on
 *  its project, as projects.remove does for a whole project. Returns how many
 *  there were to delete. */
export const removeMany = serverMutation({
  args: { ids: v.array(v.string()) },
  handler: async (ctx, { ids }) => {
    let removed = 0;
    for (const id of ids) {
      const issue = await ctx.db
        .query("issues")
        .withIndex("with_id", (q) => q.eq("id", id))
        .unique();
      if (!issue) continue;
      const deliveries = await ctx.db
        .query("deliveries")
        .withIndex("by_issue_destination", (q) => q.eq("issueId", id))
        .collect();
      for (const delivery of deliveries) await ctx.db.delete(delivery._id);
      const events = await ctx.db
        .query("issueEvents")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const event of events) await ctx.db.delete(event._id);
      const shares = await ctx.db
        .query("issueShares")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const share of shares) await ctx.db.delete(share._id);
      const tags = await ctx.db
        .query("issueTags")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const tag of tags) await ctx.db.delete(tag._id);
      const comments = await ctx.db
        .query("issueComments")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const comment of comments) {
        const mentions = await ctx.db
          .query("commentMentions")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))
          .collect();
        for (const m of mentions) await ctx.db.delete(m._id);
        await ctx.db.delete(comment._id);
      }
      const ingestKeyRows = await ctx.db
        .query("ingestKeys")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const keyRow of ingestKeyRows) await ctx.db.delete(keyRow._id);
      await clearDuplicatesOf(ctx.db, id);
      await ctx.db.delete(issue._id);
      removed++;

      const project = await ctx.db
        .query("projects")
        .withIndex("with_id", (q) => q.eq("id", issue.projectId))
        .unique();
      if (project) {
        await ctx.db.patch(project._id, {
          issueCount: Math.max(0, project.issueCount - 1),
          ...(issue.kind === "feature" && {
            featureRequestCount: Math.max(0, (project.featureRequestCount ?? 0) - 1),
          }),
        });
      }
    }
    return removed;
  },
});
