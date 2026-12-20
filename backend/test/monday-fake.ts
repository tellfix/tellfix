import { createHmac } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface MondayCall {
  /** `token`, `graphql` or `file`. */
  kind: "token" | "graphql" | "file";
  /** The token form; the GraphQL query and variables; the upload's query and file name. */
  body: Record<string, unknown>;
  headers: Headers;
}

type Reply = { status: number; body?: unknown };

/** The access token the fake hands out first, and accepts until it is refreshed. */
export const MON_TOKEN = "mon-access-1";
export const MON_REFRESH = "mon-refresh-1";
export const MON_ME = { id: "77", name: "Ada Lovelace" };
export const MON_ACCOUNT = { id: "9001", name: "Fabrikam", slug: "fabrikam" };
/** The Bugs board, with two groups and a status column. */
export const MON_BOARD = { id: "4001", name: "Bugs" };
export const MON_GROUPS = [
  { id: "topics", title: "New" },
  { id: "group_ideas", title: "Ideas" },
];
export const MON_LABELS = [
  { id: 0, label: "Working on it", color: "working_orange", index: 0, is_done: false },
  { id: 1, label: "Done", color: "done_green", index: 1, is_done: true },
  { id: 2, label: "Stuck", color: "stuck_red", index: 2, is_done: false },
];

export interface FakeItem {
  id: string;
  boardId: string;
  name: string;
  groupId: string;
  /** The status column's label id, or null when it is empty. */
  status: number | null;
  updates: Array<{ id: string; body: string; parentId?: string; files: string[] }>;
  /** Deleted, or out of the connection's reach. */
  gone?: boolean;
}

export interface FakeMondayHook {
  id: string;
  boardId: string;
  url: string;
  event: string;
  config: unknown;
}

/**
 * Stubs global fetch with the slice of monday.com's sign-in and GraphQL API
 * the backend calls: one user (Ada) in the Fabrikam account, with the Bugs
 * board. The token endpoint takes only the code "good-code" (with the test
 * client and a verifier) and refresh tokens it handed out, each once (monday
 * rotates them); the API takes only the newest access token. Making a
 * webhook sends monday's challenge to the app, and fails unless the app
 * answers with it. Requests to any other host go to the real fetch.
 * `rejectAll`: the API refuses every token, as for an uninstalled app.
 * `deadGrant`: the token endpoint refuses refreshes with invalid_grant.
 */
