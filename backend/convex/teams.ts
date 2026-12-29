import type { TeamRole } from "@tellfix/shared";
import { v } from "convex/values";

import { leavesNoOwner, mayManage } from "../src/store/team-rules.ts";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { newestFirst, serverMutation, serverQuery, strip } from "./lib/server.ts";
import { inviteRole, nullable, teamRole } from "./validators.ts";

// Store.teams. See src/store/types.ts for the contract. Mutations are
// serializable in Convex, so the Owner check and the change it guards are one
// atomic step without any locking.

async function findTeam(db: DatabaseReader, id: string) {
  return db
    .query("teams")
    .withIndex("with_id", (q) => q.eq("id", id))
    .unique();
}

async function findMember(db: DatabaseReader, teamId: string, userId: string) {
  return db
    .query("teamMembers")
    .withIndex("by_team_user", (q) => q.eq("teamId", teamId).eq("userId", userId))
    .unique();
}

/** Deletes the invite this person's address still has to the Team. Left
 *  behind, it would let them back in after a removal, in its role. */
async function dropInvite(db: DatabaseWriter, teamId: string, userId: string): Promise<void> {
  const user = await db
    .query("users")
    .withIndex("with_id", (q) => q.eq("id", userId))
    .unique();
  if (!user) return;
  const invite = await db
    .query("teamInvites")
    .withIndex("by_team_email", (q) => q.eq("teamId", teamId).eq("email", user.email.trim().toLowerCase()))
    .unique();
  if (invite) await db.delete("teamInvites", invite._id);
}

async function ownerCount(db: DatabaseReader, teamId: string): Promise<number> {
  const rows = await db
    .query("teamMembers")
    .withIndex("by_team_user", (q) => q.eq("teamId", teamId))
    .collect();
  return rows.filter((r) => r.role === "owner").length;
}

export const create = serverMutation({
  args: { name: v.string(), ownerId: v.string() },
  handler: async (ctx, { name, ownerId }) => {
    const team = { id: crypto.randomUUID(), name, createdAt: Date.now() };
    await ctx.db.insert("teams", team);
    await ctx.db.insert("teamMembers", {
      teamId: team.id,
      userId: ownerId,
      role: "owner",
      createdAt: team.createdAt,
    });
    return team;
  },
});

export const get = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await findTeam(ctx.db, id);
    return row && strip(row);
  },
});

export const rename = serverMutation({
  args: { id: v.string(), name: v.string() },
  handler: async (ctx, { id, name }) => {
    const row = await findTeam(ctx.db, id);
    if (!row) return null;
    await ctx.db.patch("teams", row._id, { name });
    return { ...strip(row), name };
  },
});

export const listForUser = serverQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const found = await Promise.all(memberships.map((m) => findTeam(ctx.db, m.teamId)));
    const teams = [];
    for (let i = 0; i < memberships.length; i++) {
      const team = found[i];
      const membership = memberships[i];
      if (team && membership) teams.push({ ...strip(team), role: membership.role });
    }
    return teams.sort((a, b) => a.createdAt - b.createdAt);
  },
});

export const membership = serverQuery({
  args: { teamId: v.string(), userId: v.string() },
  handler: async (ctx, { teamId, userId }) => {
    const row = await findMember(ctx.db, teamId, userId);
    return row && strip(row);
  },
});

export const members = serverQuery({
  args: { teamId: v.string() },
  handler: async (ctx, { teamId }) => {
    const rows = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_user", (q) => q.eq("teamId", teamId))
      .collect();
    const users = await Promise.all(
      rows.map((row) =>
        ctx.db
          .query("users")
          .withIndex("with_id", (q) => q.eq("id", row.userId))
          .unique(),
      ),
    );
    const profiles = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const user = users[i];
      if (!row || !user) continue;
      profiles.push({
        ...strip(row),
        email: user.email,
        name: user.name ?? null,
        image: user.image ?? null,
      });
    }
    return profiles.sort((a, b) => a.createdAt - b.createdAt);
  },
});

