import type { SavedView, SavedViewFilters, TeamRole } from "@tellfix/shared";
import { Hono } from "hono";
import { z } from "zod";

import { cachedTeamsWithAccess, projectAccess, teamAccess, teamsOf } from "../lib/access.ts";
import { atLeast } from "../lib/teams.ts";
import { requireModule } from "../store/modules.ts";
import type { SavedViewRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

/** Guardrail: maximum saved views per project or all-projects scope. */
export const MAX_SAVED_VIEWS_PER_SCOPE = 50;

const ALL_PROJECTS_SCOPE = "all";

const savedViewFiltersSchema = z
  .object({
    tab: z.enum(["inbox", "open", "done", "all"]).nullable().optional(),
    filter: z.enum(["all", "replay", "video", "errors", "crash", "failed_delivery"]).optional(),
    priorities: z
      .array(z.enum(["urgent", "high", "medium", "low", "none"]))
      .max(5)
      .optional(),
    sort: z.enum(["newest", "priority"]).optional(),
    q: z.string().max(500).optional(),
    hide: z.array(z.string().min(1).max(128)).max(200).optional(),
    assignee: z.string().trim().min(1).max(128).optional(),
    tag: z.string().trim().min(1).max(128).optional(),
    unresolved: z.boolean().optional(),
  })
  .strict();

const createSavedViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  visibility: z.enum(["personal", "team"]).default("personal"),
  pinned: z.boolean().default(true),
  teamId: z.string().min(1).optional(),
  filters: savedViewFiltersSchema.default({}),
});

const updateSavedViewSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    visibility: z.enum(["personal", "team"]).optional(),
    pinned: z.boolean().optional(),
    filters: savedViewFiltersSchema.optional(),
  })
  .refine(
    (b) => b.name !== undefined || b.visibility !== undefined || b.pinned !== undefined || b.filters !== undefined,
    { message: "nothing to update" },
  );

function normalizeFilters(raw: SavedViewFilters): SavedViewFilters {
  const out: SavedViewFilters = {};
  if (raw.tab !== undefined) out.tab = raw.tab;
  if (raw.filter !== undefined && raw.filter !== "all") out.filter = raw.filter;
  if (raw.priorities && raw.priorities.length > 0) {
    out.priorities = [...new Set(raw.priorities)];
  }
  if (raw.sort === "priority") out.sort = "priority";
  if (raw.q && raw.q.trim() !== "") out.q = raw.q.trim();
  if (raw.hide && raw.hide.length > 0) {
    out.hide = [...new Set(raw.hide.map((id) => id.trim()).filter(Boolean))];
  }
  if (raw.assignee && raw.assignee !== "all") out.assignee = raw.assignee;
  if (raw.tag && raw.tag !== "all") out.tag = raw.tag;
  if (raw.unresolved) out.unresolved = true;
  return out;
}

