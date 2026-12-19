import { Hono, type Context } from "hono";
import { z } from "zod";
import type { IssueStatus, IssueTriagePatch, SimilarIssue } from "@tellfix/shared";

import { commentMentionEmail } from "../email/templates/comment-mention.ts";
import { deliverIssue, takesNewReports } from "../integrations/dispatch.ts";
import { pushStatusEverywhere } from "../integrations/syncs.ts";
import { sendIssueStatusEvents } from "../integrations/webhook-events.ts";
import { issueAccess, issuesAccess } from "../lib/access.ts";
import { runInBackground } from "../runtime/background.ts";
import { type CommentAuthorProfile, toDelivery, toIssue, toIssueComment, toIssueEvent } from "../lib/serialize.ts";
import { CANDIDATE_LIMIT, findSimilar, OPEN_STATUSES } from "../lib/similarity.ts";
import { atLeast } from "../lib/teams.ts";
import { MAX_ISSUE_TAGS, MAX_TAG_LENGTH, normalizeTags, triageError } from "../store/issue-triage.ts";
import { requireModule } from "../store/modules.ts";
import type { Deps } from "../deps.ts";
import type { IssueCommentRecord, IssueRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

const featureLink = z.object({ featureId: z.string().min(1).nullable() });

/** A manual send or retry; `provider` resends to that provider's
 *  destinations only, `destinationId` to that one (one webhook of several). */
const sendSchema = z
  .object({
    provider: z
      .enum(["github", "azure-devops", "slack", "linear", "jira", "webhook", "teams", "discord", "shortcut", "gitlab", "clickup", "trello"])
      .optional(),
    destinationId: z.string().min(1).optional(),
  })
  .nullable();

const tagSchema = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(
    z
      .string()
      .min(1, "Tag cannot be empty")
      .max(MAX_TAG_LENGTH, `Tags must be at most ${MAX_TAG_LENGTH} characters`)
      .regex(/^[a-z0-9-]+$/, "Tags must contain only lowercase letters, numbers, and hyphens"),
  );

const triageSchema = z
  .object({
    status: z.enum(["new", "open", "in_progress", "resolved", "closed"]).optional(),
    priority: z.enum(["none", "low", "medium", "high", "urgent"]).optional(),
    closeReason: z.enum(["wont_fix", "duplicate", "not_reproducible", "spam"]).nullable().optional(),
    /** Merge into this report: closes as a duplicate pointing there. */
    duplicateOf: z.string().min(1).nullable().optional(),
    assigneeId: z.string().min(1).nullable().optional(),
    tags: z
      .array(tagSchema)
      .transform((tags) => normalizeTags(tags))
      .refine((tags) => tags.length <= MAX_ISSUE_TAGS, {
        message: `At most ${MAX_ISSUE_TAGS} tags are allowed`,
      })
      .optional(),
  })
  .refine(
    (p) =>
      p.status !== undefined ||
      p.priority !== undefined ||
      p.closeReason !== undefined ||
      p.duplicateOf !== undefined ||
      p.assigneeId !== undefined ||
      p.tags !== undefined,
    { message: "nothing to update" },
  );

const MAX_COMMENT_LENGTH = 4000;

const commentSchema = z.object({
  body: z.string().trim().min(1, "Comment cannot be empty").max(MAX_COMMENT_LENGTH),
  mentions: z.array(z.string().min(1)).max(50).optional(),
});

/** Validates that a non-null `assigneeId` belongs to every owning team. */
async function validateAssignee(
  c: Context<AppEnv>,
  teamIds: readonly string[],
  assigneeId: string | null | undefined,
): Promise<Response | null> {
  if (typeof assigneeId !== "string") return null;
  const { teams } = c.get("store");
  if (!teams) return null;
  for (const teamId of new Set(teamIds)) {
    const member = await teams.membership(teamId, assigneeId);
    if (!member) {
      return c.json({ error: "Assignee must be a member of the project's team" }, 400);
    }
  }
  return null;
}

function reportTitle(issue: IssueRecord): string {
  const text = issue.text?.trim();
  if (text) return text.length > 100 ? `${text.slice(0, 99).trimEnd()}…` : text;
  return issue.metadata.title?.trim() || issue.metadata.url || "Untitled report";
}

async function resolveCommentAuthors(
  store: Deps["store"],
  comments: readonly IssueCommentRecord[],
): Promise<Map<string, CommentAuthorProfile>> {
  const adapter = requireModule(store, "auth").adapter();
  const authors = new Map<string, CommentAuthorProfile>();
  for (const authorId of new Set(comments.map((cm) => cm.authorId))) {
    if (!authorId) continue;
    const user = await adapter.getUser?.(authorId);
    if (user) {
      authors.set(authorId, { name: user.name, email: user.email, image: user.image });
    }
  }
  return authors;
}

/** Keeps only deduplicated user ids who belong to the project's owning team. */
async function filterTeamMentions(
  store: Deps["store"],
  teamId: string,
  mentions: readonly string[] | undefined,
): Promise<string[]> {
  if (!mentions || mentions.length === 0) return [];
  const unique = [...new Set(mentions)];
  if (!store.teams) return unique;
  const valid: string[] = [];
  for (const uid of unique) {
    if (await store.teams.membership(teamId, uid)) valid.push(uid);
  }
  return valid;
}

/** Emails mentioned teammates (excluding the comment author) in the background. */
async function notifyMentionedMembers(
  deps: Deps,
  input: {
    issue: IssueRecord;
    authorId: string;
    authorName: string | null;
    body: string;
    mentionedIds: readonly string[];
  },
): Promise<void> {
  const recipients = input.mentionedIds.filter((id) => id !== input.authorId);
  if (recipients.length === 0) return;
  const adapter = deps.store.auth?.adapter();
  if (!adapter?.getUser) return;
  const url = `${deps.options.dashboardOrigin}/projects/${input.issue.projectId}/issues/${input.issue.id}`;
  const rendered = commentMentionEmail({
    author: input.authorName,
    reportTitle: reportTitle(input.issue),
    body: input.body,
    url,
  });
  await Promise.all(
    recipients.map(async (uid) => {
      try {
        const user = await adapter.getUser?.(uid);
        if (!user?.email) return;
        await deps.emailer.send({
          to: user.email,
          ...rendered,
          ...(deps.options.replyTo ? { replyTo: deps.options.replyTo } : {}),
        });
      } catch (err) {
        console.error("[issues] sending comment mention email failed:", err);
      }
    }),
  );
}

/** How far a chain of merges is followed to the report at its end. */
const MAX_MERGE_HOPS = 10;

/**
 * The patch to apply when merging `issues` into `patch.duplicateOf`: the
 * report merged into must be in the same project, and when it was itself
 * merged into another, the patch points at the end of that chain instead,
 * so every duplicate names the report still open. A 4xx response when the
 * merge can't happen; the patch unchanged when it isn't a merge.
 */
async function mergeTarget(
  c: Context<AppEnv>,
  issues: readonly IssueRecord[],
  patch: IssueTriagePatch,
): Promise<IssueTriagePatch | Response> {
  if (typeof patch.duplicateOf !== "string") return patch;
  const merged = new Set(issues.map((i) => i.id));
  let target = await issueAccess(c, patch.duplicateOf);
  for (let hop = 0; hop < MAX_MERGE_HOPS && !(target instanceof Response) && target.issue.duplicateOf; hop++) {
    target = await issueAccess(c, target.issue.duplicateOf);
  }
  if (target instanceof Response) return c.json({ error: "The report to merge into was not found" }, 404);
  const into = target.issue;
  if (issues.some((i) => i.projectId !== into.projectId)) {
    return c.json({ error: "Reports merge only within their project" }, 400);
  }
  if (merged.has(into.id)) {
    const error =
      into.id === patch.duplicateOf
        ? "A report can't be merged into itself"
        : "That report was merged into this one: reopen it before merging the other way";
    return c.json({ error }, 400);
  }
  return { ...patch, duplicateOf: into.id };
}

/** Bulk edits: one patch for up to 100 issues. */
const bulkSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100),
  patch: triageSchema,
});