export const ownersForTeams = serverQuery({
  args: { teamIds: v.array(v.string()) },
  handler: async (ctx, { teamIds }) => {
    const uniqueTeamIds = [...new Set(teamIds)];
    if (uniqueTeamIds.length === 0) return [];
    const perTeam = await Promise.all(
      uniqueTeamIds.map((teamId) =>
        ctx.db
          .query("teamMembers")
          .withIndex("by_team_user", (q) => q.eq("teamId", teamId))
          .collect(),
      ),
    );
    const ownerRows = perTeam.flat().filter((row) => row.role === "owner");
    const uniqueUserIds = [...new Set(ownerRows.map((row) => row.userId))];
    const users = await Promise.all(
      uniqueUserIds.map((userId) =>
        ctx.db
          .query("users")
          .withIndex("with_id", (q) => q.eq("id", userId))
          .unique(),
      ),
    );
    const emailByUserId = new Map<string, string>();
    for (const user of users) {
      if (user) emailByUserId.set(user.id, user.email);
    }
    const owners: Array<{ teamId: string; userId: string; email: string }> = [];
    for (const row of ownerRows) {
      const email = emailByUserId.get(row.userId);
      if (email !== undefined) {
        owners.push({ teamId: row.teamId, userId: row.userId, email });
      }
    }
    return owners;
  },
});

/** Whether `actorId`, as they are now, may make this change (store/team-rules.ts). */
async function actorMay(
  db: DatabaseReader,
  teamId: string,
  { actorId, target, next }: { actorId: string | undefined; target: TeamRole; next?: TeamRole },
): Promise<boolean> {
  if (actorId === undefined) return true;
  const actor = await findMember(db, teamId, actorId);
  return actor !== null && mayManage(actor.role, target, next);
}

export const setRole = serverMutation({
  args: { teamId: v.string(), userId: v.string(), role: teamRole, actorId: v.optional(v.string()) },
  handler: async (ctx, { teamId, userId, role, actorId }) => {
    const member = await findMember(ctx.db, teamId, userId);
    if (!member) return "not_found" as const;
    if (!(await actorMay(ctx.db, teamId, { actorId, target: member.role, next: role }))) {
      return "forbidden" as const;
    }
    if (leavesNoOwner(await ownerCount(ctx.db, teamId), member.role, role)) return "last_owner" as const;
    await ctx.db.patch("teamMembers", member._id, { role });
    return "done" as const;
  },
});

export const removeMember = serverMutation({
  args: { teamId: v.string(), userId: v.string(), actorId: v.optional(v.string()) },
  handler: async (ctx, { teamId, userId, actorId }) => {
    const member = await findMember(ctx.db, teamId, userId);
    if (!member) return "not_found" as const;
    if (!(await actorMay(ctx.db, teamId, { actorId, target: member.role }))) return "forbidden" as const;
    if (leavesNoOwner(await ownerCount(ctx.db, teamId), member.role, null)) return "last_owner" as const;
    await ctx.db.delete("teamMembers", member._id);
    await dropInvite(ctx.db, teamId, userId);
    // Someone put out must not walk back in with a link they saw.
    if (actorId !== undefined) {
      const links = await ctx.db
        .query("teamInviteLinks")
        .withIndex("by_team", (q) => q.eq("teamId", teamId))
        .collect();
      for (const link of links) {
        if (link.revokedAt === null) await ctx.db.patch("teamInviteLinks", link._id, { revokedAt: Date.now() });
      }
    }
    const teamProjects = await ctx.db
      .query("projects")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .collect();
    if (teamProjects.length > 0) {
      const projectIds = new Set(teamProjects.map((p) => p.id));
      const assigned = await ctx.db
        .query("issues")
        .withIndex("by_assignee", (q) => q.eq("assigneeId", userId))
        .collect();
      for (const issue of assigned) {
        if (projectIds.has(issue.projectId)) {
          await ctx.db.patch("issues", issue._id, { assigneeId: null });
        }
      }
    }
    return "done" as const;
  },
});

/** Insert, or replace the open invite for (team, email) under a new id. */
export const createInvite = serverMutation({
  args: {
    teamId: v.string(),
    email: v.string(),
    role: inviteRole,
    invitedBy: nullable(v.string()),
    expiresAt: v.number(),
  },
  handler: async (ctx, input) => {
    const existing = await ctx.db
      .query("teamInvites")
      .withIndex("by_team_email", (q) => q.eq("teamId", input.teamId).eq("email", input.email))
      .unique();
    if (existing) await ctx.db.delete("teamInvites", existing._id);
    const record = { ...input, id: crypto.randomUUID(), createdAt: Date.now() };
    await ctx.db.insert("teamInvites", record);
    return record;
  },
});

