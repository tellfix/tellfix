import { vi } from "vitest";

/** gitlab.com, where the OAuth app is, and a Team's own server. */
export const GITLAB_COM = "https://gitlab.com";
export const OWN_SERVER = "https://gitlab.acme.test";

/** Who "good-code" signs in as on gitlab.com, and the tokens it gives. */
export const OAUTH_USER = { id: 41, username: "ana" };
export const GITLAB_TOKEN = "gl-oauth-1";
export const GITLAB_REFRESH = "gl-refresh-1";

/** A token pasted for the Team's own server, and its user: a project bot. */
export const OWN_TOKEN = "glpat-acme-own";
export const OWN_USER = { id: 5, username: "project_7_bot" };

/** Projects on either server: Web, where the user is a Maintainer, and Docs,
 *  where they are a Developer and can't add hooks. */
export const WEB = { id: 7, path: "acme/web" };
export const DOCS = { id: 8, path: "acme/docs" };

export interface GitlabCall {
  method: string;
  /** Under /api/v4, or /oauth/token. */
  path: string;
  host: string;
  authorization: string;
  body: unknown;
}

interface FakeIssue {
  iid: number;
  project: number;
  state: "opened" | "closed";
  body: Record<string, unknown>;
  url: string;
}

interface FakeHook {
  id: number;
  project: number;
  body: Record<string, unknown>;
}

/**
 * Stubs global fetch with the slice of GitLab the backend calls, on
 * gitlab.com and on a Team's own server: OAuth's token endpoint, the user,
 * projects, uploads, issues and project hooks. Requests to any other host go
 * to the real fetch.
 */
