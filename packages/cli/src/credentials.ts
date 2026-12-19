import { CliError, usageError } from "./errors.ts";
import type { Io } from "./io.ts";

// Where the CLI is logged in. One file, `credentials.json` in the config
// directory (node-io.ts), readable only by its owner: the token in it is the person.
//
// Two environment variables come before it, so CI and agent sandboxes need
// no file at all: TELLFIX_TOKEN (a token made in the dashboard) and
// TELLFIX_URL (a Tellfix of your own).

export const DEFAULT_URL = "https://app.tellfix.app";

interface SavedLogin {
  token: string;
  email?: string;
  name?: string;
}

interface Saved {
  /** The server the last `tellfix login` was to: what a bare command talks to. */
  current?: string;
  hosts: Record<string, SavedLogin>;
}

/** Where a command's requests go and what they carry. */
export interface Session {
  url: string;
  token: string | null;
  /** Which of the two gave the token. */
  source: "env" | "file" | null;
  /** Who the saved login says this is; the server has the last word. */
  email?: string;
}

/** A server's address as typed, down to its origin: `app.tellfix.app/` and
 *  `https://app.tellfix.app` are one login, not two. */
export function serverUrl(input: string): string {
  const typed = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw usageError(`Not a URL: ${input}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw usageError(`A Tellfix server is reached over https, not ${url.protocol.replace(":", "")}`);
  }
  // Every request carries the token: over plain http anyone on the way could
  // read it. This machine is the one exception, for a backend run locally.
  if (url.protocol === "http:" && !isLoopback(url.hostname)) {
    throw usageError(
      `${url.origin} is plain http, which would send your token where others can read it`,
      "Use the server's https address. Plain http works only for this machine (localhost).",
    );
  }
  return url.origin;
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)
  );
}

function isLogin(value: unknown): value is SavedLogin {
  return typeof value === "object" && value !== null && "token" in value && typeof value.token === "string";
}

async function load(io: Io): Promise<Saved> {
  const text = await io.files.read(io.credentialsFile);
  if (text === null) return { hosts: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CliError(
      `${io.credentialsFile} is not valid JSON`,
      undefined,
      "Delete it and run `tellfix login` again.",
    );
  }
  if (typeof parsed !== "object" || parsed === null) return { hosts: {} };
  const hosts: Record<string, SavedLogin> = {};
  if ("hosts" in parsed && typeof parsed.hosts === "object" && parsed.hosts !== null) {
    for (const [url, login] of Object.entries(parsed.hosts)) {
      if (isLogin(login)) hosts[url] = login;
    }
  }
  const current = "current" in parsed && typeof parsed.current === "string" ? parsed.current : undefined;
  return { ...(current !== undefined && { current }), hosts };
}

async function save(io: Io, saved: Saved): Promise<void> {
  await io.files.writePrivate(io.credentialsFile, `${JSON.stringify(saved, null, 2)}\n`);
}

/** Where this command talks to and as whom. `--url` wins, then TELLFIX_URL,
 *  then the server last logged in to; the token is TELLFIX_TOKEN, or the
 *  one saved for that server. */
export async function resolveSession(io: Io, flags: { url?: string }): Promise<Session> {
  const saved = await load(io);
  const url = serverUrl(flags.url ?? io.env.TELLFIX_URL ?? saved.current ?? DEFAULT_URL);
  const fromEnv = io.env.TELLFIX_TOKEN?.trim();
  if (fromEnv) return { url, token: fromEnv, source: "env" };
  const login = saved.hosts[url];
  if (!login) return { url, token: null, source: null };
  return { url, token: login.token, source: "file", ...(login.email !== undefined && { email: login.email }) };
}

/** Keeps a login, and makes its server the one a bare command talks to. */
export async function saveLogin(io: Io, url: string, login: SavedLogin): Promise<void> {
  const saved = await load(io);
  await save(io, { current: url, hosts: { ...saved.hosts, [url]: login } });
}

/** Forgets the login to `url`; the saved login it had, if any. */
export async function removeLogin(io: Io, url: string): Promise<SavedLogin | null> {
  const saved = await load(io);
  const login = saved.hosts[url];
  if (!login) return null;
  const hosts = Object.fromEntries(Object.entries(saved.hosts).filter(([host]) => host !== url));
  const current = saved.current === url ? Object.keys(hosts)[0] : saved.current;
  if (Object.keys(hosts).length === 0) await io.files.remove(io.credentialsFile);
  else await save(io, { ...(current !== undefined && { current }), hosts });
  return login;
}
