import type { ReceivedInvite, ReceivedInviteLink } from "@tellfix/shared";
import type { Context } from "hono";
import { Hono } from "hono";

import { hashToken } from "../auth/tokens.ts";
import { normalizeEmail } from "../lib/teams.ts";
import { requireModule } from "../store/modules.ts";
import type { TeamInviteRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// The invited person's side. Session-only, outside the paywall: someone
// joining a paying Team has no plan of their own, and joining is how they
// come to be covered by one.
//
// An invite is accepted only by the address it was sent to, which Auth.js has
// verified (a magic link or code reached it, or Google vouched for it). The
// link is how they find it, not what lets them in, so a forwarded link is no
// use to anyone else.
//
// A shareable link (/links/:token) is the opposite: its token is what lets
// people in, so anyone signed in can use it, always as a Member, until it
// expires, runs out or is revoked. Removing a member revokes them all.

/** The signed-in address, as invites store them. */
function callerEmail(c: Context<AppEnv>): string | null {
  const email = c.get("authUser").token?.email;
  return email ? normalizeEmail(email) : null;
}

async function received(c: Context<AppEnv>, invite: TeamInviteRecord): Promise<ReceivedInvite | null> {
  const { teams, auth } = modules(c);
  const team = await teams.get(invite.teamId);
  if (!team) return null;
  const inviter = invite.invitedBy ? await auth.adapter().getUser?.(invite.invitedBy) : null;
  return {
    id: invite.id,
    teamId: team.id,
    teamName: team.name,
    invitedBy: inviter ? inviter.name?.trim() || inviter.email : null,
    email: invite.email,
    role: invite.role,
    expiresAt: invite.expiresAt.toISOString(),
  };
}

/** The teams and auth modules: this route is mounted only with both. */
function modules(c: Context<AppEnv>) {
  const store = c.get("store");
  return { teams: requireModule(store, "teams"), auth: requireModule(store, "auth") };
}

export const invitesRoute = new Hono<AppEnv>()
  // Open invites sent to the caller's address, for the dashboard to offer
  // even to someone who signed in without the link.
  .get("/", async (c) => {
    const email = callerEmail(c);
    if (!email) return c.json([]);
    const now = new Date();
    const open = (await modules(c).teams.invitesForEmail(email)).filter((i) => i.expiresAt > now);
    const list = await Promise.all(open.map((i) => received(c, i)));
    return c.json(list.filter((i) => i !== null));
  })
  // Shareable team invite links: any signed-in account can preview and accept.
  .get("/links/:token", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const { teams } = modules(c);
    const link = await teams.findInviteLink(await hashToken(c.req.param("token")));
    if (!link) return c.json({ error: "This invite link is invalid" }, 404);
    if (link.revokedAt !== null) return c.json({ error: "This invite link has been revoked" }, 410);
    if (link.expiresAt !== null && link.expiresAt <= new Date()) {
      return c.json({ error: "This invite link has expired" }, 410);
    }
    const existing = await teams.membership(link.teamId, uid);
    if (!existing && link.maxUses !== null && link.useCount >= link.maxUses) {
      return c.json({ error: "This invite link has reached its use limit" }, 410);
    }
    const team = await teams.get(link.teamId);
    if (!team) return c.json({ error: "This invite link is invalid" }, 404);
    const body: ReceivedInviteLink = {
      teamId: team.id,
      teamName: team.name,
      role: link.role,
      alreadyMember: existing !== null,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
    };
    return c.json(body);
  })
  .post("/links/:token/accept", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const result = await modules(c).teams.acceptInviteLink(await hashToken(c.req.param("token")), uid, new Date());
    if (result.status === "not_found") return c.json({ error: "This invite link is invalid" }, 404);
    if (result.status === "revoked") return c.json({ error: "This invite link has been revoked" }, 410);
    if (result.status === "expired") return c.json({ error: "This invite link has expired" }, 410);
    if (result.status === "exhausted") return c.json({ error: "This invite link has reached its use limit" }, 410);
    return c.json({ teamId: result.teamId, alreadyMember: result.alreadyMember });
  })
  .get("/:id", async (c) => {
    const invite = await modules(c).teams.getInvite(c.req.param("id"));
    if (!invite) return c.json({ error: "This invite was used, revoked or replaced" }, 404);
    if (invite.email !== callerEmail(c)) {
      return c.json({ error: "This invite is for another address", code: "wrong_account", email: invite.email }, 403);
    }
    const body = await received(c, invite);
    if (!body) return c.json({ error: "This invite was used, revoked or replaced" }, 404);
    return c.json(body);
  })
  .post("/:id/accept", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const { teams } = modules(c);
    const invite = await teams.getInvite(c.req.param("id"));
    if (!invite) return c.json({ error: "This invite was used, revoked or replaced" }, 404);
    if (invite.email !== callerEmail(c)) {
      return c.json({ error: "This invite is for another address", code: "wrong_account", email: invite.email }, 403);
    }
    const result = await teams.acceptInvite(invite.id, uid, new Date());
    if (result.status === "not_found") return c.json({ error: "This invite was used, revoked or replaced" }, 404);
    if (result.status === "expired") return c.json({ error: "This invite has expired. Ask for a new one." }, 410);
    return c.json({ teamId: result.teamId });
  });
