import { authError, CliError } from "./errors.ts";
import type { Session } from "./credentials.ts";
import type { Io } from "./io.ts";

/** An answer as it came, for `tellfix api`, which judges nothing. */
interface RawResponse {
  status: number;
  ok: boolean;
  text: string;
}

export interface Client {
  url: string;
  /** A JSON answer, or a `CliError` that says what went wrong. */
  get<T>(path: string): Promise<T>;
  /** The same for a request that changes something; `body` is sent as JSON. */
  send<T>(method: string, path: string, body?: unknown): Promise<T>;
  raw(method: string, path: string, body?: string): Promise<RawResponse>;
  /** A file's bytes from a link the API gave. The login goes with it only
   *  to this server: a link to a store elsewhere is signed already. */
  download(link: string): Promise<Download>;
}

type Download = { ok: true; bytes: Uint8Array } | { ok: false; why: string; status?: number };

const NOT_LOGGED_IN = "Run `tellfix login`, or set TELLFIX_TOKEN to a token from the dashboard.";

function errorText(text: string, status: number): string {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // not JSON: the status has to do
  }
  return `HTTP ${status}`;
}

/** A request to the Tellfix server that carries no login: the login itself. */
export async function send(
  io: Io,
  url: string,
  path: string,
  init: { method: string; body?: string; token?: string },
): Promise<RawResponse> {
  let res: Response;
  try {
    res = await io.fetch(`${url}${path}`, {
      method: init.method,
      headers: {
        accept: "application/json",
        "user-agent": `tellfix-cli/${io.version}`,
        ...(init.body !== undefined && { "content-type": "application/json" }),
        ...(init.token !== undefined && { authorization: `Bearer ${init.token}` }),
      },
      ...(init.body !== undefined && { body: init.body }),
    });
  } catch (error) {
    const why = error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
    throw new CliError(`Could not reach ${url}: ${why}`);
  }
  return { status: res.status, ok: res.ok, text: await res.text() };
}

/** The API as the logged-in person. Throws before any request when nobody is. */
export function createClient(io: Io, session: Session): Client {
  const { url, token } = session;
  if (!token) throw authError(`Not logged in to ${url}`, NOT_LOGGED_IN);

  const raw: Client["raw"] = (method, path, body) =>
    send(io, url, path, { method, token, ...(body !== undefined && { body }) });

  async function answer<T>(method: string, path: string, body?: string): Promise<T> {
    const res = await raw(method, path, body);
    if (res.ok) {
      try {
        return JSON.parse(res.text) as T;
      } catch {
        throw new CliError(`${url}${path} did not answer with JSON. Is ${url} a Tellfix server?`);
      }
    }
    if (res.status === 401) {
      throw authError(
        `${url} did not accept the token: it was revoked, has expired, or is for another server`,
        session.source === "env" ? "Check TELLFIX_TOKEN." : "Run `tellfix login` again.",
      );
    }
    if (res.status === 402) {
      const billingUrl = `${url.replace(/\/+$/, "")}/billing`;
      throw new CliError(
        "This account needs a plan before the API answers",
        undefined,
        `Pick one in the dashboard at ${billingUrl}.`,
      );
    }
    throw new CliError(errorText(res.text, res.status));
  }

  async function download(link: string): Promise<Download> {
    let target: URL;
    try {
      target = new URL(link, url);
    } catch {
      return { ok: false, why: "not a link" };
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") return { ok: false, why: "not a web link" };
    // Our own file route wants the login. A self-hosted server can name
    // itself by another address than the one this CLI logged in to, so a
    // link to that route is fetched from the server it logged in to: the
    // login never goes to a host it wasn't given for.
    const sameServer = target.origin === new URL(url).origin;
    const fileRoute = target.pathname.startsWith("/api/files/");
    const href = !sameServer && fileRoute ? `${url}${target.pathname}${target.search}` : target.href;
    const ours = sameServer || fileRoute;
    try {
      const res = await io.fetch(href, {
        headers: {
          "user-agent": `tellfix-cli/${io.version}`,
          ...(ours && { authorization: `Bearer ${token}` }),
        },
      });
      if (!res.ok) return { ok: false, why: `HTTP ${res.status}`, status: res.status };
      return { ok: true, bytes: new Uint8Array(await res.arrayBuffer()) };
    } catch (error) {
      const why = error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
      return { ok: false, why };
    }
  }

  return {
    url,
    raw,
    download,
    get: (path) => answer("GET", path),
    send: (method, path, body) => answer(method, path, body === undefined ? undefined : JSON.stringify(body)),
  };
}
