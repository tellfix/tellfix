import type { BasecampRef } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { seg } from "../http.ts";
import { isRecord, records as arrayOf, str } from "../json.ts";
import { BasecampApiError, basecampData, basecampList, basecampRequest, idOf } from "./client.ts";

export interface BasecampCatalogOptions {
  token: string;
  accountId: string;
  apiUrl?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** A project, with its to-do set: where its to-do lists are. Absent when
 *  the project's To-dos tool is turned off. */
export interface BasecampProject extends BasecampRef {
  active: boolean;
  todosetId?: string;
}

/** A webhook on a project. */
export interface BasecampWebhookInfo {
  id: string;
  payloadUrl: string;
  /** False once Basecamp gave up on it (ten failed deliveries in a row). */
  active: boolean;
}

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `BasecampApiError`. */
export interface BasecampCatalog {
  /** The account's active projects that have a To-dos tool, by name. */
  projects(): Promise<BasecampRef[]>;
  /** One project; a 404 when it is gone or out of reach. */
  project(projectId: string): Promise<BasecampProject>;
  /** A project's active to-do lists, in Basecamp's order. Empty when the
   *  project has no To-dos tool. */
  todolists(projectId: string): Promise<BasecampRef[]>;
  /** One active to-do list of the project, read on its own (so a list past
   *  the pages `todolists` reads is found too); null when it is gone,
   *  archived or trashed, or in another project. */
  todolist(projectId: string, todolistId: string): Promise<BasecampRef | null>;
  /** Asks Basecamp to tell `payloadUrl` about the project's to-dos. */
  addWebhook(projectId: string, payloadUrl: string, types: readonly string[]): Promise<{ id: string }>;
  /** One webhook; null when Basecamp has no such webhook. */
  webhook(id: string): Promise<BasecampWebhookInfo | null>;
  /** A project's webhooks. */
  webhooks(projectId: string): Promise<BasecampWebhookInfo[]>;
  /** Removes a webhook. Resolves false when Basecamp has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
}

export function basecamp(options: BasecampCatalogOptions): BasecampCatalog {
  const opts = {
    token: options.token,
    accountId: options.accountId,
    ...(options.apiUrl && { apiUrl: options.apiUrl }),
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.sleep && { sleep: options.sleep }),
  };
  const unexpected = (what: string) => new BasecampApiError(502, `Basecamp returned an unexpected ${what} body`);
  const project = async (projectId: string): Promise<BasecampProject> => {
    const data = await basecampData({ ...opts, method: "GET", path: `/projects/${seg(projectId)}.json` });
    const p = projectOf(data);
    if (!p) throw unexpected("project");
    return p;
  };
  return {
    async projects() {
      // Active is the default: archived and trashed ones aren't listed.
      const rows = await basecampList("/projects.json", opts);
      return rows
        .flatMap((r) => {
          const p = projectOf(r);
          return p?.active && p.todosetId ? [{ id: p.id, name: p.name }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    project,
    async todolists(projectId) {
      const { todosetId } = await project(projectId);
      if (!todosetId) return [];
      const rows = await basecampList(`/todosets/${seg(todosetId)}/todolists.json`, opts);
      return rows.flatMap((r) => {
        const id = idOf(r.id);
        const name = str(r.title) ?? str(r.name);
        return id && name !== undefined ? [{ id, name }] : [];
      });
    },
    async todolist(projectId, todolistId) {
      const res = await basecampRequest({ ...opts, method: "GET", path: `/todolists/${seg(todolistId)}.json` });
      if (res.status === 404 || res.status === 403) return null;
      if (res.status !== 200) throw new BasecampApiError(res.status, res.body);
      if (!isRecord(res.body)) throw unexpected("to-do list");
      const id = idOf(res.body.id);
      const name = str(res.body.title) ?? str(res.body.name);
      const bucket = isRecord(res.body.bucket) ? idOf(res.body.bucket.id) : undefined;
      if (!id || name === undefined) throw unexpected("to-do list");
      if (bucket !== projectId || (str(res.body.status) ?? "active") !== "active") return null;
      return { id, name };
    },
    async addWebhook(projectId, payloadUrl, types) {
      // Webhooks are still made on the project's own (bucket) path.
      const data = await basecampData({
        ...opts,
        method: "POST",
        path: `/buckets/${seg(projectId)}/webhooks.json`,
        body: { payload_url: payloadUrl, types },
      });
      const id = isRecord(data) ? idOf(data.id) : undefined;
      if (!id) throw unexpected("webhook");
      return { id };
    },
    async webhook(id) {
      const res = await basecampRequest({ ...opts, method: "GET", path: `/webhooks/${seg(id)}.json` });
      if (res.status === 404) return null;
      if (res.status !== 200) throw new BasecampApiError(res.status, res.body);
      return webhookOf(res.body);
    },
    async webhooks(projectId) {
      const rows = await basecampList(`/buckets/${seg(projectId)}/webhooks.json`, opts);
      return rows.flatMap((r) => {
        const w = webhookOf(r);
        return w ? [w] : [];
      });
    },
    async deleteWebhook(id) {
      const res = await basecampRequest({ ...opts, method: "DELETE", path: `/webhooks/${seg(id)}.json` });
      if (res.status === 204 || res.status === 200) return true;
      if (res.status === 404) return false;
      throw new BasecampApiError(res.status, res.body);
    },
  };
}

function projectOf(v: unknown): BasecampProject | undefined {
  if (!isRecord(v)) return undefined;
  const id = idOf(v.id);
  const name = str(v.name);
  if (!id || name === undefined) return undefined;
  // The project's tools; the to-do set is the one named "todoset".
  const todoset = arrayOf(v.dock).find((d) => d.name === "todoset" && d.enabled !== false);
  const todosetId = idOf(todoset?.id);
  return { id, name, active: (str(v.status) ?? "active") === "active", ...(todosetId && { todosetId }) };
}

function webhookOf(v: unknown): BasecampWebhookInfo | null {
  if (!isRecord(v)) return null;
  const id = idOf(v.id);
  const payloadUrl = str(v.payload_url);
  return id && payloadUrl ? { id, payloadUrl, active: v.active !== false } : null;
}
