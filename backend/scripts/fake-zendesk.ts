// A stand-in for a Zendesk account, for running the Zendesk destination end
// to end without a real account or OAuth client: the screen that asks to
// allow the client, the token exchange (PKCE checked), the REST calls the
// integration makes, the agent's ticket pages, webhooks and triggers, and a
// way to revoke the client's tokens. Changing a ticket's status on its page
// (or through the API) fires every trigger, which calls its webhook signed as
// Zendesk signs it, for tickets tagged `tellfix`.
//
//   pnpm -F @tellfix/backend fake:zendesk     # http://localhost:8784
//
// Point the backend at it with ZENDESK_URL=http://localhost:8784 (it is every
// subdomain's account: the sign-in page, the API and the ticket pages),
// ZENDESK_CLIENT_ID=zdg-fake-client and ZENDESK_CLIENT_SECRET=
// fake-zendesk-secret. Everything is in memory and gone on restart. Dev only.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_ZENDESK_PORT ?? 8784);
const CLIENT_ID = process.env.FAKE_ZENDESK_CLIENT_ID ?? "zdg-fake-client";
const CLIENT_SECRET = process.env.FAKE_ZENDESK_CLIENT_SECRET ?? "fake-zendesk-secret";
const ORIGIN = `http://localhost:${PORT}`;

const ADMIN = { id: 9000001, name: "Grace Hopper", email: "grace@acme.example", role: "admin" };
const GROUPS = [
  { id: 360001, name: "Support" },
  { id: 360002, name: "Billing" },
];
/** Zendesk's statuses, in the order an agent's menu lists them. */
const STATUSES = ["new", "open", "pending", "hold", "solved", "closed"] as const;
type Status = (typeof STATUSES)[number];

interface Ticket {
  id: number;
  subject: string;
  html: string;
  status: Status;
  requester: string;
  groupId?: number;
  assigneeId?: number;
  tags: string[];
  attachments: number[];
}

interface StoredFile {
  id: number;
  name: string;
  contentType: string;
  bytes: Buffer;
}

interface Hook {
  id: string;
  endpoint: string;
  secret: string;
}

interface Trigger {
  id: number;
  title: string;
  webhookId: string;
  payload: string;
}

