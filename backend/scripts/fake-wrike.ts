// A stand-in for Wrike, for running the Wrike destination end to end without
// a real App Console app: the OAuth 2.0 sign-in page and token endpoint
// (hour-long access tokens; each refresh voids the refresh token it used),
// the API v4 calls the integration makes (contacts, account, spaces, folder
// trees, workflows, tasks, attachments, folder webhooks), task pages to look
// at, and a way to revoke the app's access. The token names this server as
// its `host`, as Wrike names a data centre, and the API is under /api/v4.
// Making a webhook runs Wrike's handshake against its address (a signed
// challenge, answered with its HMAC); moving a task to another status on its
// page, or through the API, sends a signed TaskStatusChanged to the webhooks
// on its folder.
//
//   pnpm -F @tellfix/backend fake:wrike     # http://localhost:8808
//
// Point the backend at it with WRIKE_URL=http://localhost:8808,
// WRIKE_CLIENT_ID=fake-wrike-client and WRIKE_CLIENT_SECRET=fake-wrike-secret.
// FAKE_WRIKE_TOKEN_TTL sets how many seconds an access token lasts (an hour
// by default; under a minute makes every call refresh). Unlike Wrike, it
// delivers webhooks to any port, so a local backend can take them.
// Everything is in memory and gone on restart. Dev only.

import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_WRIKE_PORT ?? 8808);
const CLIENT_ID = process.env.FAKE_WRIKE_CLIENT_ID ?? "fake-wrike-client";
const CLIENT_SECRET = process.env.FAKE_WRIKE_CLIENT_SECRET ?? "fake-wrike-secret";
const TOKEN_TTL = Number(process.env.FAKE_WRIKE_TOKEN_TTL ?? 3600);
const HOST = `localhost:${PORT}`;
const ORIGIN = `http://${HOST}`;

const USER = { id: "KUAFAKE1", firstName: "Demo", lastName: "User" };
const ACCOUNT = { id: "IEAFAKE1", name: "Demo Co" };
// Exercise the current API ID format through the picker, delivery and webhooks.
const SPACE = { id: "IEAFAKE1_sP1", title: "Product" };
interface Folder {
  id: string;
  title: string;
  parent: string;
  project?: boolean;
  workflow: string;
}
const FOLDERS: Folder[] = [
  { id: "IEAFAKE1_fB1", title: "Bugs", parent: SPACE.id, workflow: "IEAFAKE1K7WFBUG1" },
  { id: "IEAFAKE1I4FOLDW1", title: "Web", parent: SPACE.id, workflow: "IEAFAKE1K7WFDEF1" },
  { id: "IEAFAKE1I4FOLDI1", title: "Ideas", parent: "IEAFAKE1I4FOLDW1", workflow: "IEAFAKE1K7WFDEF1" },
  { id: "IEAFAKE1I4PROJR1", title: "Roadmap", parent: SPACE.id, project: true, workflow: "IEAFAKE1K7WFDEF1" },
];
type Group = "Active" | "Completed" | "Deferred" | "Cancelled";
interface Status {
  id: string;
  name: string;
  group: Group;
  standard: boolean;
}
const WORKFLOWS: { id: string; name: string; space: boolean; statuses: Status[] }[] = [
  {
    id: "IEAFAKE1K7WFDEF1",
    name: "Default Workflow",
    space: false,
    statuses: [
      { id: "IEAFAKE1JMNEW001", name: "New", group: "Active", standard: true },
      { id: "IEAFAKE1JMINP001", name: "In Progress", group: "Active", standard: false },
      { id: "IEAFAKE1JMDONE01", name: "Completed", group: "Completed", standard: true },
      { id: "IEAFAKE1JMCANC01", name: "Cancelled", group: "Cancelled", standard: true },
    ],
  },
  {
    id: "IEAFAKE1K7WFBUG1",
    name: "Bug tracking",
    space: true,
    statuses: [
      { id: "IEAFAKE1JMTRIAG1", name: "Triage", group: "Active", standard: false },
      { id: "IEAFAKE1JMFIXN01", name: "Fixing", group: "Active", standard: true },
      { id: "IEAFAKE1JMSHIP01", name: "Shipped", group: "Completed", standard: true },
      { id: "IEAFAKE1JMWONT01", name: "Won't fix", group: "Cancelled", standard: true },
    ],
  },
];
const statusOf = (id: string) => WORKFLOWS.flatMap((w) => w.statuses).find((s) => s.id === id);
function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`fake Wrike: no ${what}`);
  return value;
}
const workflowOf = (folder: Folder) =>
  must(
    WORKFLOWS.find((w) => w.id === folder.workflow),
    "workflow",
  );