/** Reading an issue: the core. Its deliveries come along when the store keeps them. */
export const issuesRoute = new Hono<AppEnv>()
  .get("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const { store, storage } = c.get("deps");
    const sent = store.integrations ? await store.integrations.listDeliveries(access.issue.id) : undefined;
    return c.json(await toIssue(access.issue, storage, sent, access.project.sentryOrg));
  })
  // The open reports that look like the same problem, most alike first
  // (lib/similarity.ts), among the project's newest open ones. Only a
  // suggestion: merging is a triage change someone makes.
  .get("/:id/similar", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const { store, storage } = c.get("deps");
    const candidates = await store.issues.listForProject(access.issue.projectId, {
      status: OPEN_STATUSES,
      kind: access.issue.kind,
      limit: CANDIDATE_LIMIT,
    });
    const found = findSimilar(access.issue, candidates);
    const org = access.project.sentryOrg;
    const similar: SimilarIssue[] = await Promise.all(
      found.map(async ({ row, score, reasons }) => ({
        issue: await toIssue(row, storage, undefined, org),
        score,
        reasons,
      })),
    );
    return c.json(similar);
  });

/** Triage: status, priority and close reason, one issue or many, and the
 *  activity log. Mounted with the triage module. */
export const triageRoute = new Hono<AppEnv>()
  .patch("/:id", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = triageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const error = triageError(access.issue, parsed.data);
    if (error) return c.json({ error }, 400);
    const assigneeErr = await validateAssignee(c, [access.project.teamId], parsed.data.assigneeId);
    if (assigneeErr) return assigneeErr;
    const patch = await mergeTarget(c, [access.issue], parsed.data);
    if (patch instanceof Response) return patch;
    const triage = requireModule(c.get("store"), "triage");
    const [row] = await triage.apply([access.issue.id], patch, access.uid);
    if (!row) return c.json({ error: "Not found" }, 404);
    const deps = c.get("deps");
    runInBackground(c, pushStatusEverywhere(deps, access.issue.status, row));
    runInBackground(
      c,
      sendIssueStatusEvents(deps, [{ from: access.issue.status, issue: row }], { type: "user", id: access.uid }),
    );
    return c.json(await toIssue(row, deps.storage, undefined, access.project.sentryOrg));
  })
  .patch("/", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const parsed = bulkSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const { ids } = parsed.data;
    // Check every id before changing any; the store then writes them all in
    // one transaction, so the edit is all or nothing.
    const unique = [...new Set(ids)];
    const access = await issuesAccess(c, unique);
    if (access instanceof Response) return access;
    const before = new Map<string, IssueStatus>();
    const sentryOrgs = new Map<string, string | null>();
    const found: IssueRecord[] = [];
    for (const id of unique) {
      const issue = access.issues.get(id);
      if (!issue) return c.json({ error: "Not found" }, 404);
      const error = triageError(issue, parsed.data.patch);
      if (error) return c.json({ error, id }, 400);
      before.set(id, issue.status);
      sentryOrgs.set(id, access.projects.get(issue.projectId)?.sentryOrg ?? null);
      found.push(issue);
    }
    const teamIds = [...access.projects.values()].map((p) => p.teamId);
    const assigneeErr = await validateAssignee(c, teamIds, parsed.data.patch.assigneeId);
    if (assigneeErr) return assigneeErr;
    const patch = await mergeTarget(c, found, parsed.data.patch);
    if (patch instanceof Response) return patch;
    const updated = await requireModule(c.get("store"), "triage").apply(unique, patch, access.uid);
    const deps = c.get("deps");
    runInBackground(
      c,
      Promise.all(updated.map((row) => pushStatusEverywhere(deps, before.get(row.id) ?? row.status, row))),
    );
    runInBackground(
      c,
      sendIssueStatusEvents(
        deps,
        updated.map((row) => ({ from: before.get(row.id) ?? row.status, issue: row })),
        { type: "user", id: uid },
      ),
    );
    return c.json(
      await Promise.all(updated.map((row) => toIssue(row, deps.storage, undefined, sentryOrgs.get(row.id)))),
    );
  })
  .get("/:id/activity", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const events = await requireModule(store, "triage").listEvents(access.issue.id);
    const adapter = requireModule(store, "auth").adapter();
    const names = new Map<string, string>();
    for (const actorId of new Set(events.map((e) => e.actorId))) {
      if (!actorId) continue;
      const user = await adapter.getUser?.(actorId);
      const name = user?.name ?? user?.email;
      if (name) names.set(actorId, name);
    }
    return c.json(events.map((e) => toIssueEvent(e, names)));
  })
  .get("/:id/comments", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const comments = await requireModule(store, "triage").listComments(access.issue.id);
    const authors = await resolveCommentAuthors(store, comments);
    return c.json(comments.map((cm) => toIssueComment(cm, authors)));
  })
  .post("/:id/comments", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = commentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const deps = c.get("deps");
    const store = c.get("store");
    const mentions = await filterTeamMentions(store, access.project.teamId, parsed.data.mentions);
    const comment = await requireModule(store, "triage").createComment({
      issueId: access.issue.id,
      authorId: access.uid,
      body: parsed.data.body,
      mentions,
    });
    const authors = await resolveCommentAuthors(store, [comment]);
    const author = authors.get(access.uid);
    const authorName = author?.name?.trim() || author?.email || null;
    runInBackground(
      c,
      notifyMentionedMembers(deps, {
        issue: access.issue,
        authorId: access.uid,
        authorName,
        body: comment.body,
        mentionedIds: mentions,
      }),
    );
    return c.json(toIssueComment(comment, authors), 201);
  })
  .patch("/:id/comments/:commentId", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = commentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const deps = c.get("deps");
    const store = c.get("store");
    const triage = requireModule(store, "triage");
    const existing = await triage.getComment(c.req.param("commentId"));
    if (!existing || existing.issueId !== access.issue.id) return c.json({ error: "Not found" }, 404);
    if (existing.authorId !== access.uid) {
      return c.json({ error: "Only the comment author can edit this comment" }, 403);
    }
    const mentions = await filterTeamMentions(store, access.project.teamId, parsed.data.mentions);
    const updated = await triage.updateComment(existing.id, {
      body: parsed.data.body,
      mentions,
      editedAt: new Date(),
    });
    if (!updated) return c.json({ error: "Not found" }, 404);
    const authors = await resolveCommentAuthors(store, [updated]);
    const prevMentions = new Set(existing.mentions);
    const newlyMentioned = mentions.filter((uid) => !prevMentions.has(uid));
    if (newlyMentioned.length > 0) {
      const author = authors.get(access.uid);
      const authorName = author?.name?.trim() || author?.email || null;
      runInBackground(
        c,
        notifyMentionedMembers(deps, {
          issue: access.issue,
          authorId: access.uid,
          authorName,
          body: updated.body,
          mentionedIds: newlyMentioned,
        }),
      );
    }
    return c.json(toIssueComment(updated, authors));
  })
  .delete("/:id/comments/:commentId", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const triage = requireModule(c.get("store"), "triage");
    const existing = await triage.getComment(c.req.param("commentId"));
    if (!existing || existing.issueId !== access.issue.id) return c.json({ error: "Not found" }, 404);
    if (existing.authorId !== access.uid && !atLeast(access.role, "admin")) {
      return c.json({ error: "Only the comment author or a team admin can delete this comment" }, 403);
    }
    await triage.deleteComment(existing.id);
    return c.json({ ok: true });
  });

