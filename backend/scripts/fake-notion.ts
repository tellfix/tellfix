// A stand-in for Notion, for running the Notion destination end to end
// without a real Notion integration: the authorize page (where the person
// picks which databases to share) and token endpoint (HTTP Basic, rotating
// refresh tokens), the API calls the integration makes at the pinned
// Notion-Version, a database view and page views to look at, the File
// Upload API, the integration's one webhook subscription (its verification
// request, and events signed as Notion signs them), and a way to remove the
// connection. Changing a page's status on its page sends the
// `page.properties_updated` event Notion would, a moment later.
//
//   pnpm -F @tellfix/backend fake:notion     # http://localhost:8803
//
// Point the backend at it with NOTION_URL=http://localhost:8803 (it serves
// the authorize page, the token endpoint, the API under /v1 and the pages),
// NOTION_CLIENT_ID=fake-notion-client, NOTION_CLIENT_SECRET=
// fake-notion-secret and NOTION_WEBHOOK_TOKEN=secret_fake-notion-webhook.
// FAKE_NOTION_WEBHOOK_URL is where events go (http://localhost:8787/
// webhooks/notion unless set). Like Notion's, tokens don't expire and the
// token endpoint sends no expires_in; FAKE_NOTION_TOKEN_TTL, a test knob
// Notion lacks, makes them last that many seconds and says so in
// expires_in, so the backend's refresh and rotation get exercised. FAKE_NOTION_UPLOAD_LIMIT caps an upload in
// bytes, as a free workspace's 5 MiB does. Everything is in memory and gone
// on restart. Dev only.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { body, esc, page, redirect, send } from "./fake-http.ts";

const PORT = Number(process.env.FAKE_NOTION_PORT ?? 8803);
const CLIENT_ID = process.env.FAKE_NOTION_CLIENT_ID ?? "fake-notion-client";
const CLIENT_SECRET = process.env.FAKE_NOTION_CLIENT_SECRET ?? "fake-notion-secret";
const WEBHOOK_URL = process.env.FAKE_NOTION_WEBHOOK_URL ?? "http://localhost:8787/webhooks/notion";
const WEBHOOK_TOKEN = process.env.FAKE_NOTION_WEBHOOK_TOKEN ?? "secret_fake-notion-webhook";
const TOKEN_TTL = process.env.FAKE_NOTION_TOKEN_TTL ? Number(process.env.FAKE_NOTION_TOKEN_TTL) : null;
const UPLOAD_LIMIT = Number(process.env.FAKE_NOTION_UPLOAD_LIMIT ?? 5 * 1024 * 1024);
const VERSION = "2026-12-01";
const ORIGIN = `http://localhost:${PORT}`;

const WORKSPACE = { id: "7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", name: "Demo workspace" };

interface Option {
  id: string;
  name: string;
  color: string;
}
interface Property {
  id: string;
  name: string;
  type: "title" | "status" | "select" | "multi_select" | "checkbox" | "rich_text";
  options?: Option[];
  groups?: Array<{ id: string; name: string; option_ids: string[] }>;
}
interface DataSource {
  id: string;
  name: string;
  properties: Property[];
}

const DATA_SOURCES: DataSource[] = [
  {
    id: "2b9f0c1e-3d4a-4b5c-8d6e-7f8091a2b3c4",
    name: "Bug tracker",
    properties: [
      { id: "title", name: "Task name", type: "title" },
      {
        id: "s%3Ft",
        name: "Status",
        type: "status",
        options: [
          { id: "o-todo", name: "Not started", color: "default" },
          { id: "o-doing", name: "In progress", color: "blue" },
          { id: "o-done", name: "Done", color: "green" },
        ],
        groups: [
          { id: "g-todo", name: "To-do", option_ids: ["o-todo"] },
          { id: "g-doing", name: "In progress", option_ids: ["o-doing"] },
          { id: "g-done", name: "Complete", option_ids: ["o-done"] },
        ],
      },
      { id: "t%40p", name: "Type", type: "select", options: [{ id: "k-bug", name: "Bug", color: "red" }] },
      { id: "pr%3D", name: "Priority", type: "select", options: [] },
      { id: "nt", name: "Notes", type: "rich_text" },
    ],
  },
  {
    id: "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f",
    name: "Reading list",
    properties: [{ id: "title", name: "Name", type: "title" }],
  },
];

