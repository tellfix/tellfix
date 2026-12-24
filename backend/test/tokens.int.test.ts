import type { ApiToken, CreatedApiToken, DeviceAuthorization, DeviceGrant, Project } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { markConnectionRejected } from "../src/integrations/tokens.ts";
import { DEVICE_GRANT_TYPE } from "../src/routes/oauth.ts";
import type { SealedCredentials } from "../src/store/credentials.ts";
import { getStore } from "../src/store/index.ts";
import { CLI_TOKEN_IDLE_MS, DEVICE_CODE_LIFETIME_MS, POLL_INTERVAL_MS } from "../src/store/token-rules.ts";
import { addMember, authCookie, expireTrial, makeProject, makeToken, makeUser, teamOf } from "./helpers.ts";
import { testDeps } from "./harness.ts";

// API tokens and `tellfix login`: the device login from the CLI's first
// request to its first authenticated one, what a token can then reach, and
// how one ends.

const DAY = 24 * 60 * 60_000;
const json = { "content-type": "application/json" };

let caller = 0;
/** Starts a login. Each from its own address, so the per-address speed bump
 *  on starting one counts a test's logins apart from every other test's. */
async function startLogin(clientName?: string) {
  caller += 1;
  const res = await app.request("/api/oauth/device", {
    method: "POST",
    headers: { ...json, "x-forwarded-for": `198.51.100.${caller}` },
    body: JSON.stringify(clientName === undefined ? {} : { client_name: clientName }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as DeviceAuthorization;
}

async function poll(deviceCode: string) {
  const res = await app.request("/api/oauth/token", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ grant_type: DEVICE_GRANT_TYPE, device_code: deviceCode }),
  });
  return { status: res.status, body: (await res.json()) as { error?: string; access_token?: string } & object };
}

async function answer(userCode: string, userId: string, decision: "approve" | "deny") {
  return app.request(`/api/cli/grants/${userCode}`, {
    method: "POST",
    headers: { ...json, cookie: await authCookie(userId) },
    body: JSON.stringify({ decision }),
  });
}

/** Moves the clock on; only `Date`, so the database's own timers still run. */
function later(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
}

afterEach(() => vi.useRealTimers());

