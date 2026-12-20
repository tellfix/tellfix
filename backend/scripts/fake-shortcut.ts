// A stand-in for Shortcut, for running the Shortcut destination end to end
// without a real workspace: the REST calls the integration makes, a board
// and a story page to look at, and outgoing webhooks. Moving a story on its
// page sends the signed event Shortcut would, to every webhook added.
//
//   pnpm -F @tellfix/backend fake:shortcut     # http://localhost:8789
//
// Point the backend at it with SHORTCUT_URL=http://localhost:8789 (it serves
// the API and the story pages). The API token FAKE_SHORTCUT_TOKEN (default
// "fake-shortcut-token") is accepted; with FAKE_SHORTCUT_WEBHOOKS=member it
// refuses to add webhooks, as Shortcut does for a token that isn't an
// admin's. Everything is in memory and gone on restart. Dev only.

import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_SHORTCUT_PORT ?? 8789);
const TOKEN = process.env.FAKE_SHORTCUT_TOKEN ?? "fake-shortcut-token";
const ADMIN = process.env.FAKE_SHORTCUT_WEBHOOKS !== "member";
const ORIGIN = `http://localhost:${PORT}`;
const workspace = { id: "6d0f0a2e-0000-4000-8000-0000000000ac", name: "Acme", url_slug: "acme" };

type StateType = "unstarted" | "started" | "done";
interface State {
  id: number;
  name: string;
  type: StateType;
  position: number;
}
interface Workflow {
  id: number;
  name: string;
  default_state_id: number;
  states: State[];
}

const workflows: Workflow[] = [
  {
    id: 500000005,
    name: "Engineering",
    default_state_id: 500000006,
    states: [
      { id: 500000006, name: "Ready for Development", type: "unstarted", position: 1 },
      { id: 500000007, name: "In Development", type: "started", position: 2 },
      { id: 500000008, name: "Ready for Review", type: "started", position: 3 },
      { id: 500000009, name: "Completed", type: "done", position: 4 },
    ],
  },
  {
    id: 500000040,
    name: "Design",
    default_state_id: 500000041,
    states: [
      { id: 500000041, name: "To Design", type: "unstarted", position: 1 },
      { id: 500000042, name: "Designed", type: "done", position: 2 },
    ],
  },
];
const groups = [
  { id: "61a6b0f6-0000-4000-8000-00000000web1", name: "Web", archived: false, workflow_ids: [500000005] },
  { id: "61a6b0f6-0000-4000-8000-00000000mob1", name: "Mobile", archived: false, workflow_ids: [500000005] },
];
const labels = [
  { id: 500000101, name: "tellfix", archived: false },
  { id: 500000102, name: "customer", archived: false },
];

interface File {
  id: number;
  name: string;
  contentType: string;
  bytes: Buffer;
}
interface Story {
  id: number;
  name: string;
  description: string;
  story_type: string;
  workflow_id: number;
  workflow_state_id: number;
  group_id?: string;
  labels: string[];
  file_ids: number[];
  created_at: string;
}