/** The data source a page is in: always one of the above. */
function sourceOf(id: string): DataSource {
  const found = DATA_SOURCES.find((d) => d.id === id);
  if (!found) throw new Error(`no data source ${id}`);
  return found;
}

interface Page {
  id: string;
  dataSource: string;
  values: Record<string, unknown>;
  blocks: unknown[];
}

const codes = new Set<string>();
/** Access tokens that work, and until when (epoch ms). */
const access = new Map<string, number>();
/** Refresh tokens that work: each once, as Notion rotates both on a refresh. */
const refreshes = new Set<string>();
const pages: Page[] = [];
const uploads = new Map<string, { filename: string; contentType: string; bytes?: Buffer }>();

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    console.error("[fake-notion]", err);
    send(res, 500, { object: "error", status: 500, code: "internal_server_error", message: "fake notion fell over" });
  });
});

function error(res: ServerResponse, status: number, code: string, message: string) {
  send(res, status, { object: "error", status, code, message });
}

const hex = (id: string) => id.replaceAll("-", "");

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", ORIGIN);
  const method = req.method ?? "GET";
  const p = url.pathname;
  console.log(`[fake-notion] ${method} ${p}`);

  // Pages, for people: no token, like a signed-in browser.
  if (method === "GET" && p === "/") return redirect(res, `/db/${DATA_SOURCES[0]?.id ?? ""}`);
  if (method === "GET" && p === "/v1/oauth/authorize") return page(res, authorize(url));
  if (method === "POST" && p === "/v1/oauth/token") return token(req, res);
  if (method === "GET" && p === "/connections") return page(res, connectionsPage());
  if (method === "POST" && p === "/connections/remove") {
    // Removing the connection ends its tokens.
    access.clear();
    refreshes.clear();
    return redirect(res, "/connections");
  }
  if (method === "POST" && p === "/connections/verify") {
    // What making the subscription in Notion's settings sends.
    await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verification_token: WEBHOOK_TOKEN }),
    }).catch(() => {});
    return redirect(res, "/connections");
  }
  const db = /^\/db\/([0-9a-f-]+)$/.exec(p);
  if (method === "GET" && db) {
    const ds = DATA_SOURCES.find((d) => d.id === db[1]);
    return ds ? page(res, databaseView(ds)) : error(res, 404, "object_not_found", "Not found");
  }
  const file = /^\/files\/([0-9a-f-]+)$/.exec(p);
  if (method === "GET" && file) {
    const found = uploads.get(file[1] ?? "");
    if (!found?.bytes) return error(res, 404, "object_not_found", "File not found");
    res.writeHead(200, { "content-type": found.contentType });
    return res.end(found.bytes);
  }
  const view = /^\/([0-9a-f]{32})(\/status)?$/.exec(p);
  if (view) {
    const found = pages.find((x) => hex(x.id) === view[1]);
    if (!found) return error(res, 404, "object_not_found", "Page not found");
    if (method === "POST" && view[2]) {
      const form = new URLSearchParams((await body(req)).toString("utf8"));
      const ds = sourceOf(found.dataSource);
      const status = ds.properties.find((x) => x.type === "status");
      if (!status) return error(res, 400, "validation_error", "This database has no status property.");
      found.values[status.id] = { status: { id: form.get("option") ?? "" } };
      changed(found);
      return redirect(res, `/${view[1]}`);
    }
    return page(res, pageView(found));
  }

  if (!p.startsWith("/v1/")) return error(res, 404, "invalid_request_url", `No route for ${p}`);
  const auth = req.headers.authorization ?? "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  const until = access.get(bearer);
  if (until === undefined || until < Date.now()) return error(res, 401, "unauthorized", "API token is invalid.");
  if (req.headers["notion-version"] !== VERSION)
    return error(res, 400, "missing_version", `Notion-Version must be ${VERSION}.`);
  const a = p.slice("/v1".length);
  const json = async () => JSON.parse((await body(req)).toString("utf8")) as Record<string, unknown>;

  if (method === "POST" && a === "/search") {
    const results = DATA_SOURCES.map((d) => ({
      object: "data_source",
      id: d.id,
      title: richText(d.name),
      in_trash: false,
      parent: { type: "database_id", database_id: randomUUID() },
    }));
    return send(res, 200, { object: "list", results, has_more: false, next_cursor: null, type: "page_or_data_source" });
  }
  const dsRoute = /^\/data_sources\/([0-9a-f-]+)$/.exec(a);
  if (method === "GET" && dsRoute) {
    const ds = DATA_SOURCES.find((d) => d.id === dsRoute[1]);
    if (!ds) return error(res, 404, "object_not_found", `Could not find data_source with ID: ${dsRoute[1]}.`);
    return send(res, 200, {
      object: "data_source",
      id: ds.id,
      title: richText(ds.name),
      in_trash: false,
      properties: schemaOf(ds),
    });
  }
  if (method === "POST" && a === "/file_uploads") {
    const b = await json();
    const id = randomUUID();
    uploads.set(id, {
      filename: String(b.filename ?? "file"),
      contentType: String(b.content_type ?? "application/octet-stream"),
    });
    return send(res, 200, {
      object: "file_upload",
      id,
      status: "pending",
      upload_url: `${ORIGIN}/v1/file_uploads/${id}/send`,
    });
  }
  const sendRoute = /^\/file_uploads\/([0-9a-f-]+)\/send$/.exec(a);
  if (method === "POST" && sendRoute) {
    const upload = uploads.get(sendRoute[1] ?? "");
    if (!upload) return error(res, 404, "object_not_found", "Could not find file upload.");
    const raw = await body(req);
    const form = await new Request(ORIGIN, {
      method: "POST",
      headers: { "content-type": req.headers["content-type"] ?? "" },
      body: new Uint8Array(raw),
    }).formData();
    const value = form.get("file");
    if (!value || typeof value === "string") return error(res, 400, "validation_error", "file is required.");
    const bytes = Buffer.from(await value.arrayBuffer());
    if (bytes.length > UPLOAD_LIMIT)
      return error(res, 400, "validation_error", "The file is larger than your workspace's upload limit.");
    upload.bytes = bytes;
    return send(res, 200, { object: "file_upload", id: sendRoute[1], status: "uploaded", filename: upload.filename });
  }
  if (method === "POST" && a === "/pages") {
    const b = await json();
    const parent = b.parent as { type?: string; data_source_id?: string } | undefined;
    const ds = DATA_SOURCES.find((d) => parent?.type === "data_source_id" && d.id === parent.data_source_id);
    if (!ds) return error(res, 400, "validation_error", "body.parent.data_source_id should be a valid data source.");
    const children = Array.isArray(b.children) ? b.children : [];
    if (children.length > 100) return error(res, 400, "validation_error", "body.children.length should be ≤ 100.");
    const created: Page = { id: randomUUID(), dataSource: ds.id, values: {}, blocks: children };
    const problem = write(ds, created, (b.properties ?? {}) as Record<string, unknown>);
    if (problem) return error(res, 400, "validation_error", problem);
    pages.unshift(created);
    return send(res, 200, { object: "page", id: created.id, url: `${ORIGIN}/${hex(created.id)}` });
  }
  const children = /^\/blocks\/([0-9a-f-]+)\/children$/.exec(a);
  if (method === "PATCH" && children) {
    const found = pages.find((x) => x.id === children[1]);
    if (!found) return error(res, 404, "object_not_found", "Could not find block.");
    const b = await json();
    found.blocks.push(...(Array.isArray(b.children) ? b.children : []));
    return send(res, 200, { object: "list", results: [] });
  }
  const one = /^\/pages\/([0-9a-f-]+)$/.exec(a);
  if (one) {
    const found = pages.find((x) => x.id === one[1] || hex(x.id) === one[1]);
    if (!found) return error(res, 404, "object_not_found", `Could not find page with ID: ${one[1]}.`);
    const ds = sourceOf(found.dataSource);
    if (method === "PATCH") {
      const b = await json();
      const problem = write(ds, found, (b.properties ?? {}) as Record<string, unknown>);
      if (problem) return error(res, 400, "validation_error", problem);
      // A change made through the API is told to the webhook too, as Notion does.
      changed(found);
    }
    return send(res, 200, {
      object: "page",
      id: found.id,
      in_trash: false,
      url: `${ORIGIN}/${hex(found.id)}`,
      properties: pagePropertiesOf(ds, found),
    });
  }
  return error(res, 400, "invalid_request_url", `No route for ${method} ${a}`);
}

