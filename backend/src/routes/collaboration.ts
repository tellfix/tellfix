import type { CommentUser, PublicReplyAudience } from "@tellfix/shared";
import { Hono } from "hono";
import { z } from "zod";

import { pushCommentEverywhere, retryCommentSync } from "../integrations/comment-sync.ts";
import { issueAccess, projectAccess } from "../lib/access.ts";
import {
  reporterReplyAddress,
  resolveMentionedUserIds,
  sendMentionEmails,
  sendReporterReplyEmail,
  slugifyTag,
  toIssueComment,
  toProjectTag,
  withoutMemberEmails,
} from "../lib/collaboration.ts";
import { shareWorks } from "../lib/shares.ts";
import { runInBackground } from "../runtime/background.ts";
import { requireModule } from "../store/modules.ts";
import { TagConflictError } from "../store/tag-conflict.ts";
import type { TeamMemberProfile } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

const createTagSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240).nullable().optional(),
});

const updateTagSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    description: z.string().trim().max(240).nullable().optional(),
  })
  .refine((b) => b.name !== undefined || b.description !== undefined, { message: "nothing to update" });

const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  parentCommentId: z.string().min(1).nullable().optional(),
  mentionedUserIds: z.array(z.string().min(1)).max(50).optional(),
  visibility: z.enum(["internal", "public"]).optional(),
});

const updateCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  mentionedUserIds: z.array(z.string().min(1)).max(50).optional(),
});

const resolveCommentSchema = z.object({
  resolved: z.boolean().optional(),
});

const retryCommentSyncSchema = z.object({
  destinationId: z.string().min(1).optional(),
});

/** Governed project tags: mounted under `/api/projects`. */
export const projectTagsRoute = new Hono<AppEnv>()
  .get("/:id/tags", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const collab = requireModule(c.get("store"), "collaboration");
    const rows = await collab.listTags(access.project.id);
    return c.json(rows.map(toProjectTag));
  })
  .post("/:id/tags", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = createTagSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const slug = slugifyTag(parsed.data.name);
    if (!slug) return c.json({ error: "Tag name must contain letters or numbers" }, 400);
    const collab = requireModule(c.get("store"), "collaboration");
    try {
      const created = await collab.createTag({
        projectId: access.project.id,
        name: parsed.data.name,
        slug,
        description: parsed.data.description ?? null,
      });
      return c.json(toProjectTag(created), 201);
    } catch (err) {
      if (err instanceof TagConflictError) return c.json({ error: "A tag with this name already exists" }, 409);
      throw err;
    }
  })
  .patch("/:id/tags/:tagId", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = updateTagSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const patch: { name?: string; slug?: string; description?: string | null } = {};
    if (parsed.data.name !== undefined) {
      const slug = slugifyTag(parsed.data.name);
      if (!slug) return c.json({ error: "Tag name must contain letters or numbers" }, 400);
      patch.name = parsed.data.name;
      patch.slug = slug;
    }
    if (parsed.data.description !== undefined) {
      patch.description = parsed.data.description;
    }
    const collab = requireModule(c.get("store"), "collaboration");
    try {
      const updated = await collab.updateTag(access.project.id, c.req.param("tagId"), patch);
      if (!updated) return c.json({ error: "Tag not found" }, 404);
      return c.json(toProjectTag(updated));
    } catch (err) {
      if (err instanceof TagConflictError) return c.json({ error: "A tag with this name already exists" }, 409);
      throw err;
    }
  })
  .delete("/:id/tags/:tagId", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const collab = requireModule(c.get("store"), "collaboration");
    const deleted = await collab.deleteTag(access.project.id, c.req.param("tagId"));
    if (!deleted) return c.json({ error: "Tag not found" }, 404);
    return c.json({ ok: true });
  });

async function loadCommentUsers(
  store: AppEnv["Variables"]["store"],
  teamId: string,
  userIds: Iterable<string | null>,
): Promise<Map<string, CommentUser>> {
  const map = new Map<string, CommentUser>();
  const wanted = new Set<string>();
  for (const id of userIds) if (id) wanted.add(id);
  if (wanted.size === 0) return map;

  if (store.teams) {
    const members = await store.teams.members(teamId);
    for (const m of members) {
      if (wanted.has(m.userId)) {
        map.set(m.userId, {
          id: m.userId,
          email: m.email,
          ...(m.name && { name: m.name }),
          ...(m.image && { image: m.image }),
        });
      }
    }
  }
  const missing = [...wanted].filter((id) => !map.has(id));
  if (missing.length > 0 && store.auth) {
    const adapter = store.auth.adapter();
    await Promise.all(
      missing.map(async (id) => {
        const user = await adapter.getUser?.(id);
        if (user) {
          map.set(id, {
            id: user.id,
            email: user.email,
            ...(user.name && { name: user.name }),
            ...(user.image && { image: user.image }),
          });
        }
      }),
    );
  }
  return map;
}

