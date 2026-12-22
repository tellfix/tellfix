// A stand-in for Teamwork.com, for running the Teamwork destination end to
// end without a Developer Portal app: the App Login Flow's sign-in page and
// token endpoint (a permanent token, and the installation, whose
// `apiEndPoint` is this server), the Projects API calls the integration
// makes (me, projects, task lists, tasks, complete and uncomplete, the
// presigned upload and attaching it, project webhooks), task pages to look
// at, and a way to revoke the app's access. Completing or reopening a task
// on its page sends the signed version 2 webhook (`X-Projects-Signature`) to
// the project's webhooks for that event, unless the change came through the
// API with `fireWebhook=false`.
//
//   pnpm -F @tellfix/backend fake:teamwork     # http://localhost:8809
//
// Point the backend at it with TEAMWORK_URL=http://localhost:8809,
// TEAMWORK_CLIENT_ID=fake-teamwork-client and
// TEAMWORK_CLIENT_SECRET=fake-teamwork-secret. FAKE_TEAMWORK_FREE_PLAN=1
// refuses webhooks, as a plan without them does. Everything is in memory and
// gone on restart. Dev only.

import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_TEAMWORK_PORT ?? 8809);
const CLIENT_ID = process.env.FAKE_TEAMWORK_CLIENT_ID ?? "fake-teamwork-client";
const CLIENT_SECRET = process.env.FAKE_TEAMWORK_CLIENT_SECRET ?? "fake-teamwork-secret";
const FREE_PLAN = process.env.FAKE_TEAMWORK_FREE_PLAN === "1";
const ORIGIN = `http://localhost:${PORT}`;

const USER = { id: 7001, firstName: "Demo", lastName: "User" };
const INSTALLATION = { id: 9001, name: "demo", company: "Demo Co" };
const PROJECTS = [
  { id: 3001, name: "Product", status: "active" },
  { id: 3002, name: "Archive", status: "inactive" },
];
interface List {
  id: number;
  project: number;
  name: string;
  status: "new" | "completed";
}
const LISTS: List[] = [
  { id: 4001, project: 3001, name: "Bugs", status: "new" },
  { id: 4002, project: 3001, name: "Feature requests", status: "new" },
  { id: 4003, project: 3001, name: "Shipped", status: "completed" },
];

interface Task {
  id: number;
  list: number;
  dateUpdated: string;
  name: string;
  description: string;
  status: "new" | "completed" | "reopened";
}
interface Hook {
  id: number;
  project: number;
  event: string;
  url: string;
  token: string;
  status: "ACTIVE" | "INACTIVE";
  dropped: number;
}

/** Codes not yet exchanged, with the redirect they were asked with. */
const codes = new Map<string, string>();
/** Tokens that work, until access is revoked. */
const tokens = new Set<string>();
const tasks: Task[] = [];
const pending = new Map<string, { name: string; size: number; bytes?: Buffer }>();
const files: { task: number; name: string; bytes: Buffer }[] = [];
const hooks = new Map<number, Hook>();
let nextTask = 6001;
let nextHook = 8001;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-teamwork]", err);
    send(res, 500, { MESSAGE: "fake teamwork fell over" });
  });
});

