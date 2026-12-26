import type { CreatedIssueShare, IssueShare, IssueShareState, SharedComment, SharedIssue } from "@tellfix/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import type { Context } from "hono";

import { hashToken } from "../auth/tokens.ts";
import { inHistory, issueAccess, teamBenefits } from "../lib/access.ts";
import { teamBenefitsFromOwners } from "../lib/billing.ts";
import { sendGuestCommentNotification } from "../lib/collaboration.ts";
import { isValidEmail, normalizeEmail } from "../lib/email-validation.ts";
import { protectedFile } from "../lib/file-response.ts";
import { checkRateLimit, clientIp, ipNetwork, type RateRule } from "../lib/rate-limit.ts";
import { toIssueShare, toSharedIssue } from "../lib/serialize.ts";
import {
  formatSharedIssueMarkdown,
  isSharedFileKind,
  newShareToken,
  sharedAttachmentUrl,
  sharedFileUrl,
  type SharedFileKind,
  shareUrl,
  shareWorks,
  wantsMarkdown,
} from "../lib/shares.ts";
import { runInBackground } from "../runtime/background.ts";
import { isValidStorageKey } from "../storage/types.ts";
import { requireModule } from "../store/modules.ts";
import type { IssueCommentRecord, IssueRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// Per-report guest share links:
// - `issueShareRoute` (mounted at `/api/issues`, gated by `issueAccess`):
//   team members create, inspect, update, and revoke a report's guest link.
// - `sharedRoute` (mounted at `/api/shared`, BEFORE `apiAuth()`):
//   unauthenticated guests read a single report, and its files, by its share
//   token. Where the link allows it, they also read the report's public
//   comments and post their own.

const DAY_MS = 24 * 60 * 60_000;

const expiresInDaysSchema = z.number().int().min(1).max(366).nullable();

const createSchema = z
  .object({
    includeReporter: z.boolean().default(false),
    allowGuestComments: z.boolean().default(false),
    expiresInDays: expiresInDaysSchema.default(30),
  })
  .default({ includeReporter: false, allowGuestComments: false, expiresInDays: 30 });

const updateSchema = z
  .object({
    includeReporter: z.boolean().optional(),
    allowGuestComments: z.boolean().optional(),
    expiresInDays: expiresInDaysSchema.optional(),
  })
  .refine(
    (body) =>
      body.includeReporter !== undefined || body.allowGuestComments !== undefined || body.expiresInDays !== undefined,
    {
      message: "nothing to update",
    },
  );

/** A guest's name on one line: it goes into an email subject. Control
 *  characters, line breaks and the marks that reverse text become spaces. */
function singleLine(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const guestCommentSchema = z.object({
  guestName: z.string().transform(singleLine).pipe(z.string().min(1).max(80)),
  guestEmail: z
    .string()
    .trim()
    .max(254)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null))
    .refine((v) => v === null || isValidEmail(v), { message: "Invalid email address" }),
  body: z.string().trim().min(1).max(4000),
  parentCommentId: z.string().min(1).nullable().optional(),
});