interface Task {
  id: string;
  n: number;
  folder: string;
  title: string;
  description: string;
  status: string;
}
interface StoredFile {
  id: string;
  task: string;
  name: string;
  contentType: string;
  bytes?: Buffer;
  url?: string;
}
interface Hook {
  id: string;
  folder: string;
  hookUrl: string;
  secret: string;
  status: "Active" | "Suspended";
  failures: number;
}

/** Codes not yet exchanged, with the redirect they were asked with. */
const codes = new Map<string, string>();
/** Access tokens that work, and until when (epoch ms). */
const access = new Map<string, number>();
/** Refresh tokens that work, each once, until the grant is revoked. */
const refreshes = new Set<string>();
const tasks: Task[] = [];
const files: StoredFile[] = [];
const hooks = new Map<string, Hook>();
let nextId = 1;
const newId = (prefix: string) => `${prefix}${String(nextId++).padStart(16 - prefix.length, "0")}`;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-wrike]", err);
    send(res, 500, { error: "server_error", errorDescription: "fake wrike fell over" });
  });
});

function error(res: ServerResponse, status: number, code: string, description: string) {
  send(res, status, { error: code, errorDescription: description });
}

const data = (res: ServerResponse, kind: string, rows: unknown[]) => send(res, 200, { kind, data: rows });

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-wrike] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/folders/${FOLDERS[0]?.id}`);
  if (method === "GET" && p === "/oauth2/authorize/v4") return page(res, authorize(url));
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/revoke") {
    // Revoking the grant ends its tokens. Its webhooks stay, as Wrike keeps them.
    access.clear();
    refreshes.clear();
    return redirect(res, "/apps");
  }
  if (method === "POST" && p === "/apps/webhooks-suspend") {
    // As Wrike does after three failed deliveries.
    for (const hook of hooks.values()) hook.status = "Suspended";
    return redirect(res, "/apps");
  }
  const folderPage = /^\/folders\/([A-Za-z0-9_]+)$/.exec(p);
  if (method === "GET" && folderPage) {
    const folder = FOLDERS.find((f) => f.id === folderPage[1]);
    return folder ? page(res, folderView(folder)) : error(res, 404, "resource_not_found", "Folder not found");
  }
  if (p === "/open.htm") {
    const task = tasks.find((t) => t.n === Number(url.searchParams.get("id")));
    if (!task) return error(res, 404, "resource_not_found", "Task not found");
    if (method === "POST") {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      setStatus(task, form.get("status") ?? task.status);
      return redirect(res, permalink(task));
    }
    return page(res, taskView(task));
  }
  const file = /^\/files\/([A-Za-z0-9_]+)$/.exec(p);
  if (method === "GET" && file) {
    const found = files.find((f) => f.id === file[1]);
    if (!found?.bytes) return error(res, 404, "resource_not_found", "File not found");
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (method === "POST" && p === "/oauth2/token") return token(req, res);
  if (!p.startsWith("/api/v4/")) return error(res, 404, "method_not_found", `No route for ${method} ${p}`);
  const auth = req.headers.authorization ?? "";
  const bearer = /^bearer /i.test(auth) ? auth.slice("bearer ".length) : "";
  const until = access.get(bearer);
  if (until === undefined || until < Date.now())
    return error(res, 401, "not_authorized", "Access token is unknown or invalid");
  const a = p.slice("/api/v4".length);
  const raw = method === "GET" || method === "DELETE" ? Buffer.alloc(0) : await body(req);
  const isFile = req.headers["content-type"] === "application/octet-stream";
  const form = isFile ? new URLSearchParams() : new URLSearchParams(raw.toString("utf8"));

  if (method === "GET" && a === "/contacts" && url.searchParams.get("me") === "true") {
    return data(res, "contacts", [
      {
        ...USER,
        type: "Person",
        profiles: [
          { accountId: ACCOUNT.id, email: "demo@wrike.test", role: "User", external: false, admin: true, owner: true },
        ],
        me: true,
      },
    ]);
  }
  if (method === "GET" && a === "/account") return data(res, "accounts", [ACCOUNT]);
  if (method === "GET" && a === "/spaces")
    return data(res, "spaces", [{ id: SPACE.id, title: SPACE.title, accessType: "Public", archived: false }]);
  if (method === "GET" && a === `/spaces/${SPACE.id}/folders`) {
    return data(res, "folderTree", [
      {
        id: SPACE.id,
        title: SPACE.title,
        scope: "WsFolder",
        space: true,
        childIds: FOLDERS.filter((f) => f.parent === SPACE.id).map((f) => f.id),
      },
      ...FOLDERS.map((f) => ({
        id: f.id,
        title: f.title,
        scope: "WsFolder",
        childIds: FOLDERS.filter((c) => c.parent === f.id).map((c) => c.id),
        ...(f.project && { project: { status: "Green", ownerIds: [USER.id] } }),
      })),
    ]);
  }
  if (method === "GET" && a === "/workflows")
    return data(res, "workflows", WORKFLOWS.filter((w) => !w.space).map(workflowJson));
  if (method === "GET" && a === `/spaces/${SPACE.id}/workflows`)
    return data(res, "workflows", WORKFLOWS.filter((w) => w.space).map(workflowJson));
  const create = /^\/folders\/([A-Za-z0-9_]+)\/tasks$/.exec(a);
  if (method === "POST" && create) {
    const folder = FOLDERS.find((f) => f.id === create[1]);
    if (!folder) return error(res, 404, "resource_not_found", "Folder not found");
    const title = form.get("title");
    if (!title) return error(res, 400, "parameter_required", "Parameter 'title' is required");
    const first = must(workflowOf(folder).statuses[0], "status");
    const task: Task = {
      id: newId("IEAFAKE1_kQ"),
      n: 4000 + tasks.length + 1,
      folder: folder.id,
      title,
      description: form.get("description") ?? "",
      status: first.id,
    };
    tasks.unshift(task);
    return data(res, "tasks", [taskJson(task)]);
  }
  if (method === "GET" && a === "/tasks") {
    const link = url.searchParams.get("permalink");
    return data(res, "tasks", tasks.filter((t) => permalink(t) === link).map(taskJson));
  }
  const one = /^\/tasks\/([A-Za-z0-9_]+)$/.exec(a);
  if (one) {
    const task = tasks.find((t) => t.id === one[1]);
    if (!task) return error(res, 404, "resource_not_found", "Task not found");
    if (method === "GET") return data(res, "tasks", [taskJson(task)]);
    if (method === "PUT") {
      const custom = form.get("customStatus");
      const legacy = form.get("status");
      const folder = must(
        FOLDERS.find((f) => f.id === task.folder),
        "folder",
      );
      if (custom) {
        if (!statusOf(custom)) return error(res, 400, "invalid_parameter", "Parameter 'customStatus' value is invalid");
        setStatus(task, custom);
      } else if (legacy) {
        const found = workflowOf(folder).statuses.find((s) => s.group === legacy && s.standard);
        if (!found) return error(res, 400, "invalid_parameter", "Parameter 'status' value is invalid");
        setStatus(task, found.id);
      }
      return data(res, "tasks", [taskJson(task)]);
    }
  }
  const attach = /^\/tasks\/([A-Za-z0-9_]+)\/attachments$/.exec(a);
  if (method === "POST" && attach) {
    const task = tasks.find((t) => t.id === attach[1]);
    if (!task) return error(res, 404, "resource_not_found", "Task not found");
    if (isFile && raw.length > 0) {
      const name = decodeURIComponent(String(req.headers["x-file-name"] ?? "file"));
      const stored: StoredFile = {
        id: newId("IEAFAKE1IY"),
        task: task.id,
        name,
        contentType: name.endsWith(".png") ? "image/png" : "application/octet-stream",
        bytes: raw,
      };
      files.push(stored);
      return data(res, "attachments", [
        { id: stored.id, name, contentType: stored.contentType, size: raw.length, taskId: task.id, type: "Wrike" },
      ]);
    }
    const link = form.get("url");
    if (link) {
      const stored: StoredFile = {
        id: newId("IEAFAKE1IY"),
        task: task.id,
        name: link.split("/").pop() ?? "file",
        contentType: "application/octet-stream",
        url: link,
      };
      files.push(stored);
      return data(res, "attachments", [{ id: stored.id, name: stored.name, size: -1, taskId: task.id, type: "Wrike" }]);
    }
    return error(res, 400, "invalid_request", "no attachment body");
  }
  const folderHooks = /^\/folders\/([A-Za-z0-9_]+)\/webhooks$/.exec(a);
  if (method === "POST" && folderHooks) {
    const folder = FOLDERS.find((f) => f.id === folderHooks[1]);
    if (!folder) return error(res, 404, "resource_not_found", "Folder not found");
    const hookUrl = form.get("hookUrl") ?? "";
    const secret = form.get("secret") ?? "";
    if (!/^https?:\/\//.test(hookUrl))
      return error(res, 400, "invalid_parameter", "Parameter 'hookUrl' value is invalid");
    if (secret && !(await handshake(hookUrl, secret)))
      return error(res, 400, "invalid_request", "Webhook secret verification failed");
    const hook: Hook = { id: newId("IEAFAKE1JA"), folder: folder.id, hookUrl, secret, status: "Active", failures: 0 };
    hooks.set(hook.id, hook);
    return data(res, "webhooks", [hookJson(hook)]);
  }
  const hook = /^\/webhooks\/([A-Za-z0-9_]+)$/.exec(a);
  if (hook) {
    const found = hooks.get(hook[1] ?? "");
    if (!found) return error(res, 404, "resource_not_found", "Webhook not found");
    if (method === "DELETE") {
      hooks.delete(found.id);
      return data(res, "webhooks", []);
    }
    if (method === "PUT") {
      const status = form.get("status");
      if (status === "Active" || status === "Suspended") found.status = status;
      if (status === "Active") found.failures = 0;
    }
    return data(res, "webhooks", [hookJson(found)]);
  }
  return error(res, 404, "method_not_found", `No route for ${method} ${a}`);
}

/** The token endpoint: a form in, a code once (with the redirect it was
 *  asked with) or a refresh token once, a new token pair out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  const b = Object.fromEntries(new URLSearchParams((await body(req)).toString("utf8")));
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET)
    return send(res, 401, { error: "invalid_client" });
  if (b.grant_type === "authorization_code") {
    const asked = codes.get(b.code ?? "");
    codes.delete(b.code ?? "");
    if (!asked || asked !== b.redirect_uri)
      return send(res, 400, { error: "invalid_grant", error_description: "Authorization code is invalid" });
    return send(res, 200, issue());
  }
  if (b.grant_type === "refresh_token") {
    if (!refreshes.delete(b.refresh_token ?? ""))
      return send(res, 400, { error: "invalid_grant", error_description: "Refresh token is invalid" });
    return send(res, 200, issue());
  }
  return send(res, 400, { error: "unsupported_grant_type" });
}

function issue() {
  const accessToken = `fake-wr-at-${randomBytes(12).toString("hex")}`;
  const refreshToken = `fake-wr-rt-${randomBytes(12).toString("hex")}`;
  access.set(accessToken, Date.now() + TOKEN_TTL * 1000);
  refreshes.add(refreshToken);
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: String(TOKEN_TTL),
    host: HOST,
  };
}

const hmac = (secret: string, value: string | Buffer) => createHmac("sha256", secret).update(value).digest("hex");

/** Wrike's handshake: a signed challenge; the answer must carry its HMAC. */
async function handshake(hookUrl: string, secret: string): Promise<boolean> {
  const challenge = randomBytes(16).toString("hex");
  const payload = JSON.stringify({ requestType: "WebHook secret verification" });
  try {
    const res = await fetch(hookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hook-secret": challenge,
        "x-hook-signature": hmac(secret, payload),
      },
      body: payload,
      redirect: "manual",
    });
    const ok = res.status === 200 && res.headers.get("x-hook-secret") === hmac(secret, challenge);
    console.log(`[fake-wrike] handshake with ${hookUrl}: ${ok ? "ok" : `failed (${res.status})`}`);
    return ok;
  } catch (err) {
    console.error("[fake-wrike] handshake failed:", err);
    return false;
  }
}

/** Moves a task, and tells its folder's webhooks. */
function setStatus(task: Task, status: string) {
  if (task.status === status || !statusOf(status)) return;
  const old = task.status;
  task.status = status;
  const event = {
    oldStatus: statusOf(old)?.name,
    status: statusOf(status)?.name,
    oldCustomStatusId: old,
    customStatusId: status,
    taskId: task.id,
    eventAuthorId: USER.id,
    eventType: "TaskStatusChanged",
    lastUpdatedDate: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  };
  for (const hook of hooks.values()) {
    if (hook.folder === task.folder && hook.status === "Active") void deliver(hook, [{ ...event, webhookId: hook.id }]);
  }
}

/** Posts events, signed, a while later. A 4xx but 408 and 429 suspends the
 *  webhook at once; three failures in a row do too. */
async function deliver(hook: Hook, events: object[]) {
  await new Promise((r) => setTimeout(r, 200));
  const payload = JSON.stringify(events);
  let status = 0;
  try {
    const res = await fetch(hook.hookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hook-signature": hmac(hook.secret, payload),
        "idempotency-key": randomBytes(8).toString("hex"),
      },
      body: payload,
      redirect: "manual",
    });
    status = res.status;
    console.log(`[fake-wrike] webhook ${hook.id} answered ${status}`);
  } catch (err) {
    console.error(`[fake-wrike] webhook ${hook.id} failed:`, err);
  }
  if (status >= 200 && status < 300) hook.failures = 0;
  else if (status >= 400 && status < 500 && status !== 408 && status !== 429) hook.status = "Suspended";
  else if (++hook.failures >= 3) hook.status = "Suspended";
}

function workflowJson(w: (typeof WORKFLOWS)[number]) {
  return {
    id: w.id,
    name: w.name,
    standard: !w.space,
    hidden: false,
    customStatuses: w.statuses.map((s) => ({ ...s, hidden: false, standardName: s.standard, color: "Blue" })),
  };
}

function taskJson(t: Task) {
  return {
    id: t.id,
    accountId: ACCOUNT.id,
    title: t.title,
    description: t.description,
    status: statusOf(t.status)?.group,
    customStatusId: t.status,
    permalink: permalink(t),
    scope: "WsTask",
    parentIds: [t.folder],
    hasAttachments: files.some((f) => f.task === t.id),
  };
}

const hookJson = (h: Hook) => ({
  id: h.id,
  accountId: ACCOUNT.id,
  folderId: h.folder,
  hookUrl: h.hookUrl,
  status: h.status,
});

function permalink(t: Task): string {
  return `${ORIGIN}/open.htm?id=${t.n}`;
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const problems = [
    url.searchParams.get("client_id") !== CLIENT_ID && "unknown client_id",
    !/^https?:\/\//.test(redirectUri) && "invalid redirect_uri",
    url.searchParams.get("response_type") !== "code" && "response_type must be code",
  ].filter(Boolean);
  if (problems.length > 0)
    return shell(
      "Something went wrong",
      `<div class="consent"><h1>Something went wrong</h1><p>${esc(problems.join(", "))}</p></div>`,
    );
  const code = randomBytes(12).toString("hex");
  codes.set(code, redirectUri);
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, ...(state && { state }) })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  return shell(
    "Authorize",
    `
    <div class="consent">
      <h1>Tellfix wants to access your Wrike account</h1>
      <p>Signed in as ${esc(`${USER.firstName} ${USER.lastName}`)}, account ${esc(ACCOUNT.name)}.</p>
      <p>Scope: ${esc(url.searchParams.get("scope") ?? "Default")}</p>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">Deny</a>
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
      <p>${connected ? "Has access to your Wrike account." : "Not connected."}</p>
      ${connected ? `<form method="post" action="/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
      <p>Webhooks: ${[...hooks.values()].filter((h) => h.status === "Active").length} active, ${[...hooks.values()].filter((h) => h.status === "Suspended").length} suspended</p>
      ${hooks.size > 0 ? `<form method="post" action="/apps/webhooks-suspend"><button class="button" type="submit">Suspend webhooks</button></form>` : ""}
    </div>`,
  );
}

