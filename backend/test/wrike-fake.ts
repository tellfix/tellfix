import { createHmac, randomBytes } from "node:crypto";

import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface WrikeCall {
  method: string;
  host: string;
  /** From the host on, with the query. */
  path: string;
  /** The form's fields, or the bytes' length. */
  body: Record<string, string> | { bytes: number } | undefined;
  headers: Headers;
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

export const WR_TOKEN = "wr-access-1";
export const WR_REFRESH = "wr-refresh-1";
export const WR_USER = { id: "KUAAAADA", firstName: "Ada", lastName: "Lovelace" };
export const WR_ACCOUNT = { id: "IEAAAFAB", name: "Fabrikam" };
export const WR_SPACE = "IEAAAFABI4SP0001";
/** Bugs (a folder, on the Bugs workflow), Web / Ideas (a folder in a
 *  folder) and Roadmap (a project), in the Engineering space. */
export const WR_FOLDERS = {
  bugs: "IEAAAFABI4FB0001",
  web: "IEAAAFABI4FW0001",
  ideas: "IEAAAFABI4FI0001",
  roadmap: "IEAAAFABI4PR0001",
};

interface Status {
  id: string;
  name: string;
  group: "Active" | "Completed" | "Deferred" | "Cancelled";
  standard: boolean;
  hidden: boolean;
}
/** The account's workflow, and the space's own Bugs workflow. */
const WORKFLOWS: { id: string; name: string; space?: boolean; customStatuses: Status[] }[] = [
  {
    id: "IEAAAFABK7WF0001",
    name: "Default Workflow",
    customStatuses: [
      { id: "IEAAAFABJMST0001", name: "New", group: "Active", standard: true, hidden: false },
      { id: "IEAAAFABJMST0002", name: "Completed", group: "Completed", standard: true, hidden: false },
      { id: "IEAAAFABJMST0003", name: "Cancelled", group: "Cancelled", standard: true, hidden: false },
    ],
  },
  {
    id: "IEAAAFABK7WF0002",
    name: "Bugs",
    space: true,
    customStatuses: [
      { id: "IEAAAFABJMBG0001", name: "Triage", group: "Active", standard: false, hidden: false },
      { id: "IEAAAFABJMBG0002", name: "Fixing", group: "Active", standard: true, hidden: false },
      { id: "IEAAAFABJMBG0003", name: "Shipped", group: "Completed", standard: true, hidden: false },
      { id: "IEAAAFABJMBG0004", name: "Won't fix", group: "Cancelled", standard: true, hidden: false },
      { id: "IEAAAFABJMBG0005", name: "Later", group: "Deferred", standard: true, hidden: false },
    ],
  },
];
export const WR_STATUS = {
  new: "IEAAAFABJMST0001",
  completed: "IEAAAFABJMST0002",
  triage: "IEAAAFABJMBG0001",
  fixing: "IEAAAFABJMBG0002",
  shipped: "IEAAAFABJMBG0003",
  wontFix: "IEAAAFABJMBG0004",
};
const statusById = (id: string) => WORKFLOWS.flatMap((w) => w.customStatuses).find((s) => s.id === id);

export interface FakeTask {
  id: string;
  folder: string;
  title: string;
  description: string;
  customStatusId: string;
  permalink: string;
  /** In the recycle bin when deleted. */
  scope: "WsTask" | "RbTask";
}

export interface FakeHook {
  id: string;
  folder: string;
  hookUrl: string;
  secret: string;
  events: string;
  status: "Active" | "Suspended";
}

/**
 * Stubs global fetch with the slice of Wrike the backend calls: one user
 * (Ada) in the Fabrikam account, whose Engineering space has a Bugs folder
 * (on the space's Bugs workflow), a Web folder with Ideas in it, and a
 * Roadmap project. Sign-in is at login.wrike.com; the token names `host`
 * (www.wrike.com unless set), which serves the API and the refresh. The
 * token endpoint takes only the code "good-code" (with the test client and
 * the redirect URI) and refresh tokens it handed out, each once; the API
 * takes only the newest access token. Making a webhook runs Wrike's signed
 * handshake against the app, and fails if the answer is wrong. Requests to
 * any other host go to the real fetch.
 * `rejectAll`: the API refuses every token, as for a revoked grant.
 * `deadGrant`: the token endpoint refuses refreshes.
 * `failUploads`: file uploads are refused (a URL attachment still works).
 */
export function fakeWrike(
  opts: {
    host?: string;
    rejectAll?: boolean;
    deadGrant?: boolean;
    failWebhooks?: boolean;
    failUploads?: boolean;
    failActivation?: boolean;
  } = {},
) {
  const host = opts.host ?? "www.wrike.com";
  const calls: WrikeCall[] = [];
  const tasks = new Map<string, FakeTask>();
  const hooks = new Map<string, FakeHook>();
  const attachments: { task: string; name?: string; url?: string; bytes?: number }[] = [];
  const handshakes: { hookUrl: string; ok: boolean }[] = [];
  /** Webhooks whose DELETE fails (a 500), to test that the rest still go. */
  const failDeletes = new Set<string>();
  /** Folders Wrike won't add a webhook to. */
  const failHookFolders = new Set<string>();
  /** Who the token speaks for: change it to sign in as someone else. */
  const who = { user: { ...WR_USER }, account: { ...WR_ACCOUNT } };
  const state = { access: WR_TOKEN, refreshes: new Set([WR_REFRESH]), issued: 1 };
  let nextTask = 1;
  let nextHook = 1;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "login.wrike.com" && url.host !== host) return realFetch(input, init);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    const body =
      raw instanceof Uint8Array
        ? { bytes: raw.byteLength }
        : typeof raw === "string"
          ? Object.fromEntries(new URLSearchParams(raw))
          : undefined;
    calls.push({ method, host: url.host, path: url.pathname + url.search, body, headers });
    const reply =
      url.pathname === "/oauth2/token" && method === "POST"
        ? token(url.host, body as Record<string, string>)
        : url.host === host && url.pathname.startsWith("/api/v4/")
          ? await api(method, url, body, headers)
          : err(404, "method_not_found");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  });

  function issue(): Reply {
    state.issued++;
    state.access = `wr-access-${state.issued}`;
    const refresh = `wr-refresh-${state.issued}`;
    state.refreshes.add(refresh);
    return {
      status: 200,
      body: { access_token: state.access, refresh_token: refresh, token_type: "bearer", expires_in: "3600", host },
    };
  }

  function token(at: string, b: Record<string, string>): Reply {
    if (b.client_id !== testEnv.WRIKE_CLIENT_ID || b.client_secret !== testEnv.WRIKE_CLIENT_SECRET)
      return { status: 401, body: { error: "invalid_client" } };
    if (b.grant_type === "authorization_code") {
      if (at !== "login.wrike.com") return { status: 400, body: { error: "invalid_request" } };
      if (b.code !== "good-code" || b.redirect_uri !== `${testEnv.PUBLIC_API_URL}/api/integrations/wrike/callback`) {
        return { status: 400, body: { error: "invalid_grant", error_description: "Authorization code is invalid" } };
      }
      return issue();
    }
    if (b.grant_type === "refresh_token") {
      // Each refresh token works once: the next refresh voids it.
      if (opts.deadGrant || !state.refreshes.delete(b.refresh_token ?? ""))
        return { status: 400, body: { error: "invalid_grant", error_description: "Refresh token is invalid" } };
      return issue();
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  const err = (status: number, error: string, errorDescription = error): Reply => ({
    status,
    body: { error, errorDescription },
  });
  const data = (kind: string, rows: unknown[]): Reply => ({ status: 200, body: { kind, data: rows } });

  function taskJson(t: FakeTask) {
    return {
      id: t.id,
      accountId: WR_ACCOUNT.id,
      title: t.title,
      description: t.description,
      status: statusById(t.customStatusId)?.group,
      customStatusId: t.customStatusId,
      permalink: t.permalink,
      scope: t.scope,
      parentIds: [t.folder],
    };
  }
  const hookJson = (h: FakeHook) => ({
    id: h.id,
    accountId: WR_ACCOUNT.id,
    folderId: h.folder,
    hookUrl: h.hookUrl,
    status: h.status,
  });

  async function api(method: string, url: URL, body: WrikeCall["body"], headers: Headers): Promise<Reply> {
    if (opts.rejectAll || headers.get("authorization") !== `bearer ${state.access}`)
      return err(401, "not_authorized", "Access token is unknown or invalid");
    const p = url.pathname.slice("/api/v4".length);
    const form = (body && !("bytes" in body) ? body : {}) as Record<string, string>;
    if (method === "GET" && p === "/contacts" && url.searchParams.get("me") === "true") {
      return data("contacts", [
        {
          ...who.user,
          type: "Person",
          profiles: [
            {
              accountId: who.account.id,
              email: "ada@fabrikam.example",
              role: "User",
              external: false,
              admin: true,
              owner: false,
            },
          ],
          me: true,
        },
      ]);
    }
    if (method === "GET" && p === "/account") return data("accounts", [who.account]);
    if (method === "GET" && p === "/spaces") {
      return data("spaces", [
        { id: WR_SPACE, title: "Engineering", accessType: "Public", archived: false },
        { id: "IEAAAFABI4SP0009", title: "Archive", accessType: "Public", archived: true },
      ]);
    }
    if (method === "GET" && p === `/spaces/${WR_SPACE}/folders`) {
      return data("folderTree", [
        {
          id: WR_SPACE,
          title: "Engineering",
          scope: "WsFolder",
          space: true,
          childIds: [WR_FOLDERS.bugs, WR_FOLDERS.web, WR_FOLDERS.roadmap],
        },
        { id: WR_FOLDERS.bugs, title: "Bugs", scope: "WsFolder", childIds: [] },
        { id: WR_FOLDERS.web, title: "Web", scope: "WsFolder", childIds: [WR_FOLDERS.ideas] },
        { id: WR_FOLDERS.ideas, title: "Ideas", scope: "WsFolder", childIds: [] },
        {
          id: WR_FOLDERS.roadmap,
          title: "Roadmap",
          scope: "WsFolder",
          childIds: [],
          project: { status: "Green", ownerIds: [WR_USER.id] },
        },
      ]);
    }
    if (/^\/spaces\/[A-Z0-9]+\/folders$/.test(p)) return err(404, "resource_not_found", "Space not found");
    if (method === "GET" && p === "/workflows")
      return data(
        "workflows",
        WORKFLOWS.filter((w) => !w.space).map(({ space: _s, ...w }) => w),
      );
    if (method === "GET" && p === `/spaces/${WR_SPACE}/workflows`)
      return data(
        "workflows",
        WORKFLOWS.filter((w) => w.space).map(({ space: _s, ...w }) => w),
      );
    const create = /^\/folders\/([A-Z0-9]+)\/tasks$/.exec(p);
    if (method === "POST" && create) {
      const folder = create[1]!;
      if (!Object.values(WR_FOLDERS).includes(folder)) return err(404, "resource_not_found", "Folder not found");
      if (!form.title) return err(400, "parameter_required", "Parameter 'title' is required");
      const n = nextTask++;
      const task: FakeTask = {
        id: `IEAAAFABKQTK${String(n).padStart(4, "0")}`,
        folder,
        title: form.title,
        description: form.description ?? "",
        customStatusId: folder === WR_FOLDERS.bugs ? WR_STATUS.triage : WR_STATUS.new,
        permalink: `https://${host}/open.htm?id=${1000 + n}`,
        scope: "WsTask",
      };
      tasks.set(task.id, task);
      return data("tasks", [taskJson(task)]);
    }
    if (method === "GET" && p === "/tasks") {
      const permalink = url.searchParams.get("permalink");
      return data(
        "tasks",
        [...tasks.values()].filter((t) => t.permalink === permalink && t.scope === "WsTask").map(taskJson),
      );
    }
    const one = /^\/tasks\/([A-Z0-9]+)$/.exec(p);
    if (one) {
      const task = tasks.get(one[1]!);
      if (!task) return err(404, "resource_not_found", "Task not found");
      if (method === "GET") return data("tasks", [taskJson(task)]);
      if (method === "PUT") {
        if (form.customStatus) {
          if (!statusById(form.customStatus))
            return err(400, "invalid_parameter", "Parameter 'customStatus' value is invalid");
          task.customStatusId = form.customStatus;
        } else if (form.status) {
          const own = WORKFLOWS.find((w) => w.customStatuses.some((s) => s.id === task.customStatusId))!;
          task.customStatusId = own.customStatuses.find((s) => s.group === form.status && s.standard)!.id;
        }
        return data("tasks", [taskJson(task)]);
      }
    }
    const attach = /^\/tasks\/([A-Z0-9]+)\/attachments$/.exec(p);
    if (method === "POST" && attach) {
      if (!tasks.has(attach[1]!)) return err(404, "resource_not_found", "Task not found");
      if (body && "bytes" in body) {
        if (opts.failUploads) return err(400, "invalid_request", "no attachment body");
        const name = decodeURIComponent(headers.get("x-file-name") ?? "");
        attachments.push({ task: attach[1]!, name, bytes: Number(body.bytes) });
        return data("attachments", [
          {
            id: `IEAAAFABIYAT${attachments.length}`,
            name,
            contentType: "image/png",
            size: body.bytes,
            taskId: attach[1],
          },
        ]);
      }
      if (form.url) {
        attachments.push({ task: attach[1]!, url: form.url });
        return data("attachments", [
          { id: `IEAAAFABIYAT${attachments.length}`, name: "attachment", size: -1, taskId: attach[1] },
        ]);
      }
      return err(400, "invalid_request", "no attachment body");
    }
    const folderHooks = /^\/folders\/([A-Z0-9]+)\/webhooks$/.exec(p);
    if (method === "POST" && folderHooks) {
      if (opts.failWebhooks || failHookFolders.has(folderHooks[1]!))
        return err(400, "invalid_parameter", "Parameter 'hookUrl' value is invalid");
      if (!form.hookUrl || !form.secret) return err(400, "parameter_required", "hookUrl is required");
      // The handshake: a challenge, signed, and its HMAC back.
      const challenge = randomBytes(16).toString("hex");
      const hsBody = JSON.stringify({ requestType: "WebHook secret verification" });
      const res = await app.request(form.hookUrl.slice(testEnv.PUBLIC_API_URL!.length), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hook-secret": challenge,
          "x-hook-signature": sign(form.secret, hsBody),
        },
        body: hsBody,
      });
      const ok = res.status === 200 && res.headers.get("x-hook-secret") === sign(form.secret, challenge);
      handshakes.push({ hookUrl: form.hookUrl, ok });
      if (!ok) return err(400, "invalid_request", "Webhook secret verification failed");
      const hook: FakeHook = {
        id: `IEAAAFABJAWH${String(nextHook++).padStart(4, "0")}`,
        folder: folderHooks[1]!,
        hookUrl: form.hookUrl,
        secret: form.secret,
        events: form.events ?? "",
        status: "Active",
      };
      hooks.set(hook.id, hook);
      return data("webhooks", [hookJson(hook)]);
    }
    const hook = /^\/webhooks\/([A-Z0-9]+)$/.exec(p);
    if (hook) {
      const found = hooks.get(hook[1]!);
      if (!found) return err(404, "resource_not_found", "Webhook not found");
      if (method === "DELETE") {
        if (failDeletes.has(found.id)) return err(500, "internal_error", "Something went wrong");
        hooks.delete(found.id);
        return data("webhooks", []);
      }
      if (method === "PUT" && form.status === "Active" && opts.failActivation)
        return err(400, "invalid_request", "Webhook verification failed");
      if (method === "PUT" && (form.status === "Active" || form.status === "Suspended")) found.status = form.status;
      return data("webhooks", [hookJson(found)]);
    }
    return err(404, "method_not_found", `No route for ${method} ${p}`);
  }

  return {
    calls,
    tasks,
    hooks,
    attachments,
    handshakes,
    failDeletes,
    failHookFolders,
    who,
    state,
    /** Each task-status change asked for, with its form. */
    statusChanges: () =>
      calls
        .filter((c) => c.method === "PUT" && /\/api\/v4\/tasks\/[A-Z0-9]+$/.test(c.path))
        .map((c) => c.body as Record<string, string>),
    /** Each refresh the token endpoint was asked for. */
    refreshes: () =>
      calls.filter(
        (c) => c.path === "/oauth2/token" && (c.body as { grant_type?: string }).grant_type === "refresh_token",
      ),
  };
}

