import type { Project, ProjectTeam, Team, TeamRole } from "@tellfix/shared";

// What the dashboard shows each role. The API enforces the same rules
// (backend/src/lib/teams.ts); these only decide which controls to offer.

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

/** Projects grouped by Team, in the order their Teams first appear, followed by
 *  any Teams from `teams` that have no projects yet. A single group means the
 *  switcher needs no headings. */
export function groupByTeam(
  projects: Project[],
  teams: readonly ProjectTeam[] = [],
): Array<{ team: ProjectTeam; projects: Project[] }> {
  const groups = new Map<string, { team: ProjectTeam; projects: Project[] }>();
  for (const project of projects) {
    const group = groups.get(project.team.id) ?? { team: project.team, projects: [] };
    group.projects.push(project);
    groups.set(project.team.id, group);
  }
  for (const team of teams) {
    if (!groups.has(team.id)) {
      groups.set(team.id, { team: { id: team.id, name: team.name, role: team.role }, projects: [] });
    }
  }
  return [...groups.values()];
}

/** Deduplicated Teams the caller administers (Owner or Admin), including empty
 *  Teams from `teams`. */
export function adminTeams(projects: Project[], teams: readonly ProjectTeam[] = []): ProjectTeam[] {
  return groupByTeam(projects, teams)
    .map((g) => g.team)
    .filter((t) => canAdmin(t.role));
}

/**
 * Which Team a new project should go into from here: the current project's
 * Team when the caller can add to it, else the first Team they administer
 * (including empty Teams). Undefined lets the API pick, which makes the caller
 * a Team of their own.
 */
export function newProjectTeam(
  current: Project | null,
  projects: Project[],
  teams: readonly ProjectTeam[] = [],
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
  return teams.find((t) => canAdmin(t.role));
}
