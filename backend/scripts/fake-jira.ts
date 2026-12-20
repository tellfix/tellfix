// A stand-in for Jira Cloud and Atlassian's sign-in, for running the Jira
// destination end to end without a real site or Atlassian app: the consent
// screen, the token endpoint (with rotating refresh tokens), the slice of the
// REST API the integration calls, dynamic webhooks, and an issue page with
// buttons that move the issue and send the signed webhook Jira would.
//
//   pnpm -F @tellfix/backend fake:jira     # http://localhost:8792
//
// Point the backend at it with JIRA_AUTH_URL and JIRA_API_URL both set to
// http://localhost:8792, JIRA_CLIENT_ID=fake-client-id and
// JIRA_CLIENT_SECRET=fake-client-secret. The grant reaches two sites, "Acme"
// at http://localhost:8792 and "Beta" at http://127.0.0.1:8792: the same
// server, two origins. Everything is in memory and gone on restart. Dev only.
//
// The backend's tests use the same handler without a server
// (test/jira-fake.ts): `createFakeJira()` answers web Requests.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

import { signJiraWebhookJwt } from "@tellfix/integrations";

export interface FakeJiraOptions {
  clientId?: string;
  clientSecret?: string;
  /** The sites the grant reaches. */
  sites?: Array<{ id: string; name: string; url: string }>;
  /** How long an access token lasts, in seconds. */
  tokenLifetime?: number;
}

interface Issue {
  id: string;
  key: string;
  projectId: string;
  typeId: string;
  fields: Record<string, unknown>;
  status: Status;
  resolution: string | null;
  attachments: Array<{ id: string; filename: string; size: number; mimeType: string }>;
  remoteLinks: Array<{ globalId: string; url: string; title: string }>;
  cloudId: string;
}

interface Status {
  id: string;
  name: string;
  category: "new" | "indeterminate" | "done";
}

interface Webhook {
  id: number;
  cloudId: string;
  url: string;
  jql: string;
  events: string[];
  expiresAt: number;
}

const STATUSES = {
  todo: { id: "10000", name: "To Do", category: "new" },
  doing: { id: "3", name: "In Progress", category: "indeterminate" },
  done: { id: "10001", name: "Done", category: "done" },
} satisfies Record<string, Status>;

/** Transitions: to To Do, In Progress, Done (fixed) and Won't Do (done, not fixed). */
const TRANSITIONS = [
  { id: "11", name: "Back to To Do", to: "todo", resolution: null },
  { id: "21", name: "Start work", to: "doing", resolution: null },
  { id: "31", name: "Done", to: "done", resolution: "Done" },
  { id: "41", name: "Won't Do", to: "done", resolution: "Won't Do" },
  { id: "51", name: "Duplicate", to: "done", resolution: "Duplicate" },
] as const;

const PROJECTS = [
  { id: "10001", key: "WEB", name: "Web" },
  { id: "10002", key: "OPS", name: "Ops" },
];

const PRIORITIES = [
  { id: "1", name: "Highest" },
  { id: "2", name: "High" },
  { id: "3", name: "Medium" },
  { id: "4", name: "Low" },
];

const PRODUCT = {
  fieldId: "customfield_10050",
  name: "Product",
  required: true,
  hasDefaultValue: false,
  schema: { type: "option", custom: "com.atlassian.jira.plugin.system.customfieldtypes:select" },
  allowedValues: [
    { id: "100", value: "Store" },
    { id: "101", value: "Admin" },
  ],
};

/** Per type: its fields as createmeta describes them. Bug has Environment and
 *  a required Product; Task needs an owner Tellfix can't fill. */
const TYPES = [
  { id: "10004", name: "Bug", subtask: false, environment: true, extra: [PRODUCT] },
  { id: "10006", name: "Story", subtask: false, environment: false, extra: [] },
  {
    id: "10007",
    name: "Task",
    subtask: false,
    environment: false,
    extra: [
      { fieldId: "customfield_10060", name: "Owner", required: true, hasDefaultValue: false, schema: { type: "user" } },
    ],
  },
  { id: "10005", name: "Sub-task", subtask: true, environment: false, extra: [] },
];