function folderView(folder: Folder): string {
  const rows = tasks
    .filter((t) => t.folder === folder.id)
    .map(
      (t) =>
        `<a class="row" href="/open.htm?id=${t.n}"><span class="pill">${esc(statusOf(t.status)?.name ?? "")}</span> ${esc(t.title)}</a>`,
    );
  return shell(
    folder.title,
    `<h1>${esc(folder.title)}</h1><section>${rows.join("") || `<p class="empty">No tasks</p>`}</section><p><a href="/apps">Apps</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function taskView(t: Task): string {
  const folder = must(
    FOLDERS.find((f) => f.id === t.folder),
    "folder",
  );
  const status = statusOf(t.status);
  const options = workflowOf(folder)
    .statuses.map(
      (s) =>
        `<button class="button${s.id === t.status ? " plain" : ""}" name="status" value="${s.id}">${esc(s.name)}</button>`,
    )
    .join(" ");
  const attached = files
    .filter((f) => f.task === t.id)
    .map((f) =>
      f.bytes
        ? `<figure><img alt="${esc(f.name)}" src="/files/${f.id}"><figcaption>${esc(f.name)}</figcaption></figure>`
        : `<p>Attached from <a href="${esc(f.url ?? "")}">${esc(f.url ?? "")}</a></p>`,
    )
    .join("");
  // The description is what the backend sent (it escaped every value).
  return shell(
    t.title,
    `
    <div class="crumbs"><a href="/folders/${folder.id}">← ${esc(folder.title)}</a></div>
    <div class="grid">
      <main><h1>${esc(t.title)}</h1><div class="rich">${t.description}</div><h3>Attachments</h3><div data-testid="attachments">${attached || "<p>None</p>"}</div></main>
      <aside>
        <dl><dt>Folder</dt><dd data-testid="folder">${esc(folder.title)}</dd><dt>Status</dt><dd data-testid="status">${esc(status?.name ?? "")}</dd><dt>Group</dt><dd data-testid="group">${esc(status?.group ?? "")}</dd></dl>
        <form method="post" action="/open.htm?id=${t.n}">${options}</form>
      </aside>
    </div>`,
  );
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Wrike (local fake)</title><style>
    body{margin:0;font:15px system-ui,sans-serif;color:#162136;background:#f3f5f8}
    header{background:#08cf65;color:#0b2a17;padding:10px 20px;font-weight:700}header small{font-weight:400;opacity:.85}
    .wrap{padding:16px 24px;max-width:1100px;margin:0 auto}.crumbs{margin-bottom:12px}a{color:#1b62d1}
    section{background:#fff;border-radius:10px;padding:10px;max-width:640px}.row{display:block;padding:8px;border-bottom:1px solid #eee;color:inherit;text-decoration:none}
    .pill{display:inline-block;background:#e7f8ef;border-radius:8px;padding:1px 8px;font-size:12px}.empty{color:#888}
    .grid{display:grid;grid-template-columns:1fr 280px;gap:16px;background:#fff;border-radius:12px;padding:20px}main h1{font-size:22px}
    aside{border-left:1px solid #eee;padding-left:16px}.rich img,figure img{max-width:100%;border:1px solid #eee;display:block}
    dl{display:grid;grid-template-columns:60px 1fr;gap:6px}dt{color:#888}dd{margin:0}form .button{margin:4px 0}
    .consent{max-width:520px;margin:60px auto;background:#fff;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#08cf65;color:#0b2a17;border:0;border-radius:6px;padding:8px 14px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#162136;border:1px solid #ccc}.button.danger{background:#d8363a;color:#fff}
  </style></head><body><header>Wrike <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-wrike] Wrike stand-in on ${ORIGIN} (account "${ACCOUNT.name}", client id "${CLIENT_ID}", tokens last ${TOKEN_TTL}s)`,
  );
});