export function sign(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

/** What Wrike sends a webhook when a task's status changes. */
export function statusEvent(
  task: Pick<FakeTask, "id" | "customStatusId">,
  hook: Pick<FakeHook, "id">,
  oldCustomStatusId = WR_STATUS.triage,
) {
  return {
    oldStatus: statusById(oldCustomStatusId)?.name ?? "Active",
    status: statusById(task.customStatusId)?.name ?? "Completed",
    oldCustomStatusId,
    customStatusId: task.customStatusId,
    taskId: task.id,
    webhookId: hook.id,
    eventAuthorId: WR_USER.id,
    eventType: "TaskStatusChanged",
    lastUpdatedDate: "2026-12-16T10:00:00Z",
  };
}

/** A webhook delivery, as Wrike makes it: a JSON array, signed with the hook's secret. */
export function sendWrikeEvents(
  hook: Pick<FakeHook, "hookUrl" | "secret">,
  events: object[],
  signature?: string,
  to: { request: typeof app.request } = app,
) {
  const body = JSON.stringify(events);
  return to.request(hook.hookUrl.slice(testEnv.PUBLIC_API_URL!.length), {
    method: "POST",
    headers: { "content-type": "application/json", "x-hook-signature": signature ?? sign(hook.secret, body) },
    body,
  });
}
