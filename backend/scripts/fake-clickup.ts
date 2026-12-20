// A stand-in for ClickUp, for running the ClickUp destination end to end
// without a real Workspace or OAuth app: the screen that asks to approve the
// app, the REST calls the integration makes, a list and a task page to look
// at, webhooks, and a way to revoke the app's tokens. Changing a task's
// status on its page sends the signed event ClickUp would, to every webhook
// for its list.
//
//   pnpm -F @tellfix/backend fake:clickup     # http://localhost:8794
//
// Point the backend at it with CLICKUP_URL=http://localhost:8794 (it serves
// the sign-in page, the API and the task pages), CLICKUP_CLIENT_ID=
// fake-clickup-client and CLICKUP_CLIENT_SECRET=fake-clickup-secret.
// Everything is in memory and gone on restart. Dev only.

import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_CLICKUP_PORT ?? 8794);
const CLIENT_ID = process.env.FAKE_CLICKUP_CLIENT_ID ?? "fake-clickup-client";
const CLIENT_SECRET = process.env.FAKE_CLICKUP_CLIENT_SECRET ?? "fake-clickup-secret";
const ORIGIN = `http://localhost:${PORT}`;

const USER = { id: 4242001, username: "Demo User", email: "demo@acme.example", color: "#7b68ee", initials: "DU" };
const TEAM = { id: "9001", name: "Acme" };
const SPACE = { id: "90010", name: "Product" };
const FOLDER = { id: "90011", name: "Engineering" };

interface Status {
  status: string;
  type: "open" | "custom" | "done" | "closed";
  orderindex: number;
  color: string;
}

interface List {
  id: string;
  name: string;
  folder?: { id: string; name: string };
  statuses: Status[];
}

const lists: List[] = [
  {
    id: "900100",
    name: "Bugs",
    folder: FOLDER,
    statuses: [
      { status: "to do", type: "open", orderindex: 0, color: "#87909e" },
      { status: "in progress", type: "custom", orderindex: 1, color: "#5f55ee" },
      { status: "in review", type: "custom", orderindex: 2, color: "#f8ae00" },
      { status: "complete", type: "closed", orderindex: 3, color: "#008844" },
    ],
  },
  {
    id: "900200",
    name: "Inbox",
    statuses: [
      { status: "open", type: "open", orderindex: 0, color: "#87909e" },
      { status: "closed", type: "closed", orderindex: 1, color: "#008844" },
    ],
  },
];
const TAGS = ["tellfix", "customer-reported", "ux"];

interface Task {
  id: string;
  name: string;
  markdown: string;
  listId: string;
  status: string;
  tags: string[];
  attachments: number[];
  created: number;
}

interface StoredFile {
  id: number;
  name: string;
  contentType: string;
  bytes: Buffer;
}

interface Hook {
  id: string;
  teamId: string;
  endpoint: string;
  listId: string;
  events: string[];
  secret: string;
}

