// A stand-in for Linear, for running the Linear destination end to end without
// a real workspace or OAuth app: the consent screen, the token endpoint, the
// GraphQL the integration calls, a page listing the issues it filed with a way
// to move each and to comment on each (which send the signed webhooks Linear
// would), and "Revoke".
//
//   pnpm -F @tellfix/backend fake:linear     # http://localhost:8792
//
// Point the backend at it with LINEAR_API_URL=http://localhost:8792,
// LINEAR_CLIENT_ID=fake-client-id, LINEAR_CLIENT_SECRET=fake-client-secret and
// LINEAR_WEBHOOK_SECRET=fake-webhook-secret. To have moves reach the backend,
// set FAKE_LINEAR_WEBHOOK_URL to its /webhooks/linear. Everything is in memory
// and gone on restart. Dev only.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_LINEAR_PORT ?? 8792);
const CLIENT_ID = process.env.FAKE_LINEAR_CLIENT_ID ?? "fake-client-id";
const CLIENT_SECRET = process.env.FAKE_LINEAR_CLIENT_SECRET ?? "fake-client-secret";
const WEBHOOK_SECRET = process.env.FAKE_LINEAR_WEBHOOK_SECRET ?? "fake-webhook-secret";
const WEBHOOK_URL = process.env.FAKE_LINEAR_WEBHOOK_URL ?? "";

const ORG = { id: "org-acme-0001", name: "Acme", urlKey: "acme" };
const TEAMS = [
  { id: "team-web", name: "Web", key: "WEB" },
  { id: "team-api", name: "API", key: "API" },
];
const STATES = [
  { id: "st-triage", name: "Triage", type: "triage", position: 0 },
  { id: "st-backlog", name: "Backlog", type: "backlog", position: 0 },
  { id: "st-todo", name: "Todo", type: "unstarted", position: 0 },
  { id: "st-doing", name: "In Progress", type: "started", position: 0 },
  { id: "st-review", name: "In Review", type: "started", position: 1 },
  { id: "st-done", name: "Done", type: "completed", position: 0 },
  { id: "st-canceled", name: "Canceled", type: "canceled", position: 0 },
  { id: "st-dup", name: "Duplicate", type: "canceled", position: 1 },
];
const TEAM_LABELS = [
  { id: "lab-bug", name: "Bug", isGroup: false },
  { id: "lab-regression", name: "Regression", isGroup: false },
  { id: "lab-area", name: "Area", isGroup: true },
];
const WORKSPACE_LABELS = [
  { id: "lab-feature", name: "Feature", isGroup: false },
  { id: "lab-customer", name: "Customer", isGroup: false },
];
const PROJECTS = [
  { id: "proj-checkout", name: "Checkout revamp", completedAt: null, canceledAt: null },
  { id: "proj-old", name: "Old launch", completedAt: "2026-01-01T00:00:00.000Z", canceledAt: null },
];

interface Issue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  teamId: string;
  stateId: string;
}

const codes = new Set<string>();
const tokens = new Set<string>();
const refreshTokens = new Set<string>();
const issues: Issue[] = [];

interface Comment {
  id: string;
  issueId: string;
  body: string;
  /** The app (through the API, with actor=app) or a person on this page. */
  author: string;
}
const comments: Comment[] = [];
/** Answers a comment as Linear does a connection without `comments:create`. */
let refuseComments = false;

function grant() {
  const access = `lin_oauth_${randomBytes(12).toString("hex")}`;
  const refresh = `lin_refresh_${randomBytes(12).toString("hex")}`;
  tokens.add(access);
  refreshTokens.add(refresh);
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: 86399,
    scope: "read issues:create comments:create",
    refresh_token: refresh,
  };
}

const urlOf = (i: Issue) => `http://localhost:${PORT}/issues#${i.identifier}`;
const nodes = (list: unknown[]) => ({ nodes: list });

