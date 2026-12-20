import type { AsanaRef } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { AsanaApiError, asanaData, asanaList, asanaRequest, dataOf, seg, str } from "./client.ts";

export interface AsanaCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Who a token acts as. */
export interface AsanaUser {
  id: string;
  /** Their name, else their email. */
  name: string;
}

/** A project, with the workspace it is in. */
export interface AsanaProject extends AsanaRef {
  workspaceId: string;
  archived: boolean;
}

/** A webhook this app made for the token's user. */
export interface AsanaWebhookInfo {
  id: string;
  target: string;
  resourceId?: string;
  active: boolean;
}

/** One filter on a webhook: only events that pass one of them are sent. */
export interface AsanaWebhookFilter {
  resource_type: string;
  action: string;
  /** For `changed` only: only changes to these fields. */
  fields?: string[];
}

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `AsanaApiError`. */
export interface AsanaCatalog {
  /** Who the token is: proves it works. */
  me(): Promise<AsanaUser>;
  /** The workspaces (and organizations) the person is in, by name. */
  workspaces(): Promise<AsanaRef[]>;
  /** A workspace's projects that aren't archived, by name. */
  projects(workspaceId: string): Promise<AsanaRef[]>;
  /** One project; a 404 when it is gone or out of reach. */
  project(projectId: string): Promise<AsanaProject>;
  /** A project's sections, in the project's order. */
  sections(projectId: string): Promise<AsanaRef[]>;
  /**
   * Asks Asana to tell `target` about changes to `resource`. Asana checks
   * the target first: it POSTs to it with an `X-Hook-Secret` header, which
   * has to come back in the answer, before this call returns. The secret
   * also comes back in the answer to this call: it signs every event.
   */
  addWebhook(hook: {
    resource: string;
    target: string;
    filters?: AsanaWebhookFilter[];
  }): Promise<{ id: string; secret: string }>;
  /** The webhooks this app made for the token's user in a workspace. */
  webhooks(workspaceId: string): Promise<AsanaWebhookInfo[]>;
  /** Removes a webhook. Resolves false when Asana has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
}

export function asana(options: AsanaCatalogOptions): AsanaCatalog {
  const get = (path: string) => asanaData({ method: "GET", path, ...options });
  const unexpected = (what: string) => new AsanaApiError(502, `Asana returned an unexpected ${what} body`);
  const byName = (a: AsanaRef, b: AsanaRef) => a.name.localeCompare(b.name);
  return {
    async me() {
      const data = await get("/users/me?opt_fields=name,email");
      const id = isRecord(data) ? str(data.gid) : undefined;
      if (!isRecord(data) || !id) throw unexpected("user");
      return { id, name: str(data.name) || str(data.email) || id };
    },
    async workspaces() {
      return refs(await asanaList("/workspaces?opt_fields=name", options)).sort(byName);
    },
    async projects(workspaceId) {
      return refs(
        await asanaList(`/workspaces/${seg(workspaceId)}/projects?archived=false&opt_fields=name,archived`, options),
      ).sort(byName);
    },
    async project(projectId) {
      const data = await get(`/projects/${seg(projectId)}?opt_fields=name,archived,workspace`);
      const ref = refOf(data);
      const workspaceId = isRecord(data) && isRecord(data.workspace) ? str(data.workspace.gid) : undefined;
      if (!ref || !workspaceId || !isRecord(data)) throw unexpected("project");
      return { ...ref, workspaceId, archived: data.archived === true };
    },
    async sections(projectId) {
      // Asana lists them in the project's order.
      return refs(await asanaList(`/projects/${seg(projectId)}/sections?opt_fields=name`, options));
    },
    async addWebhook(hook) {
      const res = await asanaRequest({
        method: "POST",
        path: "/webhooks?opt_fields=gid,active,target",
        body: { resource: hook.resource, target: hook.target, ...(hook.filters && { filters: hook.filters }) },
        ...options,
      });
      if (res.status !== 201 && res.status !== 200) throw new AsanaApiError(res.status, res.body);
      const data = dataOf(res.body);
      const id = isRecord(data) ? str(data.gid) : undefined;
      // Next to `data`, not in a header: the secret the handshake carried.
      const secret = isRecord(res.body) ? str(res.body["X-Hook-Secret"]) : undefined;
      if (!id || !secret) throw unexpected("webhook");
      return { id, secret };
    },
    async webhooks(workspaceId) {
      const rows = await asanaList(
        `/webhooks?workspace=${seg(workspaceId)}&opt_fields=target,resource,active`,
        options,
      );
      return rows.flatMap((w) => {
        const id = str(w.gid);
        const target = str(w.target);
        if (!id || !target) return [];
        const resourceId = isRecord(w.resource) ? str(w.resource.gid) : undefined;
        return [{ id, target, active: w.active === true, ...(resourceId && { resourceId }) }];
      });
    },
    async deleteWebhook(id) {
      const res = await asanaRequest({ method: "DELETE", path: `/webhooks/${seg(id)}`, ...options });
      if (res.status === 200 || res.status === 204) return true;
      if (res.status === 404) return false;
      throw new AsanaApiError(res.status, res.body);
    },
  };
}

function refOf(v: unknown): AsanaRef | undefined {
  if (!isRecord(v)) return undefined;
  const id = str(v.gid);
  const name = str(v.name);
  return id && name !== undefined ? { id, name } : undefined;
}

/** The ones that aren't archived. */
function refs(rows: Record<string, unknown>[]): AsanaRef[] {
  return rows.flatMap((r) => {
    const ref = r.archived === true ? undefined : refOf(r);
    return ref ? [ref] : [];
  });
}
