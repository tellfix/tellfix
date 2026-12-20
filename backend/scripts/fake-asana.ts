// A stand-in for Asana, for running the Asana destination end to end without
// a real Asana app: the authorize page and token endpoint (PKCE, expiring
// access tokens, refresh tokens), the REST calls the integration makes, a
// project page and task pages to look at, project webhooks (made through
// Asana's X-Hook-Secret handshake, events signed as Asana signs them), and a
// way to revoke the app's access. Marking a task complete or incomplete on
// its page sends the event Asana would, to its project's webhooks.
//
//   pnpm -F @tellfix/backend fake:asana     # http://localhost:8802
//
// Point the backend at it with ASANA_URL=http://localhost:8802 (it serves the
// authorize page, the token endpoint, the API under /api/1.0 and the task
// pages), ASANA_CLIENT_ID=fake-asana-client and ASANA_CLIENT_SECRET=
// fake-asana-secret. FAKE_ASANA_TOKEN_TTL sets how many seconds an access
// token lasts (3600 by default; under a minute makes every call refresh).
// Everything is in memory and gone on restart. Dev only.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_ASANA_PORT ?? 8802);
const CLIENT_ID = process.env.FAKE_ASANA_CLIENT_ID ?? "fake-asana-client";
const CLIENT_SECRET = process.env.FAKE_ASANA_CLIENT_SECRET ?? "fake-asana-secret";
const TOKEN_TTL = Number(process.env.FAKE_ASANA_TOKEN_TTL ?? 3600);
const ORIGIN = `http://localhost:${PORT}`;

const USER = { gid: "1200000000000001", name: "Demo User", email: "demo@asana.test" };
const WORKSPACE = { gid: "1200000000000010", name: "Demo workspace" };
const PROJECTS = [
  { gid: "1200000000000100", name: "Website", archived: false },
  { gid: "1200000000000200", name: "Mobile app", archived: false },
  { gid: "1200000000000300", name: "Old launch", archived: true },
];
const SECTIONS: Record<string, Array<{ gid: string; name: string }>> = {
  "1200000000000100": [
    { gid: "1200000000000101", name: "Bugs" },
    { gid: "1200000000000102", name: "Feature requests" },
  ],
  "1200000000000200": [{ gid: "1200000000000201", name: "Untitled section" }],
};

interface Task {
  gid: string;
  name: string;
  project: string;
  section?: string;
  completed: boolean;
  html_notes?: string;
  notes?: string;
  attachments: string[];
}

interface StoredFile {
  gid: string;
  name: string;
  contentType: string;
  bytes: Buffer;
}

interface Hook {
  gid: string;
  resource: string;
  target: string;
  secret: string;
}

/** Codes not yet exchanged, with the PKCE challenge and redirect they were asked with. */
const codes = new Map<string, { challenge: string; redirectUri: string }>();
/** Access tokens that work, and until when (epoch ms). */
const access = new Map<string, number>();
/** Refresh tokens that work: Asana's last until the grant is revoked. */
const refreshes = new Set<string>();
const tasks: Task[] = [];
const files = new Map<string, StoredFile>();
const hooks = new Map<string, Hook>();
let nextGid = 1200000000100000;
const gid = () => String(nextGid++);

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-asana]", err);
    send(res, 500, { errors: [{ message: "Server Error", phrase: "fake asana fell over" }] });
  });
});

