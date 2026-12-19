import type {
  ClickupList,
  ClickupListDetail,
  ClickupRef,
  ClickupStatus,
  ClickupStatusType,
  ClickupTag,
} from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { ClickupApiError, arrayOf, clickupGet, clickupRequest, idOf, seg, str } from "./client.ts";

export interface ClickupCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Who a token acts as. */
export interface ClickupUser {
  id: string;
  /** Their username, else their email. */
  name: string;
}

/** A webhook as ClickUp lists it. */
export interface ClickupWebhookInfo {
  id: string;
  endpoint: string;
  /** False once ClickUp has marked it failing or suspended after deliveries
   *  that failed: it sends no more events until it is made again. */
  active: boolean;
}

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `ClickupApiError`. */
export interface ClickupCatalog {
  /** Who the token is: proves it works. */
  user(): Promise<ClickupUser>;
  /** The Workspaces the person let the app use, by name. */
  workspaces(): Promise<ClickupRef[]>;
  /** A Workspace's spaces that aren't archived, by name. */
  spaces(workspaceId: string): Promise<ClickupRef[]>;
  /**
   * A space's lists that aren't archived: those in its folders, each with
   * its folder, then those in no folder. In ClickUp's order within each.
   */
  lists(spaceId: string): Promise<ClickupList[]>;
  /** One list with its statuses; a 404 when it is gone. */
  list(listId: string): Promise<ClickupListDetail>;
  /** A space's tags, by name. */
  tags(spaceId: string): Promise<ClickupTag[]>;
  /**
   * Adds a webhook to a Workspace that tells `endpoint` about one list's
   * tasks. ClickUp makes its signing secret: keep it, it isn't shown again.
   */
  addWebhook(
    workspaceId: string,
    hook: { endpoint: string; listId: string; events: readonly string[] },
  ): Promise<{ id: string; secret: string }>;
  /** Removes a webhook. Resolves false when ClickUp has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
  /** The webhooks this token's user made in a Workspace. */
  webhooks(workspaceId: string): Promise<ClickupWebhookInfo[]>;
}