/** Sign-in codes not yet exchanged, with the PKCE challenge each was asked with. */
const codes = new Map<string, string>();
/** Access tokens that work. Revoking the client empties it. */
const tokens = new Set<string>();
const tickets: Ticket[] = [];
const files = new Map<number, StoredFile>();
/** Upload tokens not yet attached to a ticket: the file each names. */
const uploads = new Map<string, number>();
const hooks = new Map<string, Hook>();
const triggers = new Map<number, Trigger>();
let nextTicket = 101;
let nextFile = 1;
let nextTrigger = 5001;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-zendesk]", err);
    send(res, 500, { error: "InternalError", description: "Internal error" });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-zendesk] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in agent's browser.
  if (method === "GET" && p === "/") return redirect(res, "/agent");
  if (method === "GET" && p === "/oauth/authorizations/new") return page(res, authorize(url));
  if (method === "GET" && p === "/admin/oauth") return page(res, clientsPage());
  if (method === "POST" && p === "/admin/oauth/revoke") {
    tokens.clear();
    return redirect(res, "/admin/oauth");
  }
  if (method === "GET" && p === "/agent") return page(res, listView());
  const ticketPage = /^\/agent\/tickets\/(\d+)(\/status)?$/.exec(p);
  if (ticketPage) {
    const ticket = tickets.find((t) => t.id === Number(ticketPage[1]));
    if (!ticket) return send(res, 404, { error: "RecordNotFound", description: "Not found" });
    if (method === "POST" && ticketPage[2]) {
      const to = new URLSearchParams((await body(req)).toString("utf8")).get("status") ?? "";
      // An agent solving an unassigned ticket takes it, as Zendesk's own screen does.
      if (to === "solved" && !ticket.assigneeId) ticket.assigneeId = ADMIN.id;
      await setStatus(ticket, to);
      return redirect(res, `/agent/tickets/${ticket.id}`);
    }
    return page(res, ticketView(ticket));
  }
  const file = /^\/attachments\/(\d+)\//.exec(p);
  if (method === "GET" && file) {
    const found = files.get(Number(file[1]));
    if (!found) return send(res, 404, { error: "RecordNotFound" });
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (method === "POST" && p === "/oauth/tokens") return exchange(req, res);
  if (!p.startsWith("/api/v2/")) return send(res, 404, { error: "InvalidEndpoint", description: `No route for ${p}` });
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  if (!tokens.has(token))
    return send(res, 401, {
      error: "invalid_token",
      description: "The access token provided is expired, revoked, malformed or invalid for other reasons.",
    });

  if (method === "GET" && p === "/api/v2/users/me") return send(res, 200, { user: ADMIN });
  if (method === "GET" && p === "/api/v2/groups/assignable") {
    return send(res, 200, {
      groups: GROUPS.map((g) => ({ ...g, deleted: false })),
      meta: { has_more: false },
      links: { next: null },
    });
  }
  if (method === "POST" && p === "/api/v2/uploads") return upload(req, res, url.searchParams.get("filename") ?? "file");
  if (method === "POST" && p === "/api/v2/tickets")
    return create(res, JSON.parse((await body(req)).toString("utf8")) as { ticket?: Record<string, unknown> });
  const one = /^\/api\/v2\/tickets\/(\d+)$/.exec(p);
  if (one) {
    const ticket = tickets.find((t) => t.id === Number(one[1]));
    if (!ticket) return send(res, 404, { error: "RecordNotFound", description: "Not found" });
    if (method === "PUT") {
      const b =
        (JSON.parse((await body(req)).toString("utf8")) as { ticket?: { status?: string; assignee_id?: number } })
          .ticket ?? {};
      if (ticket.status === "closed")
        return send(res, 422, {
          error: "RecordInvalid",
          description: "Record validation errors",
          details: { status: [{ description: "Status: closed prevents ticket update" }] },
        });
      if (b.status !== undefined && !(STATUSES as readonly string[]).includes(b.status)) {
        return send(res, 422, {
          error: "RecordInvalid",
          description: "Record validation errors",
          details: { status: [{ description: "Status: is invalid" }] },
        });
      }
      if (typeof b.assignee_id === "number") ticket.assigneeId = b.assignee_id;
      if (b.status === "solved" && !ticket.assigneeId) {
        return send(res, 422, {
          error: "RecordInvalid",
          description: "Record validation errors",
          details: { assignee_id: [{ description: "Assignee: is required when solving" }] },
        });
      }
      // A change made through the API fires the triggers too, as Zendesk's does.
      if (b.status !== undefined) await setStatus(ticket, b.status);
    }
    return send(res, 200, { ticket: ticketBody(ticket) });
  }
  if (method === "POST" && p === "/api/v2/webhooks") {
    const b = (JSON.parse((await body(req)).toString("utf8")) as { webhook: { endpoint: string; name: string } })
      .webhook;
    const hook: Hook = {
      id: `01FAKE${randomBytes(6).toString("hex").toUpperCase()}`,
      endpoint: b.endpoint,
      secret: randomBytes(24).toString("base64"),
    };
    hooks.set(hook.id, hook);
    return send(res, 201, { webhook: { id: hook.id, name: b.name, status: "active", endpoint: hook.endpoint } });
  }
  const hook = /^\/api\/v2\/webhooks\/(\w+)(\/signing_secret)?$/.exec(p);
  if (hook) {
    const found = hooks.get(hook[1] ?? "");
    if (!found) return send(res, 404, { errors: [{ code: "WebhookNotFound", title: "Webhook not found" }] });
    if (method === "GET" && hook[2])
      return send(res, 200, { signing_secret: { algorithm: "SHA256", secret: found.secret } });
    if (method === "GET")
      return send(res, 200, { webhook: { id: found.id, status: "active", endpoint: found.endpoint } });
    if (method === "DELETE") {
      hooks.delete(found.id);
      res.writeHead(204);
      return res.end();
    }
  }
  if (method === "POST" && p === "/api/v2/triggers") {
    const b = (
      JSON.parse((await body(req)).toString("utf8")) as {
        trigger: { title: string; actions: Array<{ field: string; value: [string, string] }> };
      }
    ).trigger;
    const action = b.actions.find((a) => a.field === "notification_webhook");
    if (!action || !hooks.has(action.value[0]))
      return send(res, 422, { error: "RecordInvalid", description: "Webhook not found" });
    const trigger: Trigger = {
      id: nextTrigger++,
      title: b.title,
      webhookId: action.value[0],
      payload: action.value[1],
    };
    triggers.set(trigger.id, trigger);
    return send(res, 201, { trigger: { id: trigger.id, title: trigger.title, active: true } });
  }
  const trigger = /^\/api\/v2\/triggers\/(\d+)$/.exec(p);
  if (trigger && method === "GET") {
    const found = triggers.get(Number(trigger[1]));
    return found
      ? send(res, 200, { trigger: { id: found.id, title: found.title, active: true } })
      : send(res, 404, { error: "RecordNotFound", description: "Not found" });
  }
  if (trigger && method === "DELETE") {
    if (!triggers.delete(Number(trigger[1])))
      return send(res, 404, { error: "RecordNotFound", description: "Not found" });
    res.writeHead(204);
    return res.end();
  }
  return send(res, 404, { error: "InvalidEndpoint", description: `No route for ${method} ${p}` });
}