const files = new Map<number, File>();
const stories: Story[] = [];
const webhooks: Array<{ url: string; secret?: string }> = [];
let nextStory = 1;
let nextFile = 4000;

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-shortcut]", err);
    send(res, 500, { message: String(err) });
  });
});

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-shortcut] ${method} ${p}${url.search}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/${workspace.url_slug}/stories`);
  if (method === "GET" && p === `/${workspace.url_slug}/stories`) return page(res, board());
  const storyPage = new RegExp(`^/${workspace.url_slug}/story/(\\d+)(?:/move)?$`).exec(p);
  if (storyPage) {
    const story = stories.find((s) => s.id === Number(storyPage[1]));
    if (!story) return send(res, 404, { message: "Resource not found" });
    if (method === "POST" && p.endsWith("/move")) {
      const to = Number(new URLSearchParams((await body(req)).toString("utf8")).get("state"));
      await move(story, to);
      return redirect(res, `/${workspace.url_slug}/story/${story.id}`);
    }
    return page(res, storyView(story));
  }
  const file = /^\/files\/(\d+)\//.exec(p);
  if (method === "GET" && file) {
    const found = files.get(Number(file[1]));
    if (!found) return send(res, 404, { message: "Resource not found" });
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }

  if (!p.startsWith("/api/v3/")) return send(res, 404, { message: `No route for ${p}` });
  if (req.headers["shortcut-token"] !== TOKEN) return send(res, 401, { message: "Unauthorized" });

  if (method === "GET" && p === "/api/v3/member") {
    return send(res, 200, {
      id: "member-1",
      name: "Demo User",
      mention_name: "demo",
      role: "admin",
      workspace2: workspace,
    });
  }
  if (method === "GET" && p === "/api/v3/workflows") return send(res, 200, workflows);
  const wf = /^\/api\/v3\/workflows\/(\d+)$/.exec(p);
  if (method === "GET" && wf) {
    const found = workflows.find((w) => w.id === Number(wf[1]));
    return found ? send(res, 200, found) : send(res, 404, { message: "Resource not found" });
  }
  if (method === "GET" && p === "/api/v3/groups") return send(res, 200, groups);
  if (method === "GET" && p === "/api/v3/labels") return send(res, 200, labels);
  if (method === "POST" && p === "/api/v3/integrations/webhook") {
    if (!ADMIN) return send(res, 403, { message: "Only admins can add integrations" });
    const hook = JSON.parse((await body(req)).toString("utf8")) as { webhook_url: string; secret?: string };
    webhooks.push({ url: hook.webhook_url, secret: hook.secret });
    res.writeHead(204);
    return res.end();
  }
  if (method === "POST" && p === "/api/v3/files") return upload(req, res);
  if (method === "POST" && p === "/api/v3/stories") {
    return create(res, JSON.parse((await body(req)).toString("utf8")) as Record<string, unknown>);
  }
  const one = /^\/api\/v3\/stories\/(\d+)$/.exec(p);
  if (one) {
    const story = stories.find((s) => s.id === Number(one[1]));
    if (!story) return send(res, 404, { message: "Resource not found" });
    if (method === "PUT") {
      const next = (JSON.parse((await body(req)).toString("utf8")) as { workflow_state_id?: number }).workflow_state_id;
      if (next !== undefined) {
        if (!stateOf(next))
          return send(res, 422, { message: "Unprocessable", errors: { workflow_state_id: "not found" } });
        // A change made through the API is told to the webhooks too, as Shortcut does.
        await move(story, next);
      }
    }
    return send(res, 200, storyBody(story));
  }
  return send(res, 404, { message: `No route for ${p}` });
}

/** Multipart file0..file3, as Shortcut takes them. */
async function upload(req: IncomingMessage, res: ServerResponse) {
  const raw = await body(req);
  const form = await new Request(ORIGIN, {
    method: "POST",
    headers: { "content-type": req.headers["content-type"] ?? "" },
    body: new Uint8Array(raw),
  }).formData();
  const made: Array<Record<string, unknown>> = [];
  for (const [key, value] of form.entries()) {
    if (!/^file\d$/.test(key) || typeof value === "string") continue;
    const id = nextFile++;
    const file: File = {
      id,
      name: value.name,
      contentType: value.type || "application/octet-stream",
      bytes: Buffer.from(await value.arrayBuffer()),
    };
    files.set(id, file);
    made.push({
      id,
      name: file.name,
      filename: file.name,
      content_type: file.contentType,
      size: file.bytes.length,
      url: fileUrl(file),
    });
  }
  if (made.length === 0) return send(res, 400, { message: "At least one file is required" });
  return send(res, 201, made);
}

function create(res: ServerResponse, b: Record<string, unknown>) {
  const stateId = typeof b.workflow_state_id === "number" ? b.workflow_state_id : undefined;
  const workflow = stateId === undefined ? undefined : workflowOf(stateId);
  if (!workflow || stateId === undefined) {
    return send(res, 422, { message: "Unprocessable", errors: { workflow_state_id: "not found" } });
  }
  if (typeof b.name !== "string" || !b.name)
    return send(res, 400, { message: "Schema mismatch", errors: { name: "missing-required-key" } });
  if (b.group_id !== undefined && !groups.some((g) => g.id === b.group_id)) {
    return send(res, 422, { message: "Unprocessable", errors: { group_id: "not found" } });
  }
  const story: Story = {
    id: nextStory++,
    name: b.name,
    description: typeof b.description === "string" ? b.description : "",
    story_type: typeof b.story_type === "string" ? b.story_type : "feature",
    workflow_id: workflow.id,
    workflow_state_id: stateId,
    ...(typeof b.group_id === "string" && { group_id: b.group_id }),
    labels: Array.isArray(b.labels) ? b.labels.map((l) => String((l as { name?: unknown }).name)) : [],
    file_ids: Array.isArray(b.file_ids) ? b.file_ids.map(Number) : [],
    created_at: new Date().toISOString(),
  };
  stories.unshift(story);
  return send(res, 201, storyBody(story));
}

/** Moves a story and tells every webhook, signed as Shortcut signs. */
async function move(story: Story, to: number) {
  const workflow = workflowOf(to);
  if (!workflow || story.workflow_state_id === to) return;
  const from = story.workflow_state_id;
  story.workflow_state_id = to;
  story.workflow_id = workflow.id;
  const event = JSON.stringify({
    id: crypto.randomUUID(),
    changed_at: new Date().toISOString(),
    version: "v1",
    primary_id: story.id,
    member_id: "member-1",
    actions: [
      {
        id: story.id,
        entity_type: "story",
        action: "update",
        name: story.name,
        changes: { workflow_state_id: { new: to, old: from } },
      },
    ],
    references: [to, from].map((id) => ({ id, entity_type: "workflow-state", name: stateOf(id)?.name })),
  });
  for (const hook of webhooks) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (hook.secret) headers["payload-signature"] = createHmac("sha256", hook.secret).update(event).digest("hex");
    try {
      const res = await fetch(hook.url, { method: "POST", headers, body: event });
      console.log(`[fake-shortcut] webhook ${hook.url} answered ${res.status}`);
    } catch (err) {
      console.error(`[fake-shortcut] webhook ${hook.url} failed:`, err);
    }
  }
}

function storyBody(s: Story) {
  return {
    ...s,
    entity_type: "story",
    labels: s.labels.map((name) => ({ name })),
    completed: stateOf(s.workflow_state_id)?.type === "done",
    app_url: `${ORIGIN}/${workspace.url_slug}/story/${s.id}`,
  };
}

function stateOf(id: number): State | undefined {
  return workflows.flatMap((w) => w.states).find((s) => s.id === id);
}

function workflowOf(stateId: number): Workflow | undefined {
  return workflows.find((w) => w.states.some((s) => s.id === stateId));
}

function fileUrl(f: File): string {
  return `${ORIGIN}/files/${f.id}/${encodeURIComponent(f.name)}`;
}

// Pages

function board(): string {
  const columns = (workflows[0]?.states ?? []).map((state) => {
    const cards = stories
      .filter((s) => s.workflow_state_id === state.id)
      .map(
        (s) => `<a class="card ${s.story_type}" href="/${workspace.url_slug}/story/${s.id}">
          <div class="meta">${esc(s.story_type)} · sc-${s.id}</div>
          <div class="title">${esc(s.name)}</div>
          <div class="tags">${s.labels.map((l) => `<span>${esc(l)}</span>`).join("")}</div>
        </a>`,
      )
      .join("");
    return `<section><h3>${esc(state.name)}</h3>${cards}</section>`;
  });
  return shell(
    "Stories",
    `<div class="board">${columns.join("")}</div><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function storyView(s: Story): string {
  const state = stateOf(s.workflow_state_id);
  const workflow = workflowOf(s.workflow_state_id);
  const moves = (workflow?.states ?? [])
    .map(
      (st) =>
        `<button name="state" value="${st.id}" ${st.id === s.workflow_state_id ? "disabled" : ""}>${esc(st.name)}</button>`,
    )
    .join("");
  const attached = s.file_ids.flatMap((id) => {
    const f = files.get(id);
    return f ? [`<a href="${esc(fileUrl(f))}">📎 ${esc(f.name)}</a>`] : [];
  });
  return shell(
    `sc-${s.id}`,
    `
    <div class="crumbs"><a href="/${workspace.url_slug}/stories">← Stories</a></div>
    <div class="head ${esc(s.story_type)}"><span class="meta">${esc(s.story_type.toUpperCase())} · sc-${s.id}</span><h1>${esc(s.name)}</h1></div>
    <div class="grid">
      <main><h2>Description</h2><div class="rich">${markdown(s.description)}</div></main>
      <aside>
        <dl><dt>State</dt><dd data-testid="state">${esc(state?.name ?? "")}</dd><dt>Workflow</dt><dd>${esc(workflow?.name ?? "")}</dd>
        <dt>Team</dt><dd>${esc(groups.find((g) => g.id === s.group_id)?.name ?? "None")}</dd><dt>Labels</dt><dd>${esc(s.labels.join(", ") || "None")}</dd></dl>
        <h2>Move to</h2><form method="post" action="/${workspace.url_slug}/story/${s.id}/move" class="moves">${moves}</form>
        <h2>Files (${attached.length})</h2>${attached.join("<br>")}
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
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Shortcut (local fake)</title><style>
    body{margin:0;font:14px system-ui,sans-serif;color:#1f2330;background:#f6f6fb}
    header{background:#494bcb;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.8}
    .wrap{padding:16px 24px}.crumbs{margin-bottom:12px}.crumbs a,aside a{color:#494bcb}
    .board{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}section{background:#ecedf6;border-radius:6px;padding:8px;min-height:300px}
    section h3{margin:4px 6px 10px;font-size:13px;color:#5b5f73}
    .card{display:block;background:#fff;border-radius:4px;padding:8px 10px;margin-bottom:8px;text-decoration:none;color:inherit;border-left:4px solid #58b1e4}
    .card.bug{border-left-color:#e75569}.card .title{font-weight:600;margin:4px 0}.meta{font-size:12px;color:#5b5f73}
    .tags span{display:inline-block;background:#e1e2ef;border-radius:3px;padding:0 6px;margin:2px 4px 2px 0;font-size:11px}
    .head{background:#fff;border-left:6px solid #58b1e4;padding:12px 16px;margin-bottom:12px}.head.bug{border-left-color:#e75569}.head h1{margin:4px 0 0;font-size:20px}
    .grid{display:grid;grid-template-columns:1fr 300px;gap:16px}main,aside{background:#fff;padding:12px 16px}
    h2{font-size:13px;text-transform:uppercase;color:#5b5f73;border-bottom:1px solid #e1e2ef;padding-bottom:4px}
    .rich img{max-width:100%;border:1px solid #e1e2ef}dl{display:grid;grid-template-columns:90px 1fr;gap:6px}dt{color:#5b5f73}dd{margin:0}
    .moves{display:flex;flex-wrap:wrap;gap:6px}.moves button{padding:4px 8px}
  </style></head><body><header>Shortcut <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(`[fake-shortcut] Shortcut stand-in on ${ORIGIN} (workspace "${workspace.name}", token "${TOKEN}")`);
});