function fieldsOf(type: (typeof TYPES)[number]) {
  return [
    { fieldId: "summary", name: "Summary", required: true, hasDefaultValue: false, schema: { type: "string" } },
    { fieldId: "issuetype", name: "Issue Type", required: true, hasDefaultValue: false, schema: { type: "issuetype" } },
    { fieldId: "project", name: "Project", required: true, hasDefaultValue: false, schema: { type: "project" } },
    { fieldId: "description", name: "Description", required: false, schema: { type: "string" } },
    ...(type.environment
      ? [{ fieldId: "environment", name: "Environment", required: false, schema: { type: "string" } }]
      : []),
    { fieldId: "labels", name: "Labels", required: false, schema: { type: "array", items: "string" } },
    {
      fieldId: "priority",
      name: "Priority",
      required: false,
      hasDefaultValue: true,
      schema: { type: "priority" },
      allowedValues: PRIORITIES,
    },
    { fieldId: "reporter", name: "Reporter", required: true, hasDefaultValue: true, schema: { type: "user" } },
    ...type.extra,
  ];
}

export interface FakeJira {
  handle(req: Request): Promise<Response>;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly sites: Array<{ id: string; name: string; url: string }>;
  readonly issues: Issue[];
  readonly webhooks: Webhook[];
  /** Every API call, as `METHOD path` with the token it came with. */
  readonly calls: Array<{ method: string; path: string; token: string }>;
  /** A code for the consent screen's Accept, as if someone clicked it. */
  issueCode(redirectUri: string): string;
  /** Refresh tokens stop working, as when access is revoked. */
  revokeAll(): void;
  /** Make every access token expire now. */
  expireAccessTokens(): void;
  /** Make the next calls to a path (`POST /issue/:key/attachments`) fail. */
  failNext(route: string, status: number, times?: number): void;
  /** Transitions aren't offered: the account lacks the permission. */
  denyTransitions: boolean;
  /** Moves an issue as someone would in Jira, and returns the webhook
   *  delivery Jira would send for it to each matching webhook. */
  move(
    key: string,
    transitionId: string,
  ): Promise<Array<{ url: string; headers: Record<string, string>; body: string }>>;
}

