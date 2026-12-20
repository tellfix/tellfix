// A stand-in for GitLab, for running the GitLab destination end to end without
// a real account or OAuth app: the sign-in screen, the token endpoint, the
// REST calls the integration makes (user, projects, uploads, issues, project
// hooks), each issue's page with its uploaded screenshot, and a page listing
// the issues filed, with Close and Reopen buttons that send the hook event
// GitLab would to every hook on the project.
//
//   pnpm -F @tellfix/backend fake:gitlab     # http://localhost:8793
//
// Point the backend at it with GITLAB_URL=http://localhost:8793,
// GITLAB_CLIENT_ID=fake-client-id and GITLAB_CLIENT_SECRET=fake-client-secret
// to sign in as @ana. The token `fake-glpat` connects it as a server of your
// own (as @tellfix_bot), which takes WEBHOOKS_ALLOW_PRIVATE_URLS=true, since
// it is on localhost. Everything is in memory and gone on restart. Dev only.

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_GITLAB_PORT ?? 8793);
const BASE = `http://localhost:${PORT}`;
const CLIENT_ID = process.env.FAKE_GITLAB_CLIENT_ID ?? "fake-client-id";
const CLIENT_SECRET = process.env.FAKE_GITLAB_CLIENT_SECRET ?? "fake-client-secret";
const PAT = "fake-glpat";

const ANA = { id: 41, username: "ana", name: "Ana Lima" };
const BOT = { id: 5, username: "tellfix_bot", name: "Tellfix bot" };
const WEB = { id: 7, path: "acme/web", level: 40 };
/** Ana maintains Web; on Docs she is a Developer, who can't add hooks. */
const PROJECTS = [WEB, { id: 8, path: "acme/docs", level: 30 }];

interface Issue {
  project: number;
  iid: number;
  title: string;
  description: string;
  labels: string[];
  confidential: boolean;
  state: "opened" | "closed";
}
interface Hook {
  id: number;
  project: number;
  url: string;
  token: string;
  confidential: boolean;
}

const codes = new Set<string>();
const tokens = new Map<string, typeof ANA>([[PAT, BOT]]);
const refreshTokens = new Set<string>();
const issues: Issue[] = [];
const hooks: Hook[] = [];
const uploads = new Map<string, { type: string; bytes: Buffer }>();
let nextHook = 1;

function grant() {
  const access = `fake-gl-oauth-${randomBytes(12).toString("hex")}`;
  const refresh = `fake-gl-refresh-${randomBytes(12).toString("hex")}`;
  tokens.set(access, ANA);
  refreshTokens.add(refresh);
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: 7200,
    refresh_token: refresh,
    created_at: Math.floor(Date.now() / 1000),
  };
}

const projectJson = (p: (typeof PROJECTS)[number]) => ({
  id: p.id,
  name_with_namespace: p.path.replace("/", " / "),
  path_with_namespace: p.path,
  web_url: `${BASE}/${p.path}`,
  permissions: { project_access: { access_level: p.level }, group_access: null },
});
/** Issues are only ever made in a listed project. */
const projectFor = (i: Issue): (typeof PROJECTS)[number] => PROJECTS.find((p) => p.id === i.project) ?? WEB;
const urlOf = (i: Issue) => `${BASE}/${projectFor(i).path}/-/issues/${i.iid}`;
const issueJson = (i: Issue) => ({
  id: i.project * 1000 + i.iid,
  iid: i.iid,
  title: i.title,
  state: i.state,
  web_url: urlOf(i),
});

/** One file from a multipart body: enough for the one-file uploads Tellfix sends. */
function filePart(raw: Buffer, contentType: string): { name: string; type: string; bytes: Buffer } | null {
  const boundary = /boundary=(.+)$/.exec(contentType)?.[1];
  if (!boundary) return null;
  const text = raw.toString("latin1");
  const start = text.indexOf("\r\n\r\n");
  const end = text.lastIndexOf(`\r\n--${boundary}--`);
  if (start === -1 || end === -1) return null;
  const head = text.slice(0, start);
  return {
    name: /filename="([^"]*)"/.exec(head)?.[1] ?? "file",
    type: /Content-Type: (.+)/i.exec(head)?.[1]?.trim() ?? "application/octet-stream",
    bytes: raw.subarray(start + 4, end),
  };
}