/** Attach a feature request to one of its project's features, or send it
 *  back to waiting with { featureId: null }. Mounted with the features module. */
export const issueFeatureRoute = new Hono<AppEnv>().put("/:id/feature", async (c) => {
  const parsed = featureLink.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  const access = await issueAccess(c, c.req.param("id"));
  if (access instanceof Response) return access;
  const { issue } = access;
  const store = c.get("store");
  const features = requireModule(store, "features");
  if (issue.kind !== "feature") return c.json({ error: "Only a feature request joins a feature" }, 400);
  const { featureId } = parsed.data;
  if (featureId !== null) {
    const feature = await features.get(featureId);
    if (!feature || feature.projectId !== issue.projectId) {
      return c.json({ error: "Feature not found" }, 404);
    }
  }
  await features.attach(issue.id, featureId);
  const row = await store.issues.get(issue.id);
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(await toIssue(row, c.get("deps").storage));
});

/** Send an issue to its destinations now, and answer with every delivery of
 *  the issue, not just the ones sent now. 409 when nothing was sent because
 *  each delivery asked for is already being sent (`claimDelivery`): a double
 *  click, or two people at once. Mounted with the integrations module. */
export const issueDeliveriesRoute = new Hono<AppEnv>().post("/:id/deliveries", async (c) => {
  const parsed = sendSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  const access = await issueAccess(c, c.req.param("id"));
  if (access instanceof Response) return access;
  const integrations = requireModule(c.get("store"), "integrations");
  const provider = parsed.data?.provider;
  const destinationId = parsed.data?.destinationId;
  // A delivery outlives its destination, so check what is configured, not what was sent.
  // A webhook that only takes status changes isn't sent reports, by hand either.
  const targets = (await integrations.deliveryTargets(access.issue.projectId, { includePaused: true })).filter(
    (t) =>
      (!provider || t.destination.provider === provider) &&
      (!destinationId || t.destination.id === destinationId) &&
      takesNewReports(t.destination),
  );
  if (targets.length === 0) return c.json({ error: "No destination configured" }, 409);
  const attempted = await deliverIssue(c.get("deps"), access.issue.id, { force: true, provider, destinationId });
  const deliveries = await integrations.listDeliveries(access.issue.id);
  const asked = new Set(targets.map((t) => t.destination.id));
  const inFlight = deliveries.filter((d) => d.status === "pending" && d.destinationId !== null && asked.has(d.destinationId));
  if (attempted.length === 0 && inFlight.length > 0) {
    return c.json({ error: "This report is already being sent. Try again in a moment.", code: "delivery_in_flight" }, 409);
  }
  return c.json(deliveries.map(toDelivery));
});
