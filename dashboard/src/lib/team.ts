import type { Project, ProjectTeam, Team, TeamInviteLink, TeamRole } from "@tellfix/shared";

import { ApiError } from "./api";

// What the dashboard shows each role. The API enforces the same rules
// (backend/src/lib/teams.ts); these only decide which controls to offer.

export const MAX_BATCH_INVITES = 25;

export const INVITE_LINK_EXPIRY_OPTIONS = [
  { value: "1", label: "1 day" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "never", label: "Never expires" },
] as const;

export const DEFAULT_INVITE_LINK_EXPIRY = "7";

export type InviteLinkStatus = "active" | "revoked" | "expired" | "exhausted";

export const INVITE_LINK_STATUS_LABELS: Record<InviteLinkStatus, string> = {
  active: "Active",
  revoked: "Revoked",
  expired: "Expired",
  exhausted: "Limit reached",
};

/** Parses addresses separated by commas, semicolons, spaces or new lines, also
 *  as mail apps copy them ("Pat Lee <pat@acme.io>"). Drops repeats, ignoring
 *  case, and keeps the order. */
export function parseInviteEmails(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const parts = raw.split(/[,;\n\r]+/).flatMap((part) => {
    const named = [...part.matchAll(/<([^<>]+)>/g)].map((m) => m[1] ?? "");
    return named.length > 0 ? named : part.split(/\s+/);
  });
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Current status of a shareable team invite link. */
export function inviteLinkStatus(link: TeamInviteLink, now = Date.now()): InviteLinkStatus {
  if (link.revokedAt !== null) return "revoked";
  if (link.expiresAt !== null && Date.parse(link.expiresAt) <= now) return "expired";
  if (link.maxUses !== null && link.useCount >= link.maxUses) return "exhausted";
  return "active";
}

export const ROLE_LABELS: Record<TeamRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

export const ROLE_HINTS: Record<TeamRole, string> = {
  owner: "Everything, including other owners",
  admin: "Projects, integrations and members",
  member: "Reads reports and resends them",
};

/** Admins and Owners manage projects, integrations and people. */
export function canAdmin(role: TeamRole): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Whether `actor` may change someone who is `target`, to `next` when given (a
 * removal otherwise). Owners may do anything; Admins manage Admins and Members
 * but neither touch Owners nor make them.
 */
export function mayManage(actor: TeamRole, target: TeamRole, next?: TeamRole): boolean {
  if (actor === "owner") return true;
  if (actor !== "admin") return false;
  return target !== "owner" && next !== "owner";
}

/** The roles `actor` may give someone who is `target` now. */
export function assignableRoles(actor: TeamRole, target: TeamRole): TeamRole[] {
  return (["owner", "admin", "member"] as const).filter((next) => mayManage(actor, target, next));
}

/** True once an invite can no longer be accepted. */
export function inviteExpired(expiresAt: string, now = Date.now()): boolean {
  return Date.parse(expiresAt) <= now;
}

/** Projects grouped by Team, in the order their Teams first appear. A single
 *  group means the switcher needs no headings. */
export function groupByTeam(projects: Project[]): Array<{ team: ProjectTeam; projects: Project[] }> {
  const groups = new Map<string, { team: ProjectTeam; projects: Project[] }>();
  for (const project of projects) {
    const group = groups.get(project.team.id) ?? { team: project.team, projects: [] };
    group.projects.push(project);
    groups.set(project.team.id, group);
  }
  return [...groups.values()];
}

/** Teams with no projects yet. Not one whose plan has ended: it may have
 *  projects, which aren't listed until it has a plan again. */
export function emptyTeams(projects: Project[], teams: readonly Team[]): Team[] {
  return teams.filter((t) => !t.planEnded && !projects.some((p) => p.team.id === t.id));
}

/** The Teams the caller can add a project to: those they administer that have
 *  a plan, the ones with projects first. */
export function adminTeams(projects: Project[], teams: readonly Team[] = []): ProjectTeam[] {
  return [...groupByTeam(projects).map((g) => g.team), ...emptyTeams(projects, teams)].filter((t) => canAdmin(t.role));
}

/**
 * Which Team a new project should go into from here: the current project's
 * Team when the caller can add to it, else the first Team they administer.
 * Undefined lets the API pick, which makes the caller a Team of their own.
 */
export function newProjectTeam(
  current: Project | null,
  projects: Project[],
  teams: readonly Team[] = [],
): string | undefined {
  if (current && canAdmin(current.team.role)) return current.team.id;
  return adminTeams(projects, teams)[0]?.id;
}

/**
 * Where a project made from the empty home page goes: the oldest Team the
 * caller administers, such as one whose projects were all deleted or one they
 * were invited to before it had any. Undefined lets the API make them a Team.
 */
export function onboardingTeam(teams: Team[]): Team | undefined {
  return teams.find((t) => !t.planEnded && canAdmin(t.role));
}

/** The longest name the API takes for a project. */
export const PROJECT_NAME_MAX = 100;

/** Said where a project would go into a Team made for the caller. */
export const OWN_TEAM_HINT = "It goes in a new team of your own, on your own plan or trial.";

/** Why a project couldn't be made. A Team the caller has left, or no longer
 *  administers, answers with little more than "Not found". */
export function createProjectError(err: unknown): string {
  if (err instanceof ApiError && (err.status === 404 || err.status === 403))
    return "You can't add projects to this team any more. Reload the page to see your teams.";
  return (err as Error).message;
}