export function createFakeJira(options: FakeJiraOptions = {}): FakeJira {
  const clientId = options.clientId ?? "fake-client-id";
  const clientSecret = options.clientSecret ?? "fake-client-secret";
  const sites = options.sites ?? [{ id: "cloud-acme", name: "Acme", url: "https://acme.atlassian.net" }];
  const lifetime = options.tokenLifetime ?? 3600;
  const codes = new Map<string, string>();
  /** Access tokens and when each expires (ms). */
  const access = new Map<string, number>();
  /** Refresh tokens that still work. Each works once. */
  const refresh = new Set<string>();
  const issues: Issue[] = [];
  const webhooks: Webhook[] = [];
  const calls: FakeJira["calls"] = [];
  const failures: Array<{ route: string; status: number; times: number }> = [];
  let issueSeq = 0;
  let webhookSeq = 1000;
  let attachmentSeq = 0;

  const json = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const html = (body: string) =>
    new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });

  function mint() {
    const accessToken = `fake-at-${randomBytes(9).toString("hex")}`;
    const refreshToken = `fake-rt-${randomBytes(9).toString("hex")}`;
    access.set(accessToken, Date.now() + lifetime * 1000);
    refresh.add(refreshToken);
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: lifetime,
      token_type: "Bearer",
      scope: "read:jira-work write:jira-work manage:jira-webhook offline_access",
    };
  }

  function failure(route: string): number | undefined {
    const f = failures.find((x) => x.route === route && x.times > 0);
    if (!f) return undefined;
    f.times -= 1;
    return f.status;
  }

  async function token(req: Request): Promise<Response> {
    const body = (await req.json().catch(() => ({}))) as Record<string, string>;
    if (body.client_id !== clientId || body.client_secret !== clientSecret) {
      return json(401, { error: "access_denied", error_description: "Unauthorized" });
    }
    if (body.grant_type === "authorization_code") {
      const issuedFor = codes.get(body.code ?? "");
      codes.delete(body.code ?? "");
      if (issuedFor === undefined || issuedFor !== body.redirect_uri) {
        return json(403, { error: "invalid_grant", error_description: "Invalid authorization code" });
      }
      return json(200, mint());
    }
    if (body.grant_type === "refresh_token") {
      if (!refresh.delete(body.refresh_token ?? "")) {
        return json(403, { error: "invalid_grant", error_description: "Unknown or invalid refresh token." });
      }
      return json(200, mint());
    }
    return json(400, { error: "unsupported_grant_type" });
  }

  function consent(url: URL): Response {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (url.searchParams.get("client_id") !== clientId || !/^https?:\/\//.test(redirectUri)) {
      return html(
        shell("Something went wrong", "<h1>Something went wrong</h1><p>invalid client_id or redirect_uri</p>"),
      );
    }
    if (url.searchParams.get("audience") !== "api.atlassian.com" || url.searchParams.get("response_type") !== "code") {
      return html(
        shell(
          "Something went wrong",
          "<h1>Something went wrong</h1><p>audience and response_type=code are required</p>",
        ),
      );
    }
    const code = randomBytes(12).toString("hex");
    codes.set(code, redirectUri);
    const back = (params: Record<string, string>) => {
      const to = new URL(redirectUri);
      for (const [k, v] of Object.entries({ ...params, state })) to.searchParams.set(k, v);
      return esc(to.toString());
    };
    const scopes = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
    return html(
      shell(
        "Tellfix is requesting access to your Atlassian account",
        `<h1>Tellfix is requesting access to your Atlassian account</h1>
        <p>It will reach these sites: ${sites.map((s) => esc(s.name)).join(", ")}</p>
        <ul>${scopes.map((s) => `<li><code>${esc(s)}</code></li>`).join("")}</ul>
        <p><a class="button plain" href="${back({ error: "access_denied", error_description: "User did not authorize the request" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Accept</a></p>`,
      ),
    );
  }

  function issueJson(i: Issue, fields?: string) {
    const want = fields?.split(",");
    const all: Record<string, unknown> = {
      ...i.fields,
      status: { id: i.status.id, name: i.status.name, statusCategory: { key: i.status.category } },
      resolution: i.resolution ? { name: i.resolution } : null,
      attachment: i.attachments,
    };
    const picked = want ? Object.fromEntries(Object.entries(all).filter(([k]) => want.includes(k))) : all;
    return { id: i.id, key: i.key, self: selfOf(i), fields: picked };
  }

  function selfOf(i: Issue) {
    return `https://api.atlassian.com/ex/jira/${i.cloudId}/rest/api/3/issue/${i.id}`;
  }

  async function api(req: Request, cloudId: string, path: string, url: URL): Promise<Response> {
    const auth = req.headers.get("authorization") ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    calls.push({ method: req.method, path, token: bearer });
    const expires = access.get(bearer);
    if (expires === undefined || expires <= Date.now()) return json(401, { code: 401, message: "Unauthorized" });
    if (!sites.some((s) => s.id === cloudId)) return json(404, { errorMessages: ["Site not found"] });
    const route = `${req.method} /${path.replace(/^issue\/[A-Z]+-\d+/, "issue/:key")}`;
    const failed = failure(route);
    if (failed) return json(failed, { errorMessages: [`fake failure on ${route}`] });

    const project = (idOrKey: string) => PROJECTS.find((p) => p.id === idOrKey || p.key === idOrKey);
    let m: RegExpExecArray | null;

    if (req.method === "GET" && path === "project/search")
      return json(200, { values: PROJECTS, isLast: true, total: PROJECTS.length });
    if (req.method === "GET" && (m = /^issue\/createmeta\/([^/]+)\/issuetypes$/.exec(path))) {
      if (!project(decodeURIComponent(m[1] ?? ""))) return json(404, { errorMessages: ["No project could be found."] });
      return json(200, {
        issueTypes: TYPES.map(({ id, name, subtask }) => ({ id, name, subtask })),
        total: TYPES.length,
      });
    }
    if (req.method === "GET" && (m = /^issue\/createmeta\/([^/]+)\/issuetypes\/([^/]+)$/.exec(path))) {
      const [, projectRef = "", typeId] = m;
      const type = TYPES.find((t) => t.id === typeId);
      if (!project(decodeURIComponent(projectRef)) || !type)
        return json(404, { errorMessages: ["Issue type not found."] });
      const fields = fieldsOf(type);
      return json(200, { fields, total: fields.length, startAt: 0, maxResults: 50 });
    }
    if (req.method === "POST" && path === "issue") return createIssue(req, cloudId);
    if ((m = /^issue\/([A-Z]+-\d+)(\/.*)?$/.exec(path))) {
      const [, issueKey, rest = ""] = m;
      const i = issues.find((x) => x.key === issueKey && x.cloudId === cloudId);
      if (!i) return json(404, { errorMessages: ["Issue does not exist or you do not have permission to see it."] });
      if (req.method === "GET" && rest === "")
        return json(200, issueJson(i, url.searchParams.get("fields") ?? undefined));
      if (req.method === "PUT" && rest === "") {
        const body = (await req.json()) as { fields?: Record<string, unknown> };
        Object.assign(i.fields, body.fields ?? {});
        return json(204);
      }
      if (req.method === "POST" && rest === "/attachments") {
        if (req.headers.get("x-atlassian-token") !== "no-check")
          return json(403, { errorMessages: ["XSRF check failed"] });
        const form = await req.formData();
        const files = form.getAll("file").filter((f): f is File => typeof f !== "string");
        if (files.length === 0) return json(400, { errorMessages: ["No file"] });
        const added = files.map((f) => ({
          id: String(++attachmentSeq),
          filename: f.name,
          size: f.size,
          mimeType: f.type,
        }));
        i.attachments.push(...added);
        return json(200, added);
      }
      if (req.method === "POST" && rest === "/remotelink") {
        const body = (await req.json()) as { globalId?: string; object?: { url?: string; title?: string } };
        const existing = i.remoteLinks.find((l) => l.globalId === body.globalId);
        const link = { globalId: body.globalId ?? "", url: body.object?.url ?? "", title: body.object?.title ?? "" };
        if (existing) Object.assign(existing, link);
        else i.remoteLinks.push(link);
        return json(existing ? 200 : 201, { id: i.remoteLinks.indexOf(existing ?? link) + 1 });
      }
      if (req.method === "GET" && rest === "/transitions") {
        if (fake.denyTransitions) return json(200, { transitions: [] });
        return json(200, {
          transitions: TRANSITIONS.filter((t) => STATUSES[t.to] !== i.status).map((t) => ({
            id: t.id,
            name: t.name,
            to: { id: STATUSES[t.to].id, name: STATUSES[t.to].name, statusCategory: { key: STATUSES[t.to].category } },
          })),
        });
      }
      if (req.method === "POST" && rest === "/transitions") {
        const body = (await req.json()) as { transition?: { id?: string } };
        const t = TRANSITIONS.find((x) => x.id === body.transition?.id);
        if (!t || fake.denyTransitions)
          return json(400, {
            errorMessages: ["It seems that you have tried to perform a workflow operation that is not valid."],
          });
        apply(i, t);
        return json(204);
      }
    }
    if (path === "webhook" && req.method === "POST") {
      const body = (await req.json()) as { url?: string; webhooks?: Array<{ events?: string[]; jqlFilter?: string }> };
      const mine = webhooks.filter((w) => w.cloudId === cloudId);
      return json(200, {
        webhookRegistrationResult: (body.webhooks ?? []).map((w) => {
          if (mine.length >= 5) return { errors: ["Only 5 webhooks per app per user per site."] };
          if (!/^project IN \([\d, ]+\)$/.test(w.jqlFilter ?? "")) return { errors: ["Unsupported JQL."] };
          const hook = {
            id: ++webhookSeq,
            cloudId,
            url: body.url ?? "",
            jql: w.jqlFilter ?? "",
            events: w.events ?? [],
            expiresAt: Date.now() + 30 * 86_400_000,
          };
          webhooks.push(hook);
          return { createdWebhookId: hook.id };
        }),
      });
    }
    if (path === "webhook" && req.method === "DELETE") {
      const body = (await req.json()) as { webhookIds?: number[] };
      for (const id of body.webhookIds ?? []) {
        const at = webhooks.findIndex((w) => w.id === id && w.cloudId === cloudId);
        if (at >= 0) webhooks.splice(at, 1);
      }
      return json(202);
    }
    if (path === "webhook/refresh" && req.method === "PUT") {
      const body = (await req.json()) as { webhookIds?: number[] };
      const found = webhooks.filter((w) => w.cloudId === cloudId && (body.webhookIds ?? []).includes(w.id));
      if (found.length === 0) return json(404, { errorMessages: ["Webhook not found"] });
      const expiresAt = Date.now() + 30 * 86_400_000;
      for (const w of found) w.expiresAt = expiresAt;
      return json(200, { expirationDate: new Date(expiresAt).toISOString() });
    }
    return json(404, { errorMessages: [`fake-jira: no route for ${req.method} ${path}`] });
  }

  async function createIssue(req: Request, cloudId: string): Promise<Response> {
    const body = (await req.json()) as { fields?: Record<string, unknown> };
    const f = body.fields ?? {};
    const projectId = (f.project as { id?: string } | undefined)?.id ?? "";
    const p = PROJECTS.find((x) => x.id === projectId);
    const type = TYPES.find((t) => t.id === (f.issuetype as { id?: string } | undefined)?.id);
    const errors: Record<string, string> = {};
    if (!p) errors.project = "valid project is required";
    if (!type || type.subtask) errors.issuetype = "valid issue type is required";
    if (typeof f.summary !== "string" || !f.summary) errors.summary = "You must specify a summary of the issue.";
    const doc = f.description as { type?: string; version?: number } | undefined;
    if (doc && (doc.type !== "doc" || doc.version !== 1))
      errors.description = "Operation value must be an Atlassian Document.";
    if (f.environment !== undefined && !type?.environment)
      errors.environment = "Field 'environment' cannot be set. It is not on the appropriate screen, or unknown.";
    if (Array.isArray(f.labels) && f.labels.some((l) => typeof l !== "string" || /\s/.test(l)))
      errors.labels = "The label can't contain spaces.";
    for (const extra of type?.extra ?? []) {
      const value = f[extra.fieldId] as { id?: string } | undefined;
      const allowed = "allowedValues" in extra ? (extra.allowedValues as Array<{ id: string }>) : undefined;
      if (!value || (allowed && !allowed.some((a) => a.id === value.id)))
        errors[extra.fieldId] = `${extra.name} is required.`;
    }
    if (Object.keys(errors).length > 0 || !p || !type) return json(400, { errorMessages: [], errors });
    const seq = ++issueSeq;
    const issue: Issue = {
      id: String(20000 + seq),
      key: `${p.key}-${seq}`,
      projectId,
      typeId: type.id,
      fields: { ...f, issuetype: { id: type.id, name: type.name }, project: p },
      status: STATUSES.todo,
      resolution: null,
      attachments: [],
      remoteLinks: [],
      cloudId,
    };
    issues.push(issue);
    return json(201, { id: issue.id, key: issue.key, self: selfOf(issue) });
  }

  function apply(i: Issue, t: (typeof TRANSITIONS)[number]) {
    const from = i.status;
    i.status = STATUSES[t.to];
    i.resolution = t.resolution;
    return from;
  }

  function matches(w: Webhook, i: Issue) {
    const ids =
      /^project IN \(([\d, ]+)\)$/
        .exec(w.jql)?.[1]
        ?.split(",")
        .map((s) => s.trim()) ?? [];
    return w.cloudId === i.cloudId && ids.includes(i.projectId) && w.expiresAt > Date.now();
  }

  async function issuePage(site: { id: string; name: string; url: string }, key: string): Promise<Response> {
    const i = issues.find((x) => x.key === key && x.cloudId === site.id);
    if (!i) return html(shell("Not found", "<h1>Issue not found</h1>"));
    const doc = adfHtml(i.fields.description);
    const env = i.fields.environment ? `<h2>Environment</h2>${adfHtml(i.fields.environment)}` : "";
    const labels = Array.isArray(i.fields.labels)
      ? (i.fields.labels as string[]).map((l) => `<span class="label">${esc(l)}</span>`).join(" ")
      : "";
    const buttons = TRANSITIONS.filter((t) => STATUSES[t.to] !== i.status)
      .map(
        (t) =>
          `<form method="post" action="/browse/${esc(i.key)}/transition"><input type="hidden" name="id" value="${t.id}"><button type="submit">${esc(t.name)}</button></form>`,
      )
      .join("");
    return html(
      shell(
        `${i.key} ${String(i.fields.summary ?? "")}`,
        `<p class="crumbs">${esc(site.name)} / ${esc((i.fields.project as { name?: string }).name ?? "")} / ${esc(i.key)}</p>
        <h1>${esc(String(i.fields.summary ?? ""))}</h1>
        <p>Type: ${esc((i.fields.issuetype as { name?: string }).name ?? "")} · Status: <b class="status">${esc(i.status.name)}</b>${i.resolution ? ` · Resolution: ${esc(i.resolution)}` : ""}</p>
        <p>${labels}</p>
        <div class="actions">${buttons}</div>
        <h2>Description</h2>${doc}${env}
        <h2>Attachments</h2><ul class="attachments">${i.attachments.map((a) => `<li>${esc(a.filename)} (${a.size} bytes)</li>`).join("") || "<li>None</li>"}</ul>
        <h2>Links</h2><ul class="links">${i.remoteLinks.map((l) => `<li><a href="${esc(l.url)}">${esc(l.title)}</a></li>`).join("") || "<li>None</li>"}</ul>`,
      ),
    );
  }

  const fake: FakeJira = {
    clientId,
    clientSecret,
    sites,
    issues,
    webhooks,
    calls,
    denyTransitions: false,
    issueCode(redirectUri) {
      const code = randomBytes(12).toString("hex");
      codes.set(code, redirectUri);
      return code;
    },
    revokeAll() {
      refresh.clear();
      access.clear();
    },
    expireAccessTokens() {
      for (const t of access.keys()) access.set(t, 0);
    },
    failNext(route, status, times = 1) {
      failures.push({ route, status, times });
    },
    async move(key, transitionId) {
      const i = issues.find((x) => x.key === key);
      const t = TRANSITIONS.find((x) => x.id === transitionId);
      if (!i || !t) throw new Error(`fake-jira: no issue ${key} or transition ${transitionId}`);
      const from = apply(i, t);
      const out = [];
      for (const w of webhooks.filter((x) => matches(x, i))) {
        const now = Math.floor(Date.now() / 1000);
        const jwt = await signJiraWebhookJwt(
          { iss: "fake-jira", aud: clientId, iat: now, exp: now + 180, context: "fake" },
          clientSecret,
        );
        const body = JSON.stringify({
          timestamp: Date.now(),
          webhookEvent: "jira:issue_updated",
          issue_event_type_name: "issue_generic",
          matchedWebhookIds: [w.id],
          issue: { id: i.id, key: i.key, self: selfOf(i), fields: { status: { name: i.status.name } } },
          changelog: {
            id: "1",
            items: [
              { field: "status", fieldtype: "jira", fieldId: "status", fromString: from.name, toString: i.status.name },
            ],
          },
        });
        out.push({ url: w.url, headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body });
      }
      return out;
    },
    async handle(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/authorize") return consent(url);
      if (req.method === "POST" && url.pathname === "/oauth/token") return token(req);
      if (req.method === "GET" && url.pathname === "/oauth/token/accessible-resources") {
        const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
        if (!access.has(bearer)) return json(401, { code: 401, message: "Unauthorized" });
        return json(
          200,
          sites.map((s) => ({
            ...s,
            scopes: ["read:jira-work", "write:jira-work", "manage:jira-webhook"],
            avatarUrl: "",
          })),
        );
      }
      const m = /^\/ex\/jira\/([^/]+)\/rest\/api\/3\/(.+)$/.exec(url.pathname);
      if (m?.[1] && m[2]) return api(req, decodeURIComponent(m[1]), m[2], url);
      // A site's own pages, on its own origin.
      const site = sites.find((s) => new URL(s.url).origin === url.origin);
      const browse = /^\/browse\/([A-Z]+-\d+)(\/transition)?$/.exec(url.pathname);
      const browsed = browse?.[1];
      if (site && browsed && req.method === "GET" && !browse[2]) return issuePage(site, browsed);
      if (site && browsed && req.method === "POST" && browse[2]) {
        const id = new URLSearchParams(await req.text()).get("id") ?? "";
        const deliveries = await fake.move(browsed, id);
        for (const d of deliveries) {
          // What Jira does: send it, and not wait to see what happens.
          void fetch(d.url, { method: "POST", headers: d.headers, body: d.body }).then(
            (res) => console.log(`[fake-jira] jira:issue_updated sent to ${d.url}: ${res.status}`),
            (err: unknown) => console.error(`[fake-jira] could not send to ${d.url}:`, err),
          );
        }
        return new Response(null, { status: 303, headers: { location: `/browse/${browsed}` } });
      }
      if (site && req.method === "GET" && url.pathname === "/") {
        const rows = issues
          .filter((i) => i.cloudId === site.id)
          .map(
            (i) => `<li><a href="/browse/${esc(i.key)}">${esc(i.key)}</a> ${esc(String(i.fields.summary ?? ""))}</li>`,
          );
        return html(
          shell(site.name, `<h1>${esc(site.name)}</h1><ul>${rows.join("") || "<li>No issues yet.</li>"}</ul>`),
        );
      }
      return json(404, { errorMessages: ["fake-jira: not found"] });
    },
  };
  return fake;
}

