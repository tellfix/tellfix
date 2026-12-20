import type { WrikeFolderRef, WrikeRef } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { WrikeApiError, dataOf, idOf, seg, str, wrikeData, wrikeRequest } from "./client.ts";

export interface WrikeCatalogOptions {
  token: string;
  /** `https://<host>/api/v4`. */
  apiBase: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** A webhook Tellfix made. */
export interface WrikeWebhookInfo {
  id: string;
  hookUrl: string;
  /** False once Wrike suspended it (failed deliveries), until it is
   *  activated again. */
  active: boolean;
}

/** One status of a Wrike workflow. Its group says what it means: Active,
 *  Completed, Deferred or Cancelled. */
export interface WrikeCustomStatus {
  id: string;
  name: string;
  group: "Active" | "Completed" | "Deferred" | "Cancelled";
  standard: boolean;
  hidden: boolean;
}

export interface WrikeWorkflow {
  id: string;
  name: string;
  statuses: WrikeCustomStatus[];
}

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `WrikeApiError`. */
export interface WrikeCatalog {
  /** The spaces the user can reach, not archived, by name. */
  spaces(): Promise<WrikeRef[]>;
  /** A space's folders and projects, in its tree's order, each named by its
   *  path below the space ("Engineering / Bugs"). A 404 for a space out of reach. */
  folders(spaceId: string): Promise<WrikeFolderRef[]>;
  /** The account's workflows and the space's own, with their statuses. */
  workflows(spaceId: string): Promise<WrikeWorkflow[]>;
  /** Asks Wrike to tell `hookUrl` about status changes of the folder's tasks,
   *  signed with `secret`. Wrike checks the address with a signed handshake first. */
  addWebhook(folderId: string, hookUrl: string, secret: string): Promise<{ id: string }>;
  /** One webhook; null when Wrike has no such webhook. */
  webhook(id: string): Promise<WrikeWebhookInfo | null>;
  /** Turns a suspended webhook back on. */
  activateWebhook(id: string): Promise<void>;
  /** Removes a webhook. Resolves false when Wrike has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
}

/** The events a destination's webhook asks for, in Wrike's bracketed list form. */
export const WRIKE_WEBHOOK_EVENTS = "[TaskStatusChanged]";

const GROUPS = new Set(["Active", "Completed", "Deferred", "Cancelled"]);

export function wrike(options: WrikeCatalogOptions): WrikeCatalog {
  const opts = {
    token: options.token,
    apiBase: options.apiBase,
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.sleep && { sleep: options.sleep }),
  };
  const unexpected = (what: string) => new WrikeApiError(502, `Wrike returned an unexpected ${what} body`);
  return {
    async spaces() {
      const rows = await wrikeData({ ...opts, method: "GET", path: "/spaces" });
      return rows
        .flatMap((r) => {
          const id = idOf(r.id);
          const name = str(r.title);
          return id && name !== undefined && r.archived !== true ? [{ id, name }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async folders(spaceId) {
      // With no filter, the space's whole tree, each folder naming its children.
      const rows = await wrikeData({ ...opts, method: "GET", path: `/spaces/${seg(spaceId)}/folders` });
      return folderTree(rows, spaceId);
    },
    async workflows(spaceId) {
      const account = await wrikeData({ ...opts, method: "GET", path: "/workflows" });
      // A space's own workflows; an older account without them answers 404.
      const own = await wrikeRequest({ ...opts, method: "GET", path: `/spaces/${seg(spaceId)}/workflows` });
      if (own.status !== 200 && own.status !== 404) throw new WrikeApiError(own.status, own.body);
      const seen = new Set<string>();
      return [...account, ...dataOf(own.status === 200 ? own.body : null)].flatMap((w) => {
        const wf = workflowOf(w);
        if (!wf || seen.has(wf.id)) return [];
        seen.add(wf.id);
        return [wf];
      });
    },
    async addWebhook(folderId, hookUrl, secret) {
      const [made] = await wrikeData({
        ...opts,
        method: "POST",
        path: `/folders/${seg(folderId)}/webhooks`,
        form: { hookUrl, secret, events: WRIKE_WEBHOOK_EVENTS, recursive: "true" },
      });
      const id = idOf(made?.id);
      if (!id) throw unexpected("webhook");
      return { id };
    },
    async webhook(id) {
      const res = await wrikeRequest({ ...opts, method: "GET", path: `/webhooks/${seg(id)}` });
      if (res.status === 404) return null;
      if (res.status !== 200) throw new WrikeApiError(res.status, res.body);
      return webhookOf(dataOf(res.body)[0]);
    },
    async activateWebhook(id) {
      await wrikeData({ ...opts, method: "PUT", path: `/webhooks/${seg(id)}`, form: { status: "Active" } });
    },
    async deleteWebhook(id) {
      const res = await wrikeRequest({ ...opts, method: "DELETE", path: `/webhooks/${seg(id)}` });
      if (res.status >= 200 && res.status < 300) return true;
      if (res.status === 404) return false;
      throw new WrikeApiError(res.status, res.body);
    },
  };
}

/**
 * A space's folder tree as a list: the folders and projects below the space
 * (not the space itself, the recycle bin or the account root), in the
 * tree's order, each named by its path and naming the folder it is in
 * (`parentId`, absent at the space's top). Folders the tree doesn't place
 * under the space come last, by name.
 */
export function folderTree(rows: Record<string, unknown>[], spaceId: string): WrikeFolderRef[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const id = idOf(r.id);
    if (id) byId.set(id, r);
  }
  const usable = (r: Record<string, unknown>) =>
    str(r.scope) === "WsFolder" && r.space !== true && idOf(r.id) !== spaceId;
  const children = (r: Record<string, unknown> | undefined) =>
    Array.isArray(r?.childIds) ? r.childIds.flatMap((c) => (idOf(c) ? [c as string] : [])) : [];
  const out: WrikeFolderRef[] = [];
  const placed = new Set<string>();
  const walk = (id: string, path: string[], depth: number, parentId?: string) => {
    if (placed.has(id) || depth > 50) return;
    const r = byId.get(id);
    if (!r) return;
    placed.add(id);
    const here = usable(r) ? [...path, str(r.title) ?? id] : path;
    if (usable(r))
      out.push({
        id,
        name: here.join(" / "),
        project: r.project !== undefined && r.project !== null,
        ...(parentId && { parentId }),
      });
    for (const child of children(r)) walk(child, here, depth + 1, usable(r) ? id : parentId);
  };
  walk(spaceId, [], 0);
  // Without the space's own entry: start from the folders no other folder names.
  const named = new Set(rows.flatMap((r) => children(r)));
  for (const r of rows) {
    const id = idOf(r.id);
    if (id && !placed.has(id) && !named.has(id)) walk(id, [], 0);
  }
  const rest = rows
    .flatMap((r) => {
      const id = idOf(r.id);
      return id && !placed.has(id) && usable(r)
        ? [{ id, name: str(r.title) ?? id, project: r.project !== undefined && r.project !== null }]
        : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...out, ...rest];
}

function workflowOf(v: Record<string, unknown>): WrikeWorkflow | null {
  const id = idOf(v.id);
  if (!id) return null;
  const statuses = (Array.isArray(v.customStatuses) ? v.customStatuses : []).flatMap((s): WrikeCustomStatus[] => {
    if (typeof s !== "object" || s === null) return [];
    const r = s as Record<string, unknown>;
    const sid = idOf(r.id);
    const group = str(r.group);
    if (!sid || !group || !GROUPS.has(group)) return [];
    return [
      {
        id: sid,
        name: str(r.name) ?? sid,
        group: group as WrikeCustomStatus["group"],
        standard: r.standard === true,
        hidden: r.hidden === true,
      },
    ];
  });
  return { id, name: str(v.name) ?? id, statuses };
}

function webhookOf(v: Record<string, unknown> | undefined): WrikeWebhookInfo | null {
  const id = idOf(v?.id);
  const hookUrl = str(v?.hookUrl);
  return id && hookUrl ? { id, hookUrl, active: str(v?.status) !== "Suspended" } : null;
}
