// A stand-in for Trello, for running the Trello destination end to end
// without a real Power-Up or OAuth 2.0 client: Atlassian's consent screen
// and token endpoint (PKCE, expiring access tokens, single-use refresh
// tokens), the REST calls the integration makes, a board and card pages to
// look at, card webhooks (checked with a HEAD request first, signed as
// Trello signs them), and a way to revoke the app's access. Moving a card
// to another list, archiving it or bringing it back on its page sends the
// event Trello would, to the card's webhooks.
//
//   pnpm -F @tellfix/backend fake:trello     # http://localhost:8786
//
// Point the backend at it with TRELLO_URL=http://localhost:8786 (it serves
// the consent page, the token endpoint, the API and the card pages),
// TRELLO_CLIENT_ID=fake-trello-client and TRELLO_CLIENT_SECRET=
// fake-trello-secret. FAKE_TRELLO_TOKEN_TTL sets how many seconds an access
// token lasts (3600 by default; under a minute makes every call refresh).
// Everything is in memory and gone on restart. Dev only.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_TRELLO_PORT ?? 8786);
const CLIENT_ID = process.env.FAKE_TRELLO_CLIENT_ID ?? "fake-trello-client";
const CLIENT_SECRET = process.env.FAKE_TRELLO_CLIENT_SECRET ?? "fake-trello-secret";
const TOKEN_TTL = Number(process.env.FAKE_TRELLO_TOKEN_TTL ?? 3600);
const ORIGIN = `http://localhost:${PORT}`;

const MEMBER = { id: "5f0demo0member", username: "demouser", fullName: "Demo User" };
const BOARD = { id: "5f0board0product", name: "Product" };
const LISTS = [
  { id: "5f0list0inbox", name: "Inbox", pos: 16384 },
  { id: "5f0list0doing", name: "Doing", pos: 32768 },
  { id: "5f0list0done", name: "Done", pos: 49152 },
];
const LABELS = [
  { id: "5f0label0bug", name: "bug", color: "red" },
  { id: "5f0label0ux", name: "ux", color: "blue" },
  { id: "5f0label0green", name: "", color: "green" },
];

interface Card {
  id: string;
  shortLink: string;
  name: string;
  desc: string;
  idList: string;
  closed: boolean;
  idLabels: string[];
  attachments: number[];
  cover?: number;
}

interface StoredFile {
  id: number;
  name: string;
  contentType: string;
  bytes: Buffer;
}

interface Hook {
  id: string;
  idModel: string;
  callbackURL: string;
  description: string;
}

/** Codes not yet exchanged, with the PKCE challenge and redirect they were asked with. */
const codes = new Map<string, { challenge: string; redirectUri: string }>();
/** Access tokens that work, and until when (epoch ms). */
const access = new Map<string, number>();
/** Refresh tokens not yet used. */
const refreshes = new Set<string>();
const cards: Card[] = [];
const files = new Map<number, StoredFile>();
const hooks = new Map<string, Hook>();
let nextFile = 1;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-trello]", err);
    text(res, 500, "Internal error");
  });
});