export function clickup(options: ClickupCatalogOptions): ClickupCatalog {
  const get = (path: string) => clickupGet(path, options);
  const unexpected = (what: string) => new ClickupApiError(502, { err: `ClickUp returned an unexpected ${what} body` });
  return {
    async user() {
      const body = await get("/api/v2/user");
      const user = isRecord(body) && isRecord(body.user) ? body.user : null;
      const id = idOf(user?.id);
      if (!user || !id) throw unexpected("user");
      return { id, name: str(user.username) || str(user.email) || id };
    },
    async workspaces() {
      const body = await get("/api/v2/team");
      return byName(refs(isRecord(body) ? body.teams : null));
    },
    async spaces(workspaceId) {
      const body = await get(`/api/v2/team/${seg(workspaceId)}/space?archived=false`);
      return byName(refs(isRecord(body) ? body.spaces : null));
    },
    async lists(spaceId) {
      const [folders, folderless] = await Promise.all([
        get(`/api/v2/space/${seg(spaceId)}/folder?archived=false`),
        get(`/api/v2/space/${seg(spaceId)}/list?archived=false`),
      ]);
      const inFolders = arrayOf(isRecord(folders) ? folders.folders : null).flatMap((f): ClickupList[] => {
        const folder = refOf(f);
        // A hidden folder is how ClickUp keeps folderless lists: those come below.
        if (!folder || f.hidden === true || f.archived === true) return [];
        return refs(f.lists).map((l) => ({ ...l, folder }));
      });
      return [...inFolders, ...refs(isRecord(folderless) ? folderless.lists : null)];
    },
    async list(listId) {
      const body = await get(`/api/v2/list/${seg(listId)}`);
      const list = refOf(body);
      // ClickUp may name the space by id alone.
      const spaceId = isRecord(body) && isRecord(body.space) ? idOf(body.space.id) : undefined;
      if (!isRecord(body) || !list || !spaceId) throw unexpected("list");
      const space = { id: spaceId, name: (isRecord(body.space) && str(body.space.name)) || spaceId };
      const folder = isRecord(body.folder) && body.folder.hidden !== true ? refOf(body.folder) : undefined;
      return { ...list, ...(folder && { folder }), space, statuses: statusesOf(body.statuses) };
    },
    async tags(spaceId) {
      const body = await get(`/api/v2/space/${seg(spaceId)}/tag`);
      const names = arrayOf(isRecord(body) ? body.tags : null).flatMap((t) => str(t.name) ?? []);
      return [...new Set(names)].sort((a, b) => a.localeCompare(b)).map((name) => ({ name }));
    },
    async addWebhook(workspaceId, hook) {
      const res = await clickupRequest({
        method: "POST",
        path: `/api/v2/team/${seg(workspaceId)}/webhook`,
        body: { endpoint: hook.endpoint, events: hook.events, list_id: numeric(hook.listId) },
        ...options,
      });
      if (res.status !== 200 && res.status !== 201) throw new ClickupApiError(res.status, res.body);
      const webhook = isRecord(res.body) && isRecord(res.body.webhook) ? res.body.webhook : null;
      const id = idOf(webhook?.id) ?? (isRecord(res.body) ? idOf(res.body.id) : undefined);
      const secret = str(webhook?.secret);
      if (!id || !secret) throw unexpected("webhook");
      return { id, secret };
    },
    async deleteWebhook(id) {
      const res = await clickupRequest({ method: "DELETE", path: `/api/v2/webhook/${seg(id)}`, ...options });
      if (res.status === 200 || res.status === 204) return true;
      if (res.status === 404) return false;
      throw new ClickupApiError(res.status, res.body);
    },
    async webhooks(workspaceId) {
      const body = await get(`/api/v2/team/${seg(workspaceId)}/webhook`);
      return arrayOf(isRecord(body) ? body.webhooks : null).flatMap((w) => {
        const id = idOf(w.id);
        const endpoint = str(w.endpoint);
        const health = isRecord(w.health) ? str(w.health.status) : undefined;
        return id && endpoint ? [{ id, endpoint, active: !health || health === "active" }] : [];
      });
    },
  };
}

function refOf(v: unknown): ClickupRef | undefined {
  if (!isRecord(v)) return undefined;
  const id = idOf(v.id);
  const name = str(v.name);
  return id && name ? { id, name } : undefined;
}

/** The ones that aren't archived, in ClickUp's order. */
function refs(v: unknown): ClickupRef[] {
  return arrayOf(v).flatMap((r) => {
    const ref = r.archived === true ? undefined : refOf(r);
    return ref ? [ref] : [];
  });
}

function byName<T extends { name: string }>(items: T[]): T[] {
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

const STATUS_TYPES: readonly string[] = ["open", "custom", "done", "closed"] satisfies ClickupStatusType[];

/** A list's statuses in its order. A type ClickUp adds later counts as custom:
 *  neither where tasks start nor where they finish. */
export function statusesOf(v: unknown): ClickupStatus[] {
  return arrayOf(v)
    .flatMap((s, i) => {
      const name = str(s.status);
      if (!name) return [];
      const raw = str(s.type) ?? "";
      const type = (STATUS_TYPES.includes(raw) ? raw : "custom") as ClickupStatusType;
      const color = str(s.color);
      const order = typeof s.orderindex === "number" ? s.orderindex : Number(s.orderindex);
      return [{ name, type, ...(color && { color }), order: Number.isFinite(order) ? order : i }];
    })
    .sort((a, b) => a.order - b.order)
    .map(({ order: _, ...s }) => s);
}

/** Whether a status of this type means the task is finished. */
export function isDoneStatus(type: string | undefined): boolean {
  return type === "closed" || type === "done";
}

/** ClickUp takes location ids in a webhook as numbers. */
function numeric(id: string): number | string {
  return /^\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : id;
}
