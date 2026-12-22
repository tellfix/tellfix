import { createHmac } from "node:crypto";

import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface TeamworkCall {
  method: string;
  host: string;
  /** From the host on, with the query. */
  path: string;
  /** The JSON body, or the bytes' length. */
  body: unknown;
  headers: Headers;
}

type Reply = { status: number; body?: unknown };

export const TW_TOKEN = "tw-token-1";
export const TW_INSTALLATION = { id: 4242, name: "Acme site", company: "Fabrikam" };
export const TW_USER = { id: 77, firstName: "Ada", lastName: "Lovelace" };
/** Website (active) has Bugs, Feature requests and a completed Done list; Old is inactive. */
export const TW_PROJECT = "101";
export const TW_LISTS = { bugs: "201", features: "202", done: "203" };

export interface FakeTask {
  id: string;
  tasklist: string;
  dateUpdated?: string;
  completedAt?: string;
  name: string;
  description: string;
  descriptionContentType?: string;
  status: "new" | "completed" | "reopened" | "deleted";
}

export interface FakeHook {
  id: string;
  project: string;
  event: string;
  url: string;
  token: string;
  version: string;
  status: "ACTIVE" | "INACTIVE";
}

/**
 * Stubs global fetch with the slice of Teamwork the backend calls: the
 * launchpad token endpoint at www.teamwork.com, and one site (`host`,
 * acme.teamwork.com unless set) whose user Ada sees the Website project
 * (task lists Bugs and Feature requests, and a completed Done) and an
 * inactive Old one. The token endpoint takes only the code "good-code"
 * (with the test client and the redirect URI); the site takes only tokens it
 * handed out. Uploads go to tw-bucket.s3.amazonaws.com. Requests to any
 * other host go to the real fetch.
 * `rejectAll`: the site refuses every token, as for a revoked one.
 * `failWebhooks`: making a webhook is refused, as on a free plan; a number
 * is the status it fails with instead (Teamwork busy or down).
 * `holdReads`, on what it returns: a promise each task read waits for.
 * `failUploads`: the presigned PUT is refused.
 * `site`: the apiEndPoint the token response names (default https://<host>/).
 * On what it returns: `who.user`, the person the token speaks for (change it
 * to sign in as someone else); `failDeletes`, webhook ids it won't delete;
 * `failHookEvents`, events it won't make a webhook for.
 */