export function fakeMonday(
  opts: { rejectAll?: boolean; deadGrant?: boolean; failWebhooks?: boolean; failUploads?: boolean } = {},
) {
  const calls: MondayCall[] = [];
  const items = new Map<string, FakeItem>();
  const hooks = new Map<string, FakeMondayHook>();
  const state = { access: MON_TOKEN, refreshes: new Set([MON_REFRESH]), issued: 1, expiresIn: 86400 };
  let nextItem = 5001;
  let nextUpdate = 6001;
  let nextAsset = 7001;
  let nextHook = 8001;
  /** Webhooks monday fails to delete (a 500), to check one doesn't stop the rest. */
  const failDeletes = new Set<string>();

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);
    if (url.host === "auth.monday.com" && url.pathname === "/oauth_ms/oauth/token") {
      const body = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
      calls.push({ kind: "token", body, headers });
      return reply(token(body));
    }
    if (url.host !== "api.monday.com") return realFetch(input, init);
    if (url.pathname === "/v2/file") {
      const form = init?.body as FormData;
      const file = form.get("variables[file]");
      const body = { query: String(form.get("query")), file: file instanceof File ? file.name : null };
      calls.push({ kind: "file", body, headers });
      return reply(await upload(body.query, body.file, headers));
    }
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    calls.push({ kind: "graphql", body, headers });
    return reply(await graphql(body.query, body.variables, headers));
  });

  function reply(r: Reply) {
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  }

  function issue(): Reply {
    state.issued++;
    state.access = `mon-access-${state.issued}`;
    const refresh = `mon-refresh-${state.issued}`;
    state.refreshes.add(refresh);
    return {
      status: 200,
      body: {
        access_token: state.access,
        refresh_token: refresh,
        token_type: "Bearer",
        expires_in: state.expiresIn,
        scope: "boards:read",
        region: "use1",
      },
    };
  }

  function token(b: Record<string, string>): Reply {
    if (b.client_id !== testEnv.MONDAY_CLIENT_ID || b.client_secret !== testEnv.MONDAY_CLIENT_SECRET) {
      return { status: 401, body: { error: "invalid_client", error_description: "Client authentication failed" } };
    }
    if (b.grant_type === "authorization_code") {
      if (b.code !== "good-code" || !b.code_verifier)
        return { status: 400, body: { error: "invalid_grant", error_description: "Invalid authorization code" } };
      return issue();
    }
    if (b.grant_type === "refresh_token") {
      // Single-use: each refresh token works once.
      if (opts.deadGrant || !state.refreshes.delete(b.refresh_token ?? "")) {
        return {
          status: 400,
          body: { error: "invalid_grant", error_description: "Refresh token is invalid or was already used" },
        };
      }
      return issue();
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  const fail = (message: string, code: string, statusCode: number): Reply => ({
    status: 200,
    body: { errors: [{ message, extensions: { code, status_code: statusCode } }], account_id: Number(MON_ACCOUNT.id) },
  });
  const data = (d: unknown): Reply => ({ status: 200, body: { data: d, account_id: Number(MON_ACCOUNT.id) } });

  function authorized(headers: Headers): Reply | null {
    if (headers.get("api-version") !== "2026-10")
      return { status: 400, body: { errors: [{ message: "Missing API-Version" }] } };
    if (opts.rejectAll || headers.get("authorization") !== `Bearer ${state.access}`) {
      return {
        status: 401,
        body: { errors: [{ message: "Not Authenticated", extensions: { code: "Unauthorized", status_code: 401 } }] },
      };
    }
    return null;
  }

  async function graphql(query: string, v: Record<string, unknown>, headers: Headers): Promise<Reply> {
    const refused = authorized(headers);
    if (refused) return refused;
    if (query.includes("me {")) return data({ me: { id: MON_ME.id, name: MON_ME.name, account: MON_ACCOUNT } });
    if (query.includes("boards(limit")) {
      return data({
        boards:
          v.page === 1
            ? [
                { ...MON_BOARD, type: "board" },
                { id: "4002", name: "Roadmap", type: "board" },
                { id: "4003", name: "Subitems of Bugs", type: "sub_items_board" },
              ]
            : [],
      });
    }
    if (query.includes("boards(ids")) {
      const ids = v.ids as string[];
      if (ids[0] === MON_BOARD.id) {
        return data({
          boards: [
            {
              ...MON_BOARD,
              state: "active",
              groups: MON_GROUPS,
              columns: [
                { id: "name", title: "Name", type: "name", settings: {} },
                { id: "status", title: "Status", type: "status", settings: { labels: MON_LABELS } },
              ],
            },
          ],
        });
      }
      if (ids[0] === "4002")
        return data({
          boards: [
            { id: "4002", name: "Roadmap", state: "active", groups: [{ id: "topics", title: "Next" }], columns: [] },
          ],
        });
      return data({ boards: [] });
    }
    if (query.includes("create_item(")) {
      if (v.board !== MON_BOARD.id) return fail("Board not found", "ResourceNotFoundException", 404);
      if (v.group !== undefined && !MON_GROUPS.some((g) => g.id === v.group))
        return fail("Group not found", "InvalidGroupIdException", 400);
      const values = typeof v.values === "string" ? (JSON.parse(v.values) as Record<string, { index: number }>) : {};
      const item: FakeItem = {
        id: String(nextItem++),
        boardId: MON_BOARD.id,
        name: String(v.name),
        groupId: typeof v.group === "string" ? v.group : MON_GROUPS[0]!.id,
        status: values.status?.index ?? null,
        updates: [],
      };
      items.set(item.id, item);
      return data({ create_item: { id: item.id } });
    }
    if (query.includes("create_update(")) {
      const item = items.get(String(v.item));
      if (!item) return fail("Item not found", "ResourceNotFoundException", 404);
      const update = {
        id: String(nextUpdate++),
        body: String(v.body),
        ...(typeof v.parent === "string" && { parentId: v.parent }),
        files: [],
      };
      item.updates.push(update);
      return data({ create_update: { id: update.id } });
    }
    if (query.includes("items(ids")) {
      const item = items.get((v.ids as string[])[0] ?? "");
      if (!item || item.gone) return data({ items: [] });
      return data({ items: [{ id: item.id, state: "active", column_values: [{ id: "status", index: item.status }] }] });
    }
    if (query.includes("change_multiple_column_values(")) {
      const item = items.get(String(v.item));
      if (!item || item.gone) return fail("Item not found", "ResourceNotFoundException", 404);
      const values = JSON.parse(String(v.values)) as Record<string, { index: number } | null>;
      item.status = values.status?.index ?? null;
      return data({ change_multiple_column_values: { id: item.id } });
    }
    if (query.includes("create_webhook(")) {
      if (opts.failWebhooks) return fail("Failed to verify the webhook URL", "InvalidArgumentException", 400);
      const challenge = `challenge-${nextHook}`;
      const target = String(v.url);
      const res = await app.request(target.slice(testEnv.PUBLIC_API_URL!.length), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challenge }),
      });
      const answer = (await res.json().catch(() => null)) as { challenge?: string } | null;
      if (res.status !== 200 || answer?.challenge !== challenge)
        return fail("Failed to verify the webhook URL", "InvalidArgumentException", 400);
      const hook: FakeMondayHook = {
        id: String(nextHook++),
        boardId: String(v.board),
        url: target,
        event: "change_status_column_value",
        config: JSON.parse(String(v.config)),
      };
      hooks.set(hook.id, hook);
      return data({ create_webhook: { id: hook.id, board_id: Number(hook.boardId) } });
    }
    if (query.includes("webhooks(board_id")) {
      return data({
        webhooks: [...hooks.values()]
          .filter((h) => h.boardId === v.board)
          .map((h) => ({ id: h.id, event: h.event, board_id: h.boardId })),
      });
    }
    if (query.includes("delete_webhook(")) {
      if (failDeletes.has(String(v.id))) return fail("Internal server error", "InternalServerError", 500);
      return hooks.delete(String(v.id))
        ? data({ delete_webhook: { id: v.id } })
        : fail("Webhook not found", "ResourceNotFoundException", 404);
    }
    return fail(`No fake for ${query}`, "InternalServerError", 500);
  }

  async function upload(query: string, name: string | null, headers: Headers): Promise<Reply> {
    const refused = authorized(headers);
    if (refused) return refused;
    if (opts.failUploads) return fail("Unsupported file type", "InvalidArgumentException", 400);
    const updateId = /update_id: "(\d+)"/.exec(query)?.[1];
    const update = [...items.values()].flatMap((i) => i.updates).find((u) => u.id === updateId);
    if (!update || !name) return fail("Update not found", "ResourceNotFoundException", 404);
    update.files.push(name);
    return data({ add_file_to_update: { id: String(nextAsset++) } });
  }

  const graphqlCalls = () =>
    calls
      .filter((c) => c.kind === "graphql")
      .map((c) => c.body as { query: string; variables: Record<string, unknown> });
  return {
    calls,
    items,
    hooks,
    failDeletes,
    state,
    /** The variables of each item made. */
    created: () =>
      graphqlCalls()
        .filter((c) => c.query.includes("create_item("))
        .map((c) => c.variables),
    /** Each change to an item's status. */
    statusChanges: () =>
      graphqlCalls()
        .filter((c) => c.query.includes("change_multiple_column_values("))
        .map((c) => ({ item: c.variables.item, values: JSON.parse(String(c.variables.values)) as unknown })),
    /** Each refresh the token endpoint was asked for. */
    refreshes: () => calls.filter((c) => c.kind === "token" && c.body.grant_type === "refresh_token"),
  };
}

