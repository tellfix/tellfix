import { createHmac, randomUUID } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface NotionCall {
  method: string;
  /** From the host on, with the query. */
  path: string;
  headers: Record<string, string>;
  /** Parsed JSON, or a form's fields (files by name). */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

export const NO_TOKEN = "no-access-1";
export const NO_REFRESH = "no-refresh-1";
export const NO_WORKSPACE = { id: "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e", name: "Fabrikam HQ" };
/** The Bugs data source the person shared. */
export const NO_DS = "11111111-2222-4333-8444-555555555555";

/** The Bugs data source's schema, as Notion answers it, keyed by name. */
export function bugsSchema(): Record<string, Record<string, unknown>> {
  return {
    Name: { id: "title", name: "Name", type: "title", title: {} },
    Status: {
      id: "st%3A",
      name: "Status",
      type: "status",
      status: {
        default_option: "Not started",
        options: [
          { id: "o-new", name: "Not started", color: "default" },
          { id: "o-doing", name: "In progress", color: "blue" },
          { id: "o-done", name: "Done", color: "green" },
        ],
        groups: [
          { id: "g1", name: "To-do", option_ids: ["o-new"] },
          { id: "g2", name: "In progress", option_ids: ["o-doing"] },
          { id: "g3", name: "Complete", option_ids: ["o-done"] },
        ],
      },
    },
    Kind: { id: "kd", name: "Kind", type: "select", select: { options: [{ id: "k-bug", name: "Bug", color: "red" }] } },
    Importance: { id: "im", name: "Importance", type: "multi_select", multi_select: { options: [] } },
    Fixed: { id: "fx", name: "Fixed", type: "checkbox", checkbox: {} },
    Notes: { id: "nt", name: "Notes", type: "rich_text", rich_text: {} },
  };
}

export interface FakePage {
  id: string;
  /** Values as written, by property id. */
  values: Record<string, unknown>;
  children: unknown[];
  in_trash: boolean;
  /** Shared no more: reading it is a 404. */
  hidden?: boolean;
}

/**
 * Stubs global fetch with the slice of Notion's sign-in and API the backend
 * calls: one workspace with the Bugs data source. The token endpoint takes
 * only the code "good-code" (with the test client as HTTP Basic) and
 * refresh tokens it handed out, each once (Notion rotates both); the API
 * takes only the newest access token, and only with the pinned version.
 * Requests to any other host go to the real fetch.
 * `rejectAll`: the API refuses every token, as for a removed connection.
 * `deadGrant`: the token endpoint refuses refreshes with invalid_grant.
 * `uploadTooBig`: the workspace refuses the file, as a free plan's 5 MiB limit does.
 */
export function fakeNotion(
  opts: { rejectAll?: boolean; deadGrant?: boolean; uploadTooBig?: boolean; noRefreshToken?: boolean } = {},
) {
  const calls: NotionCall[] = [];
  const pages = new Map<string, FakePage>();
  const uploads = new Map<string, { filename: string; status: string }>();
  const schema = bugsSchema();
  const state = { access: NO_TOKEN, refreshes: new Set([NO_REFRESH]), issued: 1 };

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.notion.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body =
      raw instanceof FormData
        ? Object.fromEntries([...raw.entries()].map(([k, v]) => [k, v instanceof File ? v.name : v]))
        : typeof raw === "string"
          ? (JSON.parse(raw) as unknown)
          : undefined;
    calls.push({ method, path: url.pathname + url.search, headers, body });
    const reply =
      url.pathname === "/v1/oauth/token"
        ? token(method, headers, body as Record<string, string>)
        : api(method, url, headers, body);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  const err = (status: number, code: string, message: string): Reply => ({
    status,
    body: { object: "error", status, code, message },
  });

  function issue(): Reply {
    state.issued++;
    state.access = `no-access-${state.issued}`;
    const refresh = `no-refresh-${state.issued}`;
    state.refreshes.add(refresh);
    return {
      status: 200,
      body: {
        access_token: state.access,
        // A grant from before Notion handed out refresh tokens.
        refresh_token: opts.noRefreshToken ? null : refresh,
        token_type: "bearer",
        bot_id: "b0b0b0b0-0000-4000-8000-000000000001",
        workspace_id: NO_WORKSPACE.id,
        workspace_name: NO_WORKSPACE.name,
        workspace_icon: null,
        owner: { type: "user", user: { object: "user", id: "u1" } },
        duplicated_template_id: null,
      },
    };
  }

  function token(method: string, headers: Record<string, string>, b: Record<string, string>): Reply {
    if (method !== "POST") return { status: 404, body: { error: "not_found" } };
    const basic = `Basic ${Buffer.from(`${testEnv.NOTION_CLIENT_ID}:${testEnv.NOTION_CLIENT_SECRET}`).toString("base64")}`;
    if (headers.authorization !== basic)
      return { status: 401, body: { error: "invalid_client", error_description: "Client authentication failed." } };
    if (b.grant_type === "authorization_code") {
      if (b.code !== "good-code")
        return { status: 400, body: { error: "invalid_grant", error_description: "Invalid code." } };
      return issue();
    }
    if (b.grant_type === "refresh_token") {
      if (opts.deadGrant || !state.refreshes.delete(b.refresh_token ?? "")) {
        return {
          status: 400,
          body: { error: "invalid_grant", error_description: "Invalid code: this code has been revoked." },
        };
      }
      return issue();
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  const byId = () => new Map(Object.values(schema).map((p) => [p.id as string, p]));

  function propertiesOf(page: FakePage) {
    const out: Record<string, unknown> = {};
    for (const [name, p] of Object.entries(schema)) {
      const type = p.type as string;
      const value = page.values[p.id as string];
      let shown: unknown = value === undefined ? null : (value as Record<string, unknown>)[type];
      if ((type === "status" || type === "select") && shown && typeof shown === "object" && "id" in shown) {
        const options = (p[type] as { options: Array<{ id: string; name: string }> }).options ?? [];
        shown = options.find((o) => o.id === (shown as { id: string }).id) ?? shown;
      }
      if (type === "checkbox") shown = shown === true;
      out[name] = { id: p.id, type, [type]: shown };
    }
    return out;
  }

  /** Values keyed by property id or name, checked against the schema. */
  function write(page: FakePage, properties: Record<string, unknown>): Reply | null {
    const ids = byId();
    for (const [key, value] of Object.entries(properties)) {
      const p = ids.get(key) ?? schema[key];
      if (!p) return err(400, "validation_error", `${key} is not a property that exists.`);
      const type = p.type as string;
      const v = value as Record<string, unknown>;
      if (!(type in v)) return err(400, "validation_error", `${String(p.name)} is expected to be ${type}.`);
      if (type === "status") {
        const id = (v.status as { id?: string } | null)?.id;
        const options = (p.status as { options: Array<{ id: string }> }).options;
        if (id && !options.some((o) => o.id === id)) return err(400, "validation_error", `Invalid status option.`);
      }
      page.values[p.id as string] = value;
    }
    return null;
  }

  function api(method: string, url: URL, headers: Record<string, string>, body: unknown): Reply {
    if (opts.rejectAll || headers.authorization !== `Bearer ${state.access}`)
      return err(401, "unauthorized", "API token is invalid.");
    if (headers["notion-version"] !== "2026-12-01")
      return err(400, "missing_version", "Notion-Version header failed validation.");
    const p = url.pathname.replace(/^\/v1/, "");
    if (method === "POST" && p === "/search") {
      return {
        status: 200,
        body: {
          object: "list",
          results: [
            {
              object: "data_source",
              id: NO_DS,
              title: [{ type: "text", plain_text: "Bugs", text: { content: "Bugs" } }],
              in_trash: false,
              parent: { type: "database_id", database_id: "d1" },
            },
          ],
          has_more: false,
          next_cursor: null,
        },
      };
    }
    const ds = /^\/data_sources\/([^/]+)$/.exec(p);
    if (method === "GET" && ds) {
      if (ds[1] !== NO_DS) return err(404, "object_not_found", `Could not find data_source with ID: ${ds[1]}.`);
      return {
        status: 200,
        body: {
          object: "data_source",
          id: NO_DS,
          title: [{ plain_text: "Bugs" }],
          properties: schema,
          in_trash: false,
        },
      };
    }
    if (method === "POST" && p === "/file_uploads") {
      const b = body as { filename: string };
      const id = randomUUID();
      uploads.set(id, { filename: b.filename, status: "pending" });
      return {
        status: 200,
        body: {
          object: "file_upload",
          id,
          status: "pending",
          upload_url: `https://api.notion.com/v1/file_uploads/${id}/send`,
        },
      };
    }
    const send = /^\/file_uploads\/([^/]+)\/send$/.exec(p);
    if (method === "POST" && send) {
      const upload = uploads.get(send[1]!);
      if (!upload) return err(404, "object_not_found", "Could not find file upload.");
      if (opts.uploadTooBig)
        return err(400, "validation_error", "The file is larger than your workspace's 5 MiB limit.");
      upload.status = "uploaded";
      return {
        status: 200,
        body: { object: "file_upload", id: send[1], status: "uploaded", filename: (body as { file: string }).file },
      };
    }
    if (method === "POST" && p === "/pages") {
      const b = body as {
        parent: { type: string; data_source_id?: string };
        properties: Record<string, unknown>;
        children?: unknown[];
      };
      if (b.parent.type !== "data_source_id" || b.parent.data_source_id !== NO_DS)
        return err(400, "validation_error", "Could not find parent.");
      if ((b.children?.length ?? 0) > 100) return err(400, "validation_error", "body.children.length should be ≤ 100.");
      for (const child of b.children ?? []) {
        const image = (child as { image?: { type: string; file_upload?: { id: string } } }).image;
        if (image?.type === "file_upload" && uploads.get(image.file_upload!.id)?.status !== "uploaded") {
          return err(400, "validation_error", "File upload is not uploaded.");
        }
      }
      const page: FakePage = { id: randomUUID(), values: {}, children: b.children ?? [], in_trash: false };
      const refused = write(page, b.properties);
      if (refused) return refused;
      pages.set(page.id, page);
      return {
        status: 200,
        body: { object: "page", id: page.id, url: `https://www.notion.so/Page-${page.id.replaceAll("-", "")}` },
      };
    }
    const children = /^\/blocks\/([^/]+)\/children$/.exec(p);
    if (method === "PATCH" && children) {
      const page = pages.get(children[1]!);
      if (!page) return err(404, "object_not_found", "Could not find block.");
      page.children.push(...((body as { children: unknown[] }).children ?? []));
      return { status: 200, body: { object: "list", results: [] } };
    }
    const one = /^\/pages\/([^/]+)$/.exec(p);
    if (one) {
      const page = pages.get(one[1]!);
      if (!page || page.hidden) return err(404, "object_not_found", `Could not find page with ID: ${one[1]}.`);
      if (method === "PATCH") {
        const refused = write(page, (body as { properties: Record<string, unknown> }).properties);
        if (refused) return refused;
      }
      return {
        status: 200,
        body: { object: "page", id: page.id, in_trash: page.in_trash, properties: propertiesOf(page) },
      };
    }
    return err(400, "invalid_request_url", `No route for ${method} ${p}`);
  }

  return {
    calls,
    pages,
    schema,
    state,
    /** The body of each page made. */
    created: () =>
      calls.filter((c) => c.method === "POST" && c.path === "/v1/pages").map((c) => c.body as Record<string, unknown>),
    /** Each change to a page's properties. */
    updates: () =>
      calls
        .filter((c) => c.method === "PATCH" && c.path.startsWith("/v1/pages/"))
        .map((c) => ({ path: c.path, body: c.body })),
    /** Each refresh the token endpoint was asked for. */
    refreshes: () =>
      calls.filter(
        (c) => c.path === "/v1/oauth/token" && (c.body as { grant_type?: string }).grant_type === "refresh_token",
      ),
    /** Sets a page's status option, as someone does in Notion. */
    setStatus(pageId: string, optionId: string) {
      pages.get(pageId)!.values["st%3A"] = { status: { id: optionId } };
    },
  };
}

/** An event, signed as Notion signs it, to /webhooks/notion. */
export function sendNotionEvent(
  body: object,
  token = testEnv.NOTION_WEBHOOK_TOKEN!,
  to: { request: typeof app.request } = app,
) {
  const raw = JSON.stringify(body);
  return to.request("/webhooks/notion", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-notion-signature": `sha256=${createHmac("sha256", token).update(raw).digest("hex")}`,
    },
    body: raw,
  });
}

/** What Notion sends when a page's properties change: ids only. */
export function propertiesUpdated(pageId: string, workspaceId = NO_WORKSPACE.id) {
  return {
    id: randomUUID(),
    timestamp: "2026-12-16T10:00:00.000Z",
    workspace_id: workspaceId,
    workspace_name: NO_WORKSPACE.name,
    subscription_id: "sub-1",
    integration_id: "int-1",
    type: "page.properties_updated",
    authors: [{ id: "u1", type: "person" }],
    attempt_number: 1,
    api_version: "2026-12-01",
    entity: { id: pageId, type: "page" },
    data: { parent: { id: NO_DS, type: "data_source" }, updated_properties: ["st%3A"] },
  };
}