describe("tellfix login", () => {
  it("logs a CLI in once its owner approves the code in the dashboard", async () => {
    const me = await makeUser("ada@acme.test");
    const project = await makeProject(me.id);

    const login = await startLogin("ada-laptop");
    expect(login.user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    const { dashboardOrigin } = testDeps.options;
    expect(login.verification_uri).toBe(`${dashboardOrigin}/cli`);
    expect(login.verification_uri_complete).toBe(`${dashboardOrigin}/cli?code=${login.user_code}`);
    expect(login).toMatchObject({ expires_in: DEVICE_CODE_LIFETIME_MS / 1000, interval: POLL_INTERVAL_MS / 1000 });

    // Nobody has answered yet.
    expect(await poll(login.device_code)).toMatchObject({ status: 400, body: { error: "authorization_pending" } });

    // The dashboard shows whose login this is, however the code was typed.
    const typed = login.user_code.toLowerCase().replace("-", " ");
    const shown = await app.request(`/api/cli/grants/${encodeURIComponent(typed)}`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(shown.status).toBe(200);
    expect(await shown.json()).toMatchObject({
      userCode: login.user_code,
      clientName: "ada-laptop",
      ip: `198.51.100.${caller}`,
      status: "pending",
    });

    const approved = await answer(login.user_code, me.id, "approve");
    expect(approved.status).toBe(200);
    expect(((await approved.json()) as DeviceGrant).status).toBe("approved");

    later(POLL_INTERVAL_MS);
    const done = await poll(login.device_code);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ token_type: "Bearer", expires_in: CLI_TOKEN_IDLE_MS / 1000 });
    const token = done.body.access_token!;
    expect(token).toMatch(/^tfx_/);

    // The token is the Account: the same answers its session gets.
    const headers = { authorization: `Bearer ${token}` };
    const whoami = await app.request("/api/me", { headers });
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toMatchObject({
      via: "token",
      token: { sub: me.id, email: "ada@acme.test" },
      session: { user: { id: me.id, email: "ada@acme.test" } },
    });
    const projects = await app.request("/api/projects", { headers });
    expect(((await projects.json()) as Project[]).map((p) => p.id)).toEqual([project.id]);

    // And it is listed for its owner, named after the machine, without its secret.
    const listed = await app.request("/api/tokens", { headers: { cookie: await authCookie(me.id) } });
    const rows = (await listed.json()) as ApiToken[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "cli", name: "ada-laptop" });
    expect(JSON.stringify(rows)).not.toMatch(/tfx_|hash/i);
  });

  it("hands a device code its token once", async () => {
    const me = await makeUser();
    const login = await startLogin();
    await answer(login.user_code, me.id, "approve");

    expect((await poll(login.device_code)).status).toBe(200);
    later(POLL_INTERVAL_MS);
    expect(await poll(login.device_code)).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
    expect(await getStore().tokens.listForUser(me.id)).toHaveLength(1);
  });

  it("tells a CLI polling faster than the interval to slow down", async () => {
    const login = await startLogin();
    expect((await poll(login.device_code)).body.error).toBe("authorization_pending");
    expect((await poll(login.device_code)).body.error).toBe("slow_down");
    later(POLL_INTERVAL_MS);
    expect((await poll(login.device_code)).body.error).toBe("authorization_pending");
  });

  it("ends a login its owner denies", async () => {
    const me = await makeUser();
    const login = await startLogin();
    const denied = await answer(login.user_code, me.id, "deny");
    expect(((await denied.json()) as DeviceGrant).status).toBe("denied");

    expect(await poll(login.device_code)).toMatchObject({ status: 400, body: { error: "access_denied" } });
    expect(await getStore().tokens.listForUser(me.id)).toHaveLength(0);
  });

  it("answers a login once", async () => {
    const [me, other] = [await makeUser(), await makeUser()];
    const login = await startLogin();
    expect((await answer(login.user_code, me.id, "deny")).status).toBe(200);

    const again = await answer(login.user_code, other.id, "approve");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "already_answered" });
    expect((await poll(login.device_code)).body.error).toBe("access_denied");
  });

  it("lets a login run out after ten minutes", async () => {
    const me = await makeUser();
    const login = await startLogin();
    later(DEVICE_CODE_LIFETIME_MS);

    expect(await poll(login.device_code)).toMatchObject({ status: 400, body: { error: "expired_token" } });
    const cookie = await authCookie(me.id);
    expect((await app.request(`/api/cli/grants/${login.user_code}`, { headers: { cookie } })).status).toBe(404);
    expect((await answer(login.user_code, me.id, "approve")).status).toBe(404);
  });

  it("needs a signed-in person to see or answer a login", async () => {
    const login = await startLogin();
    expect((await app.request(`/api/cli/grants/${login.user_code}`)).status).toBe(401);
    const res = await app.request(`/api/cli/grants/${login.user_code}`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ decision: "approve" }),
    });
    expect(res.status).toBe(401);
  });

  it("404s a code nobody was given, and refuses an answer that is neither", async () => {
    const me = await makeUser();
    const cookie = await authCookie(me.id);
    expect((await app.request("/api/cli/grants/BCDF-GHJK", { headers: { cookie } })).status).toBe(404);
    expect((await app.request("/api/cli/grants/not-a-code", { headers: { cookie } })).status).toBe(404);
    expect((await answer("BCDF-GHJK", me.id, "approve")).status).toBe(404);

    const login = await startLogin();
    const res = await app.request(`/api/cli/grants/${login.user_code}`, {
      method: "POST",
      headers: { ...json, cookie },
      body: JSON.stringify({ decision: "maybe" }),
    });
    expect(res.status).toBe(400);
  });

  it("speaks OAuth: form-encoded bodies, and the RFC's errors for bad requests", async () => {
    const started = await app.request("/api/oauth/device", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.250" },
      body: new URLSearchParams({ client_name: "form machine" }),
    });
    expect(started.status).toBe(200);
    expect(started.headers.get("cache-control")).toBe("no-store");
    const login = (await started.json()) as DeviceAuthorization;

    const form = (fields: Record<string, string>) =>
      app.request("/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields),
      });
    const error = async (res: Response) => ((await res.json()) as { error: string }).error;

    const pending = await form({ grant_type: DEVICE_GRANT_TYPE, device_code: login.device_code });
    expect(pending.status).toBe(400);
    expect(await error(pending)).toBe("authorization_pending");
    expect(await error(await form({ grant_type: "password", device_code: login.device_code }))).toBe(
      "unsupported_grant_type",
    );
    expect(await error(await form({ grant_type: DEVICE_GRANT_TYPE }))).toBe("invalid_request");
    expect(await error(await form({ grant_type: DEVICE_GRANT_TYPE, device_code: "never-issued" }))).toBe(
      "invalid_grant",
    );
  });

  it("slows one address starting login after login", async () => {
    const start = () =>
      app.request("/api/oauth/device", { method: "POST", headers: { "x-forwarded-for": "203.0.113.99" } });
    for (let i = 0; i < 10; i++) expect((await start()).status).toBe(200);
    expect((await start()).status).toBe(429);
  });
});