function richText(s: string) {
  return [{ type: "text", text: { content: s }, plain_text: s }];
}

function schemaOf(ds: DataSource) {
  return Object.fromEntries(
    ds.properties.map((x) => [
      x.name,
      {
        id: x.id,
        name: x.name,
        type: x.type,
        [x.type]: x.options ? { options: x.options, ...(x.groups && { groups: x.groups }) } : {},
      },
    ]),
  );
}

/** Writes values keyed by property id or name; a reason it can't. A select's
 *  new option is added, as Notion does. */
function write(ds: DataSource, target: Page, values: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(values)) {
    const prop = ds.properties.find((x) => x.id === key || x.name === key);
    if (!prop) return `${key} is not a property that exists.`;
    const v = value as Record<string, unknown>;
    if (!(prop.type in v)) return `${prop.name} is expected to be ${prop.type}.`;
    if (prop.type === "select" && v.select && typeof v.select === "object" && "name" in v.select) {
      const name = String((v.select as { name: unknown }).name);
      let option = prop.options?.find((o) => o.name === name);
      if (!option) {
        option = { id: randomBytes(4).toString("hex"), name, color: "gray" };
        prop.options = [...(prop.options ?? []), option];
      }
      target.values[prop.id] = { select: { id: option.id } };
      continue;
    }
    target.values[prop.id] = value;
  }
  return null;
}

