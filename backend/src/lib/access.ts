import type { TeamRole } from "@tellfix/shared";
import type { Context } from "hono";

import type { IssueRecord, ProjectRecord, TeamRecord } from "../store/types.ts";
import type { AppEnv, RequestAccessCache } from "../types.ts";
import { benefitsForTeams, type TeamBenefits } from "./billing.ts";
import { issueFileKeys } from "./retention.ts";
import { atLeast } from "./teams.ts";

// Who may reach a Team's things. Every route that reads or changes a Team, or
// a project or connection it owns, asks here rather than comparing ids
// itself. Roles are read from the store on every request, never from the
// session, so removing someone takes effect at once.

export interface TeamAccess {
  uid: string;
  team: TeamRecord;
  benefits: TeamBenefits;
  role: TeamRole;
}

/**
 * The one Team of a deployment whose store has no teams module. Everyone who
 * can sign in owns it and so sees every project, which is why createApp then
 * insists on `auth.allowedEmailDomains`.
 */
export const EVERYONE_TEAM: TeamRecord = { id: "everyone", name: "Everyone", createdAt: new Date(0) };

const FORBIDDEN: Record<TeamRole, string> = {
  member: "Only members of this team can do that",
  admin: "Only team admins can do that",
  owner: "Only the team's owners can do that",
};

/** Returns the request-scoped access cache on `c`, creating it on first use. */
export function getAccessCache(c: Context<AppEnv>): RequestAccessCache {
  let cache = c.get("accessCache");
  if (!cache) {
    cache = { teamsByUser: new Map(), teamAccess: new Map() };
    c.set("accessCache", cache);
  }
  return cache;
}

/** Request-memoized `teamsWithAccess`: resolves only team ids not yet checked
 *  on this request, and stores every decision for downstream handlers. */
export async function cachedTeamsWithAccess(c: Context<AppEnv>, teamIds: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(teamIds)];
  if (unique.length === 0) return new Set();
  const cache = getAccessCache(c);
  const missing = unique.filter((id) => !cache.teamAccess.has(id));
  if (missing.length > 0) {
    const granted = await benefitsForTeams(c.get("deps"), missing);
    for (const id of missing) {
      cache.teamAccess.set(id, granted.get(id) ?? null);
    }
  }
  return new Set(unique.filter((id) => cache.teamAccess.get(id) != null));
}

export async function teamBenefits(c: Context<AppEnv>, teamId: string) {
  await cachedTeamsWithAccess(c, [teamId]);
  return getAccessCache(c).teamAccess.get(teamId) ?? null;
}

export function inHistory(issue: IssueRecord, since?: number) {
  return since === undefined || issue.createdAt.getTime() >= since;
}

/** Report files are stored as projectId/issueId/filename. Check both the
 * report and its key before serving bytes from a time-limited history. */
export async function fileInHistory(c: Context<AppEnv>, key: string, since?: number) {
  const [projectId, id] = key.split("/");
  const issue = id && (await c.get("store").issues.get(id));
  return !!issue && issue.projectId === projectId && inHistory(issue, since) && issueFileKeys(issue).includes(key);
}

/** Resolve the stored preference on every read, including after a downgrade. */
export function widgetBrand(project: ProjectRecord, branding: TeamBenefits["branding"]) {
  if (branding === "powered-by" || project.widgetBrand == null) return null;
  return branding === "white-label" ? project.widgetBrand : "";
}

/**
 * The caller's access to a Team, needing at least `min`. Otherwise the
 * response to send: 404 to someone outside the Team (nothing is revealed),
 * 403 to a member without the role, 402 when the Team's plan has lapsed.
 */
export async function teamAccess(c: Context<AppEnv>, teamId: string, min: TeamRole): Promise<TeamAccess | Response> {
  const uid = c.get("authUser").token?.sub;
  if (!uid) return c.json({ error: "Unauthorized" }, 401);
  const { teams } = c.get("store");
  if (!teams) {
    if (teamId !== EVERYONE_TEAM.id) return c.json({ error: "Not found" }, 404);
    return { uid, team: EVERYONE_TEAM, role: "owner", benefits: { branding: "white-label" } };
  }
  const [membership, team] = await Promise.all([teams.membership(teamId, uid), teams.get(teamId)]);
  if (!membership || !team) return c.json({ error: "Not found" }, 404);
  if (!atLeast(membership.role, min)) return c.json({ error: FORBIDDEN[min] }, 403);
  const benefits = await teamBenefits(c, team.id);
  if (!benefits) {
    return c.json({ error: "Subscription required", code: "subscription_required" }, 402);
  }
  return { uid, team, role: membership.role, benefits };
}

