// A stand-in for monday.com, for running the Monday.com destination end to
// end without a real monday app: the OAuth 2.1 authorize page and token
// endpoint (PKCE required, expiring access tokens, single-use refresh
// tokens), the GraphQL API the integration calls (/v2) and its file upload
// (/v2/file), board and item pages to look at, board webhooks (checked with
// monday's challenge when made, events signed with a JWT keyed with the
// app's signing secret), and a way to uninstall the app (its tokens and
// webhooks go). Changing an
// item's status on its page sends the event monday would, to its board's
// webhooks.
//
//   pnpm -F @tellfix/backend fake:monday     # http://localhost:8804
//
// Point the backend at it with MONDAY_URL=http://localhost:8804 (it serves
// the authorize page, the token endpoint, the API under /v2 and the item
// pages), MONDAY_CLIENT_ID=fake-monday-client, MONDAY_CLIENT_SECRET=
// fake-monday-secret and MONDAY_SIGNING_SECRET=fake-monday-signing-secret.
// FAKE_MONDAY_TOKEN_TTL sets how many seconds an access token lasts (3600 by
// default; under a minute makes every call refresh). Everything is in memory
// and gone on restart. Dev only.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_MONDAY_PORT ?? 8804);
const CLIENT_ID = process.env.FAKE_MONDAY_CLIENT_ID ?? "fake-monday-client";
const CLIENT_SECRET = process.env.FAKE_MONDAY_CLIENT_SECRET ?? "fake-monday-secret";
const SIGNING_SECRET = process.env.FAKE_MONDAY_SIGNING_SECRET ?? "fake-monday-signing-secret";
const TOKEN_TTL = Number(process.env.FAKE_MONDAY_TOKEN_TTL ?? 3600);
const API_VERSION = "2026-10";
const ORIGIN = `http://localhost:${PORT}`;

const USER = { id: "31000001", name: "Demo User" };
const ACCOUNT = { id: "21000001", name: "Demo account", slug: "demo" };
const LABELS = [
  { id: 0, label: "Working on it", color: "working_orange", index: 0, is_done: false },
  { id: 1, label: "Done", color: "done_green", index: 1, is_done: true },
  { id: 2, label: "Stuck", color: "stuck_red", index: 2, is_done: false },
  { id: 5, label: "", color: "grey", index: 5, is_done: false, is_deactivated: true },
];
interface Board {
  id: string;
  name: string;
  type: "board" | "sub_items_board";
  groups: Array<{ id: string; title: string }>;
  statusColumns: Array<{ id: string; title: string }>;
}
const BOARDS: Board[] = [
  {
    id: "41000001",
    name: "Bugs",
    type: "board",
    groups: [
      { id: "topics", title: "New" },
      { id: "group_ideas", title: "Ideas" },
    ],
    statusColumns: [
      { id: "status", title: "Status" },
      { id: "priority", title: "Priority" },
    ],
  },
  {
    id: "41000002",
    name: "Roadmap",
    type: "board",
    groups: [{ id: "topics", title: "Next" }],
    statusColumns: [{ id: "status", title: "Stage" }],
  },
  {
    id: "41000003",
    name: "Subitems of Bugs",
    type: "sub_items_board",
    groups: [{ id: "topics", title: "Subitems" }],
    statusColumns: [],
  },
];

interface Item {
  id: string;
  boardId: string;
  name: string;
  groupId: string;
  /** Label id by status column id. */
  status: Record<string, number | null>;
  updates: Array<{ id: string; body: string; parentId?: string; files: string[] }>;
}
interface StoredFile {
  id: string;
  name: string;
  contentType: string;
  bytes: Buffer;
}
interface Hook {
  id: string;
  boardId: string;
  url: string;
  columnId: string | null;
}

