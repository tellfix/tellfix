import type { CreatedIssueShare, IssueShare, IssueShareState, SharedIssue } from "@tellfix/shared";
import { Hono } from "hono";
import { z } from "zod";

import { hashToken } from "../auth/tokens.ts";
import { issueAccess } from "../lib/access.ts";
import { toIssueShare, toSharedIssue } from "../lib/serialize.ts";
import { newShareToken, shareUrl, shareWorks } from "../lib/shares.ts";
import { requireModule } from "../store/modules.ts";
import type { AppEnv } from "../types.ts";

// Per-report guest share links:
// - `issueShareRoute` (mounted at `/api/issues`, gated by `issueAccess`):
//   team members create, inspect, update, and revoke a report's guest link.
// - `sharedRoute` (mounted at `/api/shared`, BEFORE `apiAuth()`):
//   unauthenticated guests read a single report by its share token.

const DAY_MS = 24 * 60 * 60_000;

const expiresInDaysSchema = z.number().int().min(1).max(366).nullable();

const createSchema = z
  .object({
    includeReporter: z.boolean().default(false),
    expiresInDays: expiresInDaysSchema.default(30),
  })
  .default({ includeReporter: false, expiresInDays: 30 });

const updateSchema = z
  .object({
    includeReporter: z.boolean().optional(),
    expiresInDays: expiresInDaysSchema.optional(),
  })
  .refine((body) => body.includeReporter !== undefined || body.expiresInDays !== undefined, {
    message: "nothing to update",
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

    const { includeReporter, expiresInDays } = parsed.data;
    const now = new Date();
    const token = newShareToken();
    const row = await requireModule(c.get("store"), "shares").create(
      {
        issueId: access.issue.id,
        tokenHash: await hashToken(token),
        includeReporter,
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

    const patch: { includeReporter?: boolean; expiresAt?: Date | null } = {};
    if (parsed.data.includeReporter !== undefined) patch.includeReporter = parsed.data.includeReporter;
    if (parsed.data.expiresInDays !== undefined) {
      patch.expiresAt =
        parsed.data.expiresInDays === null ? null : new Date(now.getTime() + parsed.data.expiresInDays * DAY_MS);
    }
    const updated = await shares.updateForIssue(access.issue.id, patch);
    if (!updated) return c.json({ error: "Not found" }, 404);
    return c.json<{ share: IssueShare }>({ share: toIssueShare(updated) });
  })
  .delete("/:id/share", async (c) => {
    const access = await issueAccess(c, c.req.param("id"));
    if (access instanceof Response) return access;
    const revoked = await requireModule(c.get("store"), "shares").revokeForIssue(access.issue.id, new Date());
    if (!revoked) return c.json({ error: "Not found" }, 404);
    return c.json({ revoked: true });
  });

// Public guest report read endpoint. Mounted before apiAuth().
// Never leaks whether an unshared, expired, or revoked report exists: always 404.
export const sharedRoute = new Hono<AppEnv>().get("/:token", async (c) => {
  c.header("Cache-Control", "no-store");
  const token = c.req.param("token");
  if (!token) return c.json({ error: "Not found" }, 404);

  const { store, options } = c.get("deps");
  const shares = requireModule(store, "shares");
  const share = await shares.findByTokenHash(await hashToken(token));
  if (!share || !shareWorks(share, new Date())) {
    return c.json({ error: "Not found" }, 404);
  }

  const issue = await store.issues.get(share.issueId);
  if (!issue) return c.json({ error: "Not found" }, 404);
  const project = await store.projects.get(issue.projectId);
  if (!project) return c.json({ error: "Not found" }, 404);

  return c.json<SharedIssue>(toSharedIssue(issue, project, options, share.includeReporter));
});
