// A stand-in for Basecamp, for running the Basecamp destination end to end
// without a real Launchpad app: Launchpad's authorize page, token endpoint
// (two-week access tokens, refresh tokens) and /authorization.json, the
// API calls the integration makes (projects, to-do lists, to-dos,
// attachments, project webhooks), project and to-do pages to look at, and a
// way to revoke the app's access. Completing or uncompleting a to-do on its
// page sends the event Basecamp would, unsigned as Basecamp's are, to its
// project's webhooks. Like Basecamp, it answers 400 to any request that
// doesn't name its app and a way to reach its makers in `User-Agent`.
//
//   pnpm -F @tellfix/backend fake:basecamp     # http://localhost:8807
//
// Point the backend at it with BASECAMP_URL=http://localhost:8807 (it serves
// Launchpad's pages and endpoints, the API under /api/<account id> and the
// to-do pages), BASECAMP_CLIENT_ID=fake-basecamp-client and
// BASECAMP_CLIENT_SECRET=fake-basecamp-secret. FAKE_BASECAMP_TOKEN_TTL sets
// how many seconds an access token lasts (two weeks by default; under a
// minute makes every call refresh). Unlike Basecamp, it delivers webhooks to
// plain http addresses, so a local backend can take them. Everything is in
// memory and gone on restart. Dev only.

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_BASECAMP_PORT ?? 8807);
const CLIENT_ID = process.env.FAKE_BASECAMP_CLIENT_ID ?? "fake-basecamp-client";
const CLIENT_SECRET = process.env.FAKE_BASECAMP_CLIENT_SECRET ?? "fake-basecamp-secret";
const TOKEN_TTL = Number(process.env.FAKE_BASECAMP_TOKEN_TTL ?? 1_209_600);
const ORIGIN = `http://localhost:${PORT}`;

const IDENTITY = { id: 7000001, first_name: "Demo", last_name: "User", email_address: "demo@basecamp.test" };
const ACCOUNT = { id: 5550001, name: "Demo Co" };
interface Project {
  id: number;
  name: string;
  status: "active" | "archived";
  todoset?: number;
}
const PROJECTS: Project[] = [
  { id: 6000100, name: "Website", status: "active", todoset: 6000110 },
  { id: 6000200, name: "Mobile app", status: "active", todoset: 6000210 },
  { id: 6000300, name: "Handbook", status: "active" },
  { id: 6000400, name: "Old launch", status: "archived", todoset: 6000410 },
];
const TODOLISTS: Record<number, Array<{ id: number; title: string }>> = {
  6000110: [
    { id: 6000111, title: "Bugs" },
    { id: 6000112, title: "Feature requests" },
  ],
  6000210: [{ id: 6000211, title: "To-dos" }],
  6000410: [],
};

interface Todo {
  id: number;
  project: number;
  list: number;
  content: string;
  description: string;
  completed: boolean;
}

interface StoredFile {
  sgid: string;
  name: string;
  contentType: string;
  bytes: Buffer;
  used: boolean;
}

interface Hook {
  id: number;
  project: number;
  payloadUrl: string;
  types: string[];
  active: boolean;
  failures: number;
}

/** Codes not yet exchanged, with the redirect they were asked with. */
const codes = new Map<string, string>();
/** Access tokens that work, and until when (epoch ms). */
const access = new Map<string, number>();
/** Refresh tokens that work, until the grant is revoked. */
const refreshes = new Set<string>();
const todos: Todo[] = [];
const files = new Map<string, StoredFile>();
const hooks = new Map<number, Hook>();
let nextId = 8000000;
const id = () => nextId++;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-basecamp]", err);
    send(res, 500, { error: "fake basecamp fell over" });
  });
});