const v3error = (res: ServerResponse, status: number, detail: string) =>
  send(res, status, { errors: [{ id: "", code: "", title: detail, detail }] });

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-teamwork] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/app/tasklists/${LISTS[0]?.id}`);
  if (method === "GET" && p === "/launchpad/login") return page(res, login(url));
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/revoke") {
    // Revoking the app ends its tokens. Its webhooks stay.
    tokens.clear();
    return redirect(res, "/apps");
  }
  if (method === "POST" && p === "/apps/webhooks-off") {
    // As Teamwork does to a webhook that drops three events.
    for (const hook of hooks.values()) hook.status = "INACTIVE";
    return redirect(res, "/apps");
  }
  const listPage = /^\/app\/tasklists\/(\d+)$/.exec(p);
  if (method === "GET" && listPage) {
    const list = LISTS.find((l) => l.id === Number(listPage[1]));
    return list ? page(res, listView(list)) : send(res, 404, { MESSAGE: "Not found" });
  }
  const taskPage = /^\/app\/tasks\/(\d+)$/.exec(p);
  if (taskPage) {
    const task = tasks.find((t) => t.id === Number(taskPage[1]));
    if (!task) return send(res, 404, { MESSAGE: "Not found" });
    if (method === "POST") {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      setDone(task, form.get("action") === "complete", true);
      return redirect(res, `/app/tasks/${task.id}`);
    }
    return page(res, taskView(task));
  }
  const file = /^\/files\/(\d+)$/.exec(p);
  if (method === "GET" && file) {
    const found = files[Number(file[1])];
    if (!found) return send(res, 404, { MESSAGE: "Not found" });
    res.writeHead(200, { "content-type": found.name.endsWith(".png") ? "image/png" : "application/octet-stream" });
    return res.end(found.bytes);
  }
  // The presigned upload: no token, the signature in the URL.
  const up = /^\/upload\/(tf_[a-z0-9-]+)$/.exec(p);
  if (method === "PUT" && up) {
    const slot = pending.get(up[1] ?? "");
    if (!slot || url.searchParams.get("X-Amz-Signature") !== "fake" || req.headers["x-amz-acl"] !== "public-read")
      return send(res, 403, { error: "AccessDenied" });
    const bytes = await body(req);
    if (bytes.length !== slot.size) return send(res, 403, { error: "SignatureDoesNotMatch" });
    slot.bytes = bytes;
    res.writeHead(200);
    return res.end();
  }
  if (method === "POST" && p === "/launchpad/v1/token.json") return token(req, res);

  const auth = req.headers.authorization ?? "";
  const bearer = /^bearer /i.test(auth) ? auth.slice("bearer ".length) : "";
  if (!tokens.has(bearer)) return send(res, 401, { MESSAGE: "Invalid token" });
  const raw = method === "GET" || method === "DELETE" ? "" : (await body(req)).toString("utf8");
  const json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

  if (method === "GET" && p === "/projects/api/v3/me.json")
    return send(res, 200, { person: { ...USER, email: "demo@teamwork.test", installationId: INSTALLATION.id } });
  if (method === "GET" && p === "/projects/api/v3/projects.json") {
    return send(res, 200, { projects: PROJECTS, meta: { page: { pageOffset: 0, pageSize: 500, hasMore: false } } });
  }
  const lists = /^\/projects\/api\/v3\/projects\/(\d+)\/tasklists\.json$/.exec(p);
  if (method === "GET" && lists) {
    const project = PROJECTS.find((x) => x.id === Number(lists[1]));
    if (!project) return v3error(res, 404, "Project not found");
    const rows = LISTS.filter((l) => l.project === project.id).map((l) => ({
      id: l.id,
      name: l.name,
      status: l.status,
      projectId: l.project,
    }));
    return send(res, 200, { tasklists: rows, meta: { page: { pageOffset: 0, pageSize: 500, hasMore: false } } });
  }
  const changed = /^\/projects\/api\/v3\/projects\/(\d+)\/tasks\.json$/.exec(p);
  if (method === "GET" && changed) {
    const lists = LISTS.filter((list) => list.project === Number(changed[1]));
    const since = Date.parse(url.searchParams.get("updatedAfter") ?? "");
    const rows = tasks.filter(
      (task) => lists.some((list) => list.id === task.list) && Date.parse(task.dateUpdated) > since,
    );
    return send(res, 200, { tasks: rows.map(taskJson), meta: { page: { hasMore: false } } });
  }
  const create = /^\/projects\/api\/v3\/tasklists\/(\d+)\/tasks\.json$/.exec(p);
  if (method === "POST" && create) {
    const list = LISTS.find((l) => l.id === Number(create[1]));
    if (!list) return v3error(res, 404, "Task list not found");
    const t = (json.task ?? {}) as Record<string, string>;
    if (!t.name) return v3error(res, 400, "name is required");
    const task: Task = {
      id: nextTask++,
      list: list.id,
      dateUpdated: new Date().toISOString(),
      name: t.name,
      description: t.description ?? "",
      status: "new",
    };
    tasks.unshift(task);
    return send(res, 201, { task: taskJson(task) });
  }
  const one = /^\/projects\/api\/v3\/tasks\/(\d+)\.json$/.exec(p);
  if (method === "GET" && one) {
    const task = tasks.find((t) => t.id === Number(one[1]));
    return task ? send(res, 200, { task: taskJson(task) }) : v3error(res, 404, "Task not found");
  }
  const done = /^\/tasks\/(\d+)\/(complete|uncomplete)\.json$/.exec(p);
  if (method === "PUT" && done) {
    const task = tasks.find((t) => t.id === Number(done[1]));
    if (!task) return send(res, 404, { MESSAGE: "Task not found" });
    setDone(task, done[2] === "complete", url.searchParams.get("fireWebhook") !== "false");
    return send(res, 200, { STATUS: "OK" });
  }
  if (method === "GET" && p === "/projects/api/v1/pendingfiles/presignedurl.json") {
    const name = url.searchParams.get("fileName") ?? "";
    const size = Number(url.searchParams.get("fileSize"));
    if (!name || !Number.isFinite(size) || size <= 0)
      return send(res, 400, { MESSAGE: "fileName and fileSize are required" });
    const ref = `tf_${randomBytes(8).toString("hex")}`;
    pending.set(ref, { name, size });
    return send(res, 200, {
      ref,
      url: `${ORIGIN}/upload/${ref}?X-Amz-Expires=600&X-Amz-SignedHeaders=content-length%3Bhost%3Bx-amz-acl&X-Amz-Signature=fake`,
    });
  }
  const attach = /^\/tasks\/(\d+)\/files\.json$/.exec(p);
  if (method === "POST" && attach) {
    const task = tasks.find((t) => t.id === Number(attach[1]));
    if (!task) return send(res, 404, { MESSAGE: "Task not found" });
    // A comma-separated string, as Teamwork's v1 takes lists.
    const listed = (json.task as { pendingFileAttachments?: unknown } | undefined)?.pendingFileAttachments;
    if (listed !== undefined && typeof listed !== "string")
      return send(res, 400, { MESSAGE: "pendingFileAttachments must be a string" });
    const refs = (listed ?? "").split(",").filter(Boolean);
    const ids: string[] = [];
    for (const ref of refs) {
      const slot = pending.get(ref);
      if (!slot?.bytes) return send(res, 400, { MESSAGE: `Pending file ${ref} was not uploaded` });
      pending.delete(ref);
      files.push({ task: task.id, name: slot.name, bytes: slot.bytes });
      ids.push(String(files.length - 1));
    }
    return send(res, 201, { affectedTaskIds: String(task.id), assignedFileIds: ids, STATUS: "OK" });
  }
  const projectHooks = /^\/projects\/(\d+)\/webhooks$/.exec(p);
  if (method === "POST" && projectHooks) {
    if (FREE_PLAN) return send(res, 403, { MESSAGE: "Webhooks are only available on paid plans" });
    const w = (json.webhook ?? {}) as Record<string, string>;
    if (!w.event || !w.url || !/^https?:\/\//.test(w.url))
      return send(res, 400, { MESSAGE: "A valid event and url are required" });
    const hook: Hook = {
      id: nextHook++,
      project: Number(projectHooks[1]),
      event: w.event,
      url: w.url,
      token: w.version === "2" ? (w.token ?? "") : "",
      status: "ACTIVE",
      dropped: 0,
    };
    hooks.set(hook.id, hook);
    return send(res, 200, { id: String(hook.id), STATUS: "OK" });
  }
  const hook = /^\/webhooks\/(\d+)(\/resume)?\.json$/.exec(p);
  if (hook) {
    const found = hooks.get(Number(hook[1]));
    if (!found) return send(res, 404, { MESSAGE: "Webhook not found" });
    if (method === "GET" && !hook[2])
      return send(res, 200, {
        webhook: { id: String(found.id), event: found.event, status: found.status, url: found.url, validated: "1" },
        STATUS: "OK",
      });
    if (method === "PUT" && hook[2]) {
      found.status = "ACTIVE";
      found.dropped = 0;
      return send(res, 200, { STATUS: "OK" });
    }
    if (method === "DELETE" && !hook[2]) {
      hooks.delete(found.id);
      return send(res, 200, { STATUS: "OK" });
    }
  }
  return send(res, 404, { MESSAGE: `No route for ${method} ${p}` });
}

/** The token endpoint: JSON in, a code once (with the redirect it was asked
 *  with), a permanent token and the installation out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  let b: Record<string, string>;
  try {
    b = JSON.parse((await body(req)).toString("utf8")) as Record<string, string>;
  } catch {
    return send(res, 400, { message: "The token data sent is invalid", status: "Invalid Request" });
  }
  if (b.client_id !== CLIENT_ID) return send(res, 401, { errors: ["client_id is invalid"] });
  if (b.client_secret !== CLIENT_SECRET) return send(res, 401, { errors: ["client_secret is invalid"] });
  const asked = codes.get(b.code ?? "");
  codes.delete(b.code ?? "");
  if (!asked)
    return send(res, 401, { message: "The token provided is invalid or has expired", status: "Invalid Token" });
  if (asked !== b.redirect_uri)
    return send(res, 401, { errors: ["provided redirect_uri does not match the one in token"] });
  const access = `fake-tw-${randomBytes(16).toString("hex")}`;
  tokens.add(access);
  return send(res, 200, {
    access_token: access,
    installation: {
      apiEndPoint: `${ORIGIN}/`,
      company: { id: 1, logo: "", name: INSTALLATION.company },
      id: INSTALLATION.id,
      logo: "",
      name: INSTALLATION.name,
      region: "US",
      url: `${ORIGIN}/`,
    },
    status: "ok",
  });
}

const hmac = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("hex");

/** Completes or reopens a task, and tells the project's webhooks for that event. */
function setDone(task: Task, done: boolean, fire: boolean) {
  const was = task.status === "completed";
  if (was === done) return;
  task.dateUpdated = new Date().toISOString();
  task.status = done ? "completed" : "reopened";
  if (!fire) return;
  const project = LISTS.find((l) => l.id === task.list)?.project;
  const event = done ? "TASK.COMPLETED" : "TASK.REOPENED";
  for (const hook of hooks.values()) {
    if (hook.project === project && hook.event === event && hook.status === "ACTIVE") void deliver(hook, task);
  }
}

/** Posts the event a moment later, signed when the webhook has a token. Only
 *  a 200 is delivered; Teamwork drops an event after three tries and turns
 *  off a webhook that drops three. This fake tries once. */
async function deliver(hook: Hook, task: Task) {
  await new Promise((r) => setTimeout(r, 200));
  const payload = JSON.stringify({
    eventCreator: { id: USER.id, firstName: USER.firstName, lastName: USER.lastName, avatar: "" },
    task: { ...taskJson(task), projectId: hook.project },
  });
  let status = 0;
  try {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "projects-webhooks/fake",
        "x-projects-event": hook.event,
        "x-projects-delivery": crypto.randomUUID(),
        ...(hook.token && { "x-projects-signature": hmac(hook.token, payload) }),
      },
      body: payload,
      redirect: "manual",
    });
    status = res.status;
    console.log(`[fake-teamwork] webhook ${hook.id} answered ${status}`);
  } catch (err) {
    console.error(`[fake-teamwork] webhook ${hook.id} failed:`, err);
  }
  if (status !== 200 && ++hook.dropped >= 3) hook.status = "INACTIVE";
}

function taskJson(t: Task) {
  return {
    id: t.id,
    dateUpdated: t.dateUpdated,
    name: t.name,
    description: t.description,
    descriptionContentType: "HTML",
    status: t.status,
    tasklistId: t.list,
    completedAt: t.status === "completed" ? new Date().toISOString() : null,
  };
}

// Pages

function login(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const problems = [
    url.searchParams.get("client_id") !== CLIENT_ID && "unknown client_id",
    !/^https?:\/\//.test(redirectUri) && "invalid redirect_uri",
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
    "Log in",
    `
    <div class="consent">
      <h1>Tellfix would like to access your Teamwork.com account</h1>
      <p>Signed in as ${esc(`${USER.firstName} ${USER.lastName}`)} on the site ${esc(INSTALLATION.company)} (${esc(ORIGIN)}).</p>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Authorize</a>
      </div>
    </div>`,
  );
}

function appsPage(): string {
  const connected = tokens.size > 0;
  const all = [...hooks.values()];
  return shell(
    "Apps",
    `
    <div class="consent">
      <h1>Tellfix</h1>
      <p>${connected ? "Has access to your Teamwork.com site." : "Not connected."}</p>
      ${connected ? `<form method="post" action="/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
      <p>Webhooks: ${all.filter((h) => h.status === "ACTIVE").length} active, ${all.filter((h) => h.status !== "ACTIVE").length} inactive</p>
      ${all.length > 0 ? `<form method="post" action="/apps/webhooks-off"><button class="button" type="submit">Turn off webhooks</button></form>` : ""}
      <ul>${all.map((h) => `<li>${esc(h.event)}${h.token ? " (signed)" : ""}</li>`).join("")}</ul>
    </div>`,
  );
}

