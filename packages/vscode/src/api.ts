import type { Issue, IssueTriagePatch, Project } from "@tellfix/shared";

// The extension's way into the Tellfix API: the routes it needs, over plain
// `fetch`, as the signed-in person. No VS Code in here, so the tests run it
// against a fake server.

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Who a token belongs to, as GET /api/me says. */
export interface Me {
  email?: string;
  name?: string;
}

export interface Api {
  readonly url: string;
  me(): Promise<Me>;
  projects(): Promise<Project[]>;
  /** A project's reports, newest first. */
  issues(projectId: string): Promise<Issue[]>;
  issue(id: string): Promise<Issue>;
  triage(id: string, patch: IssueTriagePatch): Promise<Issue>;
  /** A file's bytes from a link the API gave, or null when it can't be had. */
  file(link: string): Promise<Uint8Array | null>;
}

/** A request the API refused or never answered. `signedOut` means the token
 *  no longer works: sign in again. */
export class ApiError extends Error {
  readonly status: number | undefined;
  readonly signedOut: boolean;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.signedOut = status === 401;
  }
}

/** The largest file the detail view fetches: a screenshot is far smaller,
 *  and a report comes from anyone. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

function errorText(text: string, status: number): string {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string")
      return body.error;
  } catch {
    // not JSON: the status has to do
  }
  return `The server answered HTTP ${status}`;
}

function why(error: unknown): string {
  return error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
}

export function createApi(options: { url: string; token: string; fetch: Fetch; userAgent: string }): Api {
  const { url, token, fetch, userAgent } = options;

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${url}${path}`, {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          "user-agent": userAgent,
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new ApiError(`Could not reach ${url}: ${why(error)}`);
    }
    const text = await res.text();
    if (res.status === 401) throw new ApiError(`${url} no longer accepts this sign-in. Sign in again.`, 401);
    if (res.status === 402)
      throw new ApiError("This account needs a plan before the API answers. Pick one in the dashboard.", 402);
    if (!res.ok) throw new ApiError(errorText(text, res.status), res.status);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ApiError(`${url}${path} did not answer with JSON. Is ${url} a Tellfix server?`, res.status);
    }
  }

  async function file(link: string): Promise<Uint8Array | null> {
    let target: URL;
    try {
      target = new URL(link, url);
    } catch {
      return null;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") return null;
    // Our own file route wants the token; a presigned link to a store
    // elsewhere is signed already and never gets it. A self-hosted server
    // can call itself by another address, so a link to that route is
    // fetched from the server this sign-in is for.
    const sameServer = target.origin === new URL(url).origin;
    const fileRoute = target.pathname.startsWith("/api/files/");
    const href = !sameServer && fileRoute ? `${url}${target.pathname}${target.search}` : target.href;
    try {
      const res = await fetch(href, {
        headers: { "user-agent": userAgent, ...((sameServer || fileRoute) && { authorization: `Bearer ${token}` }) },
      });
      if (!res.ok) return null;
      if (Number(res.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.byteLength > MAX_FILE_BYTES ? null : bytes;
    } catch {
      return null;
    }
  }

  const id = encodeURIComponent;
  return {
    url,
    me: () => request("GET", "/api/me"),
    projects: () => request("GET", "/api/projects"),
    issues: (projectId) => request("GET", `/api/projects/${id(projectId)}/issues`),
    issue: (issueId) => request("GET", `/api/issues/${id(issueId)}`),
    triage: (issueId, patch) => request("PATCH", `/api/issues/${id(issueId)}`, patch),
    file,
  };
}
