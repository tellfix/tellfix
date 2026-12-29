// A stand-in for Slack, for running the Slack destination end to end without
// a real workspace or Slack app: the screen that asks to add the app, the Web
// API calls the integration makes, a channel to read what was posted, and a
// way to remove the app again (which sends the signed event Slack would).
//
//   pnpm -F @tellfix/backend fake:slack     # http://localhost:8791
//
// Point the backend at it with SLACK_URL=http://localhost:8791,
// SLACK_CLIENT_ID=fake-client-id, SLACK_CLIENT_SECRET=fake-client-secret and
// SLACK_SIGNING_SECRET=fake-signing-secret. To have "Remove app" tell the
// backend, set FAKE_SLACK_EVENTS_URL to its /webhooks/slack. Everything is in
// memory and gone on restart. A message's menus work too: picking from one
// sends the signed interaction Slack would, to FAKE_SLACK_EVENTS_URL's
// /interactions. Dev only.

import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_SLACK_PORT ?? 8791);
const CLIENT_ID = process.env.FAKE_SLACK_CLIENT_ID ?? "fake-client-id";
const CLIENT_SECRET = process.env.FAKE_SLACK_CLIENT_SECRET ?? "fake-client-secret";
const SIGNING_SECRET = process.env.FAKE_SLACK_SIGNING_SECRET ?? "fake-signing-secret";
const EVENTS_URL = process.env.FAKE_SLACK_EVENTS_URL ?? "";
const ORIGIN = `http://localhost:${PORT}`;

const TEAM = { id: "T0ACME0001", name: "Acme" };
const BOT_USER = "U0TELLFIX1";
const APP_ID = "A0TELLFIX1";

interface Channel {
  id: string;
  name: string;
  is_private: boolean;
  is_member: boolean;
  is_archived: boolean;
}

interface Message {
  channel: string;
  ts: string;
  text: string;
  blocks: Block[];
  /** The message this one answers in its thread. */
  threadTs?: string;
}

type Block = Record<string, unknown>;

const channel = (id: string, name: string, over: Partial<Channel> = {}): Channel => ({
  id,
  name,
  is_private: false,
  is_member: false,
  is_archived: false,
  ...over,
});

// What a bot token sees: the public channels, and the private one the app
// was invited to.
const channels: Channel[] = [
  channel("C0GENERAL1", "general", { is_member: true }),
  channel("C0BUGS0001", "bugs"),
  channel("C0IDEAS001", "feature-requests"),
  channel("G0TRIAGE01", "triage", { is_private: true, is_member: true }),
  channel("C0ARCHIVE1", "old-feedback", { is_archived: true }),
];

/** Sign-in codes not yet exchanged, and the redirect each was issued for. */
const codes = new Map<string, string>();
/** Bot tokens that work. Removing the app empties it. */
const tokens = new Set<string>();
const messages: Message[] = [];
let posted = 0;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-slack]", err);
    send(res, 500, { ok: false, error: "internal_error" });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  console.log(`[fake-slack] ${JSON.stringify(method)} ${JSON.stringify(url.pathname)}`);

  if (url.pathname.startsWith("/api/")) {
    if (method !== "POST") return send(res, 405, { ok: false, error: "method_not_allowed" });
    return send(res, 200, await api(url.pathname.slice("/api/".length), req));
  }

  // Pages, for people.
  if (method === "GET" && url.pathname === "/") return redirect(res, "/archives/C0BUGS0001");
  if (method === "GET" && url.pathname === "/oauth/v2/authorize") return page(res, authorize(url));
  if (method === "POST" && url.pathname === "/apps/remove") {
    await removeApp();
    return redirect(res, "/apps");
  }
  if (method === "POST" && url.pathname === "/actions") {
    const form = new URLSearchParams((await body(req)).toString("utf8"));
    const [channelId, ts] = [form.get("channel") ?? "", form.get("ts") ?? ""];
    await sendAction(channelId, ts, form.get("action_id") ?? "", form.get("value") ?? "");
    return redirect(res, `/archives/${encodeURIComponent(channelId)}/p${encodeURIComponent(ts.replace(".", ""))}`);
  }
  if (method === "GET" && url.pathname === "/apps") return page(res, appsPage());
  // Where a delivery's link goes when Slack gave no permalink.
  if (method === "GET" && url.pathname === "/app_redirect") {
    return redirect(res, `/archives/${encodeURIComponent(url.searchParams.get("channel") ?? "")}`);
  }
  const archive = /^\/archives\/([A-Z0-9]+)(?:\/p(\d+))?$/.exec(url.pathname);
  if (method === "GET" && archive) {
    const found = channels.find((c) => c.id === archive[1]);
    return found
      ? page(res, channelPage(found, archive[2]))
      : send(res, 404, { ok: false, error: "channel_not_found" });
  }
  return send(res, 404, { ok: false, error: "not_found" });
}

