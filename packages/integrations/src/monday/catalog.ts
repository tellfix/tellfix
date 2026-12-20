import type { MondayBoardDetail, MondayRef, MondayStatusColumn } from "@tellfix/shared";

import type { FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { MondayApiError, arrayOf, idOf, mondayData, str } from "./client.ts";

export interface MondayCatalogOptions {
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** Who a token acts as, and the account they are in. */
export interface MondayMe {
  id: string;
  name: string;
  account: MondayRef & { slug: string };
}

/** A board webhook, as monday lists it. */
export interface MondayWebhookInfo {
  id: string;
  event: string;
  boardId: string;
}

/** Lookups for setting a destination up, and the webhooks status sync
 *  needs. These throw `MondayApiError`. */
export interface MondayCatalog {
  /** Who the token is: proves it works. */
  me(): Promise<MondayMe>;
  /** The active boards the person can see, by name; no subitem boards. */
  boards(): Promise<MondayRef[]>;
  /** One board, with its groups and status columns; a 404 when it is gone
   *  or out of reach. */
  board(boardId: string): Promise<MondayBoardDetail>;
  /** Asks monday to tell `url` when an item's status in `columnId` changes.
   *  monday checks the URL first by POSTing `{ challenge }` to it, which
   *  has to come back in the answer. */
  addWebhook(hook: { boardId: string; url: string; columnId: string }): Promise<{ id: string }>;
  /** The webhooks our app made on a board. */
  webhooks(boardId: string): Promise<MondayWebhookInfo[]>;
  /** Removes a webhook. Resolves false when monday has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
}

/** How many boards one page holds, and how many pages are read. */
const PAGE = 100;
const MAX_PAGES = 20;

export function monday(options: MondayCatalogOptions): MondayCatalog {
  const run = (query: string, variables?: Record<string, unknown>) =>
    mondayData({ query, ...(variables && { variables }), ...options });
  const unexpected = (what: string) => new MondayApiError(502, `Monday.com returned an unexpected ${what}`);
  return {
    async me() {
      const data = await run("query { me { id name account { id name slug } } }");
      const me = isRecord(data.me) ? data.me : null;
      const account = me && isRecord(me.account) ? me.account : null;
      const id = idOf(me?.id);
      const accountId = idOf(account?.id);
      const slug = str(account?.slug);
      if (!me || !id || !accountId || !slug) throw unexpected("user");
      return { id, name: str(me.name) || id, account: { id: accountId, name: str(account?.name) || slug, slug } };
    },
    async boards() {
      const out: MondayRef[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const data = await run(
          "query ($limit: Int!, $page: Int!) { boards(limit: $limit, page: $page, state: active) { id name type } }",
          { limit: PAGE, page },
        );
        const rows = arrayOf(data.boards);
        for (const b of rows) {
          const id = idOf(b.id);
          // Only boards take items: not subitem boards (an item's subitems),
          // workdocs or custom objects, which the same query lists.
          if (id && (b.type === undefined || b.type === "board")) out.push({ id, name: str(b.name) ?? id });
        }
        if (rows.length < PAGE) break;
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    async board(boardId) {
      const data = await run(
        "query ($ids: [ID!]) { boards(ids: $ids) { id name state groups { id title } columns { id title type settings } } }",
        { ids: [boardId] },
      );
      const board = arrayOf(data.boards)[0];
      const id = idOf(board?.id);
      if (!board || !id || (board.state !== undefined && board.state !== "active")) {
        throw new MondayApiError(404, "That board is gone, or the connected monday.com user can't see it");
      }
      const groups = arrayOf(board.groups).flatMap((g) => {
        const gid = str(g.id);
        return gid ? [{ id: gid, name: str(g.title) ?? gid }] : [];
      });
      const statusColumns = arrayOf(board.columns).flatMap((c): MondayStatusColumn[] => {
        const cid = str(c.id);
        if (!cid || c.type !== "status") return [];
        return [{ id: cid, name: str(c.title) ?? cid, labels: statusLabels(c.settings) }];
      });
      return { id, name: str(board.name) ?? id, groups, statusColumns };
    },
    async addWebhook(hook) {
      const data = await run(
        "mutation ($board: ID!, $url: String!, $config: JSON) { create_webhook(board_id: $board, url: $url, event: change_status_column_value, config: $config) { id board_id } }",
        // Any change to this column, whatever the new label.
        {
          board: hook.boardId,
          url: hook.url,
          config: JSON.stringify({ columnId: hook.columnId, columnValue: { $any$: true } }),
        },
      );
      const id = isRecord(data.create_webhook) ? idOf(data.create_webhook.id) : undefined;
      if (!id) throw unexpected("webhook");
      return { id };
    },
    async webhooks(boardId) {
      const data = await run(
        "query ($board: ID!) { webhooks(board_id: $board, app_webhooks_only: true) { id event board_id } }",
        {
          board: boardId,
        },
      );
      return arrayOf(data.webhooks).flatMap((w) => {
        const id = idOf(w.id);
        return id ? [{ id, event: str(w.event) ?? "", boardId: idOf(w.board_id) ?? boardId }] : [];
      });
    },
    async deleteWebhook(id) {
      try {
        const data = await run("mutation ($id: ID!) { delete_webhook(id: $id) { id } }", { id });
        return isRecord(data.delete_webhook);
      } catch (err) {
        if (err instanceof MondayApiError && err.status === 404) return false;
        throw err;
      }
    },
  };
}

/**
 * A status column's labels from its `settings`: `labels` is a list of
 * `{ id, label, color, index, is_done, is_deactivated }` in API 2025-10 and
 * later, in the order they show (`index`); older boards' settings map label
 * ids to names. A setting monday sends as a JSON string is read too. The
 * deactivated ones are left out.
 */
export function statusLabels(settings: unknown): MondayStatusColumn["labels"] {
  let s = settings;
  if (typeof s === "string") {
    try {
      s = JSON.parse(s) as unknown;
    } catch {
      return [];
    }
  }
  if (!isRecord(s)) return [];
  if (Array.isArray(s.labels)) {
    return arrayOf(s.labels)
      .filter((l) => l.is_deactivated !== true && typeof l.id === "number" && typeof l.label === "string")
      .sort((a, b) => (typeof a.index === "number" && typeof b.index === "number" ? a.index - b.index : 0))
      .map((l) => ({
        id: l.id as number,
        name: l.label as string,
        ...(str(l.color) && { color: str(l.color) }),
        ...(typeof l.is_done === "boolean" && { isDone: l.is_done }),
      }));
  }
  if (isRecord(s.labels)) {
    const done = typeof s.done_colors === "object" && Array.isArray(s.done_colors) ? (s.done_colors as unknown[]) : [];
    return Object.entries(s.labels).flatMap(([key, name]) => {
      const id = Number(key);
      if (!Number.isInteger(id) || typeof name !== "string" || !name) return [];
      return [{ id, name, ...(done.length > 0 && { isDone: done.includes(id) }) }];
    });
  }
  return [];
}