function text(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(message);
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-trello] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/b/${BOARD.id}`);
  if (method === "GET" && p === "/authorize") return page(res, authorize(url));
  if (method === "POST" && p === "/oauth/token") return token(req, res);
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/revoke") {
    // Revoking the grant ends its tokens and deletes its webhooks, as Trello does.
    access.clear();
    refreshes.clear();
    hooks.clear();
    return redirect(res, "/apps");
  }
  if (method === "GET" && p === `/b/${BOARD.id}`) return page(res, boardView());
  const cardPage = /^\/c\/(\w+)(\/move|\/archive)?$/.exec(p);
  if (cardPage) {
    const card = cards.find((c) => c.shortLink === cardPage[1]);
    if (!card) return text(res, 404, "Card not found");
    if (method === "POST" && cardPage[2]) {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      if (cardPage[2] === "/move") await change(card, { idList: form.get("idList") ?? card.idList });
      else await change(card, { closed: form.get("closed") === "true" });
      return redirect(res, `/c/${card.shortLink}`);
    }
    return page(res, cardView(card));
  }
  const file = /^\/files\/(\d+)\//.exec(p);
  if (method === "GET" && file) {
    const found = files.get(Number(file[1]));
    if (!found) return text(res, 404, "File not found");
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (!p.startsWith("/1/")) return text(res, 404, `No route for ${p}`);
  const auth = req.headers.authorization ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  const until = access.get(bearer);
  if (until === undefined || until < Date.now()) return text(res, 401, "invalid token");

  if (method === "GET" && p === "/1/members/me") return send(res, 200, MEMBER);
  if (method === "GET" && p === "/1/members/me/boards") return send(res, 200, [{ ...BOARD, closed: false }]);
  if (method === "GET" && p === `/1/boards/${BOARD.id}`) return send(res, 200, { ...BOARD, closed: false });
  if (method === "GET" && p === `/1/boards/${BOARD.id}/lists`)
    return send(
      res,
      200,
      LISTS.map((l) => ({ ...l, closed: false, idBoard: BOARD.id })),
    );
  if (method === "GET" && p === `/1/boards/${BOARD.id}/labels`)
    return send(
      res,
      200,
      LABELS.map((l) => ({ ...l, idBoard: BOARD.id })),
    );
  if (method === "GET" && p.startsWith("/1/boards/")) return text(res, 404, "The requested resource was not found.");
  if (method === "POST" && p === "/1/cards")
    return create(res, JSON.parse((await body(req)).toString("utf8")) as Record<string, unknown>);
  const attach = /^\/1\/cards\/(\w+)\/attachments$/.exec(p);
  if (method === "POST" && attach) return upload(req, res, attach[1] ?? "");
  const one = /^\/1\/cards\/(\w+)$/.exec(p);
  if (one) {
    const card = find(one[1] ?? "");
    if (!card) return text(res, 404, "The requested resource was not found.");
    if (method === "PUT") {
      const b = JSON.parse((await body(req)).toString("utf8")) as { desc?: string; idList?: string; closed?: boolean };
      if (b.idList !== undefined && !LISTS.some((l) => l.id === b.idList))
        return text(res, 400, "invalid value for idList");
      if (typeof b.desc === "string") card.desc = b.desc;
      // A change made through the API is told to the webhooks too, as Trello does.
      await change(card, {
        ...(b.idList !== undefined && { idList: b.idList }),
        ...(b.closed !== undefined && { closed: b.closed }),
      });
    }
    return send(res, 200, cardBody(card));
  }
  if (method === "POST" && p === "/1/webhooks") {
    const b = JSON.parse((await body(req)).toString("utf8")) as {
      callbackURL?: string;
      idModel?: string;
      description?: string;
    };
    if (!b.callbackURL || !b.idModel || !find(b.idModel)) return text(res, 400, "invalid value for idModel");
    // Trello's check: a HEAD to the callback, which must answer 200.
    let status = 0;
    try {
      status = (await fetch(b.callbackURL, { method: "HEAD" })).status;
    } catch {
      // Unreachable.
    }
    if (status !== 200) return text(res, 400, `URL (${b.callbackURL}) did not return 200 status code, got ${status}`);
    const hook: Hook = {
      id: randomBytes(12).toString("hex"),
      idModel: b.idModel,
      callbackURL: b.callbackURL,
      description: b.description ?? "",
    };
    hooks.set(hook.id, hook);
    return send(res, 200, { ...hook, active: true, consecutiveFailures: 0 });
  }
  const hook = /^\/1\/webhooks\/(\w+)$/.exec(p);
  if (hook && method === "DELETE")
    return hooks.delete(hook[1] ?? "") ? send(res, 200, {}) : text(res, 404, "webhook not found");
  return text(res, 404, `No route for ${method} ${p}`);
}

/** Atlassian's token endpoint: JSON in, a code once (with its PKCE verifier)
 *  or a refresh token once, a new pair out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  const b = JSON.parse((await body(req)).toString("utf8")) as Record<string, string>;
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET) {
    return send(res, 401, { error: "access_denied", error_description: "Unauthorized" });
  }
  if (b.grant_type === "authorization_code") {
    const asked = codes.get(b.code ?? "");
    codes.delete(b.code ?? "");
    const challenge = createHash("sha256")
      .update(b.code_verifier ?? "")
      .digest("base64url");
    if (!asked || asked.challenge !== challenge || asked.redirectUri !== b.redirect_uri) {
      return send(res, 403, { error: "invalid_grant", error_description: "Invalid authorization code" });
    }
    return send(res, 200, issue());
  }
  if (b.grant_type === "refresh_token") {
    if (!refreshes.delete(b.refresh_token ?? "")) {
      return send(res, 403, { error: "invalid_grant", error_description: "Unknown or invalid refresh token." });
    }
    return send(res, 200, issue());
  }
  return send(res, 400, { error: "unsupported_grant_type" });
}

function issue() {
  const accessToken = `fake-trello-at-${randomBytes(12).toString("hex")}`;
  const refreshToken = `fake-trello-rt-${randomBytes(12).toString("hex")}`;
  access.set(accessToken, Date.now() + TOKEN_TTL * 1000);
  refreshes.add(refreshToken);
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: TOKEN_TTL,
    scope: "read:board:trello write:board:trello read:member:trello offline_access",
  };
}

function find(idOrShortLink: string): Card | undefined {
  return cards.find((c) => c.id === idOrShortLink || c.shortLink === idOrShortLink);
}

function create(res: ServerResponse, b: Record<string, unknown>) {
  if (typeof b.idList !== "string" || !LISTS.some((l) => l.id === b.idList))
    return text(res, 400, "invalid value for idList");
  const card: Card = {
    id: randomBytes(12).toString("hex"),
    shortLink: randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8),
    name: typeof b.name === "string" ? b.name : "",
    desc: typeof b.desc === "string" ? b.desc : "",
    idList: b.idList,
    closed: false,
    idLabels: typeof b.idLabels === "string" && b.idLabels ? b.idLabels.split(",") : [],
    attachments: [],
  };
  cards.unshift(card);
  return send(res, 200, cardBody(card));
}

/** Multipart `file`, one per request, as Trello takes them; `setCover` makes it the cover. */
async function upload(req: IncomingMessage, res: ServerResponse, cardId: string) {
  const card = find(cardId);
  if (!card) return text(res, 404, "The requested resource was not found.");
  const raw = await body(req);
  const form = await new Request(ORIGIN, {
    method: "POST",
    headers: { "content-type": req.headers["content-type"] ?? "" },
    body: new Uint8Array(raw),
  }).formData();
  const value = form.get("file");
  if (!value || typeof value === "string") return text(res, 400, "invalid value for file");
  const id = nextFile++;
  const name = String(form.get("name") ?? value.name);
  const stored: StoredFile = {
    id,
    name,
    contentType: String(form.get("mimeType") ?? (value.type || "application/octet-stream")),
    bytes: Buffer.from(await value.arrayBuffer()),
  };
  files.set(id, stored);
  card.attachments.push(id);
  if (form.get("setCover") === "true") card.cover = id;
  return send(res, 200, [
    {
      id: String(id),
      name,
      url: fileUrl(stored),
      bytes: stored.bytes.length,
      mimeType: stored.contentType,
      isUpload: true,
    },
  ]);
}

/** Changes a card and tells its webhooks, signed as Trello signs: base64
 *  HMAC-SHA1 of the body and the callback URL, with the client secret. */
async function change(card: Card, to: { idList?: string; closed?: boolean }) {
  const old: Record<string, unknown> = {};
  const data: Record<string, unknown> = { board: { id: BOARD.id, name: BOARD.name } };
  if (to.idList !== undefined && to.idList !== card.idList) {
    const before = LISTS.find((l) => l.id === card.idList);
    const after = LISTS.find((l) => l.id === to.idList);
    old.idList = card.idList;
    data.listBefore = before && { id: before.id, name: before.name };
    data.listAfter = after && { id: after.id, name: after.name };
    card.idList = to.idList;
  }
  if (to.closed !== undefined && to.closed !== card.closed) {
    old.closed = card.closed;
    card.closed = to.closed;
  }
  if (Object.keys(old).length === 0) return;
  const action = {
    id: randomBytes(12).toString("hex"),
    idMemberCreator: MEMBER.id,
    type: "updateCard",
    date: new Date().toISOString(),
    data: {
      ...data,
      card: {
        id: card.id,
        name: card.name,
        idShort: cards.length - cards.indexOf(card),
        shortLink: card.shortLink,
        idList: card.idList,
        closed: card.closed,
      },
      old,
    },
    memberCreator: { id: MEMBER.id, username: MEMBER.username, fullName: MEMBER.fullName },
  };
  for (const hook of [...hooks.values()].filter((h) => h.idModel === card.id)) {
    const event = JSON.stringify({
      action,
      model: cardBody(card),
      webhook: { id: hook.id, idModel: hook.idModel, callbackURL: hook.callbackURL, active: true },
    });
    const signature = createHmac("sha1", CLIENT_SECRET)
      .update(event + hook.callbackURL)
      .digest("base64");
    try {
      const res = await fetch(hook.callbackURL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-trello-webhook": signature },
        body: event,
      });
      console.log(`[fake-trello] webhook ${hook.callbackURL} answered ${res.status}`);
      // A 410 tells Trello to delete the webhook.
      if (res.status === 410) hooks.delete(hook.id);
    } catch (err) {
      console.error(`[fake-trello] webhook ${hook.callbackURL} failed:`, err);
    }
  }
}

function cardBody(c: Card) {
  return {
    id: c.id,
    name: c.name,
    desc: c.desc,
    idList: c.idList,
    idBoard: BOARD.id,
    idLabels: c.idLabels,
    closed: c.closed,
    shortLink: c.shortLink,
    shortUrl: `${ORIGIN}/c/${c.shortLink}`,
    url: `${ORIGIN}/c/${c.shortLink}/${encodeURIComponent(c.name.toLowerCase().replace(/\W+/g, "-"))}`,
  };
}

function fileUrl(f: StoredFile): string {
  return `${ORIGIN}/files/${f.id}/${encodeURIComponent(f.name)}`;
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const challenge = url.searchParams.get("code_challenge") ?? "";
  const problems = [
    url.searchParams.get("client_id") !== CLIENT_ID && "unknown client_id",
    !/^https?:\/\//.test(redirectUri) && "invalid redirect_uri",
    url.searchParams.get("response_type") !== "code" && "response_type must be code",
    url.searchParams.get("code_challenge_method") !== "S256" && "code_challenge_method must be S256",
    !challenge && "missing code_challenge",
    url.searchParams.get("prompt") !== "consent" && "prompt must be consent",
    !(url.searchParams.get("scope") ?? "").split(" ").includes("offline_access") && "scope needs offline_access",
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
  const scopes = (url.searchParams.get("scope") ?? "")
    .split(" ")
    .map((s) => `<li>${esc(s)}</li>`)
    .join("");
  return shell(
    "Authorize Tellfix",
    `
    <div class="consent">
      <h1>Tellfix is requesting access to your Atlassian account</h1>
      <p>Signed in as ${esc(MEMBER.fullName)}. Tellfix will be able to:</p>
      <ul>${scopes}</ul>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied", error_description: "User did not authorize the request" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Accept</a>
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
      <p>${connected ? "Has access to your Trello account." : "Not connected."}</p>
      ${connected ? `<form method="post" action="/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
    </div>`,
  );
}