// The Web API. Slack says no in a 200 with `ok: false`, and so does this.

async function api(method: string, req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = (await body(req)).toString("utf8");
  const isJson = (req.headers["content-type"] ?? "").startsWith("application/json");
  const args: Record<string, unknown> = isJson
    ? (JSON.parse(raw || "{}") as Record<string, unknown>)
    : Object.fromEntries(new URLSearchParams(raw));
  const authorization = req.headers.authorization ?? "";

  if (method === "oauth.v2.access") {
    if (authorization !== `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`) {
      return { ok: false, error: "invalid_client_id" };
    }
    const code = String(args.code ?? "");
    const issuedFor = codes.get(code);
    // A code works once, and only with the redirect it was issued for.
    codes.delete(code);
    if (issuedFor === undefined) return { ok: false, error: "invalid_code" };
    if (issuedFor !== args.redirect_uri) return { ok: false, error: "bad_redirect_uri" };
    const token = `xoxb-fake-${randomBytes(12).toString("hex")}`;
    tokens.add(token);
    return {
      ok: true,
      access_token: token,
      token_type: "bot",
      scope: "chat:write,chat:write.public,channels:read,groups:read",
      bot_user_id: BOT_USER,
      app_id: APP_ID,
      team: TEAM,
      enterprise: null,
      is_enterprise_install: false,
      authed_user: { id: "U0INSTALLER" },
    };
  }

  const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
  if (!token) return { ok: false, error: "not_authed" };
  if (!tokens.has(token))
    return { ok: false, error: token.startsWith("xoxb-fake-") ? "token_revoked" : "invalid_auth" };

  if (method === "conversations.list") {
    const visible = channels.filter((c) => !(args.exclude_archived === "true" && c.is_archived));
    return { ok: true, channels: visible, response_metadata: { next_cursor: "" } };
  }
  if (method === "conversations.info") {
    const found = channels.find((c) => c.id === args.channel);
    return found ? { ok: true, channel: found } : { ok: false, error: "channel_not_found" };
  }
  if (method === "chat.postMessage") {
    const found = channels.find((c) => c.id === args.channel);
    if (!found) return { ok: false, error: "channel_not_found" };
    if (found.is_archived) return { ok: false, error: "is_archived" };
    if (found.is_private && !found.is_member) return { ok: false, error: "not_in_channel" };
    const blocks = Array.isArray(args.blocks) ? (args.blocks as Block[]) : [];
    if (blocks.length > 50) return { ok: false, error: "invalid_blocks" };
    const threadTs = typeof args.thread_ts === "string" ? args.thread_ts : undefined;
    posted += 1;
    const ts = `${Math.floor(Date.now() / 1000)}.${String(posted).padStart(6, "0")}`;
    messages.push({ channel: found.id, ts, text: String(args.text ?? ""), blocks, ...(threadTs && { threadTs }) });
    return { ok: true, channel: found.id, ts, message: { ts, bot_id: "B0TELLFIX1", app_id: APP_ID } };
  }
  if (method === "chat.update") {
    const found = messages.find((m) => m.channel === args.channel && m.ts === args.ts);
    if (!found) return { ok: false, error: "message_not_found" };
    found.text = String(args.text ?? "");
    found.blocks = Array.isArray(args.blocks) ? (args.blocks as Block[]) : [];
    return { ok: true, channel: found.channel, ts: found.ts, text: found.text };
  }
  if (method === "chat.getPermalink") {
    const found = messages.find((m) => m.channel === args.channel && m.ts === args.message_ts);
    if (!found) return { ok: false, error: "message_not_found" };
    return {
      ok: true,
      channel: found.channel,
      permalink: `${ORIGIN}/archives/${found.channel}/p${found.ts.replace(".", "")}`,
    };
  }
  return { ok: false, error: "unknown_method" };
}