/** Sign-in codes not yet exchanged. */
const codes = new Set<string>();
/** Access tokens that work. Revoking the app empties it. */
const tokens = new Set<string>();
const tasks: Task[] = [];
const files = new Map<number, StoredFile>();
const hooks = new Map<string, Hook>();
let nextTask = 1;
let nextFile = 1;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-clickup]", err);
    send(res, 500, { err: "Internal error", ECODE: "FAKE_500" });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-clickup] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/l/${lists[0]?.id ?? ""}`);
  if (method === "GET" && p === "/api") return page(res, authorize(url));
  if (method === "GET" && p === "/settings/apps") return page(res, appsPage());
  if (method === "POST" && p === "/settings/apps/revoke") {
    tokens.clear();
    return redirect(res, "/settings/apps");
  }
  const listPage = /^\/l\/(\w+)$/.exec(p);
  if (method === "GET" && listPage) {
    const list = lists.find((l) => l.id === listPage[1]);
    return list ? page(res, listView(list)) : send(res, 404, { err: "List not found" });
  }
  const taskPage = /^\/t\/(\w+)(\/status)?$/.exec(p);
  if (taskPage) {
    const task = tasks.find((t) => t.id === taskPage[1]);
    if (!task) return send(res, 404, { err: "Task not found", ECODE: "ITEM_013" });
    if (method === "POST" && taskPage[2]) {
      await setStatus(task, new URLSearchParams((await body(req)).toString("utf8")).get("status") ?? "");
      return redirect(res, `/t/${task.id}`);
    }
    return page(res, taskView(task));
  }
  const file = /^\/files\/(\d+)\//.exec(p);
  if (method === "GET" && file) {
    const found = files.get(Number(file[1]));
    if (!found) return send(res, 404, { err: "File not found" });
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (!p.startsWith("/api/v2/")) return send(res, 404, { err: `No route for ${p}` });
  if (method === "POST" && p === "/api/v2/oauth/token") return exchange(req, res);
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  if (!tokens.has(token)) return send(res, 401, { err: "Token invalid", ECODE: "OAUTH_025" });

  if (method === "GET" && p === "/api/v2/user") return send(res, 200, { user: USER });
  if (method === "GET" && p === "/api/v2/team")
    return send(res, 200, { teams: [{ ...TEAM, color: "#7b68ee", avatar: null, members: [] }] });
  if (method === "GET" && p === `/api/v2/team/${TEAM.id}/space`)
    return send(res, 200, { spaces: [{ ...SPACE, private: false }] });
  if (method === "GET" && p === `/api/v2/space/${SPACE.id}/folder`) {
    const inFolder = lists.filter((l) => l.folder?.id === FOLDER.id).map((l) => ({ id: l.id, name: l.name }));
    return send(res, 200, { folders: [{ ...FOLDER, hidden: false, override_statuses: false, lists: inFolder }] });
  }
  if (method === "GET" && p === `/api/v2/space/${SPACE.id}/list`) {
    return send(res, 200, { lists: lists.filter((l) => !l.folder).map((l) => ({ id: l.id, name: l.name })) });
  }
  if (method === "GET" && p === `/api/v2/space/${SPACE.id}/tag`) {
    return send(res, 200, { tags: TAGS.map((name) => ({ name, tag_fg: "#fff", tag_bg: "#7b68ee" })) });
  }
  const list = /^\/api\/v2\/list\/(\w+)(\/task)?$/.exec(p);
  if (list) {
    const found = lists.find((l) => l.id === list[1]);
    if (!found) return send(res, 404, { err: "List not found", ECODE: "SUBCAT_016" });
    if (method === "GET" && !list[2]) {
      return send(res, 200, {
        id: found.id,
        name: found.name,
        folder: found.folder ? { ...found.folder, hidden: false } : { id: "90019", name: "hidden", hidden: true },
        space: { id: SPACE.id, name: SPACE.name },
        statuses: found.statuses,
      });
    }
    if (method === "POST" && list[2])
      return create(res, found, JSON.parse((await body(req)).toString("utf8")) as Record<string, unknown>);
  }
  const attach = /^\/api\/v2\/task\/(\w+)\/attachment$/.exec(p);
  if (method === "POST" && attach) return upload(req, res, attach[1] ?? "");
  const one = /^\/api\/v2\/task\/(\w+)$/.exec(p);
  if (one) {
    const task = tasks.find((t) => t.id === one[1]);
    if (!task) return send(res, 404, { err: "Task not found", ECODE: "ITEM_013" });
    if (method === "PUT") {
      const b = JSON.parse((await body(req)).toString("utf8")) as { status?: string; markdown_content?: string };
      if (b.status !== undefined && !statusOf(task.listId, b.status))
        return send(res, 400, { err: "Status does not exist", ECODE: "ITEM_120" });
      if (typeof b.markdown_content === "string") task.markdown = b.markdown_content;
      // A change made through the API is told to the webhooks too, as ClickUp does.
      if (b.status !== undefined) await setStatus(task, b.status);
    }
    return send(res, 200, taskBody(task));
  }
  const teamHooks = /^\/api\/v2\/team\/(\w+)\/webhook$/.exec(p);
  if (teamHooks && method === "POST") {
    const b = JSON.parse((await body(req)).toString("utf8")) as {
      endpoint: string;
      events: string[];
      list_id?: number;
    };
    const hook: Hook = {
      id: crypto.randomUUID(),
      teamId: teamHooks[1] ?? "",
      endpoint: b.endpoint,
      listId: String(b.list_id ?? ""),
      events: b.events,
      secret: randomBytes(32).toString("hex").toUpperCase(),
    };
    hooks.set(hook.id, hook);
    return send(res, 200, {
      id: hook.id,
      webhook: { ...hook, list_id: Number(hook.listId), health: { status: "active", fail_count: 0 } },
    });
  }
  if (teamHooks && method === "GET") {
    return send(res, 200, {
      webhooks: [...hooks.values()]
        .filter((h) => h.teamId === teamHooks[1])
        .map((h) => ({ id: h.id, endpoint: h.endpoint })),
    });
  }
  const hook = /^\/api\/v2\/webhook\/([\w-]+)$/.exec(p);
  if (hook && method === "DELETE") {
    return hooks.delete(hook[1] ?? "") ? send(res, 200, {}) : send(res, 404, { err: "Webhook not found" });
  }
  return send(res, 404, { err: `No route for ${method} ${p}` });
}

async function exchange(req: IncomingMessage, res: ServerResponse) {
  const b = JSON.parse((await body(req)).toString("utf8")) as Record<string, string>;
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET)
    return send(res, 401, { err: "Client invalid", ECODE: "OAUTH_010" });
  // A code works once.
  if (!codes.delete(b.code ?? "")) return send(res, 401, { err: "Code invalid", ECODE: "OAUTH_014" });
  const token = `${USER.id}_${randomBytes(16).toString("hex")}`;
  tokens.add(token);
  return send(res, 200, { access_token: token });
}

function create(res: ServerResponse, list: List, b: Record<string, unknown>) {
  if (typeof b.name !== "string" || !b.name) return send(res, 400, { err: "Task name invalid", ECODE: "INPUT_005" });
  const status = typeof b.status === "string" ? b.status : (list.statuses[0]?.status ?? "");
  if (!statusOf(list.id, status)) return send(res, 400, { err: "Status does not exist", ECODE: "ITEM_120" });
  const task: Task = {
    id: `86fake${nextTask++}`,
    name: b.name,
    markdown: typeof b.markdown_content === "string" ? b.markdown_content : "",
    listId: list.id,
    status,
    tags: Array.isArray(b.tags) ? b.tags.map(String) : [],
    attachments: [],
    created: Date.now(),
  };
  tasks.unshift(task);
  return send(res, 200, taskBody(task));
}

/** Multipart `attachment`, one file per request, as ClickUp takes them. */
async function upload(req: IncomingMessage, res: ServerResponse, taskId: string) {
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return send(res, 404, { err: "Task not found", ECODE: "ITEM_013" });
  const raw = await body(req);
  const form = await new Request(ORIGIN, {
    method: "POST",
    headers: { "content-type": req.headers["content-type"] ?? "" },
    body: new Uint8Array(raw),
  }).formData();
  const value = form.get("attachment");
  if (!value || typeof value === "string") return send(res, 400, { err: "No attachment", ECODE: "UPLOAD_002" });
  const id = nextFile++;
  const stored: StoredFile = {
    id,
    name: value.name,
    contentType: value.type || "application/octet-stream",
    bytes: Buffer.from(await value.arrayBuffer()),
  };
  files.set(id, stored);
  task.attachments.push(id);
  const ext = stored.name.split(".").pop() ?? "";
  return send(res, 200, {
    id: `${crypto.randomUUID()}.${ext}`,
    version: "0",
    date: Date.now(),
    title: stored.name,
    extension: ext,
    thumbnail_small: fileUrl(stored),
    thumbnail_large: fileUrl(stored),
    url: fileUrl(stored),
  });
}

/** Changes a task's status and tells its list's webhooks, signed as ClickUp signs. */
async function setStatus(task: Task, to: string) {
  const before = statusOf(task.listId, task.status);
  const after = statusOf(task.listId, to);
  if (!after || task.status === to) return;
  task.status = to;
  for (const hook of hooks.values()) {
    if (hook.listId !== task.listId || !hook.events.includes("taskStatusUpdated")) continue;
    const event = JSON.stringify({
      event: "taskStatusUpdated",
      history_items: [
        {
          id: String(Date.now()),
          type: 1,
          date: String(Date.now()),
          field: "status",
          parent_id: task.listId,
          data: { status_type: after.type },
          source: null,
          user: { id: USER.id, username: USER.username, email: USER.email },
          before: before && {
            status: before.status,
            color: before.color,
            orderindex: before.orderindex,
            type: before.type,
          },
          after: { status: after.status, color: after.color, orderindex: after.orderindex, type: after.type },
        },
      ],
      task_id: task.id,
      webhook_id: hook.id,
    });
    const signature = createHmac("sha256", hook.secret).update(event).digest("hex");
    try {
      const res = await fetch(hook.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": signature },
        body: event,
      });
      console.log(`[fake-clickup] webhook ${hook.endpoint} answered ${res.status}`);
    } catch (err) {
      console.error(`[fake-clickup] webhook ${hook.endpoint} failed:`, err);
    }
  }
}

function statusOf(listId: string, name: string): Status | undefined {
  return lists.find((l) => l.id === listId)?.statuses.find((s) => s.status === name);
}

function taskBody(t: Task) {
  const s = statusOf(t.listId, t.status);
  return {
    id: t.id,
    name: t.name,
    status: s && { id: `st_${s.orderindex}`, status: s.status, color: s.color, orderindex: s.orderindex, type: s.type },
    tags: t.tags.map((name) => ({ name })),
    url: `${ORIGIN}/t/${t.id}`,
    list: { id: t.listId },
    team_id: TEAM.id,
  };
}

function fileUrl(f: StoredFile): string {
  return `${ORIGIN}/files/${f.id}/${encodeURIComponent(f.name)}`;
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
    "Connect Tellfix",
    `
    <div class="consent">
      <h1>Tellfix wants to access your ClickUp account</h1>
      <p>Select the Workspaces Tellfix may use.</p>
      <label><input type="checkbox" checked disabled> ${esc(TEAM.name)}</label>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Connect Workspace</a>
      </div>
    </div>`,
  );
}

function appsPage(): string {
  const connected = tokens.size > 0;
  return shell(
    "Apps",
    `
    <div class="consent">
      <h1>Tellfix</h1>
      <p>${connected ? `Connected to ${esc(TEAM.name)}.` : "Not connected."}</p>
      <p id="hooks">${hooks.size === 1 ? "1 webhook." : `${hooks.size} webhooks.`}</p>
      ${connected ? `<form method="post" action="/settings/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
    </div>`,
  );
}