function listView(list: List): string {
  const rows = tasks
    .filter((t) => t.list === list.id)
    .map(
      (t) => `<a class="row" href="/app/tasks/${t.id}"><span class="pill">${esc(t.status)}</span> ${esc(t.name)}</a>`,
    );
  return shell(
    list.name,
    `<h1>${esc(list.name)}</h1><section>${rows.join("") || `<p class="empty">No tasks</p>`}</section><p><a href="/apps">Apps</a></p>`,
  );
}

function taskView(t: Task): string {
  const list = LISTS.find((l) => l.id === t.list);
  const attached = files
    .map((f, i) => ({ ...f, i }))
    .filter((f) => f.task === t.id)
    .map(
      (f) => `<figure><img alt="${esc(f.name)}" src="/files/${f.i}"><figcaption>${esc(f.name)}</figcaption></figure>`,
    )
    .join("");
  const action =
    t.status === "completed"
      ? `<button class="button plain" name="action" value="reopen">Reopen task</button>`
      : `<button class="button" name="action" value="complete">Complete task</button>`;
  // The description is what the backend sent (it escaped every value).
  return shell(
    t.name,
    `
    <div class="crumbs"><a href="/app/tasklists/${list?.id}">← ${esc(list?.name ?? "")}</a></div>
    <div class="grid">
      <main><h1>${esc(t.name)}</h1><div class="rich">${t.description}</div><h3>Files</h3><div data-testid="files">${attached || "<p>None</p>"}</div></main>
      <aside>
        <dl><dt>List</dt><dd data-testid="tasklist">${esc(list?.name ?? "")}</dd><dt>Status</dt><dd data-testid="status">${esc(t.status)}</dd></dl>
        <form method="post" action="/app/tasks/${t.id}">${action}</form>
      </aside>
    </div>`,
  );
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Teamwork.com (local fake)</title><style>
    body{margin:0;font:15px system-ui,sans-serif;color:#1d1c39;background:#f5f5f9}
    header{background:#ff22b1;color:#fff;padding:10px 20px;font-weight:700}header small{font-weight:400;opacity:.85}
    .wrap{padding:16px 24px;max-width:1100px;margin:0 auto}.crumbs{margin-bottom:12px}a{color:#4461d7}
    section{background:#fff;border-radius:10px;padding:10px;max-width:640px}.row{display:block;padding:8px;border-bottom:1px solid #eee;color:inherit;text-decoration:none}
    .pill{display:inline-block;background:#ffe3f5;border-radius:8px;padding:1px 8px;font-size:12px}.empty{color:#888}
    .grid{display:grid;grid-template-columns:1fr 260px;gap:16px;background:#fff;border-radius:12px;padding:20px}main h1{font-size:22px}
    aside{border-left:1px solid #eee;padding-left:16px}.rich img,figure img{max-width:100%;border:1px solid #eee;display:block}
    dl{display:grid;grid-template-columns:60px 1fr;gap:6px}dt{color:#888}dd{margin:0}form .button{margin:4px 0}
    .consent{max-width:520px;margin:60px auto;background:#fff;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#ff22b1;color:#fff;border:0;border-radius:6px;padding:8px 14px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#1d1c39;border:1px solid #ccc}.button.danger{background:#d8363a;color:#fff}
  </style></head><body><header>Teamwork.com <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-teamwork] Teamwork.com stand-in on ${ORIGIN} (site "${INSTALLATION.company}", client id "${CLIENT_ID}"${FREE_PLAN ? ", free plan: no webhooks" : ""})`,
  );
});