function error(res: ServerResponse, status: number, message: string) {
  send(res, status, { error: message });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-basecamp] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/${ACCOUNT.id}/projects/${PROJECTS[0]?.id}`);
  if (method === "GET" && p === "/authorization/new") return page(res, authorize(url));
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/revoke") {
    // Revoking the grant ends its tokens. Its webhooks stay, as they are the project's.
    access.clear();
    refreshes.clear();
    return redirect(res, "/apps");
  }
  if (method === "POST" && p === "/apps/webhooks-off") {
    // What Basecamp does to a webhook after ten failed deliveries in a row.
    for (const hook of hooks.values()) hook.active = false;
    return redirect(res, "/apps");
  }
  const projectPage = new RegExp(`^/${ACCOUNT.id}/projects/(\\d+)$`).exec(p);
  if (method === "GET" && projectPage) {
    const project = PROJECTS.find((x) => x.id === Number(projectPage[1]));
    return project ? page(res, projectView(project)) : error(res, 404, "Not found");
  }
  const todoPage = new RegExp(`^/${ACCOUNT.id}/buckets/(\\d+)/todos/(\\d+)(/completion)?$`).exec(p);
  if (todoPage) {
    const todo = todos.find((t) => t.id === Number(todoPage[2]) && t.project === Number(todoPage[1]));
    if (!todo) return error(res, 404, "To-do not found");
    if (method === "POST" && todoPage[3]) {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      complete(todo, form.get("completed") === "true");
      return redirect(res, todoUrl(todo));
    }
    return page(res, todoView(todo));
  }
  const file = /^\/files\/([\w-]+)$/.exec(p);
  if (method === "GET" && file) {
    const found = [...files.values()].find((f) => f.sgid === file[1]);
    if (!found) return error(res, 404, "File not found");
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  // Launchpad and the API: for apps, which have to say who they are.
  const ua = req.headers["user-agent"] ?? "";
  if (!/\(.+\)/.test(ua))
    return error(res, 400, "Bad Request: include a User-Agent naming your app and a link or email to reach you");
  if (method === "POST" && p === "/authorization/token") return token(req, res);
  const auth = req.headers.authorization ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  const until = access.get(bearer);
  const authorized = until !== undefined && until >= Date.now();
  if (method === "GET" && p === "/authorization.json") {
    if (!authorized) return error(res, 401, "OAuth token is invalid or expired");
    return send(res, 200, {
      expires_at: new Date(until ?? 0).toISOString(),
      identity: IDENTITY,
      accounts: [
        {
          product: "bc3",
          id: ACCOUNT.id,
          name: ACCOUNT.name,
          href: `${ORIGIN}/api/${ACCOUNT.id}`,
          app_href: `${ORIGIN}/${ACCOUNT.id}`,
        },
        {
          product: "bcx",
          id: 5550002,
          name: "Classic Co",
          href: `${ORIGIN}/bcx/5550002`,
          app_href: `${ORIGIN}/bcx/5550002`,
        },
      ],
    });
  }
  const prefix = `/api/${ACCOUNT.id}`;
  if (!p.startsWith(`${prefix}/`)) return error(res, 404, `No route for ${method} ${p}`);
  if (!authorized) return error(res, 401, "OAuth token expired (old age)");
  const a = p.slice(prefix.length);
  const json = async () => JSON.parse((await body(req)).toString("utf8") || "{}") as Record<string, unknown>;

  if (method === "GET" && a === "/projects.json")
    return send(res, 200, PROJECTS.filter((x) => x.status === "active").map(projectJson));
  const project = /^\/projects\/(\d+)\.json$/.exec(a);
  if (method === "GET" && project) {
    const found = PROJECTS.find((x) => x.id === Number(project[1]));
    return found ? send(res, 200, projectJson(found)) : error(res, 404, "Not found");
  }
  const lists = /^\/todosets\/(\d+)\/todolists\.json$/.exec(a);
  if (method === "GET" && lists) {
    const found = TODOLISTS[Number(lists[1])];
    if (!found) return error(res, 404, "Not found");
    return send(
      res,
      200,
      found.map((l) => ({ id: l.id, title: l.title, name: l.title, type: "Todolist" })),
    );
  }
  const list = /^\/todolists\/(\d+)\.json$/.exec(a);
  if (method === "GET" && list) {
    const listId = Number(list[1]);
    const owner = PROJECTS.find(
      (x) => x.todoset !== undefined && (TODOLISTS[x.todoset] ?? []).some((l) => l.id === listId),
    );
    const found = owner?.todoset !== undefined ? TODOLISTS[owner.todoset]?.find((l) => l.id === listId) : undefined;
    if (!owner || !found) return error(res, 404, "Not found");
    return send(res, 200, {
      id: found.id,
      status: "active",
      title: found.title,
      name: found.title,
      type: "Todolist",
      bucket: { id: owner.id, name: owner.name, type: "Project" },
    });
  }
  if (method === "POST" && a === "/attachments.json") {
    const name = url.searchParams.get("name");
    if (!name) return error(res, 400, "name is required");
    const bytes = await body(req);
    const stored: StoredFile = {
      sgid: `BAh7fake${randomBytes(8).toString("hex")}`,
      name,
      contentType: req.headers["content-type"] ?? "application/octet-stream",
      bytes,
      used: false,
    };
    files.set(stored.sgid, stored);
    return send(res, 201, {
      id: id(),
      attachable_sgid: stored.sgid,
      filename: name,
      byte_size: bytes.length,
      content_type: stored.contentType,
    });
  }
  const create = /^\/todolists\/(\d+)\/todos\.json$/.exec(a);
  if (method === "POST" && create) {
    const listId = Number(create[1]);
    const owner = PROJECTS.find(
      (x) => x.todoset !== undefined && (TODOLISTS[x.todoset] ?? []).some((l) => l.id === listId),
    );
    if (!owner) return error(res, 404, "Not found");
    const b = await json();
    if (typeof b.content !== "string" || !b.content) return error(res, 422, "content can't be blank");
    const description = typeof b.description === "string" ? b.description : "";
    for (const [, sgid] of description.matchAll(/<bc-attachment sgid="([^"]+)"/g)) {
      const att = files.get(sgid ?? "");
      if (!att || att.used) return error(res, 422, "Attachment is invalid or already used");
      att.used = true;
    }
    const todo: Todo = { id: id(), project: owner.id, list: listId, content: b.content, description, completed: false };
    todos.unshift(todo);
    return send(res, 201, todoJson(todo));
  }
  const completion = /^\/todos\/(\d+)\/completion\.json$/.exec(a);
  if (completion && (method === "POST" || method === "DELETE")) {
    const todo = todos.find((t) => t.id === Number(completion[1]));
    if (!todo) return error(res, 404, "Not found");
    // A change made through the API is told to the webhooks too, as Basecamp does.
    complete(todo, method === "POST");
    res.writeHead(204);
    return res.end();
  }
  const one = /^\/todos\/(\d+)\.json$/.exec(a);
  if (method === "GET" && one) {
    const todo = todos.find((t) => t.id === Number(one[1]));
    return todo ? send(res, 200, todoJson(todo)) : error(res, 404, "Not found");
  }
  const bucketHooks = /^\/buckets\/(\d+)\/webhooks\.json$/.exec(a);
  if (bucketHooks) {
    const projectId = Number(bucketHooks[1]);
    if (!PROJECTS.some((x) => x.id === projectId)) return error(res, 404, "Not found");
    if (method === "GET")
      return send(res, 200, [...hooks.values()].filter((h) => h.project === projectId).map(hookJson));
    if (method === "POST") {
      const b = await json();
      if (typeof b.payload_url !== "string" || !/^https?:\/\//.test(b.payload_url))
        return error(res, 400, "payload_url is invalid");
      const hook: Hook = {
        id: id(),
        project: projectId,
        payloadUrl: b.payload_url,
        types: Array.isArray(b.types) ? b.types.map(String) : ["all"],
        active: true,
        failures: 0,
      };
      hooks.set(hook.id, hook);
      return send(res, 201, hookJson(hook));
    }
  }
  const hook = /^\/webhooks\/(\d+)\.json$/.exec(a);
  if (hook) {
    const found = hooks.get(Number(hook[1]));
    if (!found) return error(res, 404, "Not found");
    if (method === "DELETE") {
      hooks.delete(found.id);
      res.writeHead(204);
      return res.end();
    }
    if (method === "GET") return send(res, 200, hookJson(found));
  }
  return error(res, 404, `No route for ${method} ${a}`);
}

/** The token endpoint: a form in, a code once (with the redirect it was
 *  asked with) or a refresh token, a new token pair out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  const b = Object.fromEntries(new URLSearchParams((await body(req)).toString("utf8")));
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET)
    return send(res, 401, { error: "invalid_client" });
  if (b.grant_type === "authorization_code" || b.type === "web_server") {
    const asked = codes.get(b.code ?? "");
    codes.delete(b.code ?? "");
    if (!asked || asked !== b.redirect_uri) return send(res, 400, { error: "invalid_grant" });
    return send(res, 200, issue());
  }
  if (b.grant_type === "refresh_token" || b.type === "refresh") {
    if (!refreshes.delete(b.refresh_token ?? "")) return send(res, 400, { error: "authorization_expired" });
    return send(res, 200, issue());
  }
  return send(res, 400, { error: "unsupported_grant_type" });
}

function issue() {
  const accessToken = `fake-bc-at-${randomBytes(12).toString("hex")}`;
  const refreshToken = `fake-bc-rt-${randomBytes(12).toString("hex")}`;
  access.set(accessToken, Date.now() + TOKEN_TTL * 1000);
  refreshes.add(refreshToken);
  return { access_token: accessToken, token_type: "Bearer", expires_in: TOKEN_TTL, refresh_token: refreshToken };
}

/** Completes a to-do or not, and tells its project's to-do webhooks. */
function complete(todo: Todo, completed: boolean) {
  if (todo.completed === completed) return;
  todo.completed = completed;
  const event = {
    id: id(),
    kind: completed ? "todo_completed" : "todo_uncompleted",
    details: {},
    created_at: new Date().toISOString(),
    recording: {
      id: todo.id,
      status: "active",
      type: "Todo",
      title: todo.content,
      url: `${ORIGIN}/api/${ACCOUNT.id}/todos/${todo.id}.json`,
      app_url: `${ORIGIN}${todoUrl(todo)}`,
      bucket: { id: todo.project, name: PROJECTS.find((x) => x.id === todo.project)?.name ?? "", type: "Project" },
    },
    creator: { id: IDENTITY.id, name: `${IDENTITY.first_name} ${IDENTITY.last_name}` },
  };
  for (const hook of hooks.values()) {
    if (hook.project === todo.project && hook.active && (hook.types.includes("all") || hook.types.includes("Todo")))
      void deliver(hook, event);
  }
}

/** Posts an event, unsigned, as Basecamp does, a while later. Only a 2xx
 *  counts; after ten failures in a row the webhook is turned off. */
async function deliver(hook: Hook, event: object) {
  await new Promise((r) => setTimeout(r, 200));
  try {
    const res = await fetch(hook.payloadUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Basecamp3 Webhook",
        "x-request-id": randomBytes(8).toString("hex"),
      },
      body: JSON.stringify(event),
      redirect: "manual",
    });
    console.log(`[fake-basecamp] webhook ${hook.id} answered ${res.status}`);
    hook.failures = res.ok ? 0 : hook.failures + 1;
  } catch (err) {
    console.error(`[fake-basecamp] webhook ${hook.id} failed:`, err);
    hook.failures++;
  }
  if (hook.failures >= 10) hook.active = false;
}

function projectJson(x: Project) {
  return {
    id: x.id,
    status: x.status,
    name: x.name,
    url: `${ORIGIN}/api/${ACCOUNT.id}/projects/${x.id}.json`,
    app_url: `${ORIGIN}${projectUrl(x)}`,
    dock: [
      { id: x.id + 1, title: "Message Board", name: "message_board", enabled: true, position: 1 },
      ...(x.todoset
        ? [
            {
              id: x.todoset,
              title: "To-dos",
              name: "todoset",
              enabled: true,
              position: 2,
              url: `${ORIGIN}/api/${ACCOUNT.id}/todosets/${x.todoset}.json`,
            },
          ]
        : []),
    ],
  };
}

function todoJson(t: Todo) {
  return {
    id: t.id,
    status: "active",
    type: "Todo",
    title: t.content,
    content: t.content,
    description: t.description,
    completed: t.completed,
    url: `${ORIGIN}/api/${ACCOUNT.id}/todos/${t.id}.json`,
    app_url: `${ORIGIN}${todoUrl(t)}`,
    bucket: { id: t.project, type: "Project" },
  };
}

function hookJson(h: Hook) {
  return {
    id: h.id,
    active: h.active,
    payload_url: h.payloadUrl,
    types: h.types,
    url: `${ORIGIN}/api/${ACCOUNT.id}/webhooks/${h.id}.json`,
  };
}

function projectUrl(x: Project): string {
  return `/${ACCOUNT.id}/projects/${x.id}`;
}

function todoUrl(t: Todo): string {
  return `/${ACCOUNT.id}/buckets/${t.project}/todos/${t.id}`;
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const problems = [
    url.searchParams.get("client_id") !== CLIENT_ID && "unknown client_id",
    !/^https?:\/\//.test(redirectUri) && "invalid redirect_uri",
    url.searchParams.get("response_type") !== "code" &&
      url.searchParams.get("type") !== "web_server" &&
      "response_type must be code",
  ].filter(Boolean);
  if (problems.length > 0) {
    return shell(
      "Something went wrong",
      `<div class="consent"><h1>Something went wrong</h1><p>${esc(problems.join(", "))}</p></div>`,
    );
  }
  const code = randomBytes(12).toString("hex");
  codes.set(code, redirectUri);
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, ...(state && { state }) })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  return shell(
    "Grant access",
    `
    <div class="consent">
      <h1>Tellfix would like to access your 37signals account</h1>
      <p>Signed in as ${esc(`${IDENTITY.first_name} ${IDENTITY.last_name}`)} (${esc(IDENTITY.email_address)}).</p>
      <p>Tellfix will be able to see and change everything you can in Basecamp.</p>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">No thanks</a>
        <a class="button" href="${back({ code })}">Yes, I'll allow access</a>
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
      <p>${connected ? "Has access to your 37signals account." : "Not connected."}</p>
      ${connected ? `<form method="post" action="/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
      <p>Webhooks: ${[...hooks.values()].filter((h) => h.active).length}</p>
      <form method="post" action="/apps/webhooks-off"><button class="button" type="submit">Turn webhooks off</button></form>
    </div>`,
  );
}

