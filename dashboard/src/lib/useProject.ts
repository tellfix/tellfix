import { useOutletContext } from "react-router";
import type { Project, Team } from "@tellfix/shared";

/** localStorage key remembering the project `/` forwards to. */
export const LAST_PROJECT_KEY = "tellfix:lastProject";

/** Sentinel :projectId for the combined view of every project. Safe because
 *  real project ids are UUIDs. */
export const ALL_PROJECTS = "all";

/** Context provided by ProjectLayout to every project-scoped page.
 *  `project` is null in the all-projects view. */
export interface ProjectOutletContext {
  project: Project | null;
  projects: Project[];
  /** All Teams the caller belongs to, including Teams with no projects yet. */
  teams?: Team[];
  /** Add a newly created project to the layout's cache. */
  addProject?: (next: Project) => void;
  /** Patch the project in the layout's cache after a mutation. */
  setProject: (next: Project) => void;
  /** Drop a project from the layout's cache after deleting it. */
  removeProject: (id: string) => void;
  /** Rename a Team on every project of it in the layout's cache. */
  setTeamName: (teamId: string, name: string) => void;
}

/** The project with an import's new reports in its counts, which the sidebar shows. */
export function withImported(project: Project, added: { created: number; features: number }): Project {
  return {
    ...project,
    ...(project.issueCount !== undefined && { issueCount: project.issueCount + added.created }),
    ...(project.featureRequestCount !== undefined && {
      featureRequestCount: project.featureRequestCount + added.features,
    }),
  };
}

export function useProject(): ProjectOutletContext {
  return useOutletContext<ProjectOutletContext>();
}

/** Where `/` forwards: the remembered all-view (only meaningful with several
 *  projects), else the remembered project, else the first. Null when there are
 *  no projects (onboarding stays on screen). */
export function homeTarget(projects: Project[], last: string | null): string | null {
  if (last === ALL_PROJECTS && projects.length > 1) return `/projects/${ALL_PROJECTS}`;
  const target = projects.find((p) => p.id === last) ?? projects[0];
  return target ? `/projects/${target.id}` : null;
}