function listView(list: List): string {
  const side = lists
    .map((l) => `<a class="${l.id === list.id ? "on" : ""}" href="/l/${l.id}">${esc(l.name)}</a>`)
    .join("");
  const groups = list.statuses.map((s) => {
    const rows = tasks
      .filter((t) => t.listId === list.id && t.status === s.status)
      .map(
        (t) =>
          `<a class="row" href="/t/${t.id}">${esc(t.name)} ${t.tags.map((g) => `<span class="tag">${esc(g)}</span>`).join("")}</a>`,
      )
      .join("");
    return `<section><h3 style="color:${esc(s.color)}">${esc(s.status.toUpperCase())}</h3>${rows || `<p class="empty">No tasks</p>`}</section>`;
  });
  return shell(
    list.name,
    `<div class="cu"><nav><h2>${esc(SPACE.name)}</h2>${side}<a href="/settings/apps">Apps</a></nav><main><h1>${esc(list.name)}</h1>${groups.join("")}</main></div><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function taskView(t: Task): string {
  const list = lists.find((l) => l.id === t.listId) ?? { id: t.listId, name: t.listId, statuses: [] };
  const buttons = list.statuses
    .map(
      (s) =>
        `<button name="status" value="${esc(s.status)}" ${s.status === t.status ? "disabled" : ""}>${esc(s.status)}</button>`,
    )
    .join("");
  const attached = t.attachments.flatMap((id) => {
    const f = files.get(id);
    return f ? [`<a href="${esc(fileUrl(f))}">📎 ${esc(f.name)}</a>`] : [];
  });
  return shell(
    t.name,
    `
    <div class="crumbs"><a href="/l/${list.id}">← ${esc(list.name)}</a></div>
    <div class="grid">
      <main><h1>${esc(t.name)}</h1><div class="rich">${markdown(t.markdown)}</div></main>
      <aside>
        <dl><dt>Status</dt><dd data-testid="status">${esc(t.status)}</dd><dt>List</dt><dd>${esc(list.name)}</dd>
        <dt>Tags</dt><dd>${esc(t.tags.join(", ") || "None")}</dd></dl>
        <h2>Set status</h2><form method="post" action="/t/${t.id}/status" class="moves">${buttons}</form>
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
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - ClickUp (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#292d34;background:#fff}
    header{background:#7b68ee;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.85}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}a{color:#7b68ee}
    .cu{display:grid;grid-template-columns:200px 1fr;gap:16px}nav a{display:block;padding:4px 8px;text-decoration:none}nav a.on{background:#f0eefd;border-radius:4px}
    section{margin-bottom:16px}section h3{font-size:12px;margin:0 0 6px}.row{display:block;padding:6px 8px;border:1px solid #e9ebf0;border-radius:4px;margin-bottom:4px;color:inherit;text-decoration:none}
    .tag{background:#f0eefd;color:#7b68ee;border-radius:3px;padding:0 6px;font-size:11px;margin-left:4px}.empty{color:#87909e}
    .grid{display:grid;grid-template-columns:1fr 280px;gap:16px}main h1{font-size:22px}aside{border-left:1px solid #e9ebf0;padding-left:16px}
    h2{font-size:12px;text-transform:uppercase;color:#87909e}.rich img{max-width:100%;border:1px solid #e9ebf0}
    dl{display:grid;grid-template-columns:70px 1fr;gap:6px}dt{color:#87909e}dd{margin:0}.moves{display:flex;flex-wrap:wrap;gap:6px}
    .consent{max-width:520px;margin:60px auto;border:1px solid #e9ebf0;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#7b68ee;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#292d34;border:1px solid #d6d9de}.button.danger{background:#e5484d}
  </style></head><body><header>ClickUp <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(`[fake-clickup] ClickUp stand-in on ${ORIGIN} (Workspace "${TEAM.name}", client id "${CLIENT_ID}")`);
});