function projectView(project: Project): string {
  const row = (t: Todo) =>
    `<a class="row${t.completed ? " done" : ""}" href="${todoUrl(t)}">${t.completed ? "✓ " : "○ "}${esc(t.content)}</a>`;
  const lists = project.todoset ? (TODOLISTS[project.todoset] ?? []) : [];
  const columns = lists.map(
    (l) =>
      `<section><h3>${esc(l.title)}</h3>${
        todos
          .filter((t) => t.list === l.id)
          .map(row)
          .join("") || `<p class="empty">No to-dos</p>`
      }</section>`,
  );
  return shell(
    project.name,
    `<h1>${esc(project.name)}</h1><div class="board">${columns.join("") || "<p>No To-dos here.</p>"}</div><p><a href="/apps">Apps</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function todoView(t: Todo): string {
  const project = PROJECTS.find((x) => x.id === t.project);
  if (!project) return shell("Not found", "<p>No such project.</p>");
  const list = (TODOLISTS[project.todoset ?? 0] ?? []).find((l) => l.id === t.list);
  return shell(
    t.content,
    `
    <div class="crumbs"><a href="${projectUrl(project)}">← ${esc(project.name)}</a></div>
    <div class="grid">
      <main><h1>${esc(t.content)}</h1><div class="rich">${rich(t.description)}</div></main>
      <aside>
        <dl><dt>List</dt><dd data-testid="list">${esc(list?.title ?? "")}</dd><dt>Status</dt><dd data-testid="completed">${t.completed ? "Completed" : "Not completed"}</dd></dl>
        <form method="post" action="${todoUrl(t)}/completion"><button class="button" name="completed" value="${t.completed ? "false" : "true"}">${t.completed ? "Uncomplete" : "Complete"}</button></form>
      </aside>
    </div>`,
  );
}

/** A description as Basecamp shows it: the backend's tags (it escaped every
 *  value), attachments put in place by their sgid. */
function rich(html: string): string {
  return html.replace(
    /<bc-attachment sgid="([^"]+)"(?: caption="([^"]*)")?><\/bc-attachment>/g,
    (_m, sgid: string, caption?: string) => {
      const f = files.get(sgid);
      return f
        ? `<figure><img alt="${caption ?? esc(f.name)}" src="/files/${esc(f.sgid)}"><figcaption>${caption ?? ""}</figcaption></figure>`
        : "";
    },
  );
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Basecamp (local fake)</title><style>
    body{margin:0;font:15px system-ui,sans-serif;color:#1d2d35;background:#f6f2ef}
    header{background:#1d2d35;color:#ffd12e;padding:10px 20px;font-weight:700}header small{font-weight:400;color:#fff;opacity:.85}
    .wrap{padding:16px 24px;max-width:1100px;margin:0 auto}.crumbs{margin-bottom:12px}a{color:#1a6ad8}
    .board{display:flex;gap:12px;align-items:flex-start}section{background:#fff;border-radius:10px;padding:10px;width:300px}
    section h3{font-size:15px;margin:4px 6px 8px}.row{display:block;padding:8px;border-bottom:1px solid #eee;color:inherit;text-decoration:none}
    .row.done{color:#888;text-decoration:line-through}.empty{color:#888;margin:4px 6px}
    .grid{display:grid;grid-template-columns:1fr 260px;gap:16px;background:#fff;border-radius:12px;padding:20px}main h1{font-size:22px}
    aside{border-left:1px solid #eee;padding-left:16px}.rich img{max-width:100%;border:1px solid #eee;display:block}
    dl{display:grid;grid-template-columns:60px 1fr;gap:6px}dt{color:#888}dd{margin:0}
    .consent{max-width:520px;margin:60px auto;background:#fff;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#1a6ad8;color:#fff;border:0;border-radius:20px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#1d2d35;border:1px solid #ccc}.button.danger{background:#c92f2f}
  </style></head><body><header>Basecamp <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-basecamp] Basecamp stand-in on ${ORIGIN} (account "${ACCOUNT.name}", client id "${CLIENT_ID}", tokens last ${TOKEN_TTL}s)`,
  );
});