export const issueShareRoute = new Hono<AppEnv>()
  .get("/:id/share", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const shares = requireModule(c.get("store"), "shares");
    const row = await shares.getForIssue(access.issue.id);
    const active = row && shareWorks(row, new Date()) ? toIssueShare(row) : null;
    return c.json<IssueShareState>({ share: active });
  })
  .post("/:id/share", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const raw = await c.req.json().catch(() => ({}));
    const parsed = createSchema.safeParse(raw ?? {});
    if (!parsed.success) return c.json({ error: "Invalid input", issues: parsed.error.issues }, 400);

    const { includeReporter, allowGuestComments, expiresInDays } = parsed.data;
    const now = new Date();
    const token = newShareToken();
    const row = await requireModule(c.get("store"), "shares").create(
      {
        issueId: access.issue.id,
        tokenHash: await hashToken(token),
        includeReporter,
        allowGuestComments,
        createdBy: access.uid,
        expiresAt: expiresInDays === null ? null : new Date(now.getTime() + expiresInDays * DAY_MS),
      },
      now,
    );
    const { options } = c.get("deps");
    // The raw token is returned only on creation and never stored.
    c.header("Cache-Control", "no-store");
    return c.json<{ share: CreatedIssueShare }>(
      { share: { ...toIssueShare(row), token, url: shareUrl(options.dashboardOrigin, token) } },
      201,
    );
  })
  .patch("/:id/share", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const parsed = updateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid input", issues: parsed.error.issues }, 400);

    const shares = requireModule(c.get("store"), "shares");
    const existing = await shares.getForIssue(access.issue.id);
    const now = new Date();
    if (!existing || !shareWorks(existing, now)) {
      return c.json({ error: "Not found" }, 404);
    }

    const patch: { includeReporter?: boolean; allowGuestComments?: boolean; expiresAt?: Date | null } = {};
    if (parsed.data.includeReporter !== undefined) patch.includeReporter = parsed.data.includeReporter;
    if (parsed.data.allowGuestComments !== undefined) patch.allowGuestComments = parsed.data.allowGuestComments;
    if (parsed.data.expiresInDays !== undefined) {
      patch.expiresAt =
        parsed.data.expiresInDays === null ? null : new Date(now.getTime() + parsed.data.expiresInDays * DAY_MS);
    }
    const updated = await shares.updateForIssue(access.issue.id, patch);
    if (!updated) return c.json({ error: "Not found" }, 404);
    return c.json<{ share: IssueShare }>({ share: toIssueShare(updated) });
  })
  .delete("/:id/share", async (c) => {
    const access = await issueAccess(c, c.req.param("id"), "member", { anyAge: true });
    if (access instanceof Response) return access;
    const revoked = await requireModule(c.get("store"), "shares").revokeForIssue(access.issue.id, new Date());
    if (!revoked) return c.json({ error: "Not found" }, 404);
    return c.json({ revoked: true });
  });

// The guest's side, mounted before apiAuth(): one report by its share token,
// and that report's files through the same token. Every request looks the
// share up again, so revoking or expiring a link, or the Team's plan lapsing,
// stops the report and its files at once; nothing here may be cached.
// Never leaks whether an unshared, expired, or revoked report exists: always 404.

/** Per client IP for report reads, file reads, and guest comment writes (an
 *  IPv6 writer by its /64), plus caps per share token on guest comment writes,
 *  by the minute and by the day. Tokens are 256 random bits, so this guards
 *  load and spam, not guessing. */
export const SHARED_RATE_LIMIT: Record<
  "report" | "files" | "commentWrite" | "commentWriteToken" | "commentWriteTokenDay",
  RateRule
> = {
  report: { max: 60, windowMs: 60_000 },
  files: { max: 600, windowMs: 60_000 },
  commentWrite: { max: 10, windowMs: 60_000 },
  commentWriteToken: { max: 30, windowMs: 60_000 },
  commentWriteTokenDay: { max: 100, windowMs: DAY_MS },
};

/** Guest comments one report keeps. Every read lists them all, so a link left
 *  open must not grow them without end; deleting some makes room. */
export const MAX_GUEST_COMMENTS = 200;

/** Ample for a name, an email and 4,000 characters of comment, escaped. */
const GUEST_COMMENT_MAX_BYTES = 32_768;

const GUEST_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
} as const;

/** The share for `token` with its report and project, while it works and the
 *  report's Team may use the product; otherwise null. */
async function liveShare(c: Context<AppEnv>, token: string) {
  const deps = c.get("deps");
  const { store } = deps;
  const shares = requireModule(store, "shares");
  const tokenHash = await hashToken(token);
  const now = new Date();
  if (shares.resolveByTokenHash) {
    const resolved = await shares.resolveByTokenHash(tokenHash);
    if (!resolved || !shareWorks(resolved.share, now)) return null;
    // A lapsed plan or history window locks the report for the Team, and so for its guests.
    const benefits = teamBenefitsFromOwners(deps, resolved.owners, now);
    if (!benefits || !inHistory(resolved.issue, benefits.since)) return null;
    return { share: resolved.share, issue: resolved.issue, project: resolved.project };
  }
  const share = await shares.findByTokenHash(tokenHash);
  if (!share || !shareWorks(share, now)) return null;
  const issue = await store.issues.get(share.issueId);
  if (!issue) return null;
  const project = await store.projects.get(issue.projectId);
  if (!project) return null;
  // A lapsed plan locks the report for the Team, and so for its guests.
  const benefits = await teamBenefits(c, project.teamId);
  if (!benefits || !inHistory(issue, benefits.since)) return null;
  return { share, issue, project };
}