function boardView(): string {
  const columns = LISTS.map((l) => {
    const rows = cards
      .filter((c) => c.idList === l.id && !c.closed)
      .map((c) => `<a class="row" href="/c/${c.shortLink}">${esc(c.name)}</a>`)
      .join("");
    return `<section><h3>${esc(l.name)}</h3>${rows || `<p class="empty">No cards</p>`}</section>`;
  });
  const archived = cards
    .filter((c) => c.closed)
    .map((c) => `<a class="row" href="/c/${c.shortLink}">${esc(c.name)}</a>`)
    .join("");
  return shell(
    BOARD.name,
    `<h1>${esc(BOARD.name)}</h1><div class="board">${columns.join("")}</div><h2>Archived</h2>${archived || `<p class="empty">None</p>`}<p><a href="/apps">Apps</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function cardView(c: Card): string {
  const list = LISTS.find((l) => l.id === c.idList);
  const moves = LISTS.map(
    (l) => `<button name="idList" value="${esc(l.id)}" ${l.id === c.idList ? "disabled" : ""}>${esc(l.name)}</button>`,
  ).join("");
  const attached = c.attachments.flatMap((id) => {
    const f = files.get(id);
    return f ? [`<a href="${esc(fileUrl(f))}">📎 ${esc(f.name)}</a>${c.cover === id ? " (cover)" : ""}`] : [];
  });
  const labels = c.idLabels.flatMap((id) => {
    const l = LABELS.find((x) => x.id === id);
    return l ? [`<span class="label ${esc(l.color)}">${esc(l.name || l.color)}</span>`] : [];
  });
  const cover = c.cover !== undefined ? files.get(c.cover) : undefined;
  return shell(
    c.name,
    `
    <div class="crumbs"><a href="/b/${BOARD.id}">← ${esc(BOARD.name)}</a></div>
    ${cover ? `<img class="cover" alt="Cover" src="${esc(fileUrl(cover))}">` : ""}
    <div class="grid">
      <main><h1>${esc(c.name)}</h1><div>${labels.join(" ")}</div><div class="rich">${markdown(c.desc)}</div></main>
      <aside>
        <dl><dt>List</dt><dd data-testid="list">${esc(list?.name ?? c.idList)}</dd><dt>Archived</dt><dd data-testid="archived">${c.closed ? "yes" : "no"}</dd></dl>
        <h2>Move to</h2><form method="post" action="/c/${c.shortLink}/move" class="moves">${moves}</form>
        <form method="post" action="/c/${c.shortLink}/archive"><button name="closed" value="${c.closed ? "false" : "true"}">${c.closed ? "Send to board" : "Archive"}</button></form>
        <h2>Attachments (${attached.length})</h2>${attached.join("<br>")}
      </aside>
    </div>`,
  );
}

/** Enough Markdown to look at: images, links, bold and line breaks. Escaped first. */
function markdown(md: string): string {
  return esc(md)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Trello (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#172b4d;background:#fff}
    header{background:#0c66e4;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.85}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}a{color:#0c66e4}
    .board{display:flex;gap:12px;align-items:flex-start}section{background:#f1f2f4;border-radius:12px;padding:8px;width:240px}
    section h3{font-size:14px;margin:4px 6px 8px}.row{display:block;background:#fff;padding:8px;border-radius:8px;margin-bottom:6px;color:inherit;text-decoration:none;box-shadow:0 1px 1px #091e4240}
    .empty{color:#626f86;margin:4px 6px}.cover{max-height:200px;display:block;margin-bottom:12px;border-radius:8px}
    .grid{display:grid;grid-template-columns:1fr 280px;gap:16px}main h1{font-size:22px}aside{border-left:1px solid #dcdfe4;padding-left:16px}
    h2{font-size:12px;text-transform:uppercase;color:#626f86}.rich img{max-width:100%;border:1px solid #dcdfe4}
    dl{display:grid;grid-template-columns:70px 1fr;gap:6px}dt{color:#626f86}dd{margin:0}.moves{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
    .label{border-radius:4px;padding:1px 8px;color:#fff;font-size:12px}.label.red{background:#c9372c}.label.blue{background:#0c66e4}.label.green{background:#1f845a}
    .consent{max-width:520px;margin:60px auto;border:1px solid #dcdfe4;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#0c66e4;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#172b4d;border:1px solid #dcdfe4}.button.danger{background:#c9372c}
  </style></head><body><header>Trello <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-trello] Trello stand-in on ${ORIGIN} (board "${BOARD.name}", client id "${CLIENT_ID}", tokens last ${TOKEN_TTL}s)`,
  );
});