describe("an API token", () => {
  it("is refused when it is wrong, even beside a good session", async () => {
    const me = await makeUser();
    const cookie = await authCookie(me.id);
    for (const authorization of ["Bearer tfx_not-a-token", "Bearer", "Bearer   "]) {
      const res = await app.request("/api/me", { headers: { authorization, cookie } });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "invalid_token" });
      expect(res.headers.get("www-authenticate")).toContain("invalid_token");
    }
  });

  it("leaves a proxy's own Authorization header to the session", async () => {
    const me = await makeUser();
    const res = await app.request("/api/me", {
      headers: { authorization: "Basic dXNlcjpwYXNz", cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ via: "session" });
  });

  it("reaches what its owner can, in their role, and nothing of anyone else's", async () => {
    const [owner, member, outsider] = [await makeUser(), await makeUser(), await makeUser()];
    const project = await makeProject(owner.id);
    await addMember(await teamOf(owner.id), member.id, "member");
    const rename = (headers: Record<string, string>) =>
      app.request(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { ...json, ...headers },
        body: JSON.stringify({ name: "Renamed" }),
      });

    // An Owner's token does what the Owner may, billing included.
    const owners = await makeToken(owner.id);
    expect((await rename(owners.headers)).status).toBe(200);
    expect((await app.request("/api/billing/subscription", { headers: owners.headers })).status).toBe(200);
    expect((await app.request("/api/teams", { headers: owners.headers })).status).toBe(200);

    // A Member's token reads, and is refused what a Member is.
    const members = await makeToken(member.id);
    expect((await app.request(`/api/projects/${project.id}`, { headers: members.headers })).status).toBe(200);
    expect((await rename(members.headers)).status).toBe(403);

    const outsiders = await makeToken(outsider.id);
    expect((await app.request(`/api/projects/${project.id}`, { headers: outsiders.headers })).status).toBe(404);
  });

  it("loses a Team's projects the moment its owner is removed from the Team", async () => {
    const [owner, member] = [await makeUser(), await makeUser()];
    const project = await makeProject(owner.id);
    const teamId = await teamOf(owner.id);
    await addMember(teamId, member.id, "member");
    const { headers } = await makeToken(member.id);
    expect((await app.request(`/api/projects/${project.id}`, { headers })).status).toBe(200);

    await getStore().teams.removeMember(teamId, member.id);
    expect((await app.request(`/api/projects/${project.id}`, { headers })).status).toBe(404);
  });

  it("meets the paywall like its owner does", async () => {
    const unpaid = await makeUser(undefined, { subscribed: false });
    await expireTrial(unpaid);
    const { headers } = await makeToken(unpaid.id);
    expect((await app.request("/api/me", { headers })).status).toBe(200);
    const res = await app.request("/api/projects", { headers });
    expect(res.status).toBe(402);
  });

  it("cannot answer a login or manage tokens: those need the dashboard", async () => {
    const me = await makeUser();
    const mine = await makeToken(me.id);
    const login = await startLogin();
    const refused = async (path: string, init: RequestInit = {}) => {
      const res = await app.request(path, { ...init, headers: { ...json, ...mine.headers } });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "session_required" });
    };

    await refused(`/api/cli/grants/${login.user_code}`);
    await refused(`/api/cli/grants/${login.user_code}`, {
      method: "POST",
      body: JSON.stringify({ decision: "approve" }),
    });
    await refused("/api/tokens");
    await refused("/api/tokens", { method: "POST", body: JSON.stringify({ name: "another" }) });
    await refused(`/api/tokens/${mine.id}`, { method: "DELETE" });

    expect((await poll(login.device_code)).body.error).toBe("authorization_pending");
    expect(await getStore().tokens.listForUser(me.id)).toHaveLength(1);
  });

  it("expires 90 days after a CLI login's last use, not its first", async () => {
    const me = await makeUser();
    const login = await startLogin();
    await answer(login.user_code, me.id, "approve");
    const headers = { authorization: `Bearer ${(await poll(login.device_code)).body.access_token!}` };

    later(89 * DAY);
    expect((await app.request("/api/me", { headers })).status).toBe(200);
    later(89 * DAY);
    expect((await app.request("/api/me", { headers })).status).toBe(200);
    later(91 * DAY);
    expect((await app.request("/api/me", { headers })).status).toBe(401);
  });

  it("records when it was last used", async () => {
    const me = await makeUser();
    const { headers } = await makeToken(me.id);
    expect((await getStore().tokens.listForUser(me.id))[0]?.lastUsedAt).toBeNull();
    const before = Date.now();
    await app.request("/api/me", { headers });
    const used = (await getStore().tokens.listForUser(me.id))[0]?.lastUsedAt;
    expect(used?.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("is ended by whoever holds it: tellfix logout", async () => {
    const me = await makeUser();
    const { token, headers } = await makeToken(me.id);
    const revoke = (value: string) =>
      app.request("/api/oauth/revoke", { method: "POST", headers: json, body: JSON.stringify({ token: value }) });

    expect((await revoke(token)).status).toBe(200);
    expect((await app.request("/api/me", { headers })).status).toBe(401);
    // The same answer for a token that never was.
    expect((await revoke("tfx_never-issued")).status).toBe(200);
    expect((await revoke("")).status).toBe(400);
  });
});

describe("/api/tokens", () => {
  const create = async (userId: string, body: object) =>
    app.request("/api/tokens", {
      method: "POST",
      headers: { ...json, cookie: await authCookie(userId) },
      body: JSON.stringify(body),
    });

  it("requires a session", async () => {
    expect((await app.request("/api/tokens")).status).toBe(401);
  });

  it("makes a personal token, shown once, good for 90 days unless told otherwise", async () => {
    const me = await makeUser();
    const res = await create(me.id, { name: "  CI  " });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const made = (await res.json()) as CreatedApiToken;
    expect(made).toMatchObject({ kind: "personal", name: "CI" });
    expect(made.token).toMatch(/^tfx_/);
    expect(Date.parse(made.expiresAt!) - Date.now()).toBeGreaterThan(89 * DAY);
    expect(Date.parse(made.expiresAt!) - Date.now()).toBeLessThanOrEqual(90 * DAY);

    const headers = { authorization: `Bearer ${made.token}` };
    expect((await app.request("/api/me", { headers })).status).toBe(200);

    // Unlike a CLI login, using it does not move its expiry.
    later(89 * DAY);
    expect((await app.request("/api/me", { headers })).status).toBe(200);
    later(2 * DAY);
    expect((await app.request("/api/me", { headers })).status).toBe(401);
  });

  it("makes one that never expires, or expires when asked", async () => {
    const me = await makeUser();
    const forever = (await (await create(me.id, { name: "agent", expiresInDays: null })).json()) as CreatedApiToken;
    expect(forever.expiresAt).toBeUndefined();
    const week = (await (await create(me.id, { name: "week", expiresInDays: 7 })).json()) as CreatedApiToken;
    expect(Date.parse(week.expiresAt!) - Date.now()).toBeLessThanOrEqual(7 * DAY);

    later(8 * DAY);
    const use = (token: string) => app.request("/api/me", { headers: { authorization: `Bearer ${token}` } });
    expect((await use(forever.token)).status).toBe(200);
    expect((await use(week.token)).status).toBe(401);
  });

  it("refuses a token with no name or an expiry out of range", async () => {
    const me = await makeUser();
    expect((await create(me.id, {})).status).toBe(400);
    expect((await create(me.id, { name: " " })).status).toBe(400);
    expect((await create(me.id, { name: "x", expiresInDays: 0 })).status).toBe(400);
    expect((await create(me.id, { name: "x", expiresInDays: 9999 })).status).toBe(400);
  });

  it("lists and revokes only the caller's own", async () => {
    const [me, other] = [await makeUser(), await makeUser()];
    const mine = await makeToken(me.id);
    await makeToken(other.id);
    const cookie = await authCookie(me.id);

    const listed = (await (await app.request("/api/tokens", { headers: { cookie } })).json()) as ApiToken[];
    expect(listed.map((t) => t.id)).toEqual([mine.id]);

    const asOther = { cookie: await authCookie(other.id) };
    expect((await app.request(`/api/tokens/${mine.id}`, { method: "DELETE", headers: asOther })).status).toBe(404);
    expect((await app.request("/api/me", { headers: mine.headers })).status).toBe(200);

    expect((await app.request(`/api/tokens/${mine.id}`, { method: "DELETE", headers: { cookie } })).status).toBe(200);
    expect((await app.request("/api/me", { headers: mine.headers })).status).toBe(401);
    expect((await app.request(`/api/tokens/${mine.id}`, { method: "DELETE", headers: { cookie } })).status).toBe(404);
  });
});

describe("markConnectionRejected", () => {
  const sealed = "enc:v1:sealed" as SealedCredentials;
  const refreshed = "enc:v1:refreshed" as SealedCredentials;

  it("marks the connection as needs_reauth with conn.credentials by default", async () => {
    const setConnectionStatus = vi.fn().mockResolvedValue(undefined);
    await markConnectionRejected({ setConnectionStatus }, { id: "conn-1", credentials: sealed });
    expect(setConnectionStatus).toHaveBeenCalledWith("conn-1", "needs_reauth", { credentials: sealed });
  });

  it("uses an explicit credentials snapshot when provided, including null", async () => {
    const setConnectionStatus = vi.fn().mockResolvedValue(undefined);
    await markConnectionRejected({ setConnectionStatus }, { id: "conn-1", credentials: sealed }, refreshed);
    expect(setConnectionStatus).toHaveBeenCalledWith("conn-1", "needs_reauth", { credentials: refreshed });

    await markConnectionRejected({ setConnectionStatus }, { id: "conn-1", credentials: sealed }, null);
    expect(setConnectionStatus).toHaveBeenCalledWith("conn-1", "needs_reauth", { credentials: null });
  });

  it("is a no-op when the integrations store is undefined", async () => {
    await expect(markConnectionRejected(undefined, { id: "conn-1", credentials: sealed })).resolves.toBeUndefined();
  });

  it("logs and does not throw when setConnectionStatus rejects", async () => {
    const err = new Error("db unavailable");
    const setConnectionStatus = vi.fn().mockRejectedValue(err);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        markConnectionRejected({ setConnectionStatus }, { id: "conn-1", credentials: sealed }),
      ).resolves.toBeUndefined();
      expect(spy).toHaveBeenCalledWith("[integrations] could not mark connection conn-1 as needing a new token:", err);
    } finally {
      spy.mockRestore();
    }
  });
});