function optionOf(prop: Property, value: unknown): Option | null {
  const id = (value as { id?: string } | null)?.id;
  return prop.options?.find((o) => o.id === id) ?? null;
}

function pagePropertiesOf(ds: DataSource, target: Page) {
  return Object.fromEntries(
    ds.properties.map((x) => {
      const v = (target.values[x.id] ?? {}) as Record<string, unknown>;
      const shown =
        x.type === "status" || x.type === "select"
          ? optionOf(x, v[x.type])
          : x.type === "checkbox"
            ? v.checkbox === true
            : (v[x.type] ??
              (x.type === "multi_select" ? [] : x.type === "title" || x.type === "rich_text" ? [] : null));
      return [x.name, { id: x.id, type: x.type, [x.type]: shown }];
    }),
  );
}

function titleOf(target: Page): string {
  const t = target.values.title as { title?: Array<{ text?: { content?: string } }> } | undefined;
  return t?.title?.map((r) => r.text?.content ?? "").join("") || "Untitled";
}

/** Tells the webhook a page's properties changed, ids only, signed as Notion
 *  signs: `sha256=` and the hex HMAC-SHA256 of the body, keyed with the
 *  subscription's verification token. A moment later, as Notion's are. */
function changed(target: Page) {
  const event = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    workspace_id: WORKSPACE.id,
    workspace_name: WORKSPACE.name,
    subscription_id: "fake-subscription",
    integration_id: "fake-integration",
    type: "page.properties_updated",
    authors: [{ id: "fake-user", type: "person" }],
    attempt_number: 1,
    api_version: VERSION,
    entity: { id: target.id, type: "page" },
    data: { parent: { id: target.dataSource, type: "data_source" }, updated_properties: ["s%3Ft"] },
  };
  setTimeout(() => {
    const raw = JSON.stringify(event);
    const signature = `sha256=${createHmac("sha256", WEBHOOK_TOKEN).update(raw).digest("hex")}`;
    fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-notion-signature": signature },
      body: raw,
    })
      .then((r) => console.log(`[fake-notion] webhook answered ${r.status}`))
      .catch((err: unknown) => console.error("[fake-notion] webhook failed:", err));
  }, 300);
}

/** The token endpoint: JSON in, the client as HTTP Basic; a code once, or a
 *  refresh token once (Notion rotates both), a new pair out. */