/** Removes the app from the workspace: its tokens stop working, and the
 *  backend is told the way Slack tells it, signed with the signing secret. */
async function removeApp() {
  tokens.clear();
  if (!EVENTS_URL) return;
  const raw = JSON.stringify({
    type: "event_callback",
    team_id: TEAM.id,
    api_app_id: APP_ID,
    event: { type: "app_uninstalled", event_ts: String(Date.now() / 1000) },
    event_id: `Ev${randomBytes(6).toString("hex").toUpperCase()}`,
    event_time: Math.floor(Date.now() / 1000),
  });
  await sendSigned("app_uninstalled", EVENTS_URL, "application/json", raw);
}

/** Someone in the workspace picked an option from a message's menu. */
async function sendAction(channelId: string, ts: string, actionId: string, value: string) {
  if (!EVENTS_URL) return;
  const payload = JSON.stringify({
    type: "block_actions",
    team: { id: TEAM.id, domain: "acme" },
    user: { id: "U0MAYA0001", username: "maya", name: "maya", team_id: TEAM.id },
    api_app_id: APP_ID,
    container: { type: "message", message_ts: ts, channel_id: channelId, is_ephemeral: false },
    channel: { id: channelId },
    message: { type: "message", ts },
    actions: [{ type: "static_select", action_id: actionId, selected_option: { value } }],
  });
  const raw = new URLSearchParams({ payload }).toString();
  await sendSigned("block_actions", `${EVENTS_URL}/interactions`, "application/x-www-form-urlencoded", raw);
}

async function sendSigned(what: string, to: string, contentType: string, raw: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac("sha256", SIGNING_SECRET).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
  try {
    const res = await fetch(to, {
      method: "POST",
      headers: {
        "content-type": contentType,
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": signature,
      },
      body: raw,
    });
    console.log(`[fake-slack] ${what} sent to ${to}: ${res.status}`);
  } catch (err) {
    console.error(`[fake-slack] could not send ${what} to ${to}:`, err);
  }
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  if (url.searchParams.get("client_id") !== CLIENT_ID || !/^https?:\/\//.test(redirectUri)) {
    return shell(
      "Something went wrong",
      `<div class="consent"><h1>Something went wrong</h1><p>invalid client_id or redirect_uri</p></div>`,
    );
  }
  const code = randomBytes(12).toString("hex");
  codes.set(code, redirectUri);
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, state })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  const scopes = (url.searchParams.get("scope") ?? "").split(",").filter(Boolean);
  return shell(
    "Tellfix is requesting permission",
    `
    <div class="consent">
      <h1>Tellfix is requesting permission to access the ${esc(TEAM.name)} Slack workspace</h1>
      <p>What will Tellfix be able to do?</p>
      <ul>${scopes.map((s) => `<li><code>${esc(s)}</code></li>`).join("")}</ul>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Allow</a>
      </div>
    </div>`,
  );
}

function appsPage(): string {
  const installed = tokens.size > 0;
  return shell(
    "Apps",
    `
    <div class="consent">
      <h1>Tellfix</h1>
      <p>${installed ? `Installed in ${esc(TEAM.name)}.` : `Not installed in ${esc(TEAM.name)}.`}</p>
      ${installed ? `<form method="post" action="/apps/remove"><button class="button danger" type="submit">Remove app</button></form>` : ""}
    </div>`,
  );
}

