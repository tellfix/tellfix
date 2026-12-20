import { describe, expect, it, vi } from "vitest";

import * as credentials from "../store/credentials.ts";
import type { SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import {
  freshAccess,
  openStoredTokens,
  sealStoredTokens,
  updateStoredTokens,
  type OAuthTokenSet,
} from "./oauth-tokens.ts";

const KEY = Buffer.alloc(32, 9).toString("base64");

/** One connection in memory, with the store's compare-and-swap. */
async function memory(tokens: OAuthTokenSet & Record<string, unknown>) {
  const base: ConnectionRecord = {
    id: crypto.randomUUID(),
    teamId: "team",
    provider: "jira",
    externalId: "cloud",
    label: "Acme",
    auth: "oauth",
    status: "active",
    credentials: null,
    createdAt: new Date(),
  };
  let row: ConnectionRecord = { ...base, credentials: await sealStoredTokens(KEY, base, tokens) };
  const store = {
    getConnection: vi.fn(async (id: string) => (id === row.id ? { ...row } : null)),
    replaceCredentials: vi.fn(async (id: string, expected: SealedCredentials | null, next: SealedCredentials) => {
      if (id !== row.id || row.credentials !== expected) return false;
      row = { ...row, credentials: next };
      return true;
    }),
  };
  return { store, conn: () => ({ ...row }), stored: () => openStoredTokens<OAuthTokenSet>(KEY, row) };
}

describe("freshAccess", () => {
  it("uses the stored token while it has time left, without refreshing", async () => {
    const m = await memory({ accessToken: "a1", refreshToken: "r1", expiresAt: Date.now() + 3_600_000 });
    const refresh = vi.fn();
    expect((await freshAccess({ key: KEY, store: m.store, conn: m.conn(), refresh })).token).toBe("a1");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes a token about to expire and saves the new pair, keeping what else is stored", async () => {
    const m = await memory({
      accessToken: "a1",
      refreshToken: "r1",
      expiresAt: Date.now() + 60_000,
      siteUrl: "https://acme",
    });
    const refresh = vi.fn(async () => ({ accessToken: "a2", refreshToken: "r2", expiresAt: Date.now() + 3_600_000 }));
    const onRefreshed = vi.fn(async () => {});
    const got = await freshAccess({ key: KEY, store: m.store, conn: m.conn(), refresh, onRefreshed });
    expect(got.token).toBe("a2");
    expect(refresh).toHaveBeenCalledWith("r1");
    expect(await m.stored()).toMatchObject({ accessToken: "a2", refreshToken: "r2", siteUrl: "https://acme" });
    expect(onRefreshed).toHaveBeenCalledOnce();
  });

  it("refreshes once for sends at the same time in one process", async () => {
    const m = await memory({ accessToken: "a1", refreshToken: "r1", expiresAt: 0 });
    let n = 0;
    const refresh = vi.fn(async () => ({
      accessToken: `a${++n + 1}`,
      refreshToken: `r${n + 1}`,
      expiresAt: Date.now() + 3_600_000,
    }));
    const send = () => freshAccess({ key: KEY, store: m.store, conn: m.conn(), refresh });
    // Any independent decrypt after the first finishes too late to join its refresh.
    const open = credentials.openCredentials;
    const spy = vi
      .spyOn(credentials, "openCredentials")
      .mockImplementationOnce(open)
      .mockImplementation(async (...args) => {
        await first;
        return open(...args);
      });
    const first = send();
    try {
      const tokens = await Promise.all([first, send(), send()]);
      expect(tokens.map((t) => t.token)).toEqual(["a2", "a2", "a2"]);
    } finally {
      spy.mockRestore();
    }
    expect(refresh).toHaveBeenCalledOnce();
    expect(m.store.replaceCredentials).toHaveBeenCalledOnce();
  });

  it("only shares a decrypt with callers using the same key and connection context", async () => {
    const m = await memory({ accessToken: "a1" });
    const opts = { key: KEY, store: m.store, conn: m.conn(), refresh: vi.fn() };
    await Promise.all([
      expect(freshAccess(opts)).resolves.toMatchObject({ token: "a1" }),
      expect(freshAccess({ ...opts, key: Buffer.alloc(32, 8).toString("base64") })).rejects.toThrow(
        credentials.UnreadableCredentialsError,
      ),
      expect(freshAccess({ ...opts, conn: { ...opts.conn, teamId: "other" } })).rejects.toThrow(
        credentials.UnreadableCredentialsError,
      ),
    ]);
  });

  it("pairs an unsaved access token with its own credentials when a reconnect wins the swap", async () => {
    const m = await memory({ accessToken: "a1", refreshToken: "r1", expiresAt: 0 });
    const conn = m.conn();
    const refresh = async () => {
      const reconnected = await sealStoredTokens(KEY, conn, { accessToken: "reconnected" });
      await m.store.replaceCredentials(conn.id, conn.credentials, reconnected);
      return { accessToken: "a2" };
    };

    const access = await freshAccess({ key: KEY, store: m.store, conn, refresh });
    expect(access.token).toBe("a2");
    expect(await openStoredTokens(KEY, { ...conn, credentials: access.credentials })).toMatchObject({
      accessToken: "a2",
    });
    expect(await m.stored()).toMatchObject({ accessToken: "reconnected" });
  });

  it("takes the pair another process saved when its own refresh is refused for the used token", async () => {
    const m = await memory({ accessToken: "a1", refreshToken: "r1", expiresAt: 0 });
    const stale = m.conn();
    // Another process refreshes with r1 and saves its pair...
    await updateStoredTokens<OAuthTokenSet>({
      key: KEY,
      store: m.store,
      connectionId: stale.id,
      change: () => ({ accessToken: "theirs", refreshToken: "r9", expiresAt: Date.now() + 3_600_000 }),
    });
    // ...so this one, still holding r1, is refused.
    const refresh = vi.fn(async () => {
      throw Object.assign(new Error("invalid_grant"), { status: 401 });
    });
    expect((await freshAccess({ key: KEY, store: m.store, conn: stale, refresh })).token).toBe("theirs");
  });

  it("throws the refusal when nobody else refreshed: the grant is dead", async () => {
    const m = await memory({ accessToken: "a1", refreshToken: "r1", expiresAt: 0 });
    const refresh = vi.fn(async () => {
      throw new Error("invalid_grant");
    });
    await expect(freshAccess({ key: KEY, store: m.store, conn: m.conn(), refresh })).rejects.toThrow("invalid_grant");
    expect(await m.stored()).toMatchObject({ refreshToken: "r1" });
    const retry = async () => ({ accessToken: "a2" });
    expect((await freshAccess({ key: KEY, store: m.store, conn: m.conn(), refresh: retry })).token).toBe("a2");
  }, 10_000);
});