export function fakeTeamwork(
  opts: {
    host?: string;
    site?: string;
    rejectAll?: boolean;
    failWebhooks?: boolean | number;
    failUploads?: boolean;
  } = {},
) {
  const host = opts.host ?? "acme.teamwork.com";
  const calls: TeamworkCall[] = [];
  const tasks = new Map<string, FakeTask>();
  const hooks = new Map<string, FakeHook>();
  const uploads = new Map<string, { name: string; bytes?: number; acl?: string }>();
  const attachments: { task: string; ref: string; name: string; bytes: number }[] = [];
  const state = { tokens: new Set([TW_TOKEN]), issued: 1 };
  let nextTask = 500;
  let nextHook = 900;
  let nextRef = 1;
  const control: { holdReads: Promise<void> | null } = { holdReads: null };
  const who = { user: { ...TW_USER } };
  const failDeletes = new Set<string>();
  const failHookEvents = new Set<string>();

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "www.teamwork.com" && url.host !== host && url.host !== "tw-bucket.s3.amazonaws.com")
      return realFetch(input, init);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    const body =
      raw instanceof Uint8Array
        ? { bytes: raw.byteLength }
        : typeof raw === "string"
          ? (JSON.parse(raw) as unknown)
          : undefined;
    calls.push({ method, host: url.host, path: url.pathname + url.search, body, headers });
    if (control.holdReads && method === "GET" && /^\/projects\/api\/v3\/tasks\/\d+\.json$/.test(url.pathname))
      await control.holdReads;
    const reply =
      url.host === "www.teamwork.com"
        ? token(method, url.pathname, body as Record<string, string>)
        : url.host === "tw-bucket.s3.amazonaws.com"
          ? upload(method, url, body as { bytes: number }, headers)
          : api(method, url, body as Record<string, unknown> | undefined, headers);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  function token(method: string, path: string, b: Record<string, string>): Reply {
    if (method !== "POST" || path !== "/launchpad/v1/token.json") return { status: 404 };
    if (b.client_id !== testEnv.TEAMWORK_CLIENT_ID) return { status: 401, body: { errors: ["client_id is invalid"] } };
    if (b.client_secret !== testEnv.TEAMWORK_CLIENT_SECRET)
      return { status: 401, body: { errors: ["client_secret is invalid"] } };
    if (b.redirect_uri !== `${testEnv.PUBLIC_API_URL}/api/integrations/teamwork/callback`) {
      return { status: 401, body: { errors: ["provided redirect_uri does not match the one in token"] } };
    }
    if (b.code !== "good-code")
      return {
        status: 401,
        body: { message: "The token provided is invalid or has expired", status: "Invalid Token" },
      };
    state.issued++;
    const access = `tw-token-${state.issued}`;
    state.tokens.add(access);
    return {
      status: 200,
      body: {
        access_token: access,
        installation: {
          apiEndPoint: opts.site ?? `https://${host}/`,
          company: { id: 1, logo: "", name: TW_INSTALLATION.company },
          id: TW_INSTALLATION.id,
          logo: "",
          name: TW_INSTALLATION.name,
          region: "US",
          url: `http://${host}/`,
        },
        status: "ok",
      },
    };
  }

  function upload(method: string, url: URL, body: { bytes: number } | undefined, headers: Headers): Reply {
    const ref = url.pathname.slice(1);
    const pending = uploads.get(ref);
    if (method !== "PUT" || !pending || !url.searchParams.get("X-Amz-Signature")) return { status: 403 };
    if (opts.failUploads) return { status: 403 };
    pending.bytes = body?.bytes ?? 0;
    pending.acl = headers.get("x-amz-acl") ?? undefined;
    return { status: 200 };
  }

  const v3err = (status: number, detail: string): Reply => ({
    status,
    body: { errors: [{ id: "", code: "", title: detail, detail }] },
  });
  const taskJson = (t: FakeTask) => ({
    id: Number(t.id),
    name: t.name,
    status: t.status,
    tasklistId: Number(t.tasklist),
    completedAt: t.status === "completed" ? (t.completedAt ?? new Date().toISOString()) : null,
  });
  const hookJson = (h: FakeHook) => ({ id: h.id, event: h.event, status: h.status, url: h.url, validated: "1" });

  function api(method: string, url: URL, body: Record<string, unknown> | undefined, headers: Headers): Reply {
    const auth = headers.get("authorization") ?? "";
    if (opts.rejectAll || !auth.startsWith("Bearer ") || !state.tokens.has(auth.slice(7)))
      return { status: 401, body: { MESSAGE: "Invalid token" } };
    const p = url.pathname;
    if (method === "GET" && p === "/projects/api/v3/me.json")
      return { status: 200, body: { person: { ...who.user, email: "ada@fabrikam.example" } } };
    if (method === "GET" && p === "/projects/api/v3/projects.json") {
      return {
        status: 200,
        body: {
          projects: [
            { id: 101, name: "Website", status: "active" },
            { id: 102, name: "Old", status: "inactive" },
          ],
          meta: { page: { pageOffset: 0, pageSize: 500, hasMore: false } },
        },
      };
    }
    const lists = /^\/projects\/api\/v3\/projects\/(\d+)\/tasklists\.json$/.exec(p);
    if (method === "GET" && lists) {
      if (lists[1] !== TW_PROJECT) return v3err(404, "Project not found");
      return {
        status: 200,
        body: {
          tasklists: [
            { id: 201, name: "Bugs", status: "new", projectId: 101 },
            { id: 202, name: "Feature requests", status: "new", projectId: 101 },
            { id: 203, name: "Done", status: "completed", projectId: 101 },
          ],
          meta: { page: { pageOffset: 0, pageSize: 500, hasMore: false } },
        },
      };
    }
    if (method === "GET" && p === `/projects/api/v3/projects/${TW_PROJECT}/tasks.json`) {
      const rows = [...tasks.values()].map((t) => ({
        ...taskJson(t),
        dateUpdated: t.dateUpdated ?? new Date().toISOString(),
      }));
      return { status: 200, body: { tasks: rows, meta: { page: { hasMore: false } } } };
    }
    const create = /^\/projects\/api\/v3\/tasklists\/(\d+)\/tasks\.json$/.exec(p);
    if (method === "POST" && create) {
      if (!Object.values(TW_LISTS).includes(create[1]!)) return v3err(404, "Task list not found");
      const t = (body?.task ?? {}) as Record<string, string>;
      if (!t.name) return v3err(400, "name is required");
      const task: FakeTask = {
        id: String(nextTask++),
        tasklist: create[1]!,
        name: t.name,
        description: t.description ?? "",
        descriptionContentType: t.descriptionContentType,
        status: "new",
      };
      tasks.set(task.id, task);
      return { status: 201, body: { task: taskJson(task) } };
    }
    const one = /^\/projects\/api\/v3\/tasks\/(\d+)\.json$/.exec(p);
    if (method === "GET" && one) {
      const task = tasks.get(one[1]!);
      if (!task) return v3err(404, "Task not found");
      return { status: 200, body: { task: taskJson(task) } };
    }
    const done = /^\/tasks\/(\d+)\/(complete|uncomplete)\.json$/.exec(p);
    if (method === "PUT" && done) {
      const task = tasks.get(done[1]!);
      if (!task || task.status === "deleted") return { status: 404, body: { MESSAGE: "Task not found" } };
      task.status = done[2] === "complete" ? "completed" : "reopened";
      return { status: 200, body: { STATUS: "OK" } };
    }
    if (method === "GET" && p === "/projects/api/v1/pendingfiles/presignedurl.json") {
      const name = url.searchParams.get("fileName") ?? "";
      const ref = `tf_${String(nextRef++).padStart(6, "0")}`;
      uploads.set(ref, { name });
      return {
        status: 200,
        body: { ref, url: `https://tw-bucket.s3.amazonaws.com/${ref}?X-Amz-Expires=600&X-Amz-Signature=abc` },
      };
    }
    const files = /^\/tasks\/(\d+)\/files\.json$/.exec(p);
    if (method === "POST" && files) {
      if (!tasks.has(files[1]!)) return { status: 404, body: { MESSAGE: "Task not found" } };
      // A comma-separated string, as Teamwork's v1 takes lists.
      const listed = (body?.task as { pendingFileAttachments?: unknown } | undefined)?.pendingFileAttachments;
      if (listed !== undefined && typeof listed !== "string")
        return { status: 400, body: { MESSAGE: "pendingFileAttachments must be a string" } };
      const refs = (listed ?? "").split(",").filter(Boolean);
      for (const ref of refs) {
        const up = uploads.get(ref);
        if (!up || up.bytes === undefined) return { status: 400, body: { MESSAGE: `Pending file ${ref} not found` } };
        attachments.push({ task: files[1]!, ref, name: up.name, bytes: up.bytes });
      }
      return {
        status: 201,
        body: { affectedTaskIds: files[1], assignedFileIds: refs.map((_, i) => String(i + 1)), STATUS: "OK" },
      };
    }
    const projectHooks = /^\/projects\/(\d+)\/webhooks$/.exec(p);
    if (method === "POST" && projectHooks) {
      if (typeof opts.failWebhooks === "number")
        return { status: opts.failWebhooks, body: { MESSAGE: "Service unavailable" } };
      if (opts.failWebhooks) return { status: 403, body: { MESSAGE: "Webhooks are not enabled for this site" } };
      const w = (body?.webhook ?? {}) as Record<string, string>;
      if (!w.event || !w.url) return { status: 400, body: { MESSAGE: "event and url are required" } };
      if (failHookEvents.has(w.event)) return { status: 400, body: { MESSAGE: `Can't add a webhook for ${w.event}` } };
      const hook: FakeHook = {
        id: String(nextHook++),
        project: projectHooks[1]!,
        event: w.event,
        url: w.url,
        token: w.token ?? "",
        version: w.version ?? "1",
        status: "ACTIVE",
      };
      hooks.set(hook.id, hook);
      return { status: 200, body: { id: hook.id, STATUS: "OK" } };
    }
    const hook = /^\/webhooks\/(\d+)(\/resume)?\.json$/.exec(p);
    if (hook) {
      const found = hooks.get(hook[1]!);
      if (!found) return { status: 404, body: { MESSAGE: "Webhook not found" } };
      if (method === "GET" && !hook[2]) return { status: 200, body: { webhook: hookJson(found), STATUS: "OK" } };
      if (method === "PUT" && hook[2]) {
        found.status = "ACTIVE";
        return { status: 200, body: { STATUS: "OK" } };
      }
      if (method === "DELETE" && !hook[2]) {
        if (failDeletes.has(found.id)) return { status: 500, body: { MESSAGE: "Internal error" } };
        hooks.delete(found.id);
        return { status: 200, body: { STATUS: "OK" } };
      }
    }
    return { status: 404, body: { MESSAGE: `No route for ${method} ${p}` } };
  }

  return {
    calls,
    tasks,
    hooks,
    uploads,
    attachments,
    state,
    control,
    who,
    failDeletes,
    failHookEvents,
    /** Each complete or uncomplete asked for, as "complete <id>". */
    statusChanges: () =>
      calls.flatMap((c) => {
        const m = c.method === "PUT" ? /^\/tasks\/(\d+)\/(complete|uncomplete)\.json/.exec(c.path) : null;
        return m ? [`${m[2]} ${m[1]}`] : [];
      }),
  };
}

export function sign(token: string, data: string): string {
  return createHmac("sha256", token).update(data).digest("hex");
}

/** A webhook delivery, as Teamwork makes it: the event in X-Projects-Event,
 *  the body signed with the hook's token in X-Projects-Signature. */
export function sendTeamworkEvent(
  hook: Pick<FakeHook, "url" | "token" | "event">,
  task: Pick<FakeTask, "id" | "name" | "status">,
  signature?: string,
  to: Pick<typeof app, "request"> = app,
) {
  const body = JSON.stringify({
    eventCreator: { id: TW_USER.id, firstName: TW_USER.firstName, lastName: TW_USER.lastName, avatar: "" },
    task: { id: Number(task.id), name: task.name, status: task.status, projectId: Number(TW_PROJECT) },
  });
  return to.request(hook.url.slice(testEnv.PUBLIC_API_URL!.length), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-projects-event": hook.event,
      "x-projects-delivery": crypto.randomUUID(),
      "x-projects-signature": signature ?? sign(hook.token, body),
    },
    body,
  });
}