async function exchange(req: IncomingMessage, res: ServerResponse) {
  const b = JSON.parse((await body(req)).toString("utf8")) as Record<string, string>;
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET)
    return send(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
  // A code works once, and only with the verifier its challenge came from.
  const challenge = codes.get(b.code ?? "");
  codes.delete(b.code ?? "");
  const proved =
    challenge !== undefined &&
    createHash("sha256")
      .update(b.code_verifier ?? "")
      .digest("base64url") === challenge;
  if (!proved)
    return send(res, 400, { error: "invalid_grant", error_description: "The provided authorization grant is invalid" });
  const token = randomBytes(24).toString("hex");
  tokens.add(token);
  return send(res, 200, { access_token: token, token_type: "bearer", scope: "read write" });
}

function create(res: ServerResponse, b: { ticket?: Record<string, unknown> }) {
  const t = b.ticket ?? {};
  const comment = (t.comment ?? {}) as { html_body?: string; body?: string; uploads?: string[] };
  if (typeof t.subject !== "string" || !t.subject)
    return send(res, 422, { error: "RecordInvalid", description: "Subject is required" });
  const requester = (t.requester ?? null) as { email?: string } | null;
  const ticket: Ticket = {
    id: nextTicket++,
    subject: t.subject,
    html: comment.html_body ?? `<p>${esc(comment.body ?? "")}</p>`,
    status: "new",
    requester: requester?.email ?? ADMIN.email,
    groupId: typeof t.group_id === "number" ? t.group_id : undefined,
    tags: Array.isArray(t.tags) ? t.tags.map(String) : [],
    attachments: (comment.uploads ?? []).flatMap((u) => {
      const id = uploads.get(u);
      uploads.delete(u);
      return id === undefined ? [] : [id];
    }),
  };
  tickets.unshift(ticket);
  return send(res, 201, { ticket: ticketBody(ticket) });
}

/** The raw file is the body, its name in `?filename`, as Zendesk takes them. */
async function upload(req: IncomingMessage, res: ServerResponse, name: string) {
  const stored: StoredFile = {
    id: nextFile++,
    name,
    contentType: req.headers["content-type"] ?? "application/octet-stream",
    bytes: await body(req),
  };
  files.set(stored.id, stored);
  const token = randomBytes(12).toString("hex");
  uploads.set(token, stored.id);
  return send(res, 201, {
    upload: { token, attachment: { id: stored.id, file_name: name, content_url: fileUrl(stored) } },
  });
}

/** Changes a ticket's status and runs the triggers, which call their webhooks signed as Zendesk signs. */
async function setStatus(ticket: Ticket, to: string) {
  if (!(STATUSES as readonly string[]).includes(to) || ticket.status === to || ticket.status === "closed") return;
  ticket.status = to as Status;
  if (!ticket.tags.includes("tellfix")) return;
  for (const trigger of triggers.values()) {
    const hook = hooks.get(trigger.webhookId);
    if (!hook) continue;
    const event = trigger.payload.replaceAll("{{ticket.id}}", String(ticket.id));
    const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const signature = createHmac("sha256", hook.secret)
      .update(timestamp + event)
      .digest("base64");
    try {
      const res = await fetch(hook.endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-zendesk-webhook-id": hook.id,
          "x-zendesk-webhook-signature": signature,
          "x-zendesk-webhook-signature-timestamp": timestamp,
        },
        body: event,
      });
      console.log(`[fake-zendesk] webhook ${hook.endpoint} answered ${res.status}`);
    } catch (err) {
      console.error(`[fake-zendesk] webhook ${hook.endpoint} failed:`, err);
    }
  }
}

function ticketBody(t: Ticket) {
  return {
    id: t.id,
    url: `${ORIGIN}/api/v2/tickets/${t.id}.json`,
    subject: t.subject,
    status: t.status,
    group_id: t.groupId ?? null,
    assignee_id: t.assigneeId ?? null,
    tags: t.tags,
  };
}