/** The Teams the user is in, with their role: just the implicit one when the
 *  store has no teams module. Memoized per request. */
export async function teamsOf(c: Context<AppEnv>, uid: string): Promise<Array<TeamRecord & { role: TeamRole }>> {
  const { teams } = c.get("store");
  if (!teams) return [{ ...EVERYONE_TEAM, role: "owner" }];
  const cache = getAccessCache(c);
  let pending = cache.teamsByUser.get(uid);
  if (!pending) {
    pending = teams.listForUser(uid);
    cache.teamsByUser.set(uid, pending);
  }
  return pending;
}

/** The caller's access to a project, through its Team. */
export async function projectAccess(
  c: Context<AppEnv>,
  projectId: string,
  min: TeamRole,
): Promise<(TeamAccess & { project: ProjectRecord }) | Response> {
  const project = await c.get("store").projects.get(projectId);
  if (!project) return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, project.teamId, min);
  return access instanceof Response ? access : { ...access, project };
}

/**
 * Whether the caller belongs to the Team that owns `project`, whatever that
 * Team's plan. For reports from the browser extension, which are taken like
 * the widget's even when the plan has lapsed (requireSubscription leaves
 * /ingest open for the same reason): a lapsed plan locks the dashboard, it
 * does not drop reports.
 */
export async function isProjectMember(c: Context<AppEnv>, project: ProjectRecord): Promise<boolean> {
  const uid = c.get("authUser").token?.sub;
  if (!uid) return false;
  const { teams } = c.get("store");
  if (!teams) return project.teamId === EVERYONE_TEAM.id;
  return (await teams.membership(project.teamId, uid)) !== null;
}

/**
 * The issue and its caller, when the caller may work on it; otherwise the
 * response to send. Access is the issue's project's, through its Team: every
 * member may read and triage (404 outside the Team, the same as no issue;
 * 402 when the Team's plan has lapsed). The one place issue access is decided.
 * `anyAge` also reaches reports past the plan's history: for taking things
 * away (deleting, revoking a link), which must not need an upgrade.
 */
export async function issueAccess(
  c: Context<AppEnv>,
  id: string,
  min: TeamRole = "member",
  { anyAge = false } = {},
): Promise<
  { uid: string; role: TeamRole; issue: IssueRecord; project: ProjectRecord; benefits: TeamBenefits } | Response
> {
  const issue = await c.get("store").issues.get(id);
  if (!issue) return c.json({ error: "Not found" }, 404);
  const access = await projectAccess(c, issue.projectId, min);
  if (access instanceof Response) return access;
  if (!anyAge && !inHistory(issue, access.benefits.since)) return c.json({ error: "Not found" }, 404);
  return { ...access, issue };
}

/**
 * Batched version of `issueAccess` for bulk operations: fetches all issues in
 * one store call, then validates each id in caller order while caching project
 * and team access checks for the duration of the request.
 */
export async function issuesAccess(
  c: Context<AppEnv>,
  ids: readonly string[],
  min: TeamRole = "member",
  { anyAge = false } = {},
): Promise<{ uid: string; issues: Map<string, IssueRecord>; projects: Map<string, ProjectRecord> } | Response> {
  const uid = c.get("authUser").token?.sub;
  if (!uid) return c.json({ error: "Unauthorized" }, 401);
  const store = c.get("store");
  const fetched = await store.issues.getMany(ids);
  const byId = new Map(fetched.map((issue) => [issue.id, issue]));
  const projects = new Map<string, ProjectRecord>();
  const teams = new Map<string, TeamAccess>();
  for (const id of ids) {
    const issue = byId.get(id);
    if (!issue) return c.json({ error: "Not found" }, 404);
    let project = projects.get(issue.projectId);
    if (!project) {
      const fetchedProject = await store.projects.get(issue.projectId);
      if (!fetchedProject) return c.json({ error: "Not found" }, 404);
      project = fetchedProject;
      projects.set(issue.projectId, project);
    }
    let access = teams.get(project.teamId);
    if (!access) {
      const teamResult = await teamAccess(c, project.teamId, min);
      if (teamResult instanceof Response) return teamResult;
      access = teamResult;
      teams.set(project.teamId, access);
    }
    if (!anyAge && !inHistory(issue, access.benefits.since)) return c.json({ error: "Not found" }, 404);
  }
  return { uid, issues: byId, projects };
}
