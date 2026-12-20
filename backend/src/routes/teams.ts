import type {
  BatchInviteResponse,
  BatchInviteResult,
  CreatedInvite,
  CreatedTeamInviteLink,
  InviteRole,
} from "@tellfix/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import { hashToken } from "../auth/tokens.ts";
import { teamInviteEmail } from "../email/templates/team-invite.ts";
import { teamAccess, teamsOf } from "../lib/access.ts";
import { toTeam, toTeamInvite, toTeamInviteLink, toTeamMember } from "../lib/serialize.ts";
import {
  INVITE_TTL_MS,
  inviteUrl,
  joinUrl,
  MAX_BATCH_INVITES,
  MAX_OPEN_INVITES,
  newTeamInviteToken,
  normalizeEmail,
} from "../lib/teams.ts";
import { requireModule } from "../store/modules.ts";
import type { MembershipChange, TeamInviteRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const renameSchema = z.object({ name: z.string().trim().min(1).max(100) });
const roleSchema = z.object({ role: z.enum(["owner", "admin", "member"]) });
const emailSchema = z.string().trim().email().max(320);
const inviteSchema = z.object({
  email: emailSchema,
  role: z.enum(["admin", "member"]).default("member"),
});
const batchInviteSchema = z.object({
  emails: z.array(z.string()).min(1).max(MAX_BATCH_INVITES),
  role: z.enum(["admin", "member"]).default("member"),
});
const createInviteLinkSchema = z.object({
  role: z.enum(["admin", "member"]).default("member"),
  // Days until it stops working; null for never. Left out, 7.
  expiresInDays: z.number().int().min(1).max(366).nullable().default(7),
  // Maximum new members who may join with this link; null for unlimited.
  maxUses: z.number().int().min(1).max(1000).nullable().default(null),
});

const LAST_OWNER = "A team needs at least one owner. Make someone else an owner first.";
const TOO_MANY_INVITES = "This team has too many open invites. Revoke some first.";

function changed(result: MembershipChange, forbidden: string) {
  if (result === "not_found") return { status: 404 as const, body: { error: "Not found" } };
  if (result === "last_owner") return { status: 409 as const, body: { error: LAST_OWNER } };
  if (result === "forbidden") return { status: 403 as const, body: { error: forbidden } };
  return { status: 200 as const, body: { ok: true } };
}

/** The teams and auth modules: this route is mounted only with both. */
function modules(c: Context<AppEnv>) {
  const store = c.get("store");
  return { teams: requireModule(store, "teams"), auth: requireModule(store, "auth") };
}

/** Sends the email for an invite. Returns true only when the emailer reports a message id. */
async function sendInviteEmail(c: Context<AppEnv>, teamName: string, invite: TeamInviteRecord): Promise<boolean> {
  // The console driver only logs, so nothing reaches the invitee: an
  // emailer that returns no message id sent nothing, and the dashboard
  // then offers the link to pass on by hand.
  const { emailer, options } = c.get("deps");
  try {
    const token = c.get("authUser").token;
    const sent = await emailer.send({
      to: invite.email,
      ...teamInviteEmail({
        teamName,
        inviter: token?.name?.trim() || token?.email || null,
        role: invite.role,
        url: inviteUrl(options.dashboardOrigin, invite.id),
        email: invite.email,
        expiresDays: INVITE_TTL_MS / DAY_MS,
      }),
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
    });
    return sent.id !== null;
  } catch (err) {
    console.error("[teams] sending an invite failed:", err);
    return false;
  }
}

async function processBatchEmail(
  c: Context<AppEnv>,
  access: { team: { id: string; name: string }; uid: string },
  raw: string,
  role: InviteRole,
  openEmails: Set<string>,
): Promise<BatchInviteResult> {
  const email = normalizeEmail(raw);
  if (!emailSchema.safeParse(email).success) {
    return { email: email || raw.trim(), status: "invalid", error: "Invalid email address" };
  }
  const { teams, auth } = modules(c);
  const existing = await auth.adapter().getUserByEmail?.(email);
  if (existing && (await teams.membership(access.team.id, existing.id))) {
    return { email, status: "already_member" };
  }
  if (openEmails.size >= MAX_OPEN_INVITES && !openEmails.has(email)) {
    return { email, status: "limit_reached", error: TOO_MANY_INVITES };
  }
  const invite = await teams.createInvite({
    teamId: access.team.id,
    email,
    role,
    invitedBy: access.uid,
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  });
  openEmails.add(email);
  const emailed = await sendInviteEmail(c, access.team.name, invite);
  return {
    email,
    status: "invited",
    invite: toTeamInvite(invite, c.get("deps").options.dashboardOrigin),
    emailed,
  };
}

export const teamsRoute = new Hono<AppEnv>()
  .get("/", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const teams = await teamsOf(c, uid);
    return c.json(teams.map((t) => toTeam(t, t.role)));
  })
  .patch("/:id", async (c) => {
    const parsed = renameSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const team = await modules(c).teams.rename(access.team.id, parsed.data.name);
    if (!team) return c.json({ error: "Not found" }, 404);
    return c.json(toTeam(team, access.role));
  })

  .get("/:id/members", async (c) => {
    const access = await teamAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const members = await modules(c).teams.members(access.team.id);
    return c.json(members.map(toTeamMember));
  })
  .patch("/:id/members/:userId", async (c) => {
    const parsed = roleSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    // The store checks who may change whom (mayManage) with both roles as
    // they are at the change, so a role changed a moment ago counts.
    const result = await modules(c).teams.setRole(access.team.id, c.req.param("userId"), parsed.data.role, access.uid);
    const { status, body } = changed(result, "Only the team's owners can change owners");
    return c.json(body, status);
  })
  // Removes someone, or with your own id, leaves the Team.
  .delete("/:id/members/:userId", async (c) => {
    const userId = c.req.param("userId");
    const self = c.get("authUser").token?.sub === userId;
    const access = await teamAccess(c, c.req.param("id"), self ? "member" : "admin");
    if (access instanceof Response) return access;
    const result = await modules(c).teams.removeMember(access.team.id, userId, self ? undefined : access.uid);
    const { status, body } = changed(result, "Only the team's owners can remove owners");
    return c.json(body, status);
  })

  .get("/:id/invites", async (c) => {
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const invites = await modules(c).teams.listInvites(access.team.id);
    const { dashboardOrigin } = c.get("deps").options;
    return c.json(invites.map((i) => toTeamInvite(i, dashboardOrigin)));
  })
  // Inviting an address again replaces its invite: a fresh link and expiry,
  // and the old link stops working. That is also how an invite is resent.
  .post("/:id/invites", async (c) => {
    const parsed = inviteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const { teams, auth } = modules(c);
    const email = normalizeEmail(parsed.data.email);

    const existing = await auth.adapter().getUserByEmail?.(email);
    if (existing && (await teams.membership(access.team.id, existing.id))) {
      return c.json({ error: `${email} is already in this team` }, 409);
    }
    // Expired invites are kept for the admins to see, but are not open.
    const now = new Date();
    const open = (await teams.listInvites(access.team.id)).filter((i) => i.expiresAt > now);
    if (open.length >= MAX_OPEN_INVITES && !open.some((i) => i.email === email)) {
      return c.json({ error: TOO_MANY_INVITES }, 409);
    }

    const invite = await teams.createInvite({
      teamId: access.team.id,
      email,
      role: parsed.data.role,
      invitedBy: access.uid,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    });

    const emailed = await sendInviteEmail(c, access.team.name, invite);
    const body: CreatedInvite = { invite: toTeamInvite(invite, c.get("deps").options.dashboardOrigin), emailed };
    return c.json(body, 201);
  })
  .post("/:id/invites/batch", async (c) => {
    const parsed = batchInviteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const { teams } = modules(c);
    const now = new Date();
    const openEmails = new Set(
      (await teams.listInvites(access.team.id)).filter((i) => i.expiresAt > now).map((i) => i.email),
    );
    const seen = new Set<string>();
    const results: BatchInviteResult[] = [];
    for (const raw of parsed.data.emails) {
      const key = normalizeEmail(raw);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      results.push(await processBatchEmail(c, access, raw, parsed.data.role, openEmails));
    }
    return c.json<BatchInviteResponse>({ results });
  })
  .delete("/:id/invites/:inviteId", async (c) => {
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    await modules(c).teams.revokeInvite(access.team.id, c.req.param("inviteId"));
    return c.json({ ok: true });
  })

  .get("/:id/invite-links", async (c) => {
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const rows = await modules(c).teams.listInviteLinks(access.team.id);
    return c.json(rows.map(toTeamInviteLink));
  })
  .post("/:id/invite-links", async (c) => {
    const parsed = createInviteLinkSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const { role, expiresInDays, maxUses } = parsed.data;
    const token = newTeamInviteToken();
    const row = await modules(c).teams.createInviteLink({
      teamId: access.team.id,
      tokenHash: await hashToken(token),
      role,
      createdBy: access.uid,
      expiresAt: expiresInDays === null ? null : new Date(Date.now() + expiresInDays * DAY_MS),
      maxUses,
    });
    const { dashboardOrigin } = c.get("deps").options;
    // The token is in this response and nowhere else.
    c.header("Cache-Control", "no-store");
    return c.json<CreatedTeamInviteLink>(
      { ...toTeamInviteLink(row), token, url: joinUrl(dashboardOrigin, token) },
      201,
    );
  })
  .delete("/:id/invite-links/:linkId", async (c) => {
    const access = await teamAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const row = await modules(c).teams.revokeInviteLink(access.team.id, c.req.param("linkId"), new Date());
    return row ? c.json(toTeamInviteLink(row)) : c.json({ error: "Not found" }, 404);
  });
