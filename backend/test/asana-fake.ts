import { createHmac, randomBytes } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface AsanaCall {
  method: string;
  /** From the host on, with the query. */
  path: string;
  /** Parsed JSON (`data` unwrapped), the form's fields (files by name), or the token form. */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

/** The access token the fake hands out first, and accepts until it is refreshed. */
export const AS_TOKEN = "as-access-1";
export const AS_REFRESH = "as-refresh-1";
export const AS_USER = { gid: "1100", name: "Ada Lovelace", email: "ada@fabrikam.example" };
export const AS_WORKSPACE = { gid: "1001", name: "Fabrikam" };
/** Website, with two sections; and an archived project. */
export const AS_PROJECT = { gid: "2001", name: "Website" };
export const AS_SECTIONS = [
  { gid: "2101", name: "Inbox" },
  { gid: "2102", name: "Ideas" },
];

export interface FakeTask {
  gid: string;
  name: string;
  completed: boolean;
  projects: string[];
  section?: string;
  html_notes?: string;
  notes?: string;
  attachments: string[];
  /** Made private, out of the connection's reach: reading it is a 403. */
  hidden?: boolean;
}

export interface FakeHook {
  gid: string;
  resource: string;
  target: string;
  secret: string;
  active: boolean;
  filters: unknown;
}

/**
 * Stubs global fetch with the slice of Asana's sign-in and API the backend
 * calls: one user (Ada) in one workspace with the Website project. The
 * token endpoint takes only the code "good-code" (with the test client and
 * a verifier) and refresh tokens it handed out; the API takes only the
 * newest access token. Making a webhook does Asana's handshake against the
 * app, and fails unless the app echoes X-Hook-Secret. Requests to any other
 * host go to the real fetch.
 * `rejectAll`: the API refuses every token, as for a revoked grant.
 * `deadGrant`: the token endpoint refuses refreshes with invalid_grant.
 */
export function fakeAsana(
  opts: {
    rejectAll?: boolean;
    deadGrant?: boolean;
    failWebhooks?: boolean;
    hangWebhooks?: boolean;
    refuseRichText?: boolean;
    /** A webhook whose DELETE answers 500. */
    failDeleteOf?: string;
  } = {},
) {
  const calls: AsanaCall[] = [];
  const tasks = new Map<string, FakeTask>();
  const hooks = new Map<string, FakeHook>();
  const state = { access: AS_TOKEN, refreshes: new Set([AS_REFRESH]), issued: 1, expiresIn: 3600 };
  let nextTask = 3001;
  let nextFile = 4001;
  let nextHook = 5001;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "app.asana.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body =
      raw instanceof FormData
        ? Object.fromEntries([...raw.entries()].map(([k, v]) => [k, v instanceof File ? v.name : v]))
        : typeof raw === "string"
          ? url.pathname === "/-/oauth_token"
            ? Object.fromEntries(new URLSearchParams(raw))
            : (JSON.parse(raw) as { data: unknown }).data
          : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const reply =
      url.pathname === "/-/oauth_token"
        ? token(method, body as Record<string, string>)
        : await api(method, url, body, new Headers(init?.headers).get("authorization"));
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  function issue(): Reply {
    state.issued++;
    state.access = `as-access-${state.issued}`;
    const refresh = `as-refresh-${state.issued}`;
    state.refreshes.add(refresh);
    return {
      status: 200,
      body: {
        access_token: state.access,
        refresh_token: refresh,
        expires_in: state.expiresIn,
        token_type: "bearer",
        data: { id: 1100, gid: AS_USER.gid, name: AS_USER.name, email: AS_USER.email },
      },
    };
  }

  function token(method: string, b: Record<string, string>): Reply {
    if (method !== "POST") return { status: 404, body: { error: "not_found" } };
    if (b.client_id !== testEnv.ASANA_CLIENT_ID || b.client_secret !== testEnv.ASANA_CLIENT_SECRET) {
      return { status: 401, body: { error: "invalid_client", error_description: "The client is not valid." } };
    }
    if (b.grant_type === "authorization_code") {
      if (b.code !== "good-code" || !b.code_verifier)
        return { status: 400, body: { error: "invalid_grant", error_description: "The code is invalid." } };
      return issue();
    }
    if (b.grant_type === "refresh_token") {
      if (!b.redirect_uri)
        return { status: 400, body: { error: "invalid_request", error_description: "redirect_uri is required." } };
      if (opts.deadGrant || !state.refreshes.delete(b.refresh_token ?? "")) {
        return {
          status: 400,
          body: { error: "invalid_grant", error_description: "The refresh token is invalid or has been revoked." },
        };
      }
      return issue();
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  const err = (status: number, message: string): Reply => ({
    status,
    body: {
      errors: [
        { message, help: "For more information on API status codes and how to handle them, read the docs on errors." },
      ],
    },
  });
  const list = (data: unknown[]): Reply => ({ status: 200, body: { data, next_page: null } });

  async function api(method: string, url: URL, body: unknown, authorization: string | null): Promise<Reply> {
    if (opts.rejectAll || authorization !== `Bearer ${state.access}`) return err(401, "Not Authorized");
    const p = url.pathname.replace(/^\/api\/1\.0/, "");
    if (method === "GET" && p === "/users/me") return { status: 200, body: { data: AS_USER } };
    if (method === "GET" && p === "/workspaces") return list([AS_WORKSPACE]);
    if (method === "GET" && p === `/workspaces/${AS_WORKSPACE.gid}/projects`) {
      const all = [
        { ...AS_PROJECT, archived: false },
        { gid: "2009", name: "Old", archived: true },
      ];
      return list(url.searchParams.get("archived") === "false" ? all.filter((x) => !x.archived) : all);
    }
    const project = /^\/projects\/(\d+)(\/sections)?$/.exec(p);
    if (method === "GET" && project) {
      if (project[1] === "2009")
        return project[2]
          ? list([])
          : {
              status: 200,
              body: { data: { gid: "2009", name: "Old", archived: true, workspace: { gid: AS_WORKSPACE.gid } } },
            };
      if (project[1] !== AS_PROJECT.gid) return err(404, `project: Unknown object: ${project[1]}`);
      if (project[2]) return list(AS_SECTIONS);
      return { status: 200, body: { data: { ...AS_PROJECT, archived: false, workspace: { gid: AS_WORKSPACE.gid } } } };
    }
    if (method === "POST" && p === "/tasks") {
      const b = body as { name: string; projects: string[]; html_notes?: string; notes?: string };
      if (!b.projects.every((g) => g === AS_PROJECT.gid)) return err(400, "projects: Not a valid project");
      if (b.html_notes !== undefined && (opts.refuseRichText || !b.html_notes.startsWith("<body>")))
        return err(400, "XML is invalid");
      const task: FakeTask = {
        gid: String(nextTask++),
        name: b.name,
        completed: false,
        projects: b.projects,
        ...(b.html_notes !== undefined && { html_notes: b.html_notes }),
        ...(b.notes !== undefined && { notes: b.notes }),
        attachments: [],
      };
      tasks.set(task.gid, task);
      return { status: 201, body: { data: { gid: task.gid, resource_type: "task" } } };
    }
    const addTask = /^\/sections\/(\d+)\/addTask$/.exec(p);
    if (method === "POST" && addTask) {
      const task = tasks.get((body as { task: string }).task);
      if (!AS_SECTIONS.some((s) => s.gid === addTask[1])) return err(404, `section: Unknown object: ${addTask[1]}`);
      if (!task) return err(400, "task: Not a valid task");
      task.section = addTask[1];
      return { status: 200, body: { data: {} } };
    }
    if (method === "POST" && p === "/attachments") {
      const b = body as { parent: string; file: string };
      const task = tasks.get(b.parent);
      if (!task) return err(400, "parent: Not a valid task");
      task.attachments.push(b.file);
      const gid = String(nextFile++);
      return {
        status: 200,
        body: {
          data: { gid, name: b.file, permanent_url: `https://app.asana.com/app/asana/-/get_asset?asset_id=${gid}` },
        },
      };
    }
    const one = /^\/tasks\/(\d+)$/.exec(p);
    if (one) {
      const task = tasks.get(one[1]!);
      if (!task) return err(404, `task: Unknown object: ${one[1]}`);
      if (task.hidden) return err(403, "You don't have access to this task.");
      if (method === "PUT") {
        const b = body as Partial<FakeTask>;
        if (b.html_notes !== undefined) task.html_notes = b.html_notes;
        if (b.notes !== undefined) task.notes = b.notes;
        if (b.completed !== undefined) task.completed = b.completed;
      }
      return { status: 200, body: { data: { gid: task.gid, completed: task.completed } } };
    }
    if (method === "POST" && p === "/webhooks") {
      if (opts.failWebhooks) return err(400, "The remote server did not respond with the handshake secret.");
      if (opts.hangWebhooks) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      const b = body as { resource: string; target: string; filters?: unknown };
      // Asana's handshake: a POST to the target with a secret it has to echo.
      const secret = randomBytes(32).toString("hex");
      const path = b.target.slice(testEnv.PUBLIC_API_URL!.length);
      const shake = await app.request(path, { method: "POST", headers: { "x-hook-secret": secret } });
      if (shake.status !== 200 && shake.status !== 204)
        return err(400, "Could not complete the handshake: the target did not answer 200.");
      if (shake.headers.get("x-hook-secret") !== secret)
        return err(400, "The remote server did not respond with the handshake secret.");
      const hook: FakeHook = {
        gid: String(nextHook++),
        resource: b.resource,
        target: b.target,
        secret,
        active: true,
        filters: b.filters,
      };
      hooks.set(hook.gid, hook);
      return {
        status: 201,
        body: {
          data: { gid: hook.gid, active: false, target: hook.target, resource: { gid: hook.resource } },
          "X-Hook-Secret": secret,
        },
      };
    }
    if (method === "GET" && p === "/webhooks") {
      return list(
        [...hooks.values()].map((h) => ({
          gid: h.gid,
          target: h.target,
          active: h.active,
          resource: { gid: h.resource },
        })),
      );
    }
    const hook = /^\/webhooks\/(\d+)$/.exec(p);
    if (hook && method === "DELETE" && hook[1] === opts.failDeleteOf) return err(500, "Server Error");
    if (hook && method === "DELETE")
      return hooks.delete(hook[1]!) ? { status: 200, body: { data: {} } } : err(404, "webhook: Unknown object");
    return err(404, `No route for ${method} ${p}`);
  }

  return {
    calls,
    tasks,
    hooks,
    state,
    /** The `data` of each task made. */
    created: () =>
      calls
        .filter((c) => c.method === "POST" && c.path.startsWith("/api/1.0/tasks?"))
        .map((c) => c.body as Record<string, unknown>),
    /** Each change to a task's `completed`. */
    completions: () =>
      calls
        .filter((c) => c.method === "PUT" && c.body && "completed" in (c.body as object))
        .map((c) => ({ path: c.path, completed: (c.body as { completed: boolean }).completed })),
    /** Each refresh the token endpoint was asked for. */
    refreshes: () =>
      calls.filter(
        (c) => c.path === "/-/oauth_token" && (c.body as { grant_type?: string }).grant_type === "refresh_token",
      ),
  };
}

/** A webhook delivery, signed as Asana signs it, to a webhook's target. */
export function sendAsanaEvent(
  hook: { target: string; secret: string },
  body: object,
  secret = hook.secret,
  to: { request: typeof app.request } = app,
) {
  const raw = JSON.stringify(body);
  return to.request(hook.target.slice(testEnv.PUBLIC_API_URL!.length), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hook-signature": createHmac("sha256", secret).update(raw).digest("hex"),
    },
    body: raw,
  });
}

/** What Asana sends when a task is marked complete or incomplete. */
export function taskCompleted(taskGid: string) {
  return {
    events: [
      {
        user: { gid: AS_USER.gid, resource_type: "user" },
        created_at: "2026-12-16T10:00:00.000Z",
        action: "changed",
        resource: { gid: taskGid, resource_type: "task", resource_subtype: "default_task" },
        parent: null,
        change: { field: "completed", action: "changed" },
      },
    ],
  };
}
