import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { Feature, FeatureDetail, PublicFeatureComment, TeamRole } from "@tellfix/shared";

import { sendFeatureStatusEvent } from "../integrations/webhook-events.ts";
import { projectAccess, inHistory } from "../lib/access.ts";
import { withoutMemberEmails } from "../lib/collaboration.ts";
import { readCursor, writeCursor } from "../lib/cursor.ts";
import { sendFeatureShippedEmails } from "../lib/lifecycle-emails.ts";
import { atLeast } from "../lib/teams.ts";
import { toFeature, toFeatureRequest, toPublicFeatureComment } from "../lib/serialize.ts";
import { runInBackground } from "../runtime/background.ts";
import { requireModule } from "../store/modules.ts";
import type { FeatureRecord, FeatureStore, IssueStore, ProjectRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { loadTeamDisplayNames } from "./shares.ts";

// A project's features: the things its users want built, each collecting the
// feature-request issues filed through the widget. Mounted under /api, so
// these paths read /api/projects/:projectId/features and /api/features/:id.
// Mounted with the features module.

const status = z.enum(["under_review", "planned", "in_progress", "shipped", "declined"]);
const title = z.string().trim().min(1).max(200);
// An empty description is no description.
const description = z
  .string()
  .trim()
  .max(5000)
  .transform((d) => d || null);

const createSchema = z.object({
  title,
  description: description.optional(),
  status: status.optional(),
  isPublic: z.boolean().optional(),
  /** Feature requests to attach straight away, e.g. the one it was made from. */
  requestIds: z.array(z.string().min(1)).max(100).optional(),
});

const updateSchema = z
  .object({
    title: title.optional(),
    description: description.nullable().optional(),
    status: status.optional(),
    isPublic: z.boolean().optional(),
  })
  .refine(
    (b) => b.title !== undefined || b.description !== undefined || b.status !== undefined || b.isPublic !== undefined,
    { message: "nothing to update" },
  );

const mergeSchema = z.object({ into: z.string().min(1) });

const featureCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  parentCommentId: z.string().min(1).nullable().optional(),
});

const DEFAULT_REQUESTS_LIMIT = 50;
const MAX_REQUESTS_LIMIT = 100;

const detailQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_REQUESTS_LIMIT).optional(),
  cursor: z
    .string()
    .max(200)
    .transform((s, ctx) => {
      const cursor = readCursor(s);
      if (!cursor || cursor.priorityRank !== undefined) {
        ctx.addIssue({ code: "custom", message: "not a cursor this API gave" });
        return z.NEVER;
      }
      return cursor;
    })
    .optional(),
});

/** The feature and its project, if the caller is a member of its project's
 *  Team. Otherwise the response to send, as `projectAccess` decides it. */
async function featureAccess(
  c: Context<AppEnv>,
  id: string,
): Promise<{ feature: FeatureRecord; project: ProjectRecord; role: TeamRole; since?: number } | Response> {
  const feature = await requireModule(c.get("store"), "features").get(id);
  if (!feature) return c.json({ error: "Not found" }, 404);
  const access = await projectAccess(c, feature.projectId, "member");
  return access instanceof Response
    ? access
    : { feature, project: access.project, role: access.role, since: access.benefits.since };
}

/** What a feature shows the public is an admin's to decide, as the portal
 *  itself is: the response to send someone else who tries, or null. Anyone in
 *  the Team may still reword a public feature or merge into it; a merge keeps
 *  the target's words and whether it is public, so it publishes nothing. */
function refusePublishing(c: Context<AppEnv>, role: TeamRole): Response | null {
  if (atLeast(role, "admin")) return null;
  return c.json({ error: "Only team admins can change whether a feature is public" }, 403);
}

/** The feature as the API shows it, with its current request and vote counts. */
async function present(
  issues: IssueStore,
  features: FeatureStore,
  feature: FeatureRecord,
  since?: number,
): Promise<Feature> {
  const [requestCount, voteCount] = await Promise.all([
    issues.countForProject(feature.projectId, { featureId: feature.id, since }),
    features.countVotes(feature.id),
  ]);
  return toFeature(feature, requestCount, voteCount);
}