async function limited(c: Context<AppEnv>, kind: "report" | "files" | "commentWrite"): Promise<Response | null> {
  const ip = clientIp(c);
  if (ip === "unknown") return null;
  const check = await checkRateLimit(
    c.get("deps").hitCounter,
    `shared:${kind}:${kind === "commentWrite" ? ipNetwork(ip) : ip}`,
    SHARED_RATE_LIMIT[kind],
    new Date(),
  );
  if (!check.limited) return null;
  c.header("Retry-After", String(check.retryAfterSeconds));
  return c.json({ error: "Too many requests" }, 429);
}

async function limitedByToken(c: Context<AppEnv>, tokenHash: string): Promise<Response | null> {
  for (const rule of ["commentWriteToken", "commentWriteTokenDay"] as const) {
    const check = await checkRateLimit(
      c.get("deps").hitCounter,
      `shared:${rule}:${tokenHash}`,
      SHARED_RATE_LIMIT[rule],
      new Date(),
    );
    if (!check.limited) continue;
    c.header("Retry-After", String(check.retryAfterSeconds));
    return c.json({ error: "Too many requests" }, 429);
  }
  return null;
}

/** Loads display names (never emails) for team authors of public comments. */
async function loadTeamDisplayNames(
  store: AppEnv["Variables"]["store"],
  teamId: string,
  authorIds: Iterable<string | null>,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const wanted = new Set<string>();
  for (const id of authorIds) if (id) wanted.add(id);
  if (wanted.size === 0) return map;

  if (store.teams) {
    const members = await store.teams.members(teamId);
    for (const m of members) {
      if (wanted.has(m.userId) && m.name?.trim()) {
        map.set(m.userId, m.name.trim());
      }
    }
  }
  const missing = [...wanted].filter((id) => !map.has(id));
  if (missing.length > 0 && store.auth) {
    const adapter = store.auth.adapter();
    await Promise.all(
      missing.map(async (id) => {
        const user = await adapter.getUser?.(id);
        if (user?.name?.trim()) map.set(id, user.name.trim());
      }),
    );
  }
  return map;
}

