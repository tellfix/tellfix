import type { IndexRange, IndexRangeBuilder } from "convex/server";
import { getDocumentSize, v, type ObjectType } from "convex/values";

import { issueFilter, noStatusCounts } from "../src/lib/issue-search.ts";
import { planTriageWrite } from "../src/store/issue-triage.ts";
import type { DataModel, Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import {
  changeCount,
  deleteSearchEntry,
  indexIssue,
  searchCandidates,
  searchEntry,
  searchTermsForIssue,
} from "./lib/issueIndex.ts";
import { clearDuplicatesOf, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { adjustUsageBucket, isCountedByUsageIndex } from "./lib/usageBuckets.ts";
import {
  type IssueDoc,
  issueCloseReason,
  issueContentFilter,
  issueEventKind,
  issueFields,
  issueKind,
  issuePriority,
  issueStatus,
  nullable,
  triageRuleActions,
  triageRuleCondition,
  triageRuleDelivery,
} from "./validators.ts";

// Store.issues. See src/store/types.ts for the contract.

// Optional on the args as on Store.issues.listForProject: see IssueFilter.
const issueFilterArgs = {
  since: v.optional(v.number()),
  projectId: v.string(),
  status: v.optional(v.array(issueStatus)),
  priority: v.optional(v.array(issuePriority)),
  filter: v.optional(issueContentFilter),
  kind: v.optional(issueKind),
  forAgent: v.optional(v.boolean()),
  q: v.optional(v.string()),
  duplicateOf: v.optional(v.string()),
  featureId: v.optional(nullable(v.string())),
  assigneeId: v.optional(nullable(v.string())),
  tagId: v.optional(v.string()),
  unresolved: v.optional(v.boolean()),
};

type Filter = ObjectType<typeof issueFilterArgs>;
const position = v.object({ createdAt: v.number(), id: v.string() });
type Position = typeof position.type;

type IssueIndexes = DataModel["issues"]["indexes"];
type DateRange =
  | IndexRangeBuilder<Doc<"issues">, IssueIndexes["by_project_created"], 1>
  | IndexRangeBuilder<Doc<"issues">, IssueIndexes["by_project_feature_created"], 2>
  | IndexRangeBuilder<Doc<"issues">, IssueIndexes["by_project_duplicate_created"], 2>;

// Two disjoint ranges avoid re-reading a large tie at the page boundary,
// including when the issue named by the caller has since been deleted.
async function* ordered(ctx: QueryCtx, { projectId, featureId, duplicateOf, since }: Filter, after?: Position) {
  if (after && since !== undefined && after.createdAt < since) return;
  const range = (bound: (q: DateRange) => IndexRange) => {
    const issues = ctx.db.query("issues");
    if (featureId != null)
      return issues.withIndex("by_project_feature_created", (q) =>
        bound(q.eq("projectId", projectId).eq("featureId", featureId)),
      );
    if (duplicateOf !== undefined)
      return issues.withIndex("by_project_duplicate_created", (q) =>
        bound(q.eq("projectId", projectId).eq("duplicateOf", duplicateOf)),
      );
    return issues.withIndex("by_project_created", (q) => bound(q.eq("projectId", projectId)));
  };
  if (after) yield* range((q) => q.eq("createdAt", after.createdAt).lt("id", after.id)).order("desc");
  yield* range((q) => {
    if (since === undefined) return after ? q.lt("createdAt", after.createdAt) : q;
    const visible = q.gte("createdAt", since);
    return after ? visible.lt("createdAt", after.createdAt) : visible;
  }).order("desc");
}

async function* indexed(ctx: QueryCtx, candidates: Doc<"issueSearch">[], after?: Position) {
  for (const hit of candidates) {
    if (after && (hit.createdAt > after.createdAt || (hit.createdAt === after.createdAt && hit.id >= after.id)))
      continue;
    const row = await ctx.db.get("issues", hit.issue);
    if (row && row.projectId === hit.projectId) yield row;
  }
}

function aggregate(index: NonNullable<Doc<"projects">["issueIndex"]>, filter: Filter) {
  const counts = noStatusCounts();
  let featureCount = 0;
  for (const status of Object.keys(counts) as (keyof typeof counts)[]) {
    if (filter.status?.length && !filter.status.includes(status)) continue;
    if (filter.kind !== "bug") featureCount += index.feature[status];
    counts[status] = filter.kind ? index[filter.kind][status] : index.bug[status] + index.feature[status];
  }
  return { counts, featureCount };
}

/** A page of work, which can have zero matches and still have a continuation.
 * Count requests return only the histogram. The backend follows continuations
 * in separate transactions until the requested list or count is complete. */
export const issuePage = serverQuery({
  args: {
    ...issueFilterArgs,
    countOnly: v.boolean(),
    unmergedOnly: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    after: v.optional(position),
    scan: v.optional(v.boolean()),
  },
  handler: async (ctx, { limit, after, unmergedOnly, countOnly, scan, ...filter }) => {
    const {
      projectId,
      tagId,
      unresolved,
      duplicateOf,
      featureId,
      assigneeId,
      forAgent,
      priority,
      filter: contentFilter,
    } = filter;
    const query = filter.q?.trim();
    const counts = noStatusCounts();
    const rows: IssueDoc[] = [];
    let featureCount = 0;
    let candidates = null;
    if (!scan && (query || countOnly)) {
      const project = await ctx.db
        .query("projects")
        .withIndex("with_id", (q) => q.eq("id", projectId))
        .unique();
      const index = project?.issueIndex;
      if (index?.cursor === null) {
        if (query) {
          candidates = await searchCandidates(ctx.db, projectId, query);
          const since = filter.since;
          if (candidates && since !== undefined) candidates = candidates.filter((hit) => hit.createdAt >= since);
        } else if (
          !after &&
          !unmergedOnly &&
          !forAgent &&
          !unresolved &&
          !priority?.length &&
          contentFilter === undefined &&
          tagId === undefined &&
          duplicateOf === undefined &&
          featureId === undefined &&
          assigneeId === undefined
        ) {
          // The all-time histogram is exact only if nothing falls outside
          // the window. Probe older indexes without a maintained bound.
          const since = filter.since;
          if (
            since === undefined ||
            index.oldest === null ||
            (index.oldest !== undefined && index.oldest >= since) ||
            !(await ctx.db
              .query("issues")
              .withIndex("by_project_created", (q) => q.eq("projectId", projectId).lt("createdAt", since))
              .first())
          ) {
            return { ...aggregate(index, filter), rows, next: null };
          }
        }
      }
    }

    const matches = issueFilter(filter);
    const source = candidates ? indexed(ctx, candidates, after) : ordered(ctx, filter, after);
    let read = 0;
    let bytes = 0;
    for await (const row of source) {
      read++;
      bytes += getDocumentSize(row);
      let match =
        (!unmergedOnly || row.duplicateOf == null) &&
        matches({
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
          crashKey: row.crashKey ?? null,
        });
      if (match && tagId !== undefined) {
        const tag = await ctx.db
          .query("issueTags")
          .withIndex("by_issue_tag", (q) => q.eq("issueId", row.id).eq("tagId", tagId))
          .first();
        if (tag) bytes += getDocumentSize(tag);
        else match = false;
      }
      if (match && unresolved) {
        const thread = await ctx.db
          .query("issueComments")
          .withIndex("by_project_open_issue", (q) =>
            q.eq("projectId", projectId).eq("parentCommentId", null).eq("resolvedAt", null).eq("issueId", row.id),
          )
          .first();
        if (thread) bytes += getDocumentSize(thread);
        else match = false;
      }
      if (match && contentFilter === "failed_delivery") {
        let failed = false;
        for await (const delivery of ctx.db
          .query("deliveries")
          .withIndex("by_issue_destination", (q) => q.eq("issueId", row.id))) {
          bytes += getDocumentSize(delivery);
          if (delivery.status === "failed" && delivery.destinationId !== null) {
            failed = true;
            break;
          }
        }
        if (!failed) match = false;
      }
      if (match) {
        counts[row.status ?? "open"]++;
        if (row.kind === "feature") featureCount++;
        if (!countOnly) {
          rows.push(strip(row));
          if (rows.length === limit) break;
        }
      }
      // Leave room for the project, search entries and the last iteration
      // (up to three more 1 MiB documents). Resume after the last *read*.
      if (read >= 256 || bytes >= 4 * 1024 * 1024) {
        return {
          counts,
          featureCount,
          rows,
          next: { after: { createdAt: row.createdAt, id: row.id }, scan: !candidates },
        };
      }
    }
    return { counts, featureCount, rows, next: null };
  },
});

// Both merged reports and requests attached to a feature can exceed
// one transaction per parent. Count through the matching date index.
export const relatedCounts = serverQuery({
  args: {
    projectId: v.string(),
    ids: v.array(v.string()),
    after: nullable(position),
    since: v.optional(v.number()),
    relation: v.union(v.literal("featureId"), v.literal("duplicateOf")),
  },
  handler: async (ctx, { projectId, ids, after, since, relation }) => {
    const entries: [string, number][] = [];
    let completed = 0;
    let bytes = 0;
    let read = 0;
    for (const id of ids.slice(0, 128)) {
      let count = 0;
      const start = completed === 0 ? (after ?? undefined) : undefined;
      for await (const row of ordered(ctx, { projectId, [relation]: id, since }, start)) {
        count++;
        bytes += getDocumentSize(row);
        if (++read >= 256 || bytes >= 4 * 1024 * 1024) {
          entries.push([id, count]);
          return { entries, completed, after: { createdAt: row.createdAt, id: row.id } };
        }
      }
      if (count) entries.push([id, count]);
      completed++;
    }
    return { entries, completed, after: null };
  },
});

export const featureRecipientPage = serverQuery({
  args: {
    projectId: v.string(),
    featureId: v.string(),
    after: nullable(position),
  },
  handler: async (ctx, { projectId, featureId, after }) => {
    const rows: { id: string; email: string }[] = [];
    let bytes = 0;
    let read = 0;
    for await (const row of ordered(ctx, { projectId, featureId }, after ?? undefined)) {
      const email = row.metadata.identity?.email;
      if (typeof email === "string") {
        rows.push({ id: row.id, email });
      }
      bytes += getDocumentSize(row);
      if (++read >= 256 || bytes >= 4 * 1024 * 1024) {
        return { rows, after: { createdAt: row.createdAt, id: row.id } };
      }
    }
    return { rows, after: null };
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

export const findImportedMany = serverQuery({
  args: {
    projectId: v.string(),
    refs: v.array(v.object({ source: v.string(), importId: v.string() })),
  },
  handler: async (ctx, { projectId, refs }) => {
    const seen = new Set<string>();
    const unique: Array<{ source: string; importId: string }> = [];
    for (const ref of refs) {
      const key = JSON.stringify([ref.source, ref.importId]);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(ref);
    }
    const matches = await Promise.all(
      unique.map(async ({ source, importId }) => {
        const row = await ctx.db
          .query("issues")
          .withIndex("by_project_import", (q) =>
            q.eq("projectId", projectId).eq("importSource", source).eq("importId", importId),
          )
          .first();
        return row ? { id: row.id, source, importId } : null;
      }),
    );
    return matches.filter((match) => match !== null);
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
    assigneeId: v.optional(nullable(v.string())),
    importSource: v.optional(nullable(v.string())),
    importId: v.optional(nullable(v.string())),
    once: v.optional(idempotencyKey),
  },
  handler: async (
    ctx,
    { createdAt, status, priority, closeReason, assigneeId, importSource, importId, once, ...input },
  ) => {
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
      if (used.row) await ctx.db.patch("ingestKeys", used.row._id, { issueId: input.id, createdAt: now });
      else
        await ctx.db.insert("ingestKeys", {
          projectId: input.projectId,
          key: once.key,
          issueId: input.id,
          createdAt: now,
        });
    }
    const row: IssueDoc = {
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
      assigneeId: assigneeId ?? null,
      embedding: null,
    };
    const issue = await ctx.db.insert("issues", row);
    const { issueIndex } = project;
    if (issueIndex) await indexIssue(ctx.db, issueIndex, issue, row);
    if (row.importSource == null && isCountedByUsageIndex(project.usageIndex, row.createdAt, row.id)) {
      await adjustUsageBucket(ctx.db, row.projectId, row.createdAt, 1);
    }
    await ctx.db.patch("projects", project._id, {
      issueIndex,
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
    if (text !== undefined) {
      const entry = await searchEntry(ctx.db, row._id);
      if (entry) {
        const updated = kind === "audio" ? { ...row, audioTranscript: text } : { ...row, videoTranscript: text };
        await ctx.db.patch("issueSearch", entry._id, { terms: searchTermsForIssue(updated) });
      }
    }
    await ctx.db.patch(
      "issues",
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
    await ctx.db.patch("issues", row._id, { cropKey });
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
        await ctx.db.patch("issues", row._id, { resolutionEmailSentAt: release ? null : at });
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
    await ctx.db.patch(
      "issues",
      row._id,
      kind === "receipt" ? { receiptEmailSentAt: at } : { resolutionEmailSentAt: at },
    );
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
    // Accumulate a bulk change once per project. During backfill only
    // issues with a search entry have contributed to the partial counts.
    const projects = new Map<string, Doc<"projects">>();
    for (const { row, patchValues } of planned) {
      if ((row.status ?? "open") === patchValues.status) continue;
      const project =
        projects.get(row.projectId) ??
        (await ctx.db
          .query("projects")
          .withIndex("with_id", (q) => q.eq("id", row.projectId))
          .unique());
      if (!project?.issueIndex) continue;
      if (project.issueIndex.cursor !== null && !(await searchEntry(ctx.db, row._id))) continue;
      changeCount(project.issueIndex, row, -1);
      changeCount(project.issueIndex, { ...row, status: patchValues.status }, 1);
      projects.set(row.projectId, project);
    }
    await Promise.all([
      ...Array.from(projects.values(), (project) =>
        ctx.db.patch("projects", project._id, { issueIndex: project.issueIndex }),
      ),
      ...planned.map(({ row, patchValues }) => ctx.db.patch("issues", row._id, patchValues)),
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
    if (row) await ctx.db.patch("issues", row._id, { embedding });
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

export const recordEvents = serverMutation({
  args: {
    issueId: v.string(),
    actorId: nullable(v.string()),
    events: v.array(
      v.object({
        kind: issueEventKind,
        from: nullable(v.string()),
        to: nullable(v.string()),
        ruleName: v.optional(nullable(v.string())),
      }),
    ),
  },
  handler: async (ctx, { issueId, actorId, events }) => {
    const now = Date.now();
    for (const event of events) {
      await ctx.db.insert("issueEvents", {
        id: crypto.randomUUID(),
        issueId,
        actorId,
        kind: event.kind,
        from: event.from,
        to: event.to,
        ...(event.ruleName != null && { ruleName: event.ruleName }),
        createdAt: now,
      });
    }
  },
});

export const listTriageRules = serverQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db
      .query("triageRules")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    rows.sort((a, b) => a.position - b.position || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return rows.map(strip);
  },
});

export const getTriageRule = serverQuery({
  args: { projectId: v.string(), ruleId: v.string() },
  handler: async (ctx, { projectId, ruleId }) => {
    const row = await ctx.db
      .query("triageRules")
      .withIndex("with_id", (q) => q.eq("id", ruleId))
      .unique();
    if (!row || row.projectId !== projectId) return null;
    return strip(row);
  },
});

export const createTriageRule = serverMutation({
  args: {
    projectId: v.string(),
    name: v.string(),
    enabled: v.boolean(),
    conditions: v.array(triageRuleCondition),
    actions: triageRuleActions,
    delivery: triageRuleDelivery,
    stopOnMatch: v.boolean(),
  },
  handler: async (ctx, input) => {
    const existing = await ctx.db
      .query("triageRules")
      .withIndex("by_project", (q) => q.eq("projectId", input.projectId))
      .collect();
    const maxPosition = existing.reduce((max, r) => Math.max(max, r.position), -1);
    const now = Date.now();
    const doc = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      name: input.name,
      enabled: input.enabled,
      position: maxPosition + 1,
      conditions: input.conditions,
      actions: input.actions,
      delivery: input.delivery,
      stopOnMatch: input.stopOnMatch,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert("triageRules", doc);
    return doc;
  },
});

export const updateTriageRule = serverMutation({
  args: {
    projectId: v.string(),
    ruleId: v.string(),
    name: v.optional(v.string()),
    enabled: v.optional(v.boolean()),
    conditions: v.optional(v.array(triageRuleCondition)),
    actions: v.optional(triageRuleActions),
    delivery: v.optional(triageRuleDelivery),
    stopOnMatch: v.optional(v.boolean()),
  },
  handler: async (ctx, { projectId, ruleId, ...patch }) => {
    const row = await ctx.db
      .query("triageRules")
      .withIndex("with_id", (q) => q.eq("id", ruleId))
      .unique();
    if (!row || row.projectId !== projectId) return null;
    await ctx.db.patch("triageRules", row._id, {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.enabled !== undefined && { enabled: patch.enabled }),
      ...(patch.conditions !== undefined && { conditions: patch.conditions }),
      ...(patch.actions !== undefined && { actions: patch.actions }),
      ...(patch.delivery !== undefined && { delivery: patch.delivery }),
      ...(patch.stopOnMatch !== undefined && { stopOnMatch: patch.stopOnMatch }),
      updatedAt: Date.now(),
    });
    const updated = await ctx.db.get("triageRules", row._id);
    return updated && strip(updated);
  },
});

export const deleteTriageRule = serverMutation({
  args: { projectId: v.string(), ruleId: v.string() },
  handler: async (ctx, { projectId, ruleId }) => {
    const row = await ctx.db
      .query("triageRules")
      .withIndex("with_id", (q) => q.eq("id", ruleId))
      .unique();
    if (!row || row.projectId !== projectId) return false;
    await ctx.db.delete("triageRules", row._id);
    return true;
  },
});

export const reorderTriageRules = serverMutation({
  args: { projectId: v.string(), ruleIds: v.array(v.string()) },
  handler: async (ctx, { projectId, ruleIds }) => {
    const existing = await ctx.db
      .query("triageRules")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    const byId = new Map(existing.map((r) => [r.id, r]));
    const now = Date.now();
    for (const [i, id] of ruleIds.entries()) {
      const row = byId.get(id);
      if (row) {
        await ctx.db.patch("triageRules", row._id, { position: i, updatedAt: now });
      }
    }
    const updated = await ctx.db
      .query("triageRules")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    updated.sort((a, b) => a.position - b.position || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return updated.map(strip);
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
    if (row) await ctx.db.patch("issues", row._id, { featureId });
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
    await Promise.all(rows.filter((row) => row !== null).map((row) => ctx.db.patch("issues", row._id, { featureId })));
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
      for (const delivery of deliveries) await ctx.db.delete("deliveries", delivery._id);
      const events = await ctx.db
        .query("issueEvents")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const event of events) await ctx.db.delete("issueEvents", event._id);
      const shares = await ctx.db
        .query("issueShares")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const share of shares) await ctx.db.delete("issueShares", share._id);
      const tags = await ctx.db
        .query("issueTags")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const tag of tags) await ctx.db.delete("issueTags", tag._id);
      const comments = await ctx.db
        .query("issueComments")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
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
        const syncs = await ctx.db
          .query("issueCommentSyncs")
          .withIndex("by_comment", (q) => q.eq("commentId", comment.id))
          .collect();
        for (const s of syncs) await ctx.db.delete("issueCommentSyncs", s._id);
        await ctx.db.delete("issueComments", comment._id);
      }
      const ingestKeyRows = await ctx.db
        .query("ingestKeys")
        .withIndex("by_issue", (q) => q.eq("issueId", id))
        .collect();
      for (const keyRow of ingestKeyRows) await ctx.db.delete("ingestKeys", keyRow._id);
      await clearDuplicatesOf(ctx.db, id);
      const indexed = await deleteSearchEntry(ctx.db, issue._id);
      await ctx.db.delete("issues", issue._id);
      removed++;

      const project = await ctx.db
        .query("projects")
        .withIndex("with_id", (q) => q.eq("id", issue.projectId))
        .unique();
      if (project) {
        const { issueIndex } = project;
        if (indexed && issueIndex) changeCount(issueIndex, issue, -1);
        if (issue.importSource == null && isCountedByUsageIndex(project.usageIndex, issue.createdAt, issue.id)) {
          await adjustUsageBucket(ctx.db, issue.projectId, issue.createdAt, -1);
        }
        await ctx.db.patch("projects", project._id, {
          issueIndex,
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

/** Bounded page of lean analytics rows for a project's `[minCreatedAt, maxCreatedAt]`
 *  window, scanned via `by_project_created` so large projects stay within Convex
 *  document and byte limits. */
export const analyticsPage = serverQuery({
  args: {
    projectId: v.string(),
    minCreatedAt: v.number(),
    maxCreatedAt: v.number(),
    kind: v.optional(issueKind),
    after: v.optional(v.object({ createdAt: v.number(), id: v.string() })),
    includeTags: v.optional(v.boolean()),
  },
  handler: async (ctx, { projectId, minCreatedAt, maxCreatedAt, kind, after, includeTags }) => {
    const projectTags = includeTags
      ? (
          await ctx.db
            .query("projectTags")
            .withIndex("by_project", (q) => q.eq("projectId", projectId))
            .collect()
        ).map((t) => ({ id: t.id, name: t.name, slug: t.slug }))
      : [];

    const rows: Array<{
      id: string;
      createdAt: number;
      status: "new" | "open" | "in_progress" | "resolved" | "closed";
      priority: "urgent" | "high" | "medium" | "low" | "none";
      kind: "bug" | "feature";
      statusChangedAt: number | null;
      assigneeId: string | null;
      url: string;
      platform: string | null;
      source: string | null;
      tagIds: string[];
    }> = [];

    let read = 0;
    let bytes = 0;
    // No id sorts at or after "\uffff", so the first page starts at the newest
    // report made by `maxCreatedAt`.
    for await (const row of ordered(
      ctx,
      { projectId, since: minCreatedAt },
      after ?? { createdAt: maxCreatedAt, id: "\uffff" },
    )) {
      read++;
      bytes += getDocumentSize(row);
      const rowKind = row.kind ?? "bug";
      if (kind === undefined || rowKind === kind) {
        const tagLinks = await ctx.db
          .query("issueTags")
          .withIndex("by_issue", (q) => q.eq("issueId", row.id))
          .collect();
        for (const link of tagLinks) bytes += getDocumentSize(link);
        rows.push({
          id: row.id,
          createdAt: row.createdAt,
          status: row.status ?? "open",
          priority: row.priority ?? "none",
          kind: rowKind,
          statusChangedAt: row.statusChangedAt ?? null,
          assigneeId: row.assigneeId ?? null,
          url: row.metadata.url,
          platform: row.metadata.platform ?? null,
          source: row.metadata.source ?? null,
          tagIds: tagLinks.map((l) => l.tagId),
        });
      }
      if (read >= 256 || bytes >= 4 * 1024 * 1024) {
        return {
          rows,
          projectTags,
          next: { createdAt: row.createdAt, id: row.id },
        };
      }
    }

    return { rows, projectTags, next: null };
  },
});