function graphql(query: string, vars: Record<string, unknown>): unknown {
  const op =
    /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? (query.includes("organization") ? "Organization" : "");
  switch (op) {
    case "Organization":
      return { data: { organization: ORG } };
    case "Teams":
      return { data: { teams: { ...nodes(TEAMS), pageInfo: { hasNextPage: false, endCursor: null } } } };
    case "Team": {
      const team = TEAMS.find((t) => t.id === vars.id);
      if (!team) return { data: null, errors: [{ message: "Entity not found: Team" }] };
      return {
        data: {
          // Like Linear, a team's labels include the workspace's, which have no team.
          team: {
            ...team,
            states: nodes(STATES),
            labels: nodes([
              ...TEAM_LABELS.map((l) => ({ ...l, team: { id: team.id } })),
              ...WORKSPACE_LABELS.map((l) => ({ ...l, team: null })),
            ]),
            projects: nodes(PROJECTS),
          },
        },
      };
    }
    case "Create": {
      const input = vars.input as Record<string, string>;
      const team = TEAMS.find((t) => t.id === input.teamId);
      if (!team) return { data: null, errors: [{ message: "Entity not found: Team" }] };
      const n = issues.filter((i) => i.teamId === team.id).length + 1;
      const issue = {
        id: randomUUID(),
        identifier: `${team.key}-${n}`,
        title: input.title ?? "",
        description: input.description ?? "",
        teamId: team.id,
        stateId: input.stateId ?? "st-triage",
      };
      issues.push(issue);
      return {
        data: {
          issueCreate: { success: true, issue: { id: issue.id, identifier: issue.identifier, url: urlOf(issue) } },
        },
      };
    }
    case "Issue": {
      const issue = issues.find((i) => i.id === vars.id || i.identifier === vars.id);
      if (!issue) return { data: null, errors: [{ message: "Entity not found: Issue" }] };
      const s = STATES.find((x) => x.id === issue.stateId);
      if (!s) return { data: null, errors: [{ message: "Entity not found: WorkflowState" }] };
      return {
        data: {
          issue: {
            id: issue.id,
            identifier: issue.identifier,
            url: urlOf(issue),
            state: { id: s.id, name: s.name, type: s.type },
            team: { id: issue.teamId, states: nodes(STATES) },
          },
        },
      };
    }
    case "Move": {
      const issue = issues.find((i) => i.id === vars.id || i.identifier === vars.id);
      if (!issue) return { data: null, errors: [{ message: "Entity not found: Issue" }] };
      issue.stateId = String(vars.stateId);
      return { data: { issueUpdate: { success: true } } };
    }
    case "CommentCreate": {
      if (refuseComments) {
        return {
          data: null,
          errors: [{ message: "Missing comments:create scope", extensions: { code: "FORBIDDEN" } }],
        };
      }
      const input = vars.input as Record<string, string>;
      const issue = issues.find((i) => i.id === input.issueId);
      if (!issue) return { data: null, errors: [{ message: "Entity not found: Issue" }] };
      const comment = { id: randomUUID(), issueId: issue.id, body: input.body ?? "", author: "Tellfix" };
      comments.push(comment);
      // Like Linear, the app's own comment comes back as a webhook too, marked
      // with its bot actor. After the answer, as Linear sends it.
      setTimeout(() => {
        void webhook({
          type: "Comment",
          action: "create",
          actor: { type: "application", name: "Tellfix" },
          data: { id: comment.id, issueId: issue.id, body: comment.body, botActor: { name: "Tellfix" } },
        });
      }, 0);
      return { data: { commentCreate: { success: true, comment: { id: comment.id } } } };
    }
    default:
      return { data: null, errors: [{ message: `The fake doesn't answer ${op || "that query"}` }] };
  }
}

async function webhook(payload: Record<string, unknown>): Promise<string> {
  if (!WEBHOOK_URL) return "FAKE_LINEAR_WEBHOOK_URL isn't set: Tellfix wasn't told.";
  const raw = JSON.stringify({ ...payload, organizationId: ORG.id, webhookTimestamp: Date.now() });
  const signature = createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");
  const res = await fetch(WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "linear-signature": signature, "linear-delivery": randomUUID() },
    body: raw,
  });
  return `Tellfix answered ${res.status}.`;
}

