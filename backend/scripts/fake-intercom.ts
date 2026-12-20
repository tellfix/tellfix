// A stand-in for Intercom, for running the Intercom destination end to end
// without a real workspace or Developer Hub app: the screen that installs
// the app, the token exchange, the REST calls the integration makes, an
// inbox and conversation pages to look at, the app's webhook, and a way to
// uninstall the app. Closing or reopening a conversation on its page (or
// through the API) sends the notification Intercom would, signed with the
// app's client secret, to FAKE_INTERCOM_WEBHOOK_URL.
//
//   pnpm -F @tellfix/backend fake:intercom     # http://localhost:8785
//
// Point the backend at it with INTERCOM_URL=http://localhost:8785 (it serves
// the install page, the API and the inbox), INTERCOM_CLIENT_ID=
// fake-intercom-client and INTERCOM_CLIENT_SECRET=fake-intercom-secret.
// Everything is in memory and gone on restart. Dev only.

import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_INTERCOM_PORT ?? 8785);
const CLIENT_ID = process.env.FAKE_INTERCOM_CLIENT_ID ?? "fake-intercom-client";
const CLIENT_SECRET = process.env.FAKE_INTERCOM_CLIENT_SECRET ?? "fake-intercom-secret";
const WEBHOOK_URL = process.env.FAKE_INTERCOM_WEBHOOK_URL ?? "http://localhost:3000/webhooks/intercom";
const ORIGIN = `http://localhost:${PORT}`;

const WORKSPACE = { id_code: "acme1234", name: "Acme" };
const ADMIN = { type: "admin", id: "7001001", name: "Grace Hopper", email: "grace@acme.example" };
const TEAMS = [
  { type: "team", id: "5501", name: "Support" },
  { type: "team", id: "5502", name: "Billing" },
];

interface Contact {
  id: string;
  role: string;
  email?: string;
  external_id?: string;
  name?: string;
}

interface Part {
  type: string;
  body?: string;
  attachments: string[];
}

interface Conversation {
  id: string;
  state: "open" | "closed";
  contactId: string;
  message: string;
  teamId?: string;
  parts: Part[];
}

/** Install codes not yet exchanged. */
const codes = new Set<string>();
/** Access tokens that work. Uninstalling the app empties it. */
const tokens = new Set<string>();
const contacts = new Map<string, Contact>();
const conversations: Conversation[] = [];
let nextContact = 1;
let nextConversation = 215000001;