function fileUrl(f: StoredFile): string {
  return `${ORIGIN}/attachments/${f.id}/${encodeURIComponent(f.name)}`;
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const challenge = url.searchParams.get("code_challenge") ?? "";
  if (
    url.searchParams.get("client_id") !== CLIENT_ID ||
    !/^https?:\/\//.test(redirectUri) ||
    url.searchParams.get("code_challenge_method") !== "S256" ||
    !challenge
  ) {
    return shell(
      "Something went wrong",
      `<div class="consent"><h1>Something went wrong</h1><p>invalid client_id, redirect_uri or code_challenge</p></div>`,
    );
  }
  const code = randomBytes(12).toString("hex");
  codes.set(code, challenge);
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, state })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  return shell(
    "Allow access",
    `
    <div class="consent">
      <h1>Tellfix is requesting access to your Zendesk account</h1>
      <p>Signed in as ${esc(ADMIN.name)} (${esc(ADMIN.email)}). Tellfix will be able to read and write your account's data.</p>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied", error_description: "The end-user or authorization server denied the request." })}">Deny</a>
        <a class="button" href="${back({ code })}">Allow</a>
      </div>
    </div>`,
  );
}

function clientsPage(): string {
  const connected = tokens.size > 0;
  return shell(
    "OAuth clients",
    `
    <div class="consent">
      <h1>Tellfix</h1>
      <p>${connected ? "Has access to this account." : "Not connected."}</p>
      <p id="hooks">${hooks.size === 1 ? "1 webhook." : `${hooks.size} webhooks.`} ${triggers.size === 1 ? "1 trigger." : `${triggers.size} triggers.`}</p>
      ${connected ? `<form method="post" action="/admin/oauth/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
    </div>`,
  );
}

function listView(): string {
  const rows = tickets
    .map(
      (t) =>
        `<a class="row" href="/agent/tickets/${t.id}">#${t.id} ${esc(t.subject)} <span class="tag">${esc(t.status)}</span></a>`,
    )
    .join("");
  return shell(
    "Tickets",
    `<h1>All tickets</h1>${rows || `<p class="empty">No tickets</p>`}<p><a href="/admin/oauth">OAuth clients</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function ticketView(t: Ticket): string {
  const buttons = STATUSES.filter((s) => s !== "new")
    .map(
      (s) =>
        `<button name="status" value="${s}" ${s === t.status || t.status === "closed" ? "disabled" : ""}>${s}</button>`,
    )
    .join("");
  const attached = t.attachments.flatMap((id) => {
    const f = files.get(id);
    return f ? [`<a href="${esc(fileUrl(f))}">📎 ${esc(f.name)}</a>`] : [];
  });
  const group = GROUPS.find((g) => g.id === t.groupId)?.name ?? "-";
  return shell(
    t.subject,
    `
    <div class="crumbs"><a href="/agent">← All tickets</a></div>
    <div class="grid">
      <main><h1>${esc(t.subject)}</h1><p class="note">Internal note</p><div class="rich">${t.html}</div></main>
      <aside>
        <dl><dt>Status</dt><dd data-testid="status">${esc(t.status)}</dd><dt>Requester</dt><dd data-testid="requester">${esc(t.requester)}</dd>
        <dt>Group</dt><dd>${esc(group)}</dd><dt>Assignee</dt><dd>${t.assigneeId ? esc(ADMIN.name) : "-"}</dd>
        <dt>Tags</dt><dd>${esc(t.tags.join(", ") || "None")}</dd></dl>
        <h2>Submit as</h2><form method="post" action="/agent/tickets/${t.id}/status" class="moves">${buttons}</form>
        <h2>Attachments (${attached.length})</h2>${attached.join("<br>")}
      </aside>
    </div>`,
  );
}

// The ticket's HTML is Tellfix's own render, whose report text it escapes.
function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Zendesk (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#2f3941;background:#fff}
    header{background:#03363d;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.85}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}a{color:#1f73b7}
    .row{display:block;padding:6px 8px;border:1px solid #e9ebed;border-radius:4px;margin-bottom:4px;color:inherit;text-decoration:none}
    .tag{background:#e9ebed;border-radius:3px;padding:0 6px;font-size:11px;margin-left:4px}.empty{color:#68737d}
    .grid{display:grid;grid-template-columns:1fr 280px;gap:16px}main h1{font-size:22px}aside{border-left:1px solid #e9ebed;padding-left:16px}
    .note{display:inline-block;background:#fff6e0;color:#ad5918;border-radius:3px;padding:2px 8px;font-size:12px}
    h2{font-size:12px;text-transform:uppercase;color:#68737d}.rich{background:#fffbf2;border:1px solid #f5e3b5;border-radius:6px;padding:8px 12px}.rich img{max-width:100%}
    dl{display:grid;grid-template-columns:80px 1fr;gap:6px}dt{color:#68737d}dd{margin:0}.moves{display:flex;flex-wrap:wrap;gap:6px}
    .consent{max-width:520px;margin:60px auto;border:1px solid #e9ebed;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#1f73b7;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#2f3941;border:1px solid #d8dcde}.button.danger{background:#cc3340}
  </style></head><body><header>Zendesk <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => console.log(`[fake-zendesk] on ${ORIGIN} (client ${CLIENT_ID})`));