/** Threaded discussion comments, internal and public: mounted under `/api/issues`. */
export const issueCommentsRoute = new Hono<AppEnv>()
  .get("/:id/comments", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const collab = requireModule(store, "collaboration");
    const rows = await collab.listComments(access.issue.id);
    const [users, syncsByComment] = await Promise.all([
      loadCommentUsers(
        store,
        access.project.teamId,
        rows.flatMap((r) => [r.authorId, r.resolvedBy]),
      ),
      collab.listCommentSyncs(rows.map((r) => r.id)),
    ]);
    return c.json(rows.map((r) => toIssueComment(r, users, syncsByComment.get(r.id))));
  })
  .get("/:id/comments/audience", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const deps = c.get("deps");
    const [reporterEmail, share] = await Promise.all([
      reporterReplyAddress(deps, access.issue, access.project.id),
      deps.store.shares?.getForIssue(access.issue.id),
    ]);
    return c.json<PublicReplyAudience>({
      reporterEmail,
      onShareLink: !!share && share.allowGuestComments && shareWorks(share, new Date()),
    });
  })
  .post("/:id/comments", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = createCommentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const deps = c.get("deps");
    const { store } = deps;
    const collab = requireModule(store, "collaboration");

    const parentCommentId = parsed.data.parentCommentId ?? null;
    let visibility: "internal" | "public" = parsed.data.visibility ?? "internal";
    let guestThread = false;
    if (parentCommentId !== null) {
      const parent = await collab.getComment(parentCommentId);
      if (!parent || parent.issueId !== access.issue.id) {
        return c.json({ error: "Parent comment not found" }, 404);
      }
      if (parent.parentCommentId !== null) {
        return c.json({ error: "Replies cannot be nested more than one level" }, 400);
      }
      if (parsed.data.visibility !== undefined && parsed.data.visibility !== parent.visibility) {
        return c.json({ error: "Replies must match the parent comment visibility" }, 400);
      }
      visibility = parent.visibility;
      guestThread = parent.guestName !== null;
    }

    const members: TeamMemberProfile[] = store.teams ? await store.teams.members(access.project.teamId) : [];
    const mentionedUserIds = resolveMentionedUserIds(parsed.data.body, parsed.data.mentionedUserIds, members);

    const created = await collab.createComment({
      issueId: access.issue.id,
      authorId: access.uid,
      parentCommentId,
      visibility,
      body: visibility === "public" ? withoutMemberEmails(parsed.data.body, members) : parsed.data.body,
      mentionedUserIds,
    });

    const users = await loadCommentUsers(store, access.project.teamId, [created.authorId]);
    const author = users.get(access.uid);
    const authorName = author?.name ?? author?.email ?? "A teammate";
    const mentionedSet = new Set(mentionedUserIds);
    const mentionedMembers = members.filter((m) => mentionedSet.has(m.userId));
    if (mentionedMembers.length > 0) {
      runInBackground(
        c,
        sendMentionEmails(deps, {
          issue: access.issue,
          project: access.project,
          commentBody: created.body,
          authorId: access.uid,
          authorName,
          mentionedMembers,
        }),
      );
    }
    // An answer in a guest's thread is for that guest, who need not be the
    // reporter: it shows on the share link, emails neither of them, and goes
    // to no tracker, where the guest's own comments never go either.
    if (created.visibility === "public" && !guestThread) {
      runInBackground(
        c,
        sendReporterReplyEmail(deps, {
          issue: access.issue,
          project: access.project,
          commentBody: created.body,
          authorName: author?.name ?? access.project.name,
        }),
      );
      // Never expose a teammate's email address to external trackers when they have no display name.
      const externalAuthorName = author?.name?.trim() || "A teammate";
      runInBackground(c, pushCommentEverywhere(deps, access.issue, created, externalAuthorName));
    }

    return c.json(toIssueComment(created, users), 201);
  })
  .patch("/:id/comments/:commentId", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = updateCommentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const store = c.get("store");
    const collab = requireModule(store, "collaboration");
    const existing = await collab.getComment(c.req.param("commentId"));
    if (!existing || existing.issueId !== access.issue.id) {
      return c.json({ error: "Comment not found" }, 404);
    }
    if (existing.authorId !== access.uid) {
      return c.json({ error: "Only the author can edit this comment" }, 403);
    }

    const members: TeamMemberProfile[] = store.teams ? await store.teams.members(access.project.teamId) : [];
    const mentionedUserIds = resolveMentionedUserIds(parsed.data.body, parsed.data.mentionedUserIds, members);
    const body = existing.visibility === "public" ? withoutMemberEmails(parsed.data.body, members) : parsed.data.body;
    const updated = await collab.updateComment(existing.id, body, mentionedUserIds);
    if (!updated) return c.json({ error: "Comment not found" }, 404);
    const [users, syncsByComment] = await Promise.all([
      loadCommentUsers(store, access.project.teamId, [updated.authorId, updated.resolvedBy]),
      collab.listCommentSyncs([updated.id]),
    ]);
    // an edit tells only the teammates it newly mentions; the rest were told when it was posted
    const before = new Set(existing.mentionedUserIds);
    const newlyMentioned = members.filter((m) => mentionedUserIds.includes(m.userId) && !before.has(m.userId));
    if (newlyMentioned.length > 0) {
      const author = users.get(access.uid);
      runInBackground(
        c,
        sendMentionEmails(c.get("deps"), {
          issue: access.issue,
          project: access.project,
          commentBody: updated.body,
          authorId: access.uid,
          authorName: author?.name ?? author?.email ?? "A teammate",
          mentionedMembers: newlyMentioned,
        }),
      );
    }
    return c.json(toIssueComment(updated, users, syncsByComment.get(updated.id)));
  })
  .delete("/:id/comments/:commentId", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const store = c.get("store");
    const collab = requireModule(store, "collaboration");
    const existing = await collab.getComment(c.req.param("commentId"));
    if (!existing || existing.issueId !== access.issue.id) {
      return c.json({ error: "Comment not found" }, 404);
    }
    const isAdmin = access.role === "owner" || access.role === "admin";
    if (existing.authorId !== access.uid && !isAdmin) {
      return c.json({ error: "Only the author or a team admin can delete this comment" }, 403);
    }
    await collab.deleteComment(existing.id);
    return c.json({ ok: true });
  })
  .post("/:id/comments/:commentId/resolve", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const raw = await c.req.json().catch(() => ({}));
    const parsed = resolveCommentSchema.safeParse(raw ?? {});
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const store = c.get("store");
    const collab = requireModule(store, "collaboration");
    const existing = await collab.getComment(c.req.param("commentId"));
    if (!existing || existing.issueId !== access.issue.id) {
      return c.json({ error: "Comment not found" }, 404);
    }
    if (existing.parentCommentId !== null) {
      return c.json({ error: "Only root comment threads can be resolved" }, 400);
    }
    const nextResolved = parsed.data.resolved ?? existing.resolvedAt === null;
    const updated = await collab.setCommentResolved(existing.id, nextResolved, access.uid);
    if (!updated) return c.json({ error: "Comment not found" }, 404);
    const [users, syncsByComment] = await Promise.all([
      loadCommentUsers(store, access.project.teamId, [updated.authorId, updated.resolvedBy]),
      collab.listCommentSyncs([updated.id]),
    ]);
    return c.json(toIssueComment(updated, users, syncsByComment.get(updated.id)));
  })
  .post("/:id/comments/:commentId/retry-sync", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const raw = await c.req.json().catch(() => ({}));
    const parsed = retryCommentSyncSchema.safeParse(raw ?? {});
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const deps = c.get("deps");
    const { store } = deps;
    const collab = requireModule(store, "collaboration");
    const existing = await collab.getComment(c.req.param("commentId"));
    if (!existing || existing.issueId !== access.issue.id) {
      return c.json({ error: "Comment not found" }, 404);
    }
    if (existing.visibility !== "public" || existing.guestName !== null || existing.externalProvider !== null) {
      return c.json({ error: "Only public teammate comments can be synced to trackers" }, 400);
    }
    if (existing.parentCommentId !== null) {
      const parent = await collab.getComment(existing.parentCommentId);
      if (parent && parent.guestName !== null) {
        return c.json({ error: "Replies in a guest thread are not synced to trackers" }, 400);
      }
    }

    const users = await loadCommentUsers(store, access.project.teamId, [existing.authorId, existing.resolvedBy]);
    const author = existing.authorId ? users.get(existing.authorId) : undefined;
    // Never expose a teammate's email address to external trackers when they have no display name.
    const externalAuthorName = author?.name?.trim() || "A teammate";
    await retryCommentSync(
      deps,
      access.issue,
      existing,
      externalAuthorName,
      parsed.data.destinationId ? { destinationId: parsed.data.destinationId } : undefined,
    );
    const syncsByComment = await collab.listCommentSyncs([existing.id]);
    return c.json(toIssueComment(existing, users, syncsByComment.get(existing.id)));
  });
