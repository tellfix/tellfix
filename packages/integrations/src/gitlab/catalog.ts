import type { GitlabProject } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { GITLAB_URL, GitlabApiError, gitlabRequest, int, isRecord, projectRef, str } from "./client.ts";

/** GitLab's roles, as its API numbers them. */
export const GITLAB_DEVELOPER = 30;
export const GITLAB_MAINTAINER = 40;

/** How many projects the picker lists for one search. */
const PROJECTS_MAX = 50;

export interface GitlabCatalogOptions {
  token: string;
  /** Default https://gitlab.com. */
  baseUrl?: string;
  fetch?: FetchLike;
}

/** Who a token belongs to: a person, or the bot user of a project or group
 *  access token. */
export interface GitlabUser {
  id: number;
  username: string;
}

/** What a GitLab connection can see. Each call throws `GitlabApiError`. */
export interface GitlabCatalog {
  user(): Promise<GitlabUser>;
  /** A pasted access token's scopes; null when the server can't say (older
   *  than GitLab 15.5, or an OAuth token). */
  tokenScopes(): Promise<string[] | null>;
  /** Projects the token's user can file issues in (Developer or higher),
   *  most recently active first; `search` narrows them by name or path. */
  projects(search?: string): Promise<GitlabProject[]>;
  /** One project, by id; a 404 when it doesn't exist or can't be seen. */
  project(id: number): Promise<GitlabProject>;
}

export function gitlab(options: GitlabCatalogOptions): GitlabCatalog {
  const get = (path: string) =>
    gitlabRequest({
      method: "GET",
      baseUrl: options.baseUrl ?? GITLAB_URL,
      path,
      token: options.token,
      fetch: options.fetch,
    });

  return {
    async user() {
      const body = await get("/user");
      const id = isRecord(body) ? int(body.id) : undefined;
      const username = isRecord(body) ? str(body.username) : undefined;
      if (id === undefined || !username) throw new GitlabApiError(502, "GitLab returned an unexpected user");
      return { id, username };
    },
    async tokenScopes() {
      let body: unknown;
      try {
        body = await get("/personal_access_tokens/self");
      } catch (err) {
        if (err instanceof GitlabApiError && err.status === 404) return null;
        throw err;
      }
      const scopes = isRecord(body) && Array.isArray(body.scopes) ? body.scopes : null;
      return scopes ? scopes.filter((s): s is string => typeof s === "string") : null;
    },
    async projects(search) {
      const query = new URLSearchParams({
        membership: "true",
        min_access_level: String(GITLAB_DEVELOPER),
        archived: "false",
        order_by: "last_activity_at",
        per_page: String(PROJECTS_MAX),
        ...(search?.trim() && { search: search.trim(), search_namespaces: "true" }),
      });
      const body = await get(`/projects?${query.toString()}`);
      return (Array.isArray(body) ? body : []).map(projectOf).filter((p): p is GitlabProject => p !== null);
    },
    async project(id) {
      const found = projectOf(await get(`/projects/${projectRef(id)}`));
      if (!found) throw new GitlabApiError(502, "GitLab returned an unexpected project");
      return found;
    },
  };
}

/** A project as GitLab lists it, with the token user's role in it: the
 *  higher of the role given in the project and the one from its group. */
export function projectOf(v: unknown): GitlabProject | null {
  if (!isRecord(v)) return null;
  const id = int(v.id);
  const pathWithNamespace = str(v.path_with_namespace);
  const webUrl = str(v.web_url);
  if (id === undefined || !pathWithNamespace || !webUrl) return null;
  const permissions = isRecord(v.permissions) ? v.permissions : {};
  const level = (access: unknown) => (isRecord(access) ? (int(access.access_level) ?? 0) : 0);
  const accessLevel = Math.max(level(permissions.project_access), level(permissions.group_access));
  return {
    id,
    name: str(v.name_with_namespace) ?? pathWithNamespace,
    pathWithNamespace,
    webUrl,
    accessLevel,
  };
}