const unauthorized = { type: "error.list", errors: [{ code: "unauthorized", message: "Access Token Invalid" }] };
const notFound = (what: string) => ({
  type: "error.list",
  errors: [{ code: "not_found", message: `${what} Not Found` }],
});

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-intercom]", err);
    send(res, 500, { type: "error.list", errors: [{ code: "server_error", message: "Internal error" }] });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-intercom] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in teammate's browser.
  if (method === "GET" && p === "/") return redirect(res, `/a/inbox/${WORKSPACE.id_code}/inbox`);
  if (method === "GET" && p === "/oauth") return page(res, authorize(url));
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/uninstall") {
    tokens.clear();
    return redirect(res, "/apps");
  }
  if (method === "GET" && p === `/a/inbox/${WORKSPACE.id_code}/inbox`) return page(res, inboxView());
  const convoPage = new RegExp(`^/a/inbox/${WORKSPACE.id_code}/inbox/conversation/(\\d+)(/state)?$`).exec(p);
  if (convoPage) {
    const conversation = conversations.find((c) => c.id === convoPage[1]);
    if (!conversation) return send(res, 404, notFound("Conversation"));
    if (method === "POST" && convoPage[2]) {
      const to = new URLSearchParams((await body(req)).toString("utf8")).get("state");
      await setState(conversation, to === "closed" ? "closed" : "open");
      return redirect(res, `/a/inbox/${WORKSPACE.id_code}/inbox/conversation/${conversation.id}`);
    }
    return page(res, conversationView(conversation));
  }

  if (method === "POST" && p === "/auth/eagle/token") return exchange(req, res);
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  if (!tokens.has(token)) return send(res, 401, unauthorized);
  const json = async () => JSON.parse((await body(req)).toString("utf8")) as Record<string, unknown>;

  if (method === "GET" && p === "/me") return send(res, 200, { ...ADMIN, app: { type: "app", ...WORKSPACE } });
  if (method === "GET" && p === "/teams") return send(res, 200, { type: "team.list", teams: TEAMS });
  if (method === "POST" && p === "/contacts/search") {
    const q = ((await json()).query ?? {}) as { field?: string; value?: string };
    const data = [...contacts.values()].filter(
      (c) => (q.field === "email" || q.field === "external_id") && c[q.field] === q.value,
    );
    return send(res, 200, {
      type: "list",
      data: data.map((c) => ({ type: "contact", ...c })),
      total_count: data.length,
    });
  }
  if (method === "POST" && p === "/contacts") {
    const b = await json();
    const contact: Contact = {
      id: `6600${nextContact++}`,
      role: b.role === "lead" ? "lead" : "user",
      ...(typeof b.email === "string" && { email: b.email }),
      ...(typeof b.external_id === "string" && { external_id: b.external_id }),
      ...(typeof b.name === "string" && { name: b.name }),
    };
    contacts.set(contact.id, contact);
    return send(res, 200, { type: "contact", ...contact });
  }
  if (method === "POST" && p === "/conversations") {
    const b = (await json()) as { from?: { id?: string }; body?: string };
    const contact = contacts.get(b.from?.id ?? "");
    if (!contact) return send(res, 404, notFound("User"));
    const conversation: Conversation = {
      id: String(nextConversation++),
      state: "open",
      contactId: contact.id,
      message: b.body ?? "",
      parts: [],
    };
    conversations.unshift(conversation);
    return send(res, 200, {
      type: "user_message",
      id: `40300${conversation.id}`,
      created_at: Math.floor(Date.now() / 1000),
      body: conversation.message,
      message_type: "inapp",
      conversation_id: conversation.id,
    });
  }
  const part = /^\/conversations\/(\d+)\/(reply|parts)$/.exec(p);
  if (method === "POST" && part) {
    const conversation = conversations.find((c) => c.id === part[1]);
    if (!conversation) return send(res, 404, notFound("Conversation"));
    const b = await json();
    if (b.admin_id !== ADMIN.id)
      return send(res, 400, {
        type: "error.list",
        errors: [{ code: "parameter_invalid", message: "Admin not found" }],
      });
    const type = String(b.message_type ?? "");
    if (part[2] === "reply" && type === "note") {
      conversation.parts.push({
        type: "note",
        body: String(b.body ?? ""),
        attachments: Array.isArray(b.attachment_urls) ? b.attachment_urls.map(String) : [],
      });
    } else if (part[2] === "parts" && type === "assignment") {
      // As Intercom: `type` is what the assignee is, so a team is assigned as one.
      if (b.type !== "team")
        return send(res, 400, {
          type: "error.list",
          errors: [{ code: "parameter_invalid", message: "Admin not found" }],
        });
      conversation.teamId = String(b.assignee_id ?? "");
      conversation.parts.push({ type: "assignment", attachments: [] });
    } else if (part[2] === "parts" && (type === "close" || type === "open")) {
      // A change made through the API is told to the webhook too, as Intercom does.
      await setState(conversation, type === "close" ? "closed" : "open");
    } else {
      return send(res, 400, {
        type: "error.list",
        errors: [{ code: "parameter_invalid", message: `message_type ${type} isn't supported here` }],
      });
    }
    return send(res, 200, conversationBody(conversation));
  }
  const one = /^\/conversations\/(\d+)$/.exec(p);
  if (method === "GET" && one) {
    const conversation = conversations.find((c) => c.id === one[1]);
    return conversation ? send(res, 200, conversationBody(conversation)) : send(res, 404, notFound("Conversation"));
  }
  return send(res, 404, notFound(`Route ${method} ${p}`));
}

async function exchange(req: IncomingMessage, res: ServerResponse) {
  const b = new URLSearchParams((await body(req)).toString("utf8"));
  if (b.get("client_id") !== CLIENT_ID || b.get("client_secret") !== CLIENT_SECRET) {
    return send(res, 401, { type: "error.list", errors: [{ code: "unauthorized", message: "Client invalid" }] });
  }
  // A code works once.
  if (!codes.delete(b.get("code") ?? ""))
    return send(res, 400, { type: "error.list", errors: [{ code: "parameter_invalid", message: "Code invalid" }] });
  const token = `dG9r${randomBytes(20).toString("hex")}`;
  tokens.add(token);
  return send(res, 200, { token_type: "Bearer", token, access_token: token });
}

/** Closes or reopens a conversation and tells the app's webhook, signed as Intercom signs. */
async function setState(conversation: Conversation, to: "open" | "closed") {
  if (conversation.state === to) return;
  conversation.state = to;
  conversation.parts.push({ type: to === "closed" ? "close" : "open", attachments: [] });
  // An app hears from a workspace only while it is installed there.
  if (tokens.size === 0) return;
  const event = JSON.stringify({
    type: "notification_event",
    app_id: WORKSPACE.id_code,
    topic: to === "closed" ? "conversation.admin.closed" : "conversation.admin.opened",
    id: `notif_${randomBytes(8).toString("hex")}`,
    created_at: Math.floor(Date.now() / 1000),
    data: { type: "notification_event_data", item: conversationBody(conversation) },
  });
  const signature = `sha1=${createHmac("sha1", CLIENT_SECRET).update(event).digest("hex")}`;
  try {
    const res = await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature": signature },
      body: event,
    });
    console.log(`[fake-intercom] webhook ${WEBHOOK_URL} answered ${res.status}`);
  } catch (err) {
    console.error(`[fake-intercom] webhook ${WEBHOOK_URL} failed:`, err);
  }
}