/** A JWT as monday signs a webhook event's: HS256 with the app's signing secret. */
export function mondayJwt(claims: Record<string, unknown> = {}, secret = testEnv.MONDAY_SIGNING_SECRET!): string {
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ accountId: Number(MON_ACCOUNT.id), userId: Number(MON_ME.id), iat: now, exp: now + 300, ...claims })}`;
  return `${head}.${createHmac("sha256", secret).update(head).digest("base64url")}`;
}

/** A webhook event, as monday sends it to a webhook's URL. */
export function sendMondayEvent(
  url: string,
  body: object,
  authorization: string | null = mondayJwt({ aud: url }),
  to: { request: typeof app.request } = app,
) {
  return to.request(url.slice(testEnv.PUBLIC_API_URL!.length), {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization !== null && { authorization }) },
    body: JSON.stringify(body),
  });
}

/** What monday sends when an item's status changes. */
export function statusChanged(
  itemId: string,
  label: { index: number; text: string },
  over: { boardId?: string; columnId?: string } = {},
) {
  return {
    event: {
      app: "monday",
      type: "update_column_value",
      triggerTime: "2026-12-16T10:00:00.000Z",
      subscriptionId: 73759690,
      userId: Number(MON_ME.id),
      originalTriggerUuid: null,
      boardId: Number(over.boardId ?? MON_BOARD.id),
      groupId: "topics",
      pulseId: Number(itemId),
      pulseName: "Checkout fails",
      columnId: over.columnId ?? "status",
      columnType: "color",
      columnTitle: "Status",
      value: { label: { ...label, style: { color: "#00c875", border: "#00b461" } }, post_id: null },
      previousValue: null,
      changedAt: 1734343200.1,
      isTopGroup: true,
      triggerUuid: "4d2b",
    },
  };
}
