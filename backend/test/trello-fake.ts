import { createHmac } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface TrelloCall {
  method: string;
  /** The host's own path, with the query. */
  path: string;
  host: string;
  /** Parsed JSON, or the form's fields (files by name). */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

/** The access token the fake hands out first, and accepts until it is refreshed. */
export const TR_TOKEN = "tr-access-1";
export const TR_REFRESH = "tr-refresh-1";
export const TR_MEMBER = { id: "5f0member", username: "ada", fullName: "Ada Lovelace" };

/** One board, Product, with three lists and two labels; and a closed one. */
export const TR_BOARD = { id: "b-product", name: "Product" };
export const TR_LISTS = [
  { id: "l-todo", name: "To do", pos: 1 },
  { id: "l-doing", name: "Doing", pos: 2 },
  { id: "l-done", name: "Done", pos: 3 },
];
export const TR_LABELS = [
  { id: "lb-bug", name: "bug", color: "red" },
  { id: "lb-ux", name: "ux", color: "blue" },
];

export interface Card {
  id: string;
  shortLink: string;
  idList: string;
  idBoard: string;
  closed: boolean;
  desc: string;
  idLabels: string[];
  attachments: string[];
}

export interface Hook {
  id: string;
  idModel: string;
  callbackURL: string;
}

/**
 * Stubs global fetch with the slice of Atlassian's sign-in and Trello's API
 * the backend calls: one member (Ada) who sees the Product board. The token
 * endpoint takes only the code "good-code" (with the test client and a
 * verifier) and refresh tokens it handed out, each once; the API takes only
 * the newest access token. Requests to any other host go to the real fetch.
 * `rejectAll`: the API refuses every token, as for a revoked grant.
 * `deadGrant`: the token endpoint refuses refreshes with invalid_grant.
 * Webhooks are checked with a HEAD request to the app, as Trello does.
 */
export function fakeTrello(
  opts: { rejectAll?: boolean; deadGrant?: boolean; failUploads?: boolean; failWebhooks?: boolean } = {},
) {
  const calls: TrelloCall[] = [];
  const cards = new Map<string, Card>();
  const hooks = new Map<string, Hook>();
  const state = { access: TR_TOKEN, refreshes: new Set([TR_REFRESH]), issued: 1, expiresIn: 3600 };
  let nextCard = 1;
  let nextHook = 1;
  let nextFile = 1;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.trello.com" && url.host !== "auth.atlassian.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body =
      raw instanceof FormData
        ? Object.fromEntries([...raw.entries()].map(([k, v]) => [k, v instanceof File ? v.name : v]))
        : typeof raw === "string"
          ? (JSON.parse(raw) as unknown)
          : undefined;
    calls.push({ method, host: url.host, path: url.pathname + url.search, body });
    const reply =
      url.host === "auth.atlassian.com"
        ? token(method, url, body as Record<string, string>)
        : await api(method, url, body, new Headers(init?.headers).get("authorization"));
    return new Response(
      reply.body === undefined ? null : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
      {
        status: reply.status,
        headers: { "content-type": typeof reply.body === "string" ? "text/plain" : "application/json" },
      },
    );
  });

  function issue(): Reply {
    state.issued++;
    state.access = `tr-access-${state.issued}`;
    const refresh = `tr-refresh-${state.issued}`;
    state.refreshes.add(refresh);
    return {
      status: 200,
      body: {
        access_token: state.access,
        refresh_token: refresh,
        expires_in: state.expiresIn,
        scope: "read:board:trello write:board:trello",
      },
    };
  }

  function token(method: string, url: URL, b: Record<string, string>): Reply {
    if (method !== "POST" || url.pathname !== "/oauth/token") return { status: 404, body: { error: "not_found" } };
    if (b.client_id !== testEnv.TRELLO_CLIENT_ID || b.client_secret !== testEnv.TRELLO_CLIENT_SECRET) {
      return { status: 401, body: { error: "access_denied", error_description: "Unauthorized" } };
    }
    if (b.grant_type === "authorization_code") {
      if (b.code !== "good-code" || !b.code_verifier)
        return { status: 403, body: { error: "invalid_grant", error_description: "Invalid authorization code" } };
      return issue();
    }
    if (b.grant_type === "refresh_token") {
      // Each refresh token works once.
      if (opts.deadGrant || !state.refreshes.delete(b.refresh_token ?? "")) {
        return {
          status: 403,
          body: { error: "invalid_grant", error_description: "Unknown or invalid refresh token." },
        };
      }
      return issue();
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  const cardBody = (c: Card) => ({
    id: c.id,
    shortLink: c.shortLink,
    shortUrl: `https://trello.com/c/${c.shortLink}`,
    idList: c.idList,
    idBoard: c.idBoard,
    closed: c.closed,
  });
  const findCard = (idOrShort: string) =>
    cards.get(idOrShort) ?? [...cards.values()].find((c) => c.shortLink === idOrShort);

  async function api(method: string, url: URL, body: unknown, authorization: string | null): Promise<Reply> {
    if (opts.rejectAll || authorization !== `Bearer ${state.access}`) return { status: 401, body: "invalid token" };
    const p = url.pathname;
    if (method === "GET" && p === "/1/members/me") return { status: 200, body: TR_MEMBER };
    if (method === "GET" && p === "/1/members/me/boards") {
      return {
        status: 200,
        body: [
          { ...TR_BOARD, closed: false },
          { id: "b-old", name: "Old", closed: true },
        ],
      };
    }
    const board = /^\/1\/boards\/([\w-]+)(\/lists|\/labels)?$/.exec(p);
    if (method === "GET" && board) {
      if (board[1] === "b-old")
        return board[2] ? { status: 200, body: [] } : { status: 200, body: { id: "b-old", name: "Old", closed: true } };
      if (board[1] !== TR_BOARD.id) return { status: 404, body: "The requested resource was not found." };
      if (board[2] === "/lists") return { status: 200, body: TR_LISTS.map((l) => ({ ...l, closed: false })) };
      if (board[2] === "/labels") return { status: 200, body: TR_LABELS };
      return { status: 200, body: { ...TR_BOARD, closed: false } };
    }
    if (method === "POST" && p === "/1/cards") {
      const b = body as { idList: string; desc: string; idLabels?: string };
      if (!TR_LISTS.some((l) => l.id === b.idList)) return { status: 400, body: "invalid value for idList" };
      const n = nextCard++;
      const card: Card = {
        id: `card${n}`,
        shortLink: `Sh${n}rt`,
        idList: b.idList,
        idBoard: TR_BOARD.id,
        closed: false,
        desc: b.desc,
        idLabels: b.idLabels ? b.idLabels.split(",") : [],
        attachments: [],
      };
      cards.set(card.id, card);
      return { status: 200, body: cardBody(card) };
    }
    const attach = /^\/1\/cards\/(\w+)\/attachments$/.exec(p);
    if (method === "POST" && attach) {
      if (opts.failUploads) return { status: 500, body: "Upload failed" };
      const card = findCard(attach[1]!);
      if (!card) return { status: 404, body: "card not found" };
      const name = (body as { file: string }).file;
      card.attachments.push(name);
      const id = `att${nextFile++}`;
      return {
        status: 200,
        body: [
          { id, name, url: `https://trello.com/1/cards/${card.id}/attachments/${id}/download/${name}`, isUpload: true },
        ],
      };
    }
    const one = /^\/1\/cards\/(\w+)$/.exec(p);
    if (one) {
      const card = findCard(one[1]!);
      if (!card) return { status: 404, body: "The requested resource was not found." };
      if (method === "PUT") {
        const b = body as { desc?: string; idList?: string; closed?: boolean };
        if (b.desc !== undefined) card.desc = b.desc;
        if (b.idList !== undefined) card.idList = b.idList;
        if (b.closed !== undefined) card.closed = b.closed;
      }
      return { status: 200, body: cardBody(card) };
    }
    if (method === "POST" && p === "/1/webhooks") {
      if (opts.failWebhooks) return { status: 400, body: "URL did not return 200 status code" };
      const b = body as { callbackURL: string; idModel: string };
      // Trello's check: a HEAD to the callback, which must answer 200.
      const path = b.callbackURL.slice(testEnv.PUBLIC_API_URL!.length);
      const head = await app.request(path, { method: "HEAD" });
      if (head.status !== 200)
        return { status: 400, body: `URL (${b.callbackURL}) did not return 200 status code, got ${head.status}` };
      const hook = { id: `wh${nextHook++}`, idModel: b.idModel, callbackURL: b.callbackURL };
      hooks.set(hook.id, hook);
      return { status: 200, body: { ...hook, active: true } };
    }
    const hook = /^\/1\/webhooks\/(\w+)$/.exec(p);
    if (hook && method === "DELETE")
      return hooks.delete(hook[1]!) ? { status: 200, body: {} } : { status: 404, body: "webhook not found" };
    return { status: 404, body: `No route for ${method} ${p}` };
  }

  return {
    calls,
    cards,
    hooks,
    state,
    /** The JSON body of each card made. */
    created: () =>
      calls.filter((c) => c.method === "POST" && c.path === "/1/cards").map((c) => c.body as Record<string, unknown>),
    /** Each move or archive change to a card. */
    moves: () =>
      calls
        .filter((c) => c.method === "PUT" && c.body && !("desc" in (c.body as object)))
        .map((c) => ({ path: c.path, ...(c.body as object) })),
    /** Each refresh the token endpoint was asked for. */
    refreshes: () =>
      calls.filter(
        (c) => c.host === "auth.atlassian.com" && (c.body as { grant_type?: string }).grant_type === "refresh_token",
      ),
  };
}

/** A webhook delivery about a card, signed as Trello signs it, to a connection's address. */
export function sendTrelloEvent(
  connectionId: string,
  body: object,
  secret = testEnv.TRELLO_CLIENT_SECRET!,
  to: { request: typeof app.request } = app,
) {
  const raw = JSON.stringify(body);
  const callback = `${testEnv.PUBLIC_API_URL}/webhooks/trello/${connectionId}`;
  return to.request(`/webhooks/trello/${connectionId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-trello-webhook": createHmac("sha1", secret)
        .update(raw + callback)
        .digest("base64"),
    },
    body: raw,
  });
}

/** What Trello sends when a card moves from one list to another. */
export function cardMoved(card: { id: string; shortLink: string }, from: string, to: string) {
  return {
    model: { id: card.id, shortLink: card.shortLink },
    webhook: { id: "wh1", idModel: card.id },
    action: {
      id: "act1",
      type: "updateCard",
      date: "2026-12-16T10:00:00.000Z",
      data: {
        card: { id: card.id, shortLink: card.shortLink, idList: to, name: "Invoice total is wrong" },
        listBefore: { id: from, name: from },
        listAfter: { id: to, name: to },
        old: { idList: from },
        board: { id: TR_BOARD.id, name: TR_BOARD.name },
      },
      memberCreator: { id: TR_MEMBER.id, username: TR_MEMBER.username },
    },
  };
}

/** What Trello sends when a card is archived (or brought back, `closed: false`). */
export function cardArchived(card: { id: string; shortLink: string }, closed = true) {
  return {
    model: { id: card.id, shortLink: card.shortLink },
    webhook: { id: "wh1", idModel: card.id },
    action: {
      id: "act2",
      type: "updateCard",
      data: { card: { id: card.id, shortLink: card.shortLink, closed }, old: { closed: !closed } },
    },
  };
}