/** Enough of ADF to read an issue: paragraphs, headings, lists, code and links. */
function adfHtml(node: unknown): string {
  if (Array.isArray(node)) return node.map(adfHtml).join("");
  if (typeof node !== "object" || node === null) return "";
  const n = node as {
    type?: string;
    text?: string;
    content?: unknown;
    attrs?: { level?: number };
    marks?: Array<{ type: string; attrs?: { href?: string } }>;
  };
  const inner = adfHtml(n.content);
  switch (n.type) {
    case "doc":
      return `<div class="adf">${inner}</div>`;
    case "paragraph":
      return `<p>${inner}</p>`;
    case "heading":
      return `<h3>${inner}</h3>`;
    case "bulletList":
      return `<ul>${inner}</ul>`;
    case "listItem":
      return `<li>${inner}</li>`;
    case "codeBlock":
      return `<pre>${inner}</pre>`;
    case "hardBreak":
      return "<br>";
    case "text": {
      let out = esc(n.text ?? "");
      for (const mark of n.marks ?? []) {
        if (mark.type === "strong") out = `<b>${out}</b>`;
        if (mark.type === "code") out = `<code>${out}</code>`;
        if (mark.type === "link" && /^https?:/.test(mark.attrs?.href ?? ""))
          out = `<a href="${esc(mark.attrs?.href ?? "")}">${out}</a>`;
      }
      return out;
    }
    default:
      return inner;
  }
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function shell(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;color:#172b4d}
  .button,button{display:inline-block;padding:6px 12px;border-radius:4px;background:#0c66e4;color:#fff;border:0;text-decoration:none;cursor:pointer;margin:2px}
  .plain{background:#f1f2f4;color:#172b4d}.label{background:#dfe1e6;border-radius:3px;padding:1px 6px}.actions form{display:inline}
  .crumbs{color:#626f86}pre{background:#f7f8f9;padding:8px;overflow:auto}</style></head><body>${body}</body></html>`;
}

// Run as a server when started directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.FAKE_JIRA_PORT ?? 8792);
  const fake = createFakeJira({
    clientId: process.env.FAKE_JIRA_CLIENT_ID ?? "fake-client-id",
    clientSecret: process.env.FAKE_JIRA_CLIENT_SECRET ?? "fake-client-secret",
    sites: [
      { id: "cloud-acme", name: "Acme", url: `http://localhost:${port}` },
      { id: "cloud-beta", name: "Beta", url: `http://127.0.0.1:${port}` },
    ],
  });
  createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const host = req.headers.host ?? `localhost:${port}`;
      const request = new Request(`http://${host}${req.url ?? "/"}`, {
        method: req.method,
        headers: Object.entries(req.headers).flatMap(([k, v]) =>
          typeof v === "string" ? [[k, v] as [string, string]] : [],
        ),
        ...(req.method !== "GET" && req.method !== "HEAD" && { body: Buffer.concat(chunks) }),
      });
      console.log(`[fake-jira] ${JSON.stringify(req.method)} ${JSON.stringify(new URL(request.url).pathname)}`);
      const response = await fake.handle(request).catch((err: unknown) => {
        console.error("[fake-jira]", err);
        return new Response(JSON.stringify({ errorMessages: ["internal error"] }), { status: 500 });
      });
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      res.end(Buffer.from(await response.arrayBuffer()));
    })();
  }).listen(port, () => console.log(`[fake-jira] http://localhost:${port}`));
}
