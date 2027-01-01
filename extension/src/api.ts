import type { DeviceAuthorization, DeviceToken, DeviceTokenError, Project } from "@tellfix/shared";

// The Tellfix API as the extension's background calls it: the CLI's device
// login (backend/src/routes/oauth.ts), who the token belongs to, the
// projects it can reach, and the reports it sends
// (backend/src/routes/extension.ts). Only the background holds the token.

/** A refusal from the API, with its status and, when it sent one, its code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** The signed-in person, as the popup shows them. */
export interface Account {
  email: string;
  name: string | null;
}

/** What the extension keeps of a project. */
export type ProjectSummary = Pick<Project, "id" | "name" | "key" | "allowedOrigins">;

export type PollResult = { ok: true; token: string } | { ok: false; error: DeviceTokenError };

export interface Api {
  startLogin(clientName: string): Promise<DeviceAuthorization>;
  /** One poll of a login: its token once approved, otherwise why not yet. */
  pollLogin(deviceCode: string): Promise<PollResult>;
  account(token: string): Promise<Account>;
  projects(token: string): Promise<ProjectSummary[]>;
  sendReport(token: string, body: FormData): Promise<{ id: string; url?: string }>;
  /** Ends the token. Answers the same whether or not it was still valid. */
  revoke(token: string): Promise<void>;
}

/** How long the popup waits for the account or the projects: it says
 *  "Loading..." until they answer. */
const LOAD_TIMEOUT_MS = 10_000;

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

export function createApi(base: string, fetcher: typeof fetch = (...args) => fetch(...args)): Api {
  const url = (path: string) => new URL(path, base).toString();
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  async function call<T>(path: string, init: RequestInit): Promise<T> {
    const res = await fetcher(url(path), init);
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    if (!res.ok) throw new ApiError(body?.error ?? `Tellfix answered ${res.status}`, res.status, body?.code);
    return body as T;
  }

  /** A read the popup waits on, with what to do about it when it doesn't come. */
  async function load<T>(path: string, token: string): Promise<T> {
    try {
      return await call<T>(path, { headers: bearer(token), signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new Error("Couldn't reach Tellfix. Check your connection and try again.", { cause: err });
    }
  }

  return {
    startLogin: (clientName) => call("/api/oauth/device", json({ client_name: clientName })),

    async pollLogin(deviceCode) {
      const res = await fetcher(
        url("/api/oauth/token"),
        json({ grant_type: DEVICE_GRANT_TYPE, device_code: deviceCode }),
      );
      const body = (await res.json().catch(() => null)) as (Partial<DeviceToken> & { error?: DeviceTokenError }) | null;
      if (res.ok && body?.access_token) return { ok: true, token: body.access_token };
      if (body?.error) return { ok: false, error: body.error };
      throw new ApiError(`Tellfix answered ${res.status}`, res.status);
    },

    async account(token) {
      const me = await load<{ token?: { email?: string; name?: string | null } }>("/api/me", token);
      return { email: me.token?.email ?? "", name: me.token?.name ?? null };
    },

    async projects(token) {
      const list = await load<Project[]>("/api/projects", token);
      return list.map(({ id, name, key, allowedOrigins }) => ({ id, name, key, allowedOrigins }));
    },

    sendReport: (token, body) => call("/api/extension/reports", { method: "POST", headers: bearer(token), body }),

    async revoke(token) {
      await call("/api/oauth/revoke", json({ token }));
    },
  };
}