function issuesPage(res: ServerResponse, said = "") {
  const rows = issues
    .map((i) => {
      const options = STATES.map(
        (s) => `<option value="${s.id}"${s.id === i.stateId ? " selected" : ""}>${esc(s.name)}</option>`,
      ).join("");
      const thread = comments
        .filter((c) => c.issueId === i.id)
        .map((c) => `<li>${esc(c.author)}: <pre>${esc(c.body)}</pre></li>`)
        .join("");
      return `<tr id="${esc(i.identifier)}"><td>${esc(i.identifier)}</td><td>${esc(i.title)}</td><td>
        <form method="post" action="/issues/move"><input type="hidden" name="id" value="${i.id}">
        <select name="stateId">${options}</select> <button>Move</button></form></td><td>
        <ul aria-label="Comments on ${esc(i.identifier)}">${thread}</ul>
        <form method="post" action="/issues/comment"><input type="hidden" name="id" value="${i.id}">
        <input name="body" aria-label="Comment on ${esc(i.identifier)}"> <button>Comment</button></form></td></tr>`;
    })
    .join("");
  page(
    res,
    `<!doctype html><title>Fake Linear</title><h1>Fake Linear: ${esc(ORG.name)}</h1>
    <p>${esc(said)}</p><table>${rows || "<tr><td>No issues yet.</td></tr>"}</table>
    <form method="post" action="/comments/refuse"><button>${refuseComments ? "Allow" : "Refuse"} comments</button></form>
    <form method="post" action="/revoke"><button>Revoke Tellfix's access</button></form>`,
  );
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  if (req.method === "GET" && url.pathname === "/oauth/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const state = url.searchParams.get("state") ?? "";
    if (url.searchParams.get("client_id") !== CLIENT_ID) return send(res, 400, { error: "invalid_client" });
    const back = (q: string) => `${redirectUri}?${q}&state=${encodeURIComponent(state)}`;
    const code = randomBytes(8).toString("hex");
    codes.add(code);
    return page(
      res,
      `<!doctype html><title>Authorize Tellfix</title><h1>Tellfix wants to access ${esc(ORG.name)}</h1>
      <p>Scopes: ${esc(url.searchParams.get("scope") ?? "")}, as the app.</p>
      <a href="${esc(back(`code=${code}`))}">Authorize</a> <a href="${esc(back("error=access_denied"))}">Cancel</a>`,
    );
  }
  if (req.method === "POST" && url.pathname === "/oauth/token") {
    if (req.headers.authorization !== `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`) {
      return send(res, 401, { error: "invalid_client" });
    }
    const form = new URLSearchParams((await body(req)).toString());
    if (form.get("grant_type") === "authorization_code" && codes.delete(form.get("code") ?? ""))
      return send(res, 200, grant());
    if (form.get("grant_type") === "refresh_token" && refreshTokens.delete(form.get("refresh_token") ?? "")) {
      return send(res, 200, grant());
    }
    return send(res, 400, { error: "invalid_grant", error_description: "The code or refresh token is invalid" });
  }
  if (req.method === "POST" && url.pathname === "/graphql") {
    if (!tokens.has((req.headers.authorization ?? "").replace(/^Bearer /, ""))) {
      return send(res, 400, {
        errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }],
      });
    }
    const { query, variables } = JSON.parse((await body(req)).toString()) as {
      query: string;
      variables?: Record<string, unknown>;
    };
    return send(res, 200, graphql(query, variables ?? {}));
  }
  if (req.method === "GET" && url.pathname === "/issues") return issuesPage(res);
  if (req.method === "POST" && url.pathname === "/issues/move") {
    const form = new URLSearchParams((await body(req)).toString());
    const issue = issues.find((i) => i.id === form.get("id"));
    if (!issue) return redirect(res, "/issues");
    const from = issue.stateId;
    issue.stateId = form.get("stateId") ?? from;
    const said = await webhook({
      type: "Issue",
      action: "update",
      data: { id: issue.id, stateId: issue.stateId },
      updatedFrom: { stateId: from },
    });
    return issuesPage(res, `${issue.identifier} moved. ${said}`);
  }
  if (req.method === "POST" && url.pathname === "/issues/comment") {
    const form = new URLSearchParams((await body(req)).toString());
    const issue = issues.find((i) => i.id === form.get("id"));
    if (!issue) return redirect(res, "/issues");
    const comment = { id: randomUUID(), issueId: issue.id, body: form.get("body") ?? "", author: "Ada" };
    comments.push(comment);
    const said = await webhook({
      type: "Comment",
      action: "create",
      actor: { type: "user", name: comment.author },
      data: { id: comment.id, issueId: issue.id, body: comment.body, user: { name: comment.author } },
    });
    return issuesPage(res, `Commented on ${issue.identifier}. ${said}`);
  }
  if (req.method === "POST" && url.pathname === "/comments/refuse") {
    refuseComments = !refuseComments;
    return issuesPage(res, `Comments from Tellfix are ${refuseComments ? "refused" : "allowed"}.`);
  }
  if (req.method === "POST" && url.pathname === "/revoke") {
    tokens.clear();
    refreshTokens.clear();
    return issuesPage(
      res,
      `Access revoked. ${await webhook({ type: "OAuthApp", action: "revoked", oauthClientId: CLIENT_ID })}`,
    );
  }
  send(res, 404, { error: "not found" });
}

createServer((req, res) => {
  handle(req, res).catch((err: unknown) => send(res, 500, { error: String(err) }));
}).listen(PORT, () => console.log(`[fake-linear] http://localhost:${PORT} (issues at /issues)`));