export function fakeGitlab(
  opts: {
    /** Every API call is refused as unauthorized: the token was revoked. */
    rejectAll?: boolean;
    /** Every refresh is refused (`invalid_grant`). */
    rejectRefresh?: boolean;
    /** The pasted token's scopes. Default api. */
    scopes?: string[];
    /** Refuses creating issues with this message. */
    refuseCreate?: string;
  } = {},
) {
  const calls: GitlabCall[] = [];
  const issues: FakeIssue[] = [];
  const hooks: FakeHook[] = [];
  const valid = new Map<string, { host: string; user: { id: number; username: string } }>([
    [GITLAB_TOKEN, { host: "gitlab.com", user: OAUTH_USER }],
    [OWN_TOKEN, { host: "gitlab.acme.test", user: OWN_USER }],
  ]);
  const refreshable = new Set([GITLAB_REFRESH]);
  let refreshes = 0;
  let nextHook = 100;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "gitlab.com" && url.host !== "gitlab.acme.test") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    const body = bodyOf(init?.body);
    if (url.pathname === "/oauth/token") {
      const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
      calls.push({ method, path: "/oauth/token", host: url.host, authorization, body: form });
      return json(...token(form));
    }
    const path = url.pathname.replace(/^\/api\/v4/, "");
    calls.push({ method, path: `${path}${url.search}`, host: url.host, authorization, body });
    const who = valid.get(authorization.replace(/^Bearer /, ""));
    if (opts.rejectAll || !who || who.host !== url.host) return json(401, { message: "401 Unauthorized" });
    return json(...api(method, path, url, body, `https://${url.host}`));
  });

  function token(form: Record<string, string>): [number, unknown] {
    if (form.client_id !== "gl-client-test" || form.client_secret !== "gl-client-secret-test") {
      return [401, { error: "invalid_client" }];
    }
    if (form.grant_type === "authorization_code" && form.code === "good-code" && form.code_verifier) {
      return [
        200,
        {
          access_token: GITLAB_TOKEN,
          token_type: "Bearer",
          expires_in: 7200,
          refresh_token: GITLAB_REFRESH,
          created_at: 0,
        },
      ];
    }
    if (form.grant_type === "refresh_token" && !opts.rejectRefresh && refreshable.has(form.refresh_token ?? "")) {
      // GitLab ends the old pair when it hands out a new one.
      refreshable.delete(form.refresh_token!);
      refreshes++;
      const access = `gl-oauth-refreshed-${refreshes}`;
      const refresh = `gl-refresh-${refreshes + 1}`;
      valid.set(access, { host: "gitlab.com", user: OAUTH_USER });
      refreshable.add(refresh);
      return [
        200,
        { access_token: access, token_type: "Bearer", expires_in: 7200, refresh_token: refresh, created_at: 0 },
      ];
    }
    return [400, { error: "invalid_grant", error_description: "The provided authorization grant is invalid" }];
  }

  function projectOf(ref: string) {
    const decoded = decodeURIComponent(ref);
    return [WEB, DOCS].find((p) => String(p.id) === decoded || p.path === decoded);
  }

  function projectJson(p: typeof WEB, base: string) {
    return {
      id: p.id,
      name_with_namespace: p.path.replace("/", " / "),
      path_with_namespace: p.path,
      web_url: `${base}/${p.path}`,
      permissions: { project_access: { access_level: p === WEB ? 40 : 30 }, group_access: null },
    };
  }

  function api(method: string, path: string, url: URL, body: unknown, base: string): [number, unknown] {
    const who = valid.get(String(calls.at(-1)?.authorization.replace(/^Bearer /, "")))!;
    if (method === "GET" && path === "/user") return [200, { ...who.user, name: "Ana" }];
    if (method === "GET" && path === "/personal_access_tokens/self") {
      return [200, { id: 1, name: "tellfix", scopes: opts.scopes ?? ["api"], active: true }];
    }
    if (method === "GET" && path === "/projects") {
      const search = url.searchParams.get("search");
      return [200, [WEB, DOCS].filter((p) => !search || p.path.includes(search)).map((p) => projectJson(p, base))];
    }
    const m = /^\/projects\/([^/]+)(\/.*)?$/.exec(path);
    const project = m && projectOf(m[1]!);
    if (!m || !project) return [404, { message: "404 Project Not Found" }];
    const rest = m[2] ?? "";
    const b = (body ?? {}) as Record<string, unknown>;
    if (method === "GET" && rest === "") return [200, projectJson(project, base)];
    if (method === "POST" && rest === "/uploads") {
      const name = /filename="([^"]+)"/.exec(String(body))?.[1] ?? "file";
      return [
        201,
        {
          id: 1,
          alt: name,
          url: `/uploads/hash${issues.length}/${name}`,
          markdown: `![${name}](/uploads/hash/${name})`,
        },
      ];
    }
    if (method === "POST" && rest === "/issues") {
      if (opts.refuseCreate) return [400, { message: opts.refuseCreate }];
      const iid = issues.filter((i) => i.project === project.id).length + 1;
      const issue: FakeIssue = {
        iid,
        project: project.id,
        state: "opened",
        body: b,
        url: `${base}/${project.path}/-/issues/${iid}`,
      };
      issues.push(issue);
      return [201, { id: 1000 + iid, iid, state: issue.state, web_url: issue.url }];
    }
    const issueMatch = /^\/issues\/(\d+)$/.exec(rest);
    if (issueMatch) {
      const issue = issues.find((i) => i.project === project.id && i.iid === Number(issueMatch[1]));
      if (!issue) return [404, { message: "404 Issue Not Found" }];
      if (method === "PUT") {
        if (b.state_event === "close") issue.state = "closed";
        if (b.state_event === "reopen") issue.state = "opened";
      }
      return [200, { iid: issue.iid, state: issue.state, web_url: issue.url }];
    }
    if (rest === "/hooks" && method === "POST") {
      if (project !== WEB) return [403, { message: "403 Forbidden" }];
      const hook = { id: nextHook++, project: project.id, body: b };
      hooks.push(hook);
      return [201, { id: hook.id, ...b }];
    }
    const hookMatch = /^\/hooks\/(\d+)$/.exec(rest);
    if (hookMatch) {
      const at = hooks.findIndex((h) => h.project === project.id && h.id === Number(hookMatch[1]));
      if (at === -1) return [404, { message: "404 Not found" }];
      if (method === "PUT") {
        hooks[at]!.body = b;
        return [200, { id: hooks[at]!.id, ...b }];
      }
      if (method === "DELETE") {
        hooks.splice(at, 1);
        return [204, null];
      }
    }
    throw new Error(`fakeGitlab: no answer for ${method} ${path}`);
  }

  return {
    calls,
    issues,
    hooks,
    /** Closes or reopens an issue in GitLab, as someone working there would. */
    set: (url: string, state: "opened" | "closed") => {
      issues.find((i) => i.url === url)!.state = state;
    },
    stateOf: (url: string) => issues.find((i) => i.url === url)?.state,
    /** The state events Tellfix sent. */
    stateEvents: () =>
      calls
        .filter((c) => c.method === "PUT" && /\/issues\/\d+$/.test(c.path))
        .map((c) => (c.body as { state_event: string }).state_event),
  };
}

function bodyOf(body: BodyInit | null | undefined): unknown {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (typeof body !== "string") return body ?? undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** An issue event, as a GitLab project hook posts it. */
export function issueEvent(url: string, action: string, project = WEB) {
  return {
    object_kind: "issue",
    event_type: "issue",
    user: { id: 41, username: "ana" },
    project: { id: project.id, path_with_namespace: project.path, web_url: `${GITLAB_COM}/${project.path}` },
    object_attributes: {
      iid: Number(url.split("/").at(-1)),
      url,
      action,
      state: action === "close" ? "closed" : "opened",
    },
  };
}
