import type { TeamworkRef } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { TeamworkApiError, hasMore, idOf, seg, str, teamworkJson, teamworkRequest, via } from "./client.ts";

export interface TeamworkCatalogOptions {
  token: string;
  /** The installation's origin. */
  apiBase: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** A webhook Tellfix made. */
export interface TeamworkWebhookInfo {
  id: string;
  event: string;
  /** False once Teamwork turned it off (events it couldn't deliver), until it is resumed. */
  active: boolean;
}

/** The task events a destination's webhooks ask for: one webhook each. */
export const TEAMWORK_WEBHOOK_EVENTS = ["TASK.COMPLETED", "TASK.REOPENED"] as const;

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `TeamworkApiError`. */
export interface TeamworkCatalog {
  /** The active projects the user can reach, by name. */
  projects(): Promise<TeamworkRef[]>;
  /** A project's task lists that aren't completed, in Teamwork's order. A 404 for a project out of reach. */
  tasklists(projectId: string): Promise<TeamworkRef[]>;
  /** Candidates for missed completion and reopening events, across the project. */
  changedTasks(projectId: string, since: Date): Promise<Array<{ id: string; done: boolean; updatedAt: number }>>;
  /** Asks Teamwork to tell `url` about one event of the project's tasks
   *  (`POST /projects/<id>/webhooks`), as a version 2 JSON webhook signed
   *  with `token`. Refused on a plan without webhooks. */
  addWebhook(projectId: string, event: string, url: string, token: string): Promise<{ id: string }>;
  /** One webhook (`GET /webhooks/<id>.json`); null when Teamwork has no such webhook. */
  webhook(id: string): Promise<TeamworkWebhookInfo | null>;
  /** Turns a webhook Teamwork turned off back on (`PUT /webhooks/<id>/resume.json`). */
  resumeWebhook(id: string): Promise<void>;
  /** Removes a webhook (`DELETE /webhooks/<id>.json`). Resolves false when Teamwork has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
}

/** v3 lists come in pages of up to 500; this many pages is plenty. */
const PAGE_SIZE = 500;
const MAX_PAGES = 20;

export function teamwork(options: TeamworkCatalogOptions): TeamworkCatalog {
  const opts = via(options);
  const unexpected = (what: string) => new TeamworkApiError(502, `Teamwork returned an unexpected ${what} body`);

  async function pages(path: string, key: string): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const body = await teamworkJson({
        ...opts,
        method: "GET",
        path: `${path}${sep}page=${page}&pageSize=${PAGE_SIZE}`,
      });
      const list = body[key];
      if (!Array.isArray(list)) throw unexpected(key);
      rows.push(...list.filter(isRecord));
      if (!hasMore(body)) break;
    }
    return rows;
  }

  return {
    async projects() {
      const rows = await pages("/projects/api/v3/projects.json?orderBy=name", "projects");
      return rows
        .flatMap((r) => {
          const id = idOf(r.id);
          const name = str(r.name);
          const status = str(r.status);
          return id && name !== undefined && (status === undefined || status === "active") ? [{ id, name }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async tasklists(projectId) {
      const rows = await pages(`/projects/api/v3/projects/${seg(projectId)}/tasklists.json`, "tasklists");
      return rows.flatMap((r) => {
        const id = idOf(r.id);
        const name = str(r.name);
        const status = str(r.status);
        return id && name !== undefined && status !== "completed" && status !== "deleted" ? [{ id, name }] : [];
      });
    },
    async changedTasks(projectId, since) {
      const query = new URLSearchParams({
        updatedAfter: since.toISOString().replace(/\.\d{3}Z$/, "Z"),
        includeCompletedTasks: "true",
        // A list completed along with its last task still holds that task.
        showCompletedLists: "true",
        "fields[tasks]": "id,status,dateUpdated",
      });
      const rows = await pages(`/projects/api/v3/projects/${seg(projectId)}/tasks.json?${query.toString()}`, "tasks");
      return rows.flatMap((row) => {
        const id = idOf(row.id);
        const updatedAt = Date.parse(str(row.dateUpdated) ?? str(row.updatedAt) ?? "");
        // A newly filed task isn't a request to reopen a closed report.
        if (!id || !(updatedAt >= since.getTime()) || (row.status !== "completed" && row.status !== "reopened"))
          return [];
        return [{ id, done: row.status === "completed", updatedAt }];
      });
    },
    async addWebhook(projectId, event, url, token) {
      const body = await teamworkJson({
        ...opts,
        method: "POST",
        path: `/projects/${seg(projectId)}/webhooks`,
        json: { webhook: { event, url, version: "2", contentType: "application/json", token } },
      });
      const id = idOf(body.id) ?? (isRecord(body.webhook) ? idOf(body.webhook.id) : undefined);
      if (!id) throw unexpected("webhook");
      return { id };
    },
    async webhook(id) {
      const res = await teamworkRequest({ ...opts, method: "GET", path: `/webhooks/${seg(id)}.json` });
      if (res.status === 404) return null;
      if (res.status !== 200) throw new TeamworkApiError(res.status, res.body);
      const hook = isRecord(res.body) && isRecord(res.body.webhook) ? res.body.webhook : undefined;
      const found = idOf(hook?.id);
      if (!hook || !found) return null;
      return {
        id: found,
        event: str(hook.event) ?? "",
        active: (str(hook.status) ?? "ACTIVE").toUpperCase() === "ACTIVE",
      };
    },
    async resumeWebhook(id) {
      await teamworkJson({ ...opts, method: "PUT", path: `/webhooks/${seg(id)}/resume.json` });
    },
    async deleteWebhook(id) {
      const res = await teamworkRequest({ ...opts, method: "DELETE", path: `/webhooks/${seg(id)}.json` });
      if (res.status >= 200 && res.status < 300) return true;
      if (res.status === 404) return false;
      throw new TeamworkApiError(res.status, res.body);
    },
  };
}