function toSavedView(row: SavedViewRecord, canEdit: boolean): SavedView {
  return {
    id: row.id,
    projectId: row.projectId,
    teamId: row.teamId,
    createdBy: row.createdBy,
    name: row.name,
    visibility: row.visibility,
    pinned: row.pinned,
    filters: row.filters,
    canEdit,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function canEditView(row: SavedViewRecord, uid: string, role: TeamRole | undefined): boolean {
  if (row.createdBy === uid) return true;
  if (row.visibility === "team" && role !== undefined && atLeast(role, "admin")) return true;
  return false;
}

/** Database-backed personal and team saved report views: mounted under `/api/projects`. */
export const savedViewsRoute = new Hono<AppEnv>()
  .get("/:id/views", async (c) => {
    const scopeId = c.req.param("id");
    const collab = requireModule(c.get("store"), "collaboration");

    if (scopeId === ALL_PROJECTS_SCOPE) {
      const uid = c.get("authUser").token?.sub;
      if (!uid) return c.json({ error: "Unauthorized" }, 401);
      const userTeams = await teamsOf(c, uid);
      const accessible = await cachedTeamsWithAccess(
        c,
        userTeams.map((t) => t.id),
      );
      const roleByTeam = new Map<string, TeamRole>();
      for (const t of userTeams) {
        if (accessible.has(t.id)) roleByTeam.set(t.id, t.role);
      }
      const rows = await collab.listSavedViews({
        projectId: null,
        userId: uid,
        teamIds: [...roleByTeam.keys()],
      });
      return c.json(
        rows.map((row) => toSavedView(row, canEditView(row, uid, row.teamId ? roleByTeam.get(row.teamId) : undefined))),
      );
    }

    const access = await projectAccess(c, scopeId, "member");
    if (access instanceof Response) return access;
    const rows = await collab.listSavedViews({
      projectId: access.project.id,
      userId: access.uid,
    });
    return c.json(rows.map((row) => toSavedView(row, canEditView(row, access.uid, access.role))));
  })
  .post("/:id/views", async (c) => {
    const scopeId = c.req.param("id");
    const parsed = createSavedViewSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const collab = requireModule(c.get("store"), "collaboration");
    const filters = normalizeFilters(parsed.data.filters);

    if (scopeId === ALL_PROJECTS_SCOPE) {
      const uid = c.get("authUser").token?.sub;
      if (!uid) return c.json({ error: "Unauthorized" }, 401);
      let teamId: string | null = null;
      let role: TeamRole | undefined;

      if (parsed.data.visibility === "team") {
        if (parsed.data.teamId) {
          const access = await teamAccess(c, parsed.data.teamId, "member");
          if (access instanceof Response) return access;
          teamId = c.get("store").teams ? access.team.id : null;
          role = access.role;
        } else {
          const userTeams = await teamsOf(c, uid);
          const accessible = await cachedTeamsWithAccess(
            c,
            userTeams.map((t) => t.id),
          );
          const first = userTeams.find((t) => accessible.has(t.id));
          if (!first) return c.json({ error: "No accessible team for a team view" }, 400);
          teamId = c.get("store").teams ? first.id : null;
          role = first.role;
        }
      }

      const existingCount = await collab.countSavedViews({ projectId: null, userId: uid, teamId });
      if (existingCount >= MAX_SAVED_VIEWS_PER_SCOPE) {
        return c.json(
          { error: `Saved view limit reached (maximum ${MAX_SAVED_VIEWS_PER_SCOPE} views per scope)` },
          400,
        );
      }

      const created = await collab.createSavedView({
        projectId: null,
        teamId,
        createdBy: uid,
        name: parsed.data.name,
        visibility: parsed.data.visibility,
        pinned: parsed.data.pinned,
        filters,
      });
      return c.json(toSavedView(created, canEditView(created, uid, role)), 201);
    }

    const access = await projectAccess(c, scopeId, "member");
    if (access instanceof Response) return access;

    const existingCount = await collab.countSavedViews({
      projectId: access.project.id,
      userId: access.uid,
      teamId: c.get("store").teams ? access.team.id : null,
    });
    if (existingCount >= MAX_SAVED_VIEWS_PER_SCOPE) {
      return c.json({ error: `Saved view limit reached (maximum ${MAX_SAVED_VIEWS_PER_SCOPE} views per scope)` }, 400);
    }

    const created = await collab.createSavedView({
      projectId: access.project.id,
      teamId: c.get("store").teams ? access.team.id : null,
      createdBy: access.uid,
      name: parsed.data.name,
      visibility: parsed.data.visibility,
      pinned: parsed.data.pinned,
      filters,
    });
    return c.json(toSavedView(created, canEditView(created, access.uid, access.role)), 201);
  })
  .patch("/:id/views/:viewId", async (c) => {
    const scopeId = c.req.param("id");
    const viewId = c.req.param("viewId");
    const parsed = updateSavedViewSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const collab = requireModule(c.get("store"), "collaboration");
    const existing = await collab.getSavedView(viewId);
    if (!existing) return c.json({ error: "Saved view not found" }, 404);

    let uid: string;
    let role: TeamRole | undefined;
    let nextTeamId: string | null | undefined;

    if (scopeId === ALL_PROJECTS_SCOPE) {
      const sub = c.get("authUser").token?.sub;
      if (!sub) return c.json({ error: "Unauthorized" }, 401);
      uid = sub;
      if (existing.projectId !== null) return c.json({ error: "Saved view not found" }, 404);

      if (existing.visibility === "personal") {
        if (existing.createdBy !== uid) return c.json({ error: "Saved view not found" }, 404);
      } else if (existing.teamId) {
        const access = await teamAccess(c, existing.teamId, "member");
        if (access instanceof Response) return access;
        role = access.role;
      }

      if (!canEditView(existing, uid, role)) {
        return c.json({ error: "Only the view creator or team admins can edit this team view" }, 403);
      }

      if (parsed.data.visibility === "personal" && existing.visibility !== "personal") {
        if (existing.createdBy !== uid) {
          return c.json({ error: "Only the view creator can make a team view personal" }, 403);
        }
        nextTeamId = null;
      } else if (parsed.data.visibility === "team" && existing.visibility !== "team") {
        const userTeams = await teamsOf(c, uid);
        const accessible = await cachedTeamsWithAccess(
          c,
          userTeams.map((t) => t.id),
        );
        const first = userTeams.find((t) => accessible.has(t.id));
        if (!first) return c.json({ error: "No accessible team for a team view" }, 400);
        nextTeamId = c.get("store").teams ? first.id : null;
        role = first.role;
      }
    } else {
      const access = await projectAccess(c, scopeId, "member");
      if (access instanceof Response) return access;
      uid = access.uid;
      role = access.role;
      if (existing.projectId !== access.project.id) return c.json({ error: "Saved view not found" }, 404);
      if (existing.visibility === "personal" && existing.createdBy !== uid) {
        return c.json({ error: "Saved view not found" }, 404);
      }
      if (!canEditView(existing, uid, role)) {
        return c.json({ error: "Only the view creator or team admins can edit this team view" }, 403);
      }
      if (parsed.data.visibility === "personal" && existing.visibility !== "personal" && existing.createdBy !== uid) {
        return c.json({ error: "Only the view creator can make a team view personal" }, 403);
      }
    }

    const updated = await collab.updateSavedView(existing.id, {
      ...(parsed.data.name !== undefined && { name: parsed.data.name }),
      ...(parsed.data.visibility !== undefined && { visibility: parsed.data.visibility }),
      ...(nextTeamId !== undefined && { teamId: nextTeamId }),
      ...(parsed.data.pinned !== undefined && { pinned: parsed.data.pinned }),
      ...(parsed.data.filters !== undefined && { filters: normalizeFilters(parsed.data.filters) }),
    });
    if (!updated) return c.json({ error: "Saved view not found" }, 404);
    return c.json(toSavedView(updated, canEditView(updated, uid, role)));
  })
  .delete("/:id/views/:viewId", async (c) => {
    const scopeId = c.req.param("id");
    const viewId = c.req.param("viewId");
    const collab = requireModule(c.get("store"), "collaboration");
    const existing = await collab.getSavedView(viewId);
    if (!existing) return c.json({ error: "Saved view not found" }, 404);

    if (scopeId === ALL_PROJECTS_SCOPE) {
      const uid = c.get("authUser").token?.sub;
      if (!uid) return c.json({ error: "Unauthorized" }, 401);
      if (existing.projectId !== null) return c.json({ error: "Saved view not found" }, 404);
      let role: TeamRole | undefined;
      if (existing.visibility === "personal") {
        if (existing.createdBy !== uid) return c.json({ error: "Saved view not found" }, 404);
      } else if (existing.teamId) {
        const access = await teamAccess(c, existing.teamId, "member");
        if (access instanceof Response) return access;
        role = access.role;
      }
      if (!canEditView(existing, uid, role)) {
        return c.json({ error: "Only the view creator or team admins can delete this team view" }, 403);
      }
    } else {
      const access = await projectAccess(c, scopeId, "member");
      if (access instanceof Response) return access;
      if (existing.projectId !== access.project.id) return c.json({ error: "Saved view not found" }, 404);
      if (existing.visibility === "personal" && existing.createdBy !== access.uid) {
        return c.json({ error: "Saved view not found" }, 404);
      }
      if (!canEditView(existing, access.uid, access.role)) {
        return c.json({ error: "Only the view creator or team admins can delete this team view" }, 403);
      }
    }

    const deleted = await collab.deleteSavedView(existing.id);
    if (!deleted) return c.json({ error: "Saved view not found" }, 404);
    return c.json({ ok: true });
  });