async function api(req: IncomingMessage, res: ServerResponse, path: string, url: URL) {
  const who = tokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
  if (!who) return send(res, 401, { message: "401 Unauthorized" });
  const method = req.method ?? "GET";
  if (method === "GET" && path === "/user") return send(res, 200, who);
  if (method === "GET" && path === "/personal_access_tokens/self") {
    return who === BOT
      ? send(res, 200, { id: 1, name: "tellfix", scopes: ["api"], active: true })
      : send(res, 404, { message: "404 Not Found" });
  }
  if (method === "GET" && path === "/projects") {
    const search = url.searchParams.get("search") ?? "";
    return send(res, 200, PROJECTS.filter((p) => p.path.includes(search)).map(projectJson));
  }
  const m = /^\/projects\/([^/]+)(\/.*)?$/.exec(path);
  const ref = m ? decodeURIComponent(m[1] ?? "") : "";
  const project = PROJECTS.find((p) => String(p.id) === ref || p.path === ref);
  if (!m || !project) return send(res, 404, { message: "404 Project Not Found" });
  const rest = m[2] ?? "";
  const raw = method === "GET" || method === "DELETE" ? Buffer.alloc(0) : await body(req);
  const json = () => JSON.parse(raw.toString() || "{}") as Record<string, unknown>;

  if (method === "GET" && rest === "") return send(res, 200, projectJson(project));
  if (method === "POST" && rest === "/uploads") {
    const file = filePart(raw, req.headers["content-type"] ?? "");
    if (!file) return send(res, 400, { message: "file is missing" });
    const at = `/uploads/${randomBytes(8).toString("hex")}/${file.name}`;
    uploads.set(at, { type: file.type, bytes: file.bytes });
    return send(res, 201, {
      id: uploads.size,
      alt: file.name,
      url: at,
      full_path: `/-/project/${project.id}${at}`,
      markdown: `![${file.name}](${at})`,
    });
  }
  if (method === "POST" && rest === "/issues") {
    const b = json();
    const issue: Issue = {
      project: project.id,
      iid: issues.filter((i) => i.project === project.id).length + 1,
      title: String(b.title ?? ""),
      description: String(b.description ?? ""),
      labels: String(b.labels ?? "")
        .split(",")
        .filter(Boolean),
      confidential: b.confidential === true,
      state: "opened",
    };
    issues.push(issue);
    return send(res, 201, issueJson(issue));
  }
  const im = /^\/issues\/(\d+)$/.exec(rest);
  if (im) {
    const issue = issues.find((i) => i.project === project.id && i.iid === Number(im[1]));
    if (!issue) return send(res, 404, { message: "404 Issue Not Found" });
    if (method === "PUT") {
      const event = json().state_event;
      if (event === "close") issue.state = "closed";
      if (event === "reopen") issue.state = "opened";
    }
    return send(res, 200, issueJson(issue));
  }
  if (rest === "/hooks" && method === "POST") {
    if (project.level < 40) return send(res, 403, { message: "403 Forbidden" });
    const b = json();
    const hook = {
      id: nextHook++,
      project: project.id,
      url: String(b.url),
      token: String(b.token ?? ""),
      confidential: b.confidential_issues_events === true,
    };
    hooks.push(hook);
    return send(res, 201, { id: hook.id, url: hook.url });
  }
  const hm = /^\/hooks\/(\d+)$/.exec(rest);
  if (hm) {
    const at = hooks.findIndex((h) => h.project === project.id && h.id === Number(hm[1]));
    if (at === -1) return send(res, 404, { message: "404 Not found" });
    if (method === "DELETE") {
      hooks.splice(at, 1);
      res.writeHead(204);
      return res.end();
    }
    if (method === "PUT") {
      const b = json();
      const hook = hooks[at];
      if (!hook) return send(res, 404, { message: "404 Not found" });
      Object.assign(hook, {
        url: String(b.url),
        token: String(b.token ?? ""),
        confidential: b.confidential_issues_events === true,
      });
      return send(res, 200, { id: hook.id });
    }
  }
  send(res, 404, { message: `The fake doesn't answer ${method} ${path}` });
}

/** Sends the event GitLab would to each hook on the issue's project. */
async function notify(issue: Issue, action: "close" | "reopen"): Promise<string> {
  const project = projectFor(issue);
  const targets = hooks.filter((h) => h.project === issue.project && (!issue.confidential || h.confidential));
  if (targets.length === 0) return "No hook on the project: Tellfix wasn't told.";
  const said: string[] = [];
  for (const hook of targets) {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitlab-event": issue.confidential ? "Confidential Issue Hook" : "Issue Hook",
        "x-gitlab-token": hook.token,
      },
      body: JSON.stringify({
        object_kind: "issue",
        event_type: issue.confidential ? "confidential_issue" : "issue",
        user: ANA,
        project: { id: project.id, path_with_namespace: project.path, web_url: `${BASE}/${project.path}` },
        object_attributes: { iid: issue.iid, url: urlOf(issue), action, state: issue.state },
      }),
    }).catch((err: unknown) => ({ status: String(err) }));
    said.push(`Hook ${hook.id} answered ${res.status}.`);
  }
  return said.join(" ");
}