export const featuresRoute = new Hono<AppEnv>()
  .get("/projects/:projectId/features", async (c) => {
    const access = await projectAccess(c, c.req.param("projectId"), "member");
    if (access instanceof Response) return access;
    const rows = await requireModule(c.get("store"), "features").listForProject(
      access.project.id,
      access.benefits.since,
    );
    return c.json(rows.map((r) => toFeature(r, r.requestCount, r.voteCount)));
  })
  .post("/projects/:projectId/features", async (c) => {
    const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await projectAccess(c, c.req.param("projectId"), "member");
    if (access instanceof Response) return access;
    const refused = parsed.data.isPublic ? refusePublishing(c, access.role) : null;
    if (refused) return refused;
    const { project } = access;
    const store = c.get("store");
    const features = requireModule(store, "features");

    // Check every request before creating anything, so a bad id leaves no
    // half-made feature behind.
    const requestIds = [...new Set(parsed.data.requestIds ?? [])];
    if (requestIds.length > 0) {
      const issues = await store.issues.getMany(requestIds);
      if (
        issues.length !== requestIds.length ||
        issues.some(
          (issue) =>
            issue.projectId !== project.id || issue.kind !== "feature" || !inHistory(issue, access.benefits.since),
        )
      ) {
        return c.json({ error: "Not a feature request in this project" }, 400);
      }
    }

    const feature = await features.create({
      projectId: project.id,
      title: parsed.data.title,
      description: parsed.data.description ?? null,
      status: parsed.data.status,
      isPublic: parsed.data.isPublic,
    });
    if (requestIds.length === 0) return c.json(toFeature(feature, 0, 0), 201);
    await features.attachMany(requestIds, feature.id);
    // Counted, not assumed: a request deleted since the check isn't attached.
    return c.json(await present(store.issues, features, feature, access.benefits.since), 201);
  })
  .get("/features/:id", async (c) => {
    const query = detailQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const limit = query.data.limit ?? DEFAULT_REQUESTS_LIMIT;
    const cursor = query.data.cursor;
    const store = c.get("store");
    const features = requireModule(store, "features");
    const access = await featureAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const { feature } = access;
    const [read, requestCount, voteCount] = await Promise.all([
      store.issues.listFeatureRequests(feature.projectId, {
        featureId: feature.id,
        since: access.since,
        limit: limit + 1,
        ...(cursor && { after: cursor }),
      }),
      store.issues.countForProject(feature.projectId, { featureId: feature.id, since: access.since }),
      features.countVotes(feature.id),
    ]);
    const more = read.length > limit;
    const rows = more ? read.slice(0, limit) : read;
    const last = rows.at(-1);
    const detail: FeatureDetail = {
      ...toFeature(feature, Math.max(rows.length, requestCount), voteCount),
      requests: rows.map(toFeatureRequest),
      ...(more && last && { nextCursor: writeCursor(last) }),
    };
    return c.json(detail);
  })
  .patch("/features/:id", async (c) => {
    const parsed = updateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const store = c.get("store");
    const features = requireModule(store, "features");
    const access = await featureAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const refused = parsed.data.isPublic !== undefined ? refusePublishing(c, access.role) : null;
    if (refused) return refused;
    const { feature, project } = access;
    const updated = await features.update(feature.id, parsed.data);
    if (!updated) return c.json({ error: "Not found" }, 404);
    const shown = await present(store.issues, features, updated, access.since);
    if (updated.status !== feature.status) {
      const deps = c.get("deps");
      const uid = c.get("authUser").token?.sub ?? null;
      runInBackground(c, sendFeatureStatusEvent(deps, feature.status, shown, { type: "user", id: uid }));
      if (feature.status !== "shipped" && updated.status === "shipped") {
        runInBackground(c, sendFeatureShippedEmails(deps, project, updated));
      }
    }
    return c.json(shown);
  })
  .delete("/features/:id", async (c) => {
    const access = await featureAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    await requireModule(c.get("store"), "features").delete(access.feature.id);
    return c.json({ ok: true });
  })
  .post("/features/:id/merge", async (c) => {
    const parsed = mergeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const store = c.get("store");
    const features = requireModule(store, "features");
    const fromAccess = await featureAccess(c, c.req.param("id"));
    if (fromAccess instanceof Response) return fromAccess;
    const intoAccess = await featureAccess(c, parsed.data.into);
    if (intoAccess instanceof Response) return intoAccess;
    const from = fromAccess.feature;
    const into = intoAccess.feature;
    if (from.id === into.id || from.projectId !== into.projectId) {
      return c.json({ error: "Can only merge two features of the same project" }, 400);
    }
    await features.merge(from.id, into.id);
    const merged = await features.get(into.id);
    if (!merged) return c.json({ error: "Not found" }, 404);
    return c.json(await present(store.issues, features, merged, intoAccess.since));
  })
  .get("/features/:id/comments", async (c) => {
    const access = await featureAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const rows = await requireModule(store, "features").listComments(access.feature.id);
    const teamNames = await loadTeamDisplayNames(
      store,
      access.project.teamId,
      rows.map((r) => r.authorId),
    );
    return c.json<PublicFeatureComment[]>(rows.map((r) => toPublicFeatureComment(r, teamNames)));
  })
  .post("/features/:id/comments", async (c) => {
    const parsed = featureCommentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await featureAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const features = requireModule(store, "features");

    const parentCommentId = parsed.data.parentCommentId ?? null;
    if (parentCommentId !== null) {
      const parent = await features.getComment(parentCommentId);
      if (!parent || parent.featureId !== access.feature.id) {
        return c.json({ error: "Parent comment not found" }, 404);
      }
      if (parent.parentCommentId !== null) {
        return c.json({ error: "Replies cannot be nested more than one level" }, 400);
      }
    }

    const members = store.teams ? await store.teams.members(access.project.teamId) : [];
    const cleanBody = withoutMemberEmails(parsed.data.body, members);
    const uid = c.get("authUser").token?.sub ?? null;
    const created = await features.createComment({
      featureId: access.feature.id,
      projectId: access.project.id,
      authorId: uid,
      guestName: null,
      guestEmail: null,
      parentCommentId,
      body: cleanBody,
    });
    const teamNames = await loadTeamDisplayNames(store, access.project.teamId, [created.authorId]);
    return c.json<PublicFeatureComment>(toPublicFeatureComment(created, teamNames), 201);
  })
  .delete("/features/:id/comments/:commentId", async (c) => {
    const access = await featureAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    if (!atLeast(access.role, "admin")) {
      return c.json({ error: "Only team admins can delete public comments" }, 403);
    }
    const features = requireModule(c.get("store"), "features");
    const comment = await features.getComment(c.req.param("commentId"));
    if (!comment || comment.featureId !== access.feature.id) {
      return c.json({ error: "Not found" }, 404);
    }
    await features.deleteComment(comment.id);
    return c.json({ ok: true });
  });