function channelPage(c: Channel, permalinkTs: string | undefined): string {
  const side = channels
    .filter((x) => !x.is_archived)
    .map(
      (x) =>
        `<a class="${x.id === c.id ? "on" : ""}" href="/archives/${x.id}">${x.is_private ? "🔒" : "#"} ${esc(x.name)}</a>`,
    )
    .join("");
  const rows = messages
    .filter((m) => m.channel === c.id && !m.threadTs)
    .map((m) => {
      const replies = messages.filter((r) => r.channel === c.id && r.threadTs === m.ts);
      const linked = m.ts.replace(".", "") === permalinkTs;
      return `<article class="${linked ? "linked" : ""}" id="p${m.ts.replace(".", "")}">
        <div class="who"><b>Tellfix</b> <span class="app">APP</span> <time>${new Date(Number(m.ts.split(".")[0]) * 1000).toLocaleTimeString()}</time></div>
        ${m.blocks.length > 0 ? m.blocks.map((b) => (b.type === "actions" ? actions(b, m) : block(b))).join("") : `<p>${mrkdwn(m.text)}</p>`}
        ${replies.map((r) => `<div class="reply">${mrkdwn(r.text)}</div>`).join("")}
      </article>`;
    })
    .join("");
  return shell(
    `#${c.name}`,
    `
    <div class="slack">
      <nav><h2>${esc(TEAM.name)}</h2>${side}<a class="apps" href="/apps">Apps</a></nav>
      <main><h1>${c.is_private ? "🔒" : "#"} ${esc(c.name)}</h1>${rows || `<p class="empty">No messages yet.</p>`}</main>
    </div>
    ${permalinkTs ? "" : `<script>setTimeout(() => location.reload(), 4000)</script>`}`,
  );
}

/** A message's menus, each a form that sends the pick, and its link buttons. */
function actions(b: Block, m: Message): string {
  const label = (v: unknown) => esc(String((v as { text?: unknown } | undefined)?.text ?? ""));
  const elements = (Array.isArray(b.elements) ? b.elements : []) as Block[];
  const shown = elements.map((e) => {
    if (e.type !== "static_select") {
      return `<a class="button" href="${esc(String(e.url ?? ""))}">${label(e.text)}</a>`;
    }
    const current = (e.initial_option as { value?: unknown } | undefined)?.value;
    const options = ((e.options ?? []) as Array<{ text: unknown; value: string }>).map(
      (o) => `<option value="${esc(o.value)}"${o.value === current ? " selected" : ""}>${label(o.text)}</option>`,
    );
    const hidden = Object.entries({ channel: m.channel, ts: m.ts, action_id: String(e.action_id) })
      .map(([name, value]) => `<input type="hidden" name="${name}" value="${esc(value)}">`)
      .join("");
    return `<form method="post" action="/actions">${hidden}<select name="value" aria-label="${label(e.placeholder)}" onchange="this.form.submit()">${options.join("")}</select></form>`;
  });
  return `<div class="controls">${shown.join("")}</div>`;
}

function block(b: Block): string {
  const text = (v: unknown): string => {
    if (typeof v !== "object" || v === null) return "";
    const t = v as { type?: unknown; text?: unknown };
    const raw = typeof t.text === "string" ? t.text : "";
    // plain_text arrives with & < > as entities too; a bare < never should.
    return t.type === "mrkdwn" ? mrkdwn(raw) : raw.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  };
  switch (b.type) {
    case "header":
      return `<h3>${text(b.text)}</h3>`;
    case "section": {
      const fields = Array.isArray(b.fields) ? b.fields.map((f) => `<div>${text(f)}</div>`).join("") : "";
      return `<div class="section">${b.text ? `<p>${text(b.text)}</p>` : ""}${fields ? `<div class="fields">${fields}</div>` : ""}</div>`;
    }
    case "image":
      return `<img src="${esc(String(b.image_url ?? ""))}" alt="${esc(String(b.alt_text ?? ""))}">`;
    case "context":
      return `<div class="context">${(Array.isArray(b.elements) ? b.elements : []).map(text).join(" · ")}</div>`;
    case "divider":
      return "<hr>";
    default:
      return `<pre>${esc(JSON.stringify(b, null, 2))}</pre>`;
  }
}