function issuesPage(res: ServerResponse, said = "") {
  const rows = issues
    .map((i) => {
      const key = `${i.project}:${i.iid}`;
      const toggle = i.state === "opened" ? "Close" : "Reopen";
      return `<tr><td><a href="${esc(urlOf(i))}">${esc(projectFor(i).path)}#${i.iid}</a></td>
        <td>${esc(i.title)}</td><td>${i.state}</td><td>${esc(i.labels.join(", "))}</td>
        <td><form method="post" action="/issues/toggle"><input type="hidden" name="key" value="${key}"><button>${toggle} ${key}</button></form></td></tr>`;
    })
    .join("");
  const hookList = hooks.map((h) => `<li>Hook ${h.id} on ${h.project}: ${esc(h.url)}</li>`).join("");
  page(
    res,
    `<!doctype html><title>Fake GitLab</title><h1>Fake GitLab</h1><p id="said">${esc(said)}</p>
    <table>${rows || "<tr><td>No issues yet.</td></tr>"}</table>
    <h2>Hooks</h2><ul id="hooks">${hookList || "<li>No hooks.</li>"}</ul>`,
  );
}

/** An issue's page: its description, with the uploaded images shown. */
function issuePage(res: ServerResponse, issue: Issue) {
  const project = projectFor(issue);
  const html = esc(issue.description)
    .replace(
      /!\[([^\]]*)\]\((\/uploads\/[^)\s]+)\)/g,
      (_, alt: string, src: string) => `<img alt="${alt}" src="${BASE}/${project.path}${src}">`,
    )
    .replace(/\n/g, "<br>");
  page(
    res,
    `<!doctype html><title>${esc(issue.title)}</title><h1>${esc(issue.title)}</h1><p>${issue.state}</p><article>${html}</article>`,
  );
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", BASE);
  if (url.pathname.startsWith("/api/v4/")) return api(req, res, url.pathname.slice("/api/v4".length), url);
  if (req.method === "GET" && url.pathname === "/oauth/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (url.searchParams.get("client_id") !== CLIENT_ID) return send(res, 400, { error: "invalid_client" });
    if (url.searchParams.get("code_challenge_method") !== "S256") return send(res, 400, { error: "invalid_request" });
    const back = (q: string) => `${redirectUri}?${q}&state=${encodeURIComponent(state)}`;
    const code = randomBytes(8).toString("hex");
    codes.add(code);
    return page(
      res,
      `<!doctype html><title>Authorize Tellfix</title><h1>Authorize Tellfix to use your account?</h1>
      <p>Signed in as @${ANA.username}. Scopes: ${esc(url.searchParams.get("scope") ?? "")}</p>
      <a href="${esc(back(`code=${code}`))}">Authorize</a> <a href="${esc(back("error=access_denied"))}">Deny</a>`,
    );
  }
  if (req.method === "POST" && url.pathname === "/oauth/token") {
    const form = new URLSearchParams((await body(req)).toString());
    if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) {
      return send(res, 401, { error: "invalid_client" });
    }
    if (
      form.get("grant_type") === "authorization_code" &&
      form.get("code_verifier") &&
      codes.delete(form.get("code") ?? "")
    ) {
      return send(res, 200, grant());
    }
    if (form.get("grant_type") === "refresh_token" && refreshTokens.delete(form.get("refresh_token") ?? "")) {
      return send(res, 200, grant());
    }
    return send(res, 400, { error: "invalid_grant", error_description: "The provided authorization grant is invalid" });
  }
  if (req.method === "GET" && url.pathname === "/issues") return issuesPage(res);
  if (req.method === "POST" && url.pathname === "/issues/toggle") {
    const [project, iid] = (new URLSearchParams((await body(req)).toString()).get("key") ?? "").split(":").map(Number);
    const issue = issues.find((i) => i.project === project && i.iid === iid);
    if (!issue) return redirect(res, "/issues");
    issue.state = issue.state === "opened" ? "closed" : "opened";
    const said = await notify(issue, issue.state === "closed" ? "close" : "reopen");
    return issuesPage(res, `#${issue.iid} ${issue.state}. ${said}`);
  }
  const upload = /^\/.+?(\/uploads\/[^/]+\/[^/]+)$/.exec(url.pathname);
  const file = upload && uploads.get(upload[1] ?? "");
  if (req.method === "GET" && file) {
    res.writeHead(200, { "content-type": file.type });
    return res.end(file.bytes);
  }
  const issueAt = /^\/(.+)\/-\/issues\/(\d+)$/.exec(url.pathname);
  const project = issueAt && PROJECTS.find((p) => p.path === issueAt[1]);
  const issue = project && issues.find((i) => i.project === project.id && i.iid === Number(issueAt[2]));
  if (req.method === "GET" && issue) return issuePage(res, issue);
  send(res, 404, { error: "not found" });
}

createServer((req, res) => {
  handle(req, res).catch((err: unknown) => send(res, 500, { error: String(err) }));
}).listen(PORT, () => console.log(`[fake-gitlab] ${BASE} (issues at /issues)`));
