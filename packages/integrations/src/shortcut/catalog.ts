import type { ShortcutGroup, ShortcutLabel, ShortcutStateType, ShortcutWorkflow } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { ShortcutApiError, arrayOf, int, shortcutGet, shortcutRequest, str } from "./client.ts";

export interface ShortcutCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** The workspace a token belongs to, and who it acts as. */
export interface ShortcutWorkspace {
  /** Stable: a renamed workspace keeps it. */
  id: string;
  name: string;
  /** The workspace's part of every story link: app.shortcut.com/<slug>/story/1. */
  slug: string;
  /** The token's member. */
  member: { id: string; name: string };
}

/** Lookups for setting a destination up. These throw `ShortcutApiError`. */
export interface ShortcutCatalog {
  /** Who the token is: proves it works. */
  workspace(): Promise<ShortcutWorkspace>;
  /** Every workflow and its states, by name. */
  workflows(): Promise<ShortcutWorkflow[]>;
  /** One workflow by id; a 404 when it is gone. */
  workflow(id: number): Promise<ShortcutWorkflow>;
  /** Teams that aren't archived, by name. */
  groups(): Promise<ShortcutGroup[]>;
  /** Labels that aren't archived, by name. */
  labels(): Promise<ShortcutLabel[]>;
  /**
   * Adds an outgoing webhook to the workspace, signed with `secret`. Only an
   * admin's token may; Shortcut answers no id for it, so it can't be found
   * or removed through the API afterwards. Resolves false when Shortcut
   * refuses (a member's token), so the person can add it by hand.
   */
  addWebhook(url: string, secret: string): Promise<boolean>;
}

export function shortcut(options: ShortcutCatalogOptions): ShortcutCatalog {
  const get = (path: string) => shortcutGet(path, options);
  return {
    async workspace() {
      const body = await get("/api/v3/member");
      const ws = isRecord(body) && isRecord(body.workspace2) ? body.workspace2 : null;
      const id = str(ws?.id);
      const slug = str(ws?.url_slug);
      if (!isRecord(body) || !ws || !id || !slug)
        throw new ShortcutApiError(502, { message: "Shortcut returned an unexpected member body" });
      return {
        id,
        name: str(ws.name) ?? slug,
        slug,
        member: { id: str(body.id) ?? "", name: str(body.name) ?? str(body.mention_name) ?? "" },
      };
    },
    async workflows() {
      const found = arrayOf(await get("/api/v3/workflows")).flatMap((w) => toWorkflow(w) ?? []);
      return found.sort((a, b) => a.name.localeCompare(b.name));
    },
    async workflow(id) {
      const workflow = toWorkflow(await get(`/api/v3/workflows/${id}`));
      if (!workflow) throw new ShortcutApiError(502, { message: "Shortcut returned an unexpected workflow body" });
      return workflow;
    },
    async groups() {
      return arrayOf(await get("/api/v3/groups?archived=false"))
        .flatMap((g): ShortcutGroup[] => {
          const id = str(g.id);
          const name = str(g.name);
          if (!id || !name || g.archived === true) return [];
          const workflowIds = Array.isArray(g.workflow_ids) ? g.workflow_ids.flatMap((w) => int(w) ?? []) : [];
          return [{ id, name, workflowIds }];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async labels() {
      return arrayOf(await get("/api/v3/labels?slim=true"))
        .flatMap((l): ShortcutLabel[] => {
          const id = int(l.id);
          const name = str(l.name);
          return id !== undefined && name && l.archived !== true ? [{ id, name }] : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async addWebhook(url, secret) {
      const res = await shortcutRequest({
        method: "POST",
        path: "/api/v3/integrations/webhook",
        body: { webhook_url: url, secret },
        ...options,
      });
      if (res.status === 200 || res.status === 201 || res.status === 204) return true;
      // A rejected token is the caller's to handle; anything else is "add it yourself".
      if (res.status === 401) throw new ShortcutApiError(res.status, res.body);
      return false;
    },
  };
}

const STATE_TYPES: readonly string[] = ["unstarted", "started", "done"] satisfies ShortcutStateType[];

function toWorkflow(w: unknown): ShortcutWorkflow | null {
  if (!isRecord(w)) return null;
  const id = int(w.id);
  const name = str(w.name);
  const defaultStateId = int(w.default_state_id);
  if (id === undefined || !name || defaultStateId === undefined) return null;
  const states = arrayOf(w.states)
    .flatMap((s) => {
      const stateId = int(s.id);
      const stateName = str(s.name);
      const type = str(s.type);
      if (stateId === undefined || !stateName || !type || !STATE_TYPES.includes(type)) return [];
      return [{ id: stateId, name: stateName, type: type as ShortcutStateType, position: int(s.position) ?? 0 }];
    })
    .sort((a, b) => a.position - b.position)
    .map(({ position: _, ...s }) => s);
  return { id, name, defaultStateId, states };
}
