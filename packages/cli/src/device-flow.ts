import type { DeviceAuthorization } from "@tellfix/shared";

// The OAuth 2.0 device flow (RFC 8628), as every Tellfix client signs in: ask
// the server for a pair of codes, show one to the person, and poll with the
// other until they have approved it in the dashboard, where they are signed
// in already. Nothing has to listen on this machine, so it works over SSH, in
// a container, in a Codespace and from an agent's sandbox.
//
// `tellfix login` and the VS Code extension both run this one copy. It touches
// nothing but what it is given, so it needs no Node and no editor.

/** `fetch`, as much of it as a login uses. */
export type DeviceFlowFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What a login needs from where it runs. */
export interface DeviceFlowDeps {
  fetch: DeviceFlowFetch;
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Sent as `user-agent`, so the server's logs say which client asked. */
  userAgent: string;
}

/** Why a login stopped, for a client to word in its own way. */
export type DeviceFlowFailure =
  /** The server has no device login: not Tellfix, or too old. */
  | "unsupported"
  | "rate_limited"
  | "denied"
  /** The client stopped waiting: its person gave up. */
  | "cancelled"
  /** The codes ran out before anyone approved them. */
  | "expired"
  /** The network, or a server that kept failing. */
  | "unreachable"
  /** The server refused for some other reason, said in the message. */
  | "refused";

export class DeviceFlowError extends Error {
  readonly reason: DeviceFlowFailure;

  constructor(reason: DeviceFlowFailure, message: string) {
    super(message);
    this.name = "DeviceFlowError";
    this.reason = reason;
  }
}

const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** RFC 8628 section 3.5: what to add to the wait on `slow_down`. */
const SLOW_DOWN_MS = 5000;

/** How many polls in a row may fail to reach the server before the login
 *  gives up: a laptop changing networks should not cost the person a code. */
const UNREACHABLE_POLLS = 3;

interface Answer {
  status: number;
  ok: boolean;
  body: unknown;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function str(value: unknown, name: string): string | undefined {
  if (typeof value !== "object" || value === null || !(name in value)) return undefined;
  const found = (value as Record<string, unknown>)[name];
  return typeof found === "string" ? found : undefined;
}

function num(value: unknown, name: string): number | undefined {
  if (typeof value !== "object" || value === null || !(name in value)) return undefined;
  const found = (value as Record<string, unknown>)[name];
  return typeof found === "number" && Number.isFinite(found) ? found : undefined;
}

/** What went wrong on the way, in a line: the cause's message when there is one. */
function networkWhy(error: unknown): string {
  return error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
}

async function post(deps: DeviceFlowDeps, url: string, path: string, body: unknown): Promise<Answer> {
  let res: Response;
  try {
    res = await deps.fetch(`${url}${path}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": deps.userAgent },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new DeviceFlowError("unreachable", `Could not reach ${url}: ${networkWhy(error)}`);
  }
  return { status: res.status, ok: res.ok, body: parse(await res.text()) };
}

/** Asks the server for the codes. `clientName` is what the login is called
 *  under API tokens in the dashboard. */
export async function startDeviceLogin(
  deps: DeviceFlowDeps,
  url: string,
  clientName: string,
): Promise<DeviceAuthorization> {
  const res = await post(deps, url, "/api/oauth/device", { client_name: clientName.slice(0, 100) });
  if (res.status === 401 || res.status === 404) throw new DeviceFlowError("unsupported", `${url} has no CLI login`);
  if (res.status === 429) throw new DeviceFlowError("rate_limited", "Too many logins were started from here");
  const deviceCode = str(res.body, "device_code");
  const userCode = str(res.body, "user_code");
  const page = str(res.body, "verification_uri");
  if (!res.ok || !deviceCode || !userCode || !page) {
    throw new DeviceFlowError(
      "refused",
      str(res.body, "error_description") ?? str(res.body, "error") ?? `${url} answered HTTP ${res.status}`,
    );
  }
  return {
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: page,
    verification_uri_complete: str(res.body, "verification_uri_complete") ?? page,
    expires_in: num(res.body, "expires_in") ?? 600,
    interval: num(res.body, "interval") ?? 5,
  };
}

/** Polls until the person has answered, as slowly as the server asks, and
 *  returns the token. `cancelled` is checked before each poll: a client
 *  whose person gave up stops asking. */
export async function waitForDeviceToken(
  deps: DeviceFlowDeps,
  url: string,
  login: DeviceAuthorization,
  cancelled: () => boolean = () => false,
): Promise<string> {
  const deadline = deps.now() + login.expires_in * 1000;
  let interval = Math.max(1, login.interval) * 1000;
  let unreachable = 0;
  const expired = () => new DeviceFlowError("expired", "The code ran out before it was approved");

  for (;;) {
    await deps.sleep(interval);
    if (cancelled()) throw new DeviceFlowError("cancelled", "The login was cancelled");
    if (deps.now() >= deadline) throw expired();
    let res: Answer;
    try {
      res = await post(deps, url, "/api/oauth/token", {
        grant_type: DEVICE_GRANT_TYPE,
        device_code: login.device_code,
      });
    } catch (failure) {
      unreachable += 1;
      if (unreachable >= UNREACHABLE_POLLS) throw failure;
      continue;
    }
    // A proxy's 502 while the server restarts is the network, not an answer.
    if (res.status >= 500 && !str(res.body, "error")) {
      unreachable += 1;
      if (unreachable >= UNREACHABLE_POLLS)
        throw new DeviceFlowError("unreachable", `${url} answered HTTP ${res.status}`);
      continue;
    }
    unreachable = 0;
    if (res.ok) {
      const token = str(res.body, "access_token");
      if (!token) throw new DeviceFlowError("refused", `${url} approved the login but sent no token`);
      return token;
    }
    const error = str(res.body, "error");
    if (error === "authorization_pending") continue;
    if (error === "slow_down") {
      interval += SLOW_DOWN_MS;
      continue;
    }
    if (error === "access_denied") throw new DeviceFlowError("denied", "The login was denied in the browser");
    if (error === "expired_token") throw expired();
    throw new DeviceFlowError(
      "refused",
      str(res.body, "error_description") ?? error ?? `${url} answered HTTP ${res.status}`,
    );
  }
}

/** Ends a token on the server, so a copy of it stops working too. False when
 *  the server could not be told: the token then runs out on its own, or is
 *  revoked from the dashboard. */
export async function revokeToken(
  deps: Pick<DeviceFlowDeps, "fetch" | "userAgent">,
  url: string,
  token: string,
): Promise<boolean> {
  try {
    const res = await deps.fetch(`${url}/api/oauth/revoke`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": deps.userAgent },
      body: JSON.stringify({ token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