function conversationBody(c: Conversation) {
  return {
    type: "conversation",
    id: c.id,
    state: c.state,
    open: c.state === "open",
    team_assignee_id: c.teamId ?? null,
    contacts: { type: "contact.list", contacts: [{ type: "contact", id: c.contactId }] },
  };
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
  codes.add(code);
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, state })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  return shell(
    "Install Tellfix",
    `
    <div class="consent">
      <h1>Install Tellfix on ${esc(WORKSPACE.name)}</h1>
      <p>Tellfix will be able to read and write conversations and contacts, and read teammates and teams.</p>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Authorize access</a>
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
      <p>${installed ? `Installed on ${esc(WORKSPACE.name)}.` : "Not installed."}</p>
      ${installed ? `<form method="post" action="/apps/uninstall"><button class="button danger" type="submit">Uninstall</button></form>` : ""}
    </div>`,
  );
}

function inboxView(): string {
  const rows = conversations
    .map(
      (c) =>
        `<a class="row" href="/a/inbox/${WORKSPACE.id_code}/inbox/conversation/${c.id}">${esc(c.message.slice(0, 80))} <span class="tag">${c.state}</span></a>`,
    )
    .join("");
  return shell(
    "Inbox",
    `<h1>Inbox</h1>${rows || `<p class="empty">No conversations</p>`}<p><a href="/apps">Apps</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function conversationView(c: Conversation): string {
  const contact = contacts.get(c.contactId);
  const team = TEAMS.find((t) => t.id === c.teamId)?.name ?? "Unassigned";
  // A note's HTML is Tellfix's own render, whose report text it escapes.
  const notes = c.parts
    .filter((part) => part.type === "note")
    .map(
      (part) =>
        `<div class="note"><small>Note by ${esc(ADMIN.name)}</small>${part.body ?? ""}${part.attachments.map((a) => `<img alt="attachment" src="${esc(a)}">`).join("")}</div>`,
    )
    .join("");
  const next = c.state === "open" ? "closed" : "open";
  return shell(
    c.message.slice(0, 60),
    `
    <div class="crumbs"><a href="/a/inbox/${WORKSPACE.id_code}/inbox">← Inbox</a></div>
    <div class="grid">
      <main><div class="msg"><small>${esc(contact?.name ?? contact?.email ?? "Lead")}</small><p>${esc(c.message)}</p></div>${notes}</main>
      <aside>
        <dl><dt>State</dt><dd data-testid="state">${c.state}</dd><dt>Contact</dt><dd data-testid="contact">${esc(contact?.email ?? "Lead")}</dd>
        <dt>Team</dt><dd data-testid="team">${esc(team)}</dd></dl>
        <form method="post" action="/a/inbox/${WORKSPACE.id_code}/inbox/conversation/${c.id}/state"><button name="state" value="${next}">${next === "closed" ? "Close" : "Reopen"}</button></form>
      </aside>
    </div>`,
  );
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Intercom (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#1a1a1a;background:#fff}
    header{background:#0057ff;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.85}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}a{color:#0057ff}
    .row{display:block;padding:6px 8px;border:1px solid #eceef1;border-radius:4px;margin-bottom:4px;color:inherit;text-decoration:none}
    .tag{background:#eceef1;border-radius:3px;padding:0 6px;font-size:11px;margin-left:4px}.empty{color:#737376}
    .grid{display:grid;grid-template-columns:1fr 280px;gap:16px}aside{border-left:1px solid #eceef1;padding-left:16px}
    .msg{background:#f4f5f7;border-radius:12px;padding:8px 12px;margin-bottom:12px;max-width:520px}
    .note{background:#fef3c7;border-radius:12px;padding:8px 12px;margin-bottom:12px}.note img{max-width:100%;display:block;margin-top:6px}
    small{color:#737376}dl{display:grid;grid-template-columns:70px 1fr;gap:6px}dt{color:#737376}dd{margin:0}
    .consent{max-width:520px;margin:60px auto;border:1px solid #eceef1;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#0057ff;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#1a1a1a;border:1px solid #d6d9de}.button.danger{background:#e5484d}
  </style></head><body><header>Intercom <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => console.log(`[fake-intercom] on ${ORIGIN} (client ${CLIENT_ID}, webhook ${WEBHOOK_URL})`));