function error(res: ServerResponse, status: number, message: string) {
  send(res, status, { errors: [{ message }] });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-asana] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/0/${PROJECTS[0]?.gid ?? ""}`);
  if (method === "GET" && p === "/-/oauth_authorize") return page(res, authorize(url));
  if (method === "POST" && p === "/-/oauth_token") return token(req, res);
  if (method === "GET" && p === "/apps") return page(res, appsPage());
  if (method === "POST" && p === "/apps/revoke") {
    // Revoking the grant ends its tokens, and Asana removes the webhooks
    // made with a token that is deactivated or deleted.
    access.clear();
    refreshes.clear();
    hooks.clear();
    return redirect(res, "/apps");
  }
  const projectPage = /^\/0\/(\d+)$/.exec(p);
  if (method === "GET" && projectPage) {
    const project = PROJECTS.find((x) => x.gid === projectPage[1]);
    return project ? page(res, projectView(project)) : error(res, 404, "Not found");
  }
  const taskPage = /^\/1\/\d+\/task\/(\d+)(\/complete)?$/.exec(p);
  if (taskPage) {
    const task = tasks.find((t) => t.gid === taskPage[1]);
    if (!task) return error(res, 404, "Task not found");
    if (method === "POST" && taskPage[2]) {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      complete(task, form.get("completed") === "true");
      return redirect(res, taskUrl(task));
    }
    return page(res, taskView(task));
  }
  const file = /^\/files\/(\d+)$/.exec(p);
  if (method === "GET" && file) {
    const found = files.get(file[1] ?? "");
    if (!found) return error(res, 404, "File not found");
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (!p.startsWith("/api/1.0/")) return error(res, 404, `No route for ${p}`);
  const auth = req.headers.authorization ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  const until = access.get(bearer);
  if (until === undefined || until < Date.now()) return error(res, 401, "Not Authorized");
  const a = p.slice("/api/1.0".length);
  const list = (data: unknown[]) => send(res, 200, { data, next_page: null });
  const json = async () =>
    (JSON.parse((await body(req)).toString("utf8")) as { data?: Record<string, unknown> }).data ?? {};

  if (method === "GET" && a === "/users/me") return send(res, 200, { data: USER });
  if (method === "GET" && a === "/workspaces") return list([WORKSPACE]);
  if (method === "GET" && a === `/workspaces/${WORKSPACE.gid}/projects`) {
    const archived = url.searchParams.get("archived");
    return list(PROJECTS.filter((x) => archived === null || String(x.archived) === archived));
  }
  const project = /^\/projects\/(\d+)(\/sections)?$/.exec(a);
  if (method === "GET" && project) {
    const found = PROJECTS.find((x) => x.gid === project[1]);
    if (!found) return error(res, 404, `project: Unknown object: ${project[1]}`);
    if (project[2]) return list(SECTIONS[found.gid] ?? []);
    return send(res, 200, { data: { ...found, workspace: { gid: WORKSPACE.gid } } });
  }
  if (method === "POST" && a === "/tasks") {
    const b = await json();
    const projects = Array.isArray(b.projects) ? b.projects.map(String) : [];
    const into = PROJECTS.find((x) => x.gid === projects[0]);
    if (!into) return error(res, 400, "projects: Not a valid project");
    const html = typeof b.html_notes === "string" ? b.html_notes : undefined;
    // Asana's rule: one <body>, and only its tags.
    if (
      html !== undefined &&
      (!html.startsWith("<body>") || !html.endsWith("</body>") || /<(p|br|table|div|span)\b/.test(html))
    ) {
      return error(res, 400, "html_notes: XML is invalid");
    }
    const task: Task = {
      gid: gid(),
      name: typeof b.name === "string" ? b.name : "",
      project: into.gid,
      completed: false,
      ...(html !== undefined && { html_notes: html }),
      ...(typeof b.notes === "string" && { notes: b.notes }),
      attachments: [],
    };
    tasks.unshift(task);
    return send(res, 201, {
      data: { gid: task.gid, resource_type: "task", permalink_url: `${ORIGIN}${taskUrl(task)}` },
    });
  }
  const addTask = /^\/sections\/(\d+)\/addTask$/.exec(a);
  if (method === "POST" && addTask) {
    const b = await json();
    const task = tasks.find((t) => t.gid === b.task);
    if (!task) return error(res, 400, "task: Not a valid task");
    if (!(SECTIONS[task.project] ?? []).some((s) => s.gid === addTask[1]))
      return error(res, 404, `section: Unknown object: ${addTask[1]}`);
    task.section = addTask[1];
    return send(res, 200, { data: {} });
  }
  if (method === "POST" && a === "/attachments") return upload(req, res);
  const one = /^\/tasks\/(\d+)$/.exec(a);
  if (one) {
    const task = tasks.find((t) => t.gid === one[1]);
    if (!task) return error(res, 404, `task: Unknown object: ${one[1]}`);
    if (method === "PUT") {
      const b = await json();
      if (typeof b.html_notes === "string") task.html_notes = b.html_notes;
      if (typeof b.notes === "string") task.notes = b.notes;
      // A change made through the API is told to the webhooks too, as Asana does.
      if (typeof b.completed === "boolean") complete(task, b.completed);
    }
    return send(res, 200, { data: { gid: task.gid, name: task.name, completed: task.completed } });
  }
  if (method === "POST" && a === "/webhooks") {
    const b = await json();
    const resource = String(b.resource ?? "");
    const target = String(b.target ?? "");
    if (!PROJECTS.some((x) => x.gid === resource) && !tasks.some((t) => t.gid === resource))
      return error(res, 400, "resource: Not a valid object");
    // The handshake: a POST to the target with a secret it has to send back.
    const secret = randomBytes(32).toString("hex");
    let echoed: string | null = null;
    try {
      const shake = await fetch(target, { method: "POST", headers: { "x-hook-secret": secret } });
      echoed = shake.ok ? shake.headers.get("x-hook-secret") : null;
    } catch {
      // Unreachable.
    }
    if (echoed !== secret) return error(res, 400, "The remote server did not respond with the handshake secret.");
    const hook: Hook = { gid: gid(), resource, target, secret };
    hooks.set(hook.gid, hook);
    // A heartbeat right away, as Asana sends.
    void deliver(hook, []);
    return send(res, 201, {
      data: { gid: hook.gid, active: true, target, resource: { gid: resource } },
      "X-Hook-Secret": secret,
    });
  }
  if (method === "GET" && a === "/webhooks") {
    return list(
      [...hooks.values()].map((h) => ({ gid: h.gid, target: h.target, active: true, resource: { gid: h.resource } })),
    );
  }
  const hook = /^\/webhooks\/(\d+)$/.exec(a);
  if (hook && method === "DELETE")
    return hooks.delete(hook[1] ?? "") ? send(res, 200, { data: {} }) : error(res, 404, "webhook: Unknown object");
  return error(res, 404, `No route for ${method} ${a}`);
}

/** The token endpoint: a form in, a code once (with its PKCE verifier) or a
 *  refresh token, a new access token out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  const b = Object.fromEntries(new URLSearchParams((await body(req)).toString("utf8")));
  if (b.client_id !== CLIENT_ID || b.client_secret !== CLIENT_SECRET) {
    return send(res, 401, { error: "invalid_client", error_description: "The client is not valid." });
  }
  if (b.grant_type === "authorization_code") {
    const asked = codes.get(b.code ?? "");
    codes.delete(b.code ?? "");
    const challenge = createHash("sha256")
      .update(b.code_verifier ?? "")
      .digest("base64url");
    if (!asked || asked.challenge !== challenge || asked.redirectUri !== b.redirect_uri) {
      return send(res, 400, { error: "invalid_grant", error_description: "The code is invalid." });
    }
    const refreshToken = `fake-asana-rt-${randomBytes(12).toString("hex")}`;
    refreshes.add(refreshToken);
    return send(res, 200, { ...issue(), refresh_token: refreshToken });
  }
  if (b.grant_type === "refresh_token") {
    if (!b.redirect_uri)
      return send(res, 400, { error: "invalid_request", error_description: "redirect_uri is required." });
    if (!refreshes.has(b.refresh_token ?? "")) {
      return send(res, 400, {
        error: "invalid_grant",
        error_description: "The refresh token is invalid or has been revoked.",
      });
    }
    return send(res, 200, issue());
  }
  return send(res, 400, { error: "unsupported_grant_type" });
}

function issue() {
  const accessToken = `fake-asana-at-${randomBytes(12).toString("hex")}`;
  access.set(accessToken, Date.now() + TOKEN_TTL * 1000);
  return {
    access_token: accessToken,
    expires_in: TOKEN_TTL,
    token_type: "bearer",
    data: { id: Number(USER.gid), gid: USER.gid, name: USER.name, email: USER.email },
  };
}

/** Multipart `parent` and `file`, one file per request. */
async function upload(req: IncomingMessage, res: ServerResponse) {
  const raw = await body(req);
  const form = await new Request(ORIGIN, {
    method: "POST",
    headers: { "content-type": req.headers["content-type"] ?? "" },
    body: new Uint8Array(raw),
  }).formData();
  const task = tasks.find((t) => t.gid === form.get("parent"));
  const value = form.get("file");
  if (!task) return error(res, 400, "parent: Not a valid task");
  if (!value || typeof value === "string") return error(res, 400, "file: Missing input");
  const stored: StoredFile = {
    gid: gid(),
    name: value.name,
    contentType: value.type || "application/octet-stream",
    bytes: Buffer.from(await value.arrayBuffer()),
  };
  files.set(stored.gid, stored);
  task.attachments.push(stored.gid);
  return send(res, 200, {
    data: { gid: stored.gid, name: stored.name, resource_subtype: "asana", permanent_url: fileUrl(stored) },
  });
}

/** Marks a task complete or not, and tells its project's webhooks. */
function complete(task: Task, completed: boolean) {
  if (task.completed === completed) return;
  task.completed = completed;
  const event = {
    user: { gid: USER.gid, resource_type: "user" },
    created_at: new Date().toISOString(),
    action: "changed",
    resource: { gid: task.gid, resource_type: "task", resource_subtype: "default_task" },
    parent: null,
    change: { field: "completed", action: "changed" },
  };
  for (const hook of hooks.values()) {
    if (hook.resource === task.project || hook.resource === task.gid) void deliver(hook, [event]);
  }
}

/** Sends events (none: a heartbeat), signed as Asana signs them: the hex
 *  HMAC-SHA256 of the body, keyed with the handshake's secret. A while
 *  later, as Asana's deliveries are. */
async function deliver(hook: Hook, events: unknown[]) {
  await new Promise((r) => setTimeout(r, 200));
  const raw = JSON.stringify({ events });
  const signature = createHmac("sha256", hook.secret).update(raw).digest("hex");
  try {
    const res = await fetch(hook.target, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hook-signature": signature },
      body: raw,
    });
    console.log(`[fake-asana] webhook ${hook.target} answered ${res.status}`);
    // A 410 tells Asana to delete the webhook.
    if (res.status === 410) hooks.delete(hook.gid);
  } catch (err) {
    console.error(`[fake-asana] webhook ${hook.target} failed:`, err);
  }
}

function taskUrl(t: Task): string {
  return `/1/${WORKSPACE.gid}/task/${t.gid}`;
}

function fileUrl(f: StoredFile): string {
  return `${ORIGIN}/files/${f.gid}`;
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
    url.searchParams.get("code_challenge_method") !== "S256" && "code_challenge_method must be S256",
    !challenge && "missing code_challenge",
    !state && "missing state",
    scopes.includes("default") && "asks for Full permissions",
    !scopes.includes("tasks:write") && "scope needs tasks:write",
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
    "Grant permission",
    `
    <div class="consent">
      <h1>Tellfix would like to access your Asana account</h1>
      <p>Signed in as ${esc(USER.name)}. Tellfix will be able to:</p>
      <ul>${scopes.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied", error_description: "The user denied the request." })}">Deny</a>
        <a class="button" href="${back({ code })}">Allow</a>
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
      <p>${connected ? "Has access to your Asana account." : "Not connected."}</p>
      ${connected ? `<form method="post" action="/apps/revoke"><button class="button danger" type="submit">Revoke access</button></form>` : ""}
      <p>Webhooks: ${hooks.size}</p>
    </div>`,
  );
}

function projectView(project: { gid: string; name: string }): string {
  const sections = SECTIONS[project.gid] ?? [];
  const row = (t: Task) =>
    `<a class="row${t.completed ? " done" : ""}" href="${taskUrl(t)}">${t.completed ? "✓ " : ""}${esc(t.name)}</a>`;
  const ours = tasks.filter((t) => t.project === project.gid);
  const columns = [
    ...sections.map(
      (s) =>
        `<section><h3>${esc(s.name)}</h3>${
          ours
            .filter((t) => t.section === s.gid)
            .map(row)
            .join("") || `<p class="empty">No tasks</p>`
        }</section>`,
    ),
    `<section><h3>No section</h3>${
      ours
        .filter((t) => !t.section)
        .map(row)
        .join("") || `<p class="empty">No tasks</p>`
    }</section>`,
  ];
  return shell(
    project.name,
    `<h1>${esc(project.name)}</h1><div class="board">${columns.join("")}</div><p><a href="/apps">Apps</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function taskView(t: Task): string {
  const project = PROJECTS.find((x) => x.gid === t.project) ?? { gid: t.project, name: "Project" };
  const section = (SECTIONS[t.project] ?? []).find((s) => s.gid === t.section);
  const attached = t.attachments.flatMap((id) => {
    const f = files.get(id);
    return f ? [`<a href="${esc(fileUrl(f))}">📎 ${esc(f.name)}</a>`] : [];
  });
  return shell(
    t.name,
    `
    <div class="crumbs"><a href="/0/${project.gid}">← ${esc(project.name)}</a></div>
    <div class="grid">
      <main><h1>${esc(t.name)}</h1><div class="rich">${t.html_notes !== undefined ? rich(t.html_notes) : esc(t.notes ?? "")}</div></main>
      <aside>
        <dl><dt>Section</dt><dd data-testid="section">${esc(section?.name ?? "None")}</dd><dt>Status</dt><dd data-testid="completed">${t.completed ? "Completed" : "Incomplete"}</dd></dl>
        <form method="post" action="${taskUrl(t)}/complete"><button class="button" name="completed" value="${t.completed ? "false" : "true"}">${t.completed ? "Mark incomplete" : "Mark complete"}</button></form>
        <h2>Attachments (${attached.length})</h2>${attached.join("<br>")}
      </aside>
    </div>`,
  );
}

/** A description as Asana shows it: the backend's tags (it escaped every
 *  value), inline images by their attachment gid, line breaks as written. */
function rich(html: string): string {
  return html.replace(/^<body>|<\/body>$/g, "").replace(/<img data-asana-gid="(\d+)"\/>/g, (_m, id: string) => {
    const f = files.get(id);
    return f ? `<img alt="${esc(f.name)}" src="${esc(fileUrl(f))}">` : "";
  });
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Asana (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#1e1f21;background:#fff}
    header{background:#f06a6a;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.9}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}a{color:#4573d2}
    .board{display:flex;gap:12px;align-items:flex-start}section{background:#f6f6f6;border-radius:8px;padding:8px;width:260px}
    section h3{font-size:14px;margin:4px 6px 8px}.row{display:block;background:#fff;padding:8px;border-radius:6px;margin-bottom:6px;color:inherit;text-decoration:none;border:1px solid #e8e8e8}
    .row.done{color:#6d6e6f}.empty{color:#6d6e6f;margin:4px 6px}
    .grid{display:grid;grid-template-columns:1fr 280px;gap:16px}main h1{font-size:22px}aside{border-left:1px solid #e8e8e8;padding-left:16px}
    h2{font-size:12px;text-transform:uppercase;color:#6d6e6f}.rich{white-space:pre-wrap}.rich img{max-width:100%;border:1px solid #e8e8e8;display:block}
    .rich ul{white-space:normal}dl{display:grid;grid-template-columns:70px 1fr;gap:6px}dt{color:#6d6e6f}dd{margin:0}
    .consent{max-width:520px;margin:60px auto;border:1px solid #e8e8e8;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#4573d2;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#1e1f21;border:1px solid #e8e8e8}.button.danger{background:#c92f54}
  </style></head><body><header>Asana <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-asana] Asana stand-in on ${ORIGIN} (workspace "${WORKSPACE.name}", client id "${CLIENT_ID}", tokens last ${TOKEN_TTL}s)`,
  );
});