function toSharedComment(row: IssueCommentRecord, teamNames: ReadonlyMap<string, string>): SharedComment {
  // By the guest's name, not a missing author: a teammate's comment outlives
  // their Account, with no author left on it.
  const isTeam = row.guestName === null;
  const authorName = row.guestName ?? ((row.authorId !== null && teamNames.get(row.authorId)) || "Team");
  return {
    id: row.id,
    ...(row.parentCommentId && { parentCommentId: row.parentCommentId }),
    body: row.body,
    authorName,
    authorKind: isTeam ? "team" : "guest",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The storage key of a report's file of this kind, if it has one. */
function sharedFileKey(issue: IssueRecord, kind: string): string | null {
  if (!isSharedFileKind(kind)) return null;
  const keys: Record<SharedFileKind, string | null> = {
    screenshot: issue.screenshotKey,
    crop: issue.cropKey,
    video: issue.videoKey,
    audio: issue.audioKey,
    session: issue.sessionKey,
    events: issue.eventsKey,
    crash: issue.crash ? issue.crashKey : null,
  };
  return keys[kind];
}

export const sharedRoute = new Hono<AppEnv>()
  .use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(GUEST_HEADERS)) c.res.headers.set(name, value);
  })
  .get("/:token", async (c) => {
    const tooMany = await limited(c, "report");
    if (tooMany) return tooMany;
    const live = await liveShare(c, c.req.param("token"));
    if (!live) return c.json({ error: "Not found" }, 404);
    const { options } = c.get("deps");
    const token = c.req.param("token");
    const fileUrl = (kind: SharedFileKind) => sharedFileUrl(options.publicUrl, token, kind);
    const attachmentUrl = (attachmentId: string) => sharedAttachmentUrl(options.publicUrl, token, attachmentId);
    const shared = toSharedIssue(
      live.issue,
      live.project,
      fileUrl,
      live.share.includeReporter,
      live.share.allowGuestComments,
      attachmentUrl,
    );
    if (wantsMarkdown(c.req.query("format"), c.req.header("accept"))) {
      return c.text(formatSharedIssueMarkdown(shared), 200, { "Content-Type": "text/markdown; charset=utf-8" });
    }
    return c.json<SharedIssue>(shared);
  })
  .get("/:token/comments", async (c) => {
    const tooMany = await limited(c, "report");
    if (tooMany) return tooMany;
    const live = await liveShare(c, c.req.param("token"));
    if (!live) return c.json({ error: "Not found" }, 404);
    if (!live.share.allowGuestComments) {
      return c.json({ error: "Guest comments are disabled for this link" }, 403);
    }
    const { store } = c.get("deps");
    const collab = requireModule(store, "collaboration");
    const rows = await collab.listComments(live.issue.id, { visibility: "public" });
    const teamNames = await loadTeamDisplayNames(
      store,
      live.project.teamId,
      rows.map((r) => r.authorId),
    );
    return c.json<SharedComment[]>(rows.map((r) => toSharedComment(r, teamNames)));
  })
  .post(
    "/:token/comments",
    bodyLimit({ maxSize: GUEST_COMMENT_MAX_BYTES, onError: (c) => c.json({ error: "Body too large" }, 413) }),
    async (c) => {
      const tooManyIp = await limited(c, "commentWrite");
      if (tooManyIp) return tooManyIp;
      const live = await liveShare(c, c.req.param("token"));
      if (!live) return c.json({ error: "Not found" }, 404);
      if (!live.share.allowGuestComments) {
        return c.json({ error: "Guest comments are disabled for this link" }, 403);
      }
      const tooManyToken = await limitedByToken(c, live.share.tokenHash);
      if (tooManyToken) return tooManyToken;

      const parsed = guestCommentSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

      const deps = c.get("deps");
      const collab = requireModule(deps.store, "collaboration");
      const parentCommentId = parsed.data.parentCommentId ?? null;
      if (parentCommentId !== null) {
        const parent = await collab.getComment(parentCommentId);
        if (!parent || parent.issueId !== live.issue.id || parent.visibility !== "public") {
          return c.json({ error: "Parent comment not found" }, 404);
        }
        if (parent.parentCommentId !== null) {
          return c.json({ error: "Replies cannot be nested more than one level" }, 400);
        }
      }

      const posted = await collab.listComments(live.issue.id, { visibility: "public" });
      if (posted.filter((row) => row.guestName !== null).length >= MAX_GUEST_COMMENTS) {
        return c.json({ error: "This report can't take any more guest comments" }, 403);
      }

      const guestEmail = parsed.data.guestEmail ? normalizeEmail(parsed.data.guestEmail) : null;
      const created = await collab.createComment({
        issueId: live.issue.id,
        authorId: null,
        guestName: parsed.data.guestName,
        guestEmail,
        parentCommentId,
        visibility: "public",
        body: parsed.data.body,
        mentionedUserIds: [],
      });

      runInBackground(
        c,
        sendGuestCommentNotification(deps, {
          issue: live.issue,
          project: live.project,
          guestName: parsed.data.guestName,
          guestEmail,
          commentBody: created.body,
        }),
      );

      return c.json<SharedComment>(toSharedComment(created, new Map()), 201);
    },
  )
  .get("/:token/files/attachments/:attachmentId", async (c) => {
    const tooMany = await limited(c, "files");
    if (tooMany) return tooMany;
    const live = await liveShare(c, c.req.param("token"));
    const attachmentId = c.req.param("attachmentId");
    const attachment = live?.issue.attachments?.find((a) => a.id === attachmentId);
    const key = attachment?.key;
    if (!key || !isValidStorageKey(key)) return c.json({ error: "Not found" }, 404);
    return protectedFile(c.get("deps").storage, key, c.req.header("range"), GUEST_HEADERS);
  })
  .get("/:token/files/:kind", async (c) => {
    const tooMany = await limited(c, "files");
    if (tooMany) return tooMany;
    const live = await liveShare(c, c.req.param("token"));
    const key = live && sharedFileKey(live.issue, c.req.param("kind"));
    if (!key || !isValidStorageKey(key)) return c.json({ error: "Not found" }, 404);
    return protectedFile(c.get("deps").storage, key, c.req.header("range"), GUEST_HEADERS);
  });