/** Codes not yet exchanged, with the PKCE challenge and redirect they were asked with. */
const codes = new Map<string, { challenge: string; redirectUri: string }>();
/** Access tokens that work, and until when (epoch ms). */
const access = new Map<string, number>();
/** Refresh tokens that work: each once, as monday rotates them. */
const refreshes = new Set<string>();
const items: Item[] = [];
const files = new Map<string, StoredFile>();
const hooks = new Map<string, Hook>();
let nextId = 51000001;
const id = () => String(nextId++);

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-monday]", err);
    send(res, 500, {
      errors: [{ message: "Internal server error", extensions: { code: "INTERNAL_SERVER_ERROR", status_code: 500 } }],
    });
  });
});

/** An error as monday's API sends most of them: HTTP 200 with `errors`. */
function fail(res: ServerResponse, message: string, code: string, statusCode: number) {
  send(res, 200, {
    errors: [{ message, extensions: { code, status_code: statusCode } }],
    account_id: Number(ACCOUNT.id),
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-monday] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/boards/${BOARDS[0]?.id ?? ""}`);
  if (method === "GET" && p === "/oauth2/authorize") return page(res, authorize(url));
  if (method === "POST" && p === "/oauth_ms/oauth/token") return token(req, res);
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/revoke") {
    // Uninstalling the app ends its tokens and takes its webhooks with it.
    access.clear();
    refreshes.clear();
    hooks.clear();
    return redirect(res, "/apps");
  }
  const boardPage = /^\/boards\/(\d+)$/.exec(p);
  if (method === "GET" && boardPage) {
    const board = BOARDS.find((b) => b.id === boardPage[1]);
    return board ? page(res, boardView(board)) : send(res, 404, { error: "Board not found" });
  }
  const itemPage = /^\/boards\/(\d+)\/pulses\/(\d+)(\/status)?$/.exec(p);
  if (itemPage) {
    const item = items.find((i) => i.id === itemPage[2] && i.boardId === itemPage[1]);
    if (!item) return send(res, 404, { error: "Item not found" });
    if (method === "POST" && itemPage[3]) {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      const label = form.get("label");
      setStatus(item, form.get("column") ?? "status", label === "" || label === null ? null : Number(label));
      return redirect(res, itemUrl(item));
    }
    return page(res, itemView(item));
  }
  const file = /^\/files\/(\d+)$/.exec(p);
  if (method === "GET" && file) {
    const found = files.get(file[1] ?? "");
    if (!found) return send(res, 404, { error: "File not found" });
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (p !== "/v2" && p !== "/v2/file") return send(res, 404, { error: `No route for ${p}` });
  if (method !== "POST") return send(res, 405, { error: "POST only" });
  if (req.headers["api-version"] !== API_VERSION) {
    return send(res, 400, {
      errors: [
        {
          message: `This fake answers API-Version ${API_VERSION} only`,
          extensions: { code: "InvalidVersionException" },
        },
      ],
    });
  }
  const auth = req.headers.authorization ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : auth;
  const until = access.get(bearer);
  if (until === undefined || until < Date.now()) {
    return send(res, 401, {
      errors: [{ message: "Not Authenticated", extensions: { code: "Unauthorized", status_code: 401 } }],
    });
  }
  if (p === "/v2/file") return upload(req, res);
  const { query, variables: v = {} } = JSON.parse((await body(req)).toString("utf8")) as {
    query: string;
    variables?: Record<string, unknown>;
  };
  return graphql(res, query, v);
}

async function graphql(res: ServerResponse, query: string, v: Record<string, unknown>) {
  const data = (d: unknown) => send(res, 200, { data: d, account_id: Number(ACCOUNT.id) });
  if (query.includes("me {")) return data({ me: { ...USER, account: ACCOUNT } });
  if (query.includes("boards(limit")) {
    const limit = Number(v.limit ?? 25);
    const pageNo = Number(v.page ?? 1);
    return data({
      boards: BOARDS.slice((pageNo - 1) * limit, pageNo * limit).map((b) => ({ id: b.id, name: b.name, type: b.type })),
    });
  }
  if (query.includes("boards(ids")) {
    const board = BOARDS.find((b) => b.id === String((v.ids as unknown[] | undefined)?.[0]));
    if (!board) return data({ boards: [] });
    return data({
      boards: [
        {
          id: board.id,
          name: board.name,
          state: "active",
          groups: board.groups,
          columns: [
            { id: "name", title: "Name", type: "name", settings: {} },
            ...board.statusColumns.map((c) => ({
              id: c.id,
              title: c.title,
              type: "status",
              settings: { labels: LABELS },
            })),
            { id: "date4", title: "Date", type: "date", settings: {} },
          ],
        },
      ],
    });
  }
  if (query.includes("create_item(")) {
    const board = BOARDS.find((b) => b.id === String(v.board));
    if (!board) return fail(res, "Board not found", "ResourceNotFoundException", 404);
    const groupId = typeof v.group === "string" ? v.group : (board.groups[0]?.id ?? "");
    if (!board.groups.some((g) => g.id === groupId))
      return fail(res, "Group not found", "InvalidGroupIdException", 400);
    const values =
      typeof v.values === "string" ? (JSON.parse(v.values) as Record<string, { index?: number } | null>) : {};
    const item: Item = { id: id(), boardId: board.id, name: String(v.name), groupId, status: {}, updates: [] };
    for (const c of board.statusColumns) item.status[c.id] = values[c.id]?.index ?? null;
    items.unshift(item);
    return data({ create_item: { id: item.id } });
  }
  if (query.includes("create_update(")) {
    const item = items.find((i) => i.id === String(v.item));
    if (!item) return fail(res, "Item not found", "ResourceNotFoundException", 404);
    const update = {
      id: id(),
      body: String(v.body),
      ...(typeof v.parent === "string" && { parentId: v.parent }),
      files: [],
    };
    item.updates.push(update);
    return data({ create_update: { id: update.id } });
  }
  if (query.includes("items(ids")) {
    const item = items.find((i) => i.id === String((v.ids as unknown[] | undefined)?.[0]));
    if (!item) return data({ items: [] });
    const columns = Array.isArray(v.columns) ? v.columns.map(String) : Object.keys(item.status);
    return data({
      items: [
        { id: item.id, state: "active", column_values: columns.map((c) => ({ id: c, index: item.status[c] ?? null })) },
      ],
    });
  }
  if (query.includes("change_multiple_column_values(")) {
    const item = items.find((i) => i.id === String(v.item) && i.boardId === String(v.board));
    if (!item) return fail(res, "Item not found", "ResourceNotFoundException", 404);
    const values = JSON.parse(String(v.values)) as Record<string, { index?: number } | null>;
    for (const [column, value] of Object.entries(values)) {
      if (!(column in item.status)) return fail(res, `Column ${column} not found`, "InvalidColumnIdException", 400);
      // A change made through the API is told to the webhooks too, as monday does.
      setStatus(item, column, value?.index ?? null);
    }
    return data({ change_multiple_column_values: { id: item.id } });
  }
  if (query.includes("create_webhook(")) {
    const board = BOARDS.find((b) => b.id === String(v.board));
    if (!board) return fail(res, "Board not found", "ResourceNotFoundException", 404);
    const target = String(v.url);
    // The challenge: a POST to the URL with a token it has to send back.
    const challenge = randomBytes(16).toString("hex");
    let answered: unknown = null;
    try {
      const shake = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challenge }),
      });
      answered = shake.ok ? ((await shake.json()) as { challenge?: unknown }).challenge : null;
    } catch {
      // Unreachable.
    }
    if (answered !== challenge)
      return fail(res, "Failed to communicate with URL provided.", "InvalidArgumentException", 400);
    const config = typeof v.config === "string" ? (JSON.parse(v.config) as { columnId?: string }) : {};
    const hook: Hook = { id: id(), boardId: board.id, url: target, columnId: config.columnId ?? null };
    hooks.set(hook.id, hook);
    return data({ create_webhook: { id: hook.id, board_id: Number(board.id) } });
  }
  if (query.includes("webhooks(board_id")) {
    return data({
      webhooks: [...hooks.values()]
        .filter((h) => h.boardId === String(v.board))
        .map((h) => ({ id: h.id, event: "change_status_column_value", board_id: h.boardId })),
    });
  }
  if (query.includes("delete_webhook(")) {
    return hooks.delete(String(v.id))
      ? data({ delete_webhook: { id: v.id } })
      : fail(res, "Webhook not found", "ResourceNotFoundException", 404);
  }
  return fail(res, `This fake doesn't answer: ${query}`, "InvalidQueryException", 400);
}

/** The token endpoint: a form in, a code once (with its PKCE verifier) or a
 *  refresh token (once), a new pair out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  const raw = (await body(req)).toString("utf8");
  const b = (req.headers["content-type"] ?? "").includes("json")
    ? (JSON.parse(raw) as Record<string, string>)
    : Object.fromEntries(new URLSearchParams(raw));
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET) {
    return send(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
  }
  if (b.grant_type === "authorization_code") {
    const asked = codes.get(b.code ?? "");
    codes.delete(b.code ?? "");
    const challenge = createHash("sha256")
      .update(b.code_verifier ?? "")
      .digest("base64url");
    if (!asked || asked.challenge !== challenge || asked.redirectUri !== b.redirect_uri) {
      return send(res, 400, { error: "invalid_grant", error_description: "Invalid authorization code" });
    }
    return send(res, 200, issue());
  }
  if (b.grant_type === "refresh_token") {
    if (!refreshes.delete(b.refresh_token ?? "")) {
      return send(res, 400, {
        error: "invalid_grant",
        error_description: "Refresh token is invalid or was already used",
      });
    }
    return send(res, 200, issue());
  }
  return send(res, 400, { error: "unsupported_grant_type" });
}

function issue() {
  const accessToken = `fake-monday-at-${randomBytes(12).toString("hex")}`;
  const refreshToken = `fake-monday-rt-${randomBytes(12).toString("hex")}`;
  access.set(accessToken, Date.now() + TOKEN_TTL * 1000);
  refreshes.add(refreshToken);
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: TOKEN_TTL,
    scope: "boards:read boards:write",
    region: "use1",
  };
}

/** Multipart `query` (add_file_to_update, the update id inline) and `variables[file]`. */
async function upload(req: IncomingMessage, res: ServerResponse) {
  const raw = await body(req);
  const form = await new Request(ORIGIN, {
    method: "POST",
    headers: { "content-type": req.headers["content-type"] ?? "" },
    body: new Uint8Array(raw),
  }).formData();
  const query = String(form.get("query") ?? "");
  const value = form.get("variables[file]");
  const updateId = /add_file_to_update\(update_id: "(\d+)"/.exec(query)?.[1];
  const update = items.flatMap((i) => i.updates).find((u) => u.id === updateId);
  if (!update) return fail(res, "Update not found", "ResourceNotFoundException", 404);
  if (!value || typeof value === "string") return fail(res, "No file", "InvalidArgumentException", 400);
  const stored: StoredFile = {
    id: id(),
    name: value.name,
    contentType: value.type || "application/octet-stream",
    bytes: Buffer.from(await value.arrayBuffer()),
  };
  files.set(stored.id, stored);
  update.files.push(stored.id);
  return send(res, 200, { data: { add_file_to_update: { id: stored.id } }, account_id: Number(ACCOUNT.id) });
}

/** Sets an item's status, and tells its board's webhooks for that column. */
function setStatus(item: Item, column: string, labelId: number | null) {
  if (!(column in item.status) || item.status[column] === labelId) return;
  const previous = item.status[column] ?? null;
  item.status[column] = labelId;
  const label = (lid: number | null) => {
    const l = LABELS.find((x) => x.id === lid);
    return l
      ? {
          label: { index: l.id, text: l.label, style: { color: "#00c875", border: "#00b461" }, is_done: l.is_done },
          post_id: null,
        }
      : null;
  };
  const event = {
    event: {
      app: "monday",
      type: "update_column_value",
      triggerTime: new Date().toISOString(),
      subscriptionId: 1,
      userId: Number(USER.id),
      originalTriggerUuid: null,
      boardId: Number(item.boardId),
      groupId: item.groupId,
      pulseId: Number(item.id),
      pulseName: item.name,
      columnId: column,
      columnType: "color",
      columnTitle: "Status",
      value: label(labelId),
      previousValue: label(previous),
      changedAt: Date.now() / 1000,
      isTopGroup: true,
      triggerUuid: randomBytes(16).toString("hex"),
    },
  };
  for (const hook of hooks.values()) {
    if (hook.boardId === item.boardId && (hook.columnId === null || hook.columnId === column))
      void deliver(hook, event);
  }
}

/** A JWT as monday signs a webhook event's: HS256, keyed with the app's
 *  signing secret, for the address it is sent to. */
function jwt(aud: string): string {
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ accountId: Number(ACCOUNT.id), userId: Number(USER.id), aud, iat: now, exp: now + 300, shortLivedToken: "fake" })}`;
  return `${head}.${createHmac("sha256", SIGNING_SECRET).update(head).digest("base64url")}`;
}

/** Sends an event a while later, as monday's deliveries are. */
async function deliver(hook: Hook, event: unknown) {
  await new Promise((r) => setTimeout(r, 200));
  try {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: jwt(hook.url) },
      body: JSON.stringify(event),
    });
    console.log(`[fake-monday] webhook ${hook.url} answered ${res.status}`);
  } catch (err) {
    console.error(`[fake-monday] webhook ${hook.url} failed:`, err);
  }
}

function itemUrl(i: Item): string {
  return `/boards/${i.boardId}/pulses/${i.id}`;
}

function fileUrl(f: StoredFile): string {
  return `${ORIGIN}/files/${f.id}`;
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const challenge = url.searchParams.get("code_challenge") ?? "";
  const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  const problems = [
    url.searchParams.get("client_id") !== CLIENT_ID && "unknown client_id",
    !/^https?:\/\//.test(redirectUri) && "invalid redirect_uri",
    url.searchParams.get("response_type") !== "code" && "response_type must be code",
    // OAuth 2.1: PKCE with S256 is required.
    url.searchParams.get("code_challenge_method") !== "S256" && "code_challenge_method must be S256",
    !challenge && "missing code_challenge",
    !state && "missing state",
    !scopes.includes("boards:write") && "scope needs boards:write",
  ].filter(Boolean);
  if (problems.length > 0) {
    return shell(
      "Something went wrong",
      `<div class="consent"><h1>Something went wrong</h1><p>${esc(problems.join(", "))}</p></div>`,
    );
  }
  const code = randomBytes(12).toString("hex");
  codes.set(code, { challenge, redirectUri });
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, state })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  return shell(
    "Authorize",
    `
    <div class="consent">
      <h1>Tellfix would like to access your monday.com account</h1>
      <p>Signed in as ${esc(USER.name)} in ${esc(ACCOUNT.name)}. Tellfix will be able to:</p>
      <ul>${scopes.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied", error_description: "The user denied the request" })}">Deny</a>
        <a class="button" href="${back({ code, region: "use1" })}">Allow</a>
      </div>
    </div>`,
  );
}

function appsPage(): string {
  const connected = access.size > 0 || refreshes.size > 0;
  return shell(
    "Apps",
    `
    <div class="consent">
      <h1>Tellfix</h1>
      <p>${connected ? "Installed on your account." : "Not installed."}</p>
      ${connected ? `<form method="post" action="/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
      <p>Webhooks: ${hooks.size}</p>
    </div>`,
  );
}

