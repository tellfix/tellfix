import { useOutletContext } from "react-router";
import type { Project, SavedView, Team } from "@tellfix/shared";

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
  /** Merge what a mutation changed into the project in the layout's cache.
   *  Pass only that (see `savedFields`): the rest of a response can be older
   *  than what another save has put there since. */
  setProject: (changed: ProjectChange) => void;
  /** Drop a project from the layout's cache after deleting it. */
  removeProject: (id: string) => void;
  /** Rename a Team on every project of it in the layout's cache. */
  setTeamName: (teamId: string, name: string) => void;
  /** Saved views for the current project or All-projects scope. */
  savedViews?: SavedView[];
  /** Add a newly created saved view to the layout's sidebar list. */
  addSavedView?: (next: SavedView) => void;
  /** Update an existing saved view in the layout's sidebar list. */
  updateSavedView?: (next: SavedView) => void;
  /** Remove a deleted saved view from the layout's sidebar list. */
  removeSavedView?: (id: string) => void;
  /** The sidebar's "New view" was clicked, maybe on another page: Reports opens
   *  its Save view popover once it can, then calls `clearSaveViewRequest`. */
  saveViewRequested?: boolean;
  clearSaveViewRequest?: () => void;
}

/** Some of a project's fields, and whose they are. */
export type ProjectChange = Pick<Project, "id"> & Partial<Project>;

/** The fields a save sent, as the server now has them. */
export function savedFields(updated: Project, sent: { [K in keyof Project]?: unknown }): ProjectChange {
  const keys = Object.keys(sent) as Array<keyof Project>;
  return { ...Object.fromEntries(keys.map((key) => [key, updated[key]])), id: updated.id };
}

/** An import's new reports added to the project's counts, which the sidebar shows. */
export function withImported(project: Project, added: { created: number; features: number }): ProjectChange {
  return {
    id: project.id,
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