/** Enough of Slack's mrkdwn to read a report: links, bold, quotes, code and
 *  line breaks. The text arrives with & < > already as entities. */
function mrkdwn(raw: string): string {
  return angles(raw.replace(/"/g, "&quot;"))
    .split("\n")
    .map((line) =>
      line.startsWith("&gt;") ? `<blockquote>${line.slice(line.startsWith("&gt; ") ? 5 : 4)}</blockquote>` : line,
    )
    .join("\n")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s.,:;!?)])/g, "$1<b>$2</b>")
    .replace(/\n/g, "<br>");
}

/** What Slack reads between angle brackets: `<url>` and `<url|text>` are
 *  links. Anything else would be a mention, and none should arrive. One pass
 *  with indexOf, where a pattern would backtrack on a long run of `<`. */
function angles(s: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = s.indexOf("<", at);
    const close = open === -1 ? -1 : s.indexOf(">", open);
    if (close === -1) return out + s.slice(at);
    const inner = s.slice(open + 1, close);
    const bar = inner.indexOf("|");
    const href = bar === -1 ? inner : inner.slice(0, bar);
    out += s.slice(at, open);
    out += /^https?:\/\/\S+$/.test(href)
      ? `<a href="${href}">${bar === -1 ? href : inner.slice(bar + 1)}</a>`
      : `<mark class="mention">&lt;${inner}&gt;</mark>`;
    at = close + 1;
  }
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Slack (local fake)</title><style>
    body{margin:0;font:15px/1.45 Lato,"Segoe UI",system-ui,sans-serif;color:#1d1c1d;background:#fff}
    header{background:#350d36;color:#fff;padding:8px 16px;font-weight:700;display:flex;gap:10px;align-items:center}
    header small{font-weight:400;opacity:.8}
    .slack{display:grid;grid-template-columns:220px 1fr;min-height:calc(100vh - 38px)}
    nav{background:#3f0e40;color:#cfc3cf;padding:12px 0}nav h2{color:#fff;font-size:16px;margin:0 16px 12px}
    nav a{display:block;color:inherit;text-decoration:none;padding:4px 16px}nav a.on{background:#1164a3;color:#fff}nav a.apps{margin-top:16px}
    main{padding:16px 24px;max-width:760px}main h1{font-size:18px;margin:0 0 16px;border-bottom:1px solid #ddd;padding-bottom:12px}
    article{padding:8px 12px;border-radius:8px;margin-bottom:8px}article.linked{background:#fef9e7}
    .who time{color:#616061;font-size:12px}.app{background:#ddd;border-radius:3px;font-size:10px;padding:1px 4px;color:#616061}
    h3{font-size:18px;margin:6px 0}.section p{margin:6px 0}.fields{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;margin:6px 0}
    article img{max-width:360px;border-radius:6px;border:1px solid #ddd;display:block;margin:8px 0}
    .context{color:#616061;font-size:13px;margin:6px 0}blockquote{border-left:4px solid #ddd;margin:2px 0;padding-left:10px}
    code{background:#f6f6f6;border:1px solid #ddd;border-radius:3px;padding:0 3px;color:#e01e5a;font-size:12px}
    a{color:#1264a3}.empty{color:#616061}mark.mention{background:#f8d7da}
    .consent{max-width:520px;margin:60px auto;border:1px solid #ddd;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .controls{display:flex;gap:8px;align-items:center;margin:8px 0}.controls select{font:inherit;padding:6px}
    .reply{border-left:2px solid #ddd;margin:6px 0 6px 12px;padding-left:10px}
    .button{background:#007a5a;color:#fff;border:0;border-radius:4px;padding:8px 16px;font:inherit;font-weight:700;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#1d1c1d;border:1px solid #bbb}.button.danger{background:#e01e5a}
  </style></head><body><header>Slack <small>local fake for Tellfix development</small></header>${content}</body></html>`;
}

server.listen(PORT, () => {
  console.log(`[fake-slack] Slack stand-in on ${ORIGIN} (workspace "${TEAM.name}", client id "${CLIENT_ID}")`);
});