export const getInvite = serverQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const row = await ctx.db
      .query("teamInvites")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    return row && strip(row);
  },
});

export const listInvites = serverQuery({
  args: { teamId: v.string() },
  handler: async (ctx, { teamId }) => {
    const rows = await ctx.db
      .query("teamInvites")
      .withIndex("by_team_email", (q) => q.eq("teamId", teamId))
      .collect();
    return newestFirst(rows).map(strip);
  },
});

export const invitesForEmail = serverQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const rows = await ctx.db
      .query("teamInvites")
      .withIndex("by_email", (q) => q.eq("email", email))
      .collect();
    return newestFirst(rows).map(strip);
  },
});

export const revokeInvite = serverMutation({
  args: { teamId: v.string(), id: v.string() },
  handler: async (ctx, { teamId, id }) => {
    const row = await ctx.db
      .query("teamInvites")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (row && row.teamId === teamId) await ctx.db.delete("teamInvites", row._id);
  },
});

export const acceptInvite = serverMutation({
  args: { id: v.string(), userId: v.string(), now: v.number() },
  handler: async (ctx, { id, userId, now }) => {
    const invite = await ctx.db
      .query("teamInvites")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!invite) return { status: "not_found" as const };
    if (invite.expiresAt <= now) return { status: "expired" as const };
    await ctx.db.delete("teamInvites", invite._id);
    if (!(await findMember(ctx.db, invite.teamId, userId))) {
      await ctx.db.insert("teamMembers", {
        teamId: invite.teamId,
        userId,
        role: invite.role,
        createdAt: Date.now(),
      });
    }
    return { status: "accepted" as const, teamId: invite.teamId };
  },
});

export const createInviteLink = serverMutation({
  args: {
    teamId: v.string(),
    tokenHash: v.string(),
    role: inviteRole,
    createdBy: nullable(v.string()),
    expiresAt: nullable(v.number()),
    maxUses: nullable(v.number()),
  },
  handler: async (ctx, input) => {
    const record = {
      ...input,
      id: crypto.randomUUID(),
      useCount: 0,
      revokedAt: null,
      createdAt: Date.now(),
    };
    await ctx.db.insert("teamInviteLinks", record);
    return record;
  },
});

export const findInviteLink = serverQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const row = await ctx.db
      .query("teamInviteLinks")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    return row && strip(row);
  },
});

export const listInviteLinks = serverQuery({
  args: { teamId: v.string() },
  handler: async (ctx, { teamId }) => {
    const rows = await ctx.db
      .query("teamInviteLinks")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .collect();
    return newestFirst(rows).map(strip);
  },
});

export const revokeInviteLink = serverMutation({
  args: { teamId: v.string(), id: v.string(), at: v.number() },
  handler: async (ctx, { teamId, id, at }) => {
    const row = await ctx.db
      .query("teamInviteLinks")
      .withIndex("with_id", (q) => q.eq("id", id))
      .unique();
    if (!row || row.teamId !== teamId) return null;
    if (row.revokedAt !== null) return strip(row);
    await ctx.db.patch("teamInviteLinks", row._id, { revokedAt: at });
    return { ...strip(row), revokedAt: at };
  },
});

export const acceptInviteLink = serverMutation({
  args: { tokenHash: v.string(), userId: v.string(), now: v.number() },
  handler: async (ctx, { tokenHash, userId, now }) => {
    const link = await ctx.db
      .query("teamInviteLinks")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (!link) return { status: "not_found" as const };
    if (link.revokedAt !== null) return { status: "revoked" as const };
    if (link.expiresAt !== null && link.expiresAt <= now) return { status: "expired" as const };
    if (await findMember(ctx.db, link.teamId, userId)) {
      return { status: "accepted" as const, teamId: link.teamId, alreadyMember: true };
    }
    if (link.maxUses !== null && link.useCount >= link.maxUses) {
      return { status: "exhausted" as const };
    }
    await ctx.db.patch("teamInviteLinks", link._id, { useCount: link.useCount + 1 });
    await ctx.db.insert("teamMembers", {
      teamId: link.teamId,
      userId,
      role: link.role,
      createdAt: Date.now(),
    });
    await dropInvite(ctx.db, link.teamId, userId);
    return { status: "accepted" as const, teamId: link.teamId, alreadyMember: false };
  },
});
