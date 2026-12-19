import type { TrelloLabel, TrelloRef } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { TrelloApiError, arrayOf, seg, str, trelloGet, trelloRequest } from "./client.ts";

export interface TrelloCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Who a token acts as. */
export interface TrelloMember {
  id: string;
  /** Their full name, else their username. */
  name: string;
}

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `TrelloApiError`. */
export interface TrelloCatalog {
  /** Who the token is: proves it works. */
  me(): Promise<TrelloMember>;
  /** The open boards the person can see, by name. */
  boards(): Promise<TrelloRef[]>;
  /** One board; a 404 when it is gone or out of reach. */
  board(boardId: string): Promise<TrelloRef & { closed: boolean }>;
  /** A board's open lists, in the board's order. */
  lists(boardId: string): Promise<TrelloRef[]>;
  /** A board's labels, named ones first by name, then colour-only ones. */
  labels(boardId: string): Promise<TrelloLabel[]>;
  /**
   * Asks Trello to tell `callbackURL` about changes to one card (or any
   * model). Trello checks the URL first with a HEAD request, and won't make
   * the webhook unless it answers 200.
   */
  addWebhook(hook: { callbackURL: string; idModel: string; description: string }): Promise<{ id: string }>;
  /** Removes a webhook. Resolves false when Trello has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
}

export function trello(options: TrelloCatalogOptions): TrelloCatalog {
  const get = (path: string) => trelloGet(path, options);
  const unexpected = (what: string) => new TrelloApiError(502, `Trello returned an unexpected ${what} body`);
  return {
    async me() {
      const body = await get("/1/members/me?fields=id,username,fullName");
      const id = isRecord(body) ? str(body.id) : undefined;
      if (!isRecord(body) || !id) throw unexpected("member");
      return { id, name: str(body.fullName) || str(body.username) || id };
    },
    async boards() {
      const body = await get("/1/members/me/boards?filter=open&fields=id,name,closed");
      return refs(body).sort((a, b) => a.name.localeCompare(b.name));
    },
    async board(boardId) {
      const body = await get(`/1/boards/${seg(boardId)}?fields=id,name,closed`);
      const ref = refOf(body);
      if (!ref || !isRecord(body)) throw unexpected("board");
      return { ...ref, closed: body.closed === true };
    },
    async lists(boardId) {
      const body = await get(`/1/boards/${seg(boardId)}/lists?filter=open&fields=id,name,closed,pos`);
      // Trello lists them in the board's order already; `pos` keeps it so.
      return arrayOf(body)
        .filter((l) => l.closed !== true)
        .map((l, i) => ({ ref: refOf(l), pos: typeof l.pos === "number" ? l.pos : i }))
        .filter((l): l is { ref: TrelloRef; pos: number } => l.ref !== undefined)
        .sort((a, b) => a.pos - b.pos)
        .map((l) => l.ref);
    },
    async labels(boardId) {
      const body = await get(`/1/boards/${seg(boardId)}/labels?fields=id,name,color&limit=1000`);
      const labels = arrayOf(body).flatMap((l): TrelloLabel[] => {
        const id = str(l.id);
        if (!id) return [];
        const color = str(l.color);
        return [{ id, name: str(l.name) ?? "", ...(color && { color }) }];
      });
      const named = labels.filter((l) => l.name).sort((a, b) => a.name.localeCompare(b.name));
      return [...named, ...labels.filter((l) => !l.name)];
    },
    async addWebhook(hook) {
      const res = await trelloRequest({ method: "POST", path: "/1/webhooks", body: hook, ...options });
      if (res.status !== 200) throw new TrelloApiError(res.status, res.body);
      const id = isRecord(res.body) ? str(res.body.id) : undefined;
      if (!id) throw unexpected("webhook");
      return { id };
    },
    async deleteWebhook(id) {
      const res = await trelloRequest({ method: "DELETE", path: `/1/webhooks/${seg(id)}`, ...options });
      if (res.status === 200 || res.status === 204) return true;
      if (res.status === 404) return false;
      throw new TrelloApiError(res.status, res.body);
    },
  };
}

function refOf(v: unknown): TrelloRef | undefined {
  if (!isRecord(v)) return undefined;
  const id = str(v.id);
  const name = str(v.name);
  return id && name !== undefined ? { id, name } : undefined;
}

/** The open ones. */
function refs(v: unknown): TrelloRef[] {
  return arrayOf(v).flatMap((r) => {
    const ref = r.closed === true ? undefined : refOf(r);
    return ref ? [ref] : [];
  });
}