async function token(req: IncomingMessage, res: ServerResponse) {
  const basic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`;
  if (req.headers.authorization !== basic)
    return send(res, 401, { error: "invalid_client", error_description: "Client authentication failed." });
  let b: Record<string, string>;
  try {
    b = JSON.parse((await body(req)).toString("utf8")) as Record<string, string>;
  } catch {
    return send(res, 400, { error: "invalid_request", error_description: "Body must be JSON." });
  }
  if (b.grant_type === "authorization_code") {
    if (!codes.delete(b.code ?? ""))
      return send(res, 400, { error: "invalid_grant", error_description: "Invalid code." });
    return send(res, 200, issue());
  }
  if (b.grant_type === "refresh_token") {
    if (!refreshes.delete(b.refresh_token ?? ""))
      return send(res, 400, { error: "invalid_grant", error_description: "Invalid code: this code has been revoked." });
    return send(res, 200, issue());
  }
  return send(res, 400, { error: "unsupported_grant_type" });
}

function issue() {
  const accessToken = `fake-notion-at-${randomBytes(12).toString("hex")}`;
  const refreshToken = `fake-notion-rt-${randomBytes(12).toString("hex")}`;
  access.set(accessToken, TOKEN_TTL === null ? Infinity : Date.now() + TOKEN_TTL * 1000);
  refreshes.add(refreshToken);
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "bearer",
    bot_id: "b0b0b0b0-1111-4222-8333-444455556666",
    workspace_id: WORKSPACE.id,
    workspace_name: WORKSPACE.name,
    workspace_icon: null,
    owner: { type: "user", user: { object: "user", id: "fake-user" } },
    duplicated_template_id: null,
    ...(TOKEN_TTL !== null && { expires_in: TOKEN_TTL }),
  };
}

// Pages

function authorize(url: URL): string {
  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const problems = [
    url.searchParams.get("client_id") !== CLIENT_ID && "unknown client_id",
    !/^https?:\/\//.test(redirectUri) && "invalid redirect_uri",
    url.searchParams.get("response_type") !== "code" && "response_type must be code",
    url.searchParams.get("owner") !== "user" && "owner must be user",
    !state && "missing state",
  ].filter(Boolean);
  if (problems.length > 0)
    return shell(
      "Something went wrong",
      `<div class="consent"><h1>Something went wrong</h1><p>${esc(problems.join(", "))}</p></div>`,
    );
  const code = randomBytes(12).toString("hex");
  codes.add(code);
  const back = (params: Record<string, string>) => {
    const to = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, state })) to.searchParams.set(k, v);
    return esc(to.toString());
  };
  return shell(
    "Connect",
    `
    <div class="consent">
      <h1>Tellfix wants to connect to ${esc(WORKSPACE.name)}</h1>
      <p>Pages Tellfix can access:</p>
      <ul>${DATA_SOURCES.map((d) => `<li>☑ ${esc(d.name)}</li>`).join("")}</ul>
      <div class="actions">
        <a class="button plain" href="${back({ error: "access_denied" })}">Cancel</a>
        <a class="button" href="${back({ code })}">Allow access</a>
      </div>
    </div>`,
  );
}

function connectionsPage(): string {
  const connected = access.size > 0 || refreshes.size > 0;
  return shell(
    "Connections",
    `
    <div class="consent">
      <h1>Tellfix</h1>
      <p>${connected ? `Connected to ${esc(WORKSPACE.name)}.` : "Not connected."}</p>
      ${connected ? `<form method="post" action="/connections/remove"><button class="button danger" type="submit">Remove connection</button></form>` : ""}
      <h2>Webhook subscription</h2>
      <p>${esc(WEBHOOK_URL)}</p>
      <form method="post" action="/connections/verify"><button class="button plain" type="submit">Send verification token</button></form>
    </div>`,
  );
}

function databaseView(ds: DataSource): string {
  const status = ds.properties.find((x) => x.type === "status");
  const rows = pages
    .filter((x) => x.dataSource === ds.id)
    .map((x) => {
      const option = status
        ? optionOf(status, (x.values[status.id] as { status?: unknown } | undefined)?.status)
        : null;
      return `<a class="row" href="/${hex(x.id)}">${esc(titleOf(x))} <small>${esc(option?.name ?? "")}</small></a>`;
    });
  return shell(
    ds.name,
    `<h1>${esc(ds.name)}</h1>${rows.join("") || `<p class="empty">No pages</p>`}<p><a href="/connections">Connections</a></p><script>setTimeout(() => location.reload(), 4000)</script>`,
  );
}

function pageView(target: Page): string {
  const ds = sourceOf(target.dataSource);
  const props = pagePropertiesOf(ds, target) as Record<string, Record<string, unknown>>;
  const status = ds.properties.find((x) => x.type === "status");
  const current = status
    ? optionOf(status, (target.values[status.id] as { status?: unknown } | undefined)?.status)
    : null;
  const shown = ds.properties
    .filter((x) => x.type !== "title")
    .map((x) => {
      const v = props[x.name]?.[x.type];
      const text =
        v && typeof v === "object" && "name" in v
          ? String((v as { name: unknown }).name)
          : Array.isArray(v)
            ? v.map((o: { name?: string }) => o.name ?? "").join(", ")
            : String(v ?? "");
      return `<dt>${esc(x.name)}</dt><dd data-testid="prop-${esc(x.name)}">${esc(text)}</dd>`;
    })
    .join("");
  const picker = status
    ? `<form method="post" action="/${hex(target.id)}/status"><select name="option" aria-label="Set status">${(status.options ?? []).map((o) => `<option value="${esc(o.id)}"${o.id === current?.id ? " selected" : ""}>${esc(o.name)}</option>`).join("")}</select> <button class="button" type="submit">Set status</button></form>`
    : "";
  return shell(
    titleOf(target),
    `
    <div class="crumbs"><a href="/db/${ds.id}">← ${esc(ds.name)}</a></div>
    <h1>${esc(titleOf(target))}</h1>
    <dl>${shown}</dl>
    ${picker}
    <hr><div class="blocks">${target.blocks.map(block).join("")}</div>`,
  );
}

/** A block as Notion shows it, enough to see the report. */
function block(raw: unknown): string {
  const b = raw as { type: string } & Record<
    string,
    {
      rich_text?: Array<{ text: { content: string; link?: { url: string } | null } }>;
      type?: string;
      file_upload?: { id: string };
      external?: { url: string };
    }
  >;
  const inner = b[b.type];
  const text = (inner?.rich_text ?? [])
    .map((r) => (r.text.link ? `<a href="${esc(r.text.link.url)}">${esc(r.text.content)}</a>` : esc(r.text.content)))
    .join("");
  switch (b.type) {
    case "image": {
      const src =
        inner?.type === "file_upload" ? `${ORIGIN}/files/${inner.file_upload?.id ?? ""}` : (inner?.external?.url ?? "");
      return `<p><img alt="image" data-source="${esc(inner?.type ?? "")}" src="${esc(src)}"></p>`;
    }
    case "heading_3":
      return `<h3>${text}</h3>`;
    case "quote":
      return `<blockquote>${text}</blockquote>`;
    case "bulleted_list_item":
      return `<li>${text}</li>`;
    case "code":
      return `<pre>${text}</pre>`;
    default:
      return `<p>${text}</p>`;
  }
}

function shell(title: string, content: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} - Notion (local fake)</title><style>
    body{margin:0;font:15px system-ui,sans-serif;color:#37352f;background:#fff}
    header{background:#191919;color:#fff;padding:10px 20px;font-weight:600}header small{font-weight:400;opacity:.8}
    .wrap{padding:16px 48px;max-width:900px}.crumbs{margin-bottom:12px}a{color:#2383e2}
    .row{display:block;padding:8px;border-bottom:1px solid #eee;color:inherit;text-decoration:none}.row small{color:#787774;margin-left:8px}
    .empty{color:#787774}dl{display:grid;grid-template-columns:120px 1fr;gap:6px}dt{color:#787774}dd{margin:0}
    .blocks img{max-width:100%;border:1px solid #eee}pre{background:#f7f6f3;padding:8px;white-space:pre-wrap}
    blockquote{border-left:3px solid #37352f;margin:0;padding-left:12px;white-space:pre-wrap}
    .consent{max-width:520px;margin:60px auto;border:1px solid #eee;border-radius:12px;padding:24px 32px}.consent h1{font-size:20px}
    .actions{display:flex;justify-content:flex-end;gap:10px;margin-top:20px}
    .button{background:#2383e2;color:#fff;border:0;border-radius:6px;padding:8px 16px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
    .button.plain{background:#fff;color:#37352f;border:1px solid #ddd}.button.danger{background:#eb5757}
  </style></head><body><header>Notion <small>local fake for Tellfix development</small></header><div class="wrap">${content}</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(
    `[fake-notion] Notion stand-in on ${ORIGIN} (workspace "${WORKSPACE.name}", client id "${CLIENT_ID}", tokens last ${TOKEN_TTL === null ? "forever" : `${TOKEN_TTL}s`}, events to ${WEBHOOK_URL})`,
  );
});