function labelName(labelId: number | null | undefined): string {
  return LABELS.find((l) => l.id === labelId)?.label || "—";
}

function boardView(board: Board): string {
  const ours = items.filter((i) => i.boardId === board.id);
  const groups = board.groups.map((g) => {
    const rows = ours.filter((i) => i.groupId === g.id);
    return `<section><h3>${esc(g.title)}</h3>${
      rows
        .map(
          (i) =>
            `<a class="row" href="${itemUrl(i)}">${esc(i.name)} <span class="pill">${esc(labelName(i.status.status))}</span></a>`,
        )
        .join("") || `<p class="empty">No items</p>`
    }</section>`;
  });
  return shell(
    board.name,
    `<h1>${esc(board.name)}</h1><div class="board">${groups.join("")}</div><p><a href="/apps">Apps</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function itemView(i: Item): string {
  const board = BOARDS.find((b) => b.id === i.boardId) ?? {
    id: i.boardId,
    name: "Board",
    type: "board",
    groups: [],
    statusColumns: [],
  };
  const group = board.groups.find((g) => g.id === i.groupId);
  const controls = board.statusColumns.map(
    (c) => `
      <form method="post" action="${itemUrl(i)}/status">
        <input type="hidden" name="column" value="${esc(c.id)}">
        <label>${esc(c.title)}
          <select name="label" data-testid="status-${esc(c.id)}">
            <option value=""${i.status[c.id] == null ? " selected" : ""}>—</option>
            ${LABELS.filter((l) => !("is_deactivated" in l))
              .map(
                (l) => `<option value="${l.id}"${i.status[c.id] === l.id ? " selected" : ""}>${esc(l.label)}</option>`,
              )
              .join("")}
          </select>
        </label>
        <button class="button" type="submit">Set ${esc(c.title)}</button>
      </form>`,
  );
  const updates = i.updates.map((u) => {
    const attached = u.files.flatMap((fid) => {
      const f = files.get(fid);
      return f ? [`<a href="${esc(fileUrl(f))}"><img alt="${esc(f.name)}" src="${esc(fileUrl(f))}"></a>`] : [];
    });
    return `<article class="update${u.parentId ? " reply" : ""}" data-testid="update"><div class="rich">${u.body}</div>${attached.join("")}</article>`;
  });
  return shell(
    i.name,
    `
    <div class="crumbs"><a href="/boards/${board.id}">← ${esc(board.name)}</a></div>
    <div class="grid">
      <main><h1>${esc(i.name)}</h1><h2>Updates (${i.updates.length})</h2>${updates.join("")}</main>
      <aside>
        <dl><dt>Group</dt><dd data-testid="group">${esc(group?.title ?? i.groupId)}</dd>
        ${board.statusColumns.map((c) => `<dt>${esc(c.title)}</dt><dd data-testid="value-${esc(c.id)}">${esc(labelName(i.status[c.id]))}</dd>`).join("")}</dl>
        ${controls.join("")}
      </aside>
    </div>`,
  );
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - monday.com (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#323338;background:#fff}
    header{background:#292f4c;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.8}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}a{color:#0073ea}
    .board{display:flex;flex-direction:column;gap:12px}section{border-left:4px solid #579bfc;padding:4px 12px}
    section h3{font-size:15px;margin:4px 0 8px;color:#579bfc}.row{display:flex;justify-content:space-between;max-width:560px;padding:8px;border:1px solid #e6e9ef;color:inherit;text-decoration:none}
    .pill{background:#e6e9ef;border-radius:4px;padding:0 8px}.empty{color:#676879}
    .grid{display:grid;grid-template-columns:1fr 300px;gap:16px}main h1{font-size:22px}aside{border-left:1px solid #e6e9ef;padding-left:16px}
    aside form{margin:10px 0}h2{font-size:12px;text-transform:uppercase;color:#676879}
    .update{border:1px solid #e6e9ef;border-radius:8px;padding:12px;margin-bottom:10px}.update.reply{margin-left:24px;background:#f6f7fb}.update img{max-width:100%;display:block;margin-top:8px}
    dl{display:grid;grid-template-columns:80px 1fr;gap:6px}dt{color:#676879}dd{margin:0}
    .consent{max-width:520px;margin:60px auto;border:1px solid #e6e9ef;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#0073ea;color:#fff;border:0;border-radius:4px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#323338;border:1px solid #c3c6d4}.button.danger{background:#d83a52}
  </style></head><body><header>monday.com <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-monday] monday.com stand-in on ${ORIGIN} (account "${ACCOUNT.name}", client id "${CLIENT_ID}", tokens last ${TOKEN_TTL}s, API ${API_VERSION})`,
  );
});
