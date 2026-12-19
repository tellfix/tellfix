import {
  connectionContext,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
  type SealedCredentials,
} from "../store/credentials.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";

// Short-lived OAuth tokens kept on a connection, for any tool whose access
// token expires and whose refresh token is used up refreshing it (Jira and
// Trello, and Linear and Asana the same way). What is stored is a JSON object with at least the
// token pair, sealed like any connection's credentials; a tool keeps what
// else it needs beside them (Jira: the site and its webhook).
//
// A refresh is saved straight away, and only over the credentials it
// replaced (`replaceCredentials`), so two requests refreshing at once keep
// one pair, and a refresh that lands after someone reconnected leaves the new
// grant alone.

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. Absent: it doesn't expire, as far as we know. */
  expiresAt?: number;
}

type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;

/** Opens a connection's stored object. Throws `UnreadableCredentialsError`
 *  when there is none, it won't open with this key, or it isn't one. */
export async function openStoredTokens<T extends OAuthTokenSet>(key: string, conn: ConnectionRecord): Promise<T> {
  if (!conn.credentials) throw new UnreadableCredentialsError("the connection has no token");
  const plain = await openCredentials(conn.credentials, { key, context: connectionContext(conn) });
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    throw new UnreadableCredentialsError("the stored tokens are not JSON");
  }
  if (typeof parsed !== "object" || parsed === null || typeof (parsed as OAuthTokenSet).accessToken !== "string") {
    throw new UnreadableCredentialsError("the stored tokens have no access token");
  }
  return parsed as T;
}

/** Seals an object for one connection: it won't open on any other. */
export function sealStoredTokens(
  key: string,
  conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">,
  value: OAuthTokenSet,
): Promise<SealedCredentials> {
  return sealCredentials(JSON.stringify(value), { key, context: connectionContext(conn) });
}

/** How long before it expires an access token is refreshed: long enough for
 *  the calls it is wanted for to finish with it. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface FreshAccess<T> {
  token: string;
  stored: T;
  /** The sealed credentials the token came from: what a rejection of it
   *  marks, so a reconnect since isn't undone. */
  credentials: SealedCredentials | null;
}

/**
 * A working access token for the connection: the stored one, or a new one
 * when it is about to expire, saved over the credentials it replaced. A
 * refresh that fails because another request already used the refresh token
 * (or someone reconnected) takes what they saved instead. Throws
 * `UnreadableCredentialsError` when the stored object can't be opened, and
 * whatever `refresh` throws when the tool won't refresh (for Jira, a 401
 * `JiraApiError`: the connection needs connecting again).
 */
export async function freshAccess<T extends OAuthTokenSet>(opts: {
  key: string;
  store: CredentialStore;
  conn: ConnectionRecord;
  refresh: (refreshToken: string) => Promise<OAuthTokenSet>;
  /** After a refresh is saved, e.g. to give other connections made by the
   *  same grant the new pair. Its errors are logged, not thrown. */
  onRefreshed?: (conn: ConnectionRecord, before: T, after: T) => Promise<void>;
  now?: () => number;
}): Promise<FreshAccess<T>> {
  const now = opts.now ?? Date.now;
  let current = opts.conn;
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = await openStoredTokens<T>(opts.key, current);
    const due = stored.expiresAt !== undefined && stored.expiresAt - REFRESH_MARGIN_MS <= now();
    if (!due || !stored.refreshToken) return { token: stored.accessToken, stored, credentials: current.credentials };

    // One refresh per stored pair in this process: sends at the same time share it.
    const flightKey = `${current.id}:${current.credentials ?? ""}`;
    let flight = inFlight.get(flightKey) as Promise<FreshAccess<T> | null> | undefined;
    if (!flight) {
      flight = refreshOnce(opts, current, stored).finally(() => inFlight.delete(flightKey));
      inFlight.set(flightKey, flight);
    }
    const done = await flight;
    if (done) return done;
    // Someone else refreshed (or reconnected) first: theirs is the pair to use.
    const latest = await opts.store.getConnection(current.id);
    if (!latest) throw new Error(`connection ${current.id} is gone`);
    current = latest;
  }
  throw new Error(`the tokens of connection ${opts.conn.id} kept changing while they were refreshed`);
}

const inFlight = new Map<string, Promise<unknown>>();

/** How long a refresh that was refused waits for another one, made with the
 *  same refresh token elsewhere, to be saved: Atlassian retires a refresh
 *  token the moment it is used. */
const SETTLE_WAITS_MS = [100, 250, 500, 1000];

/**
 * Refreshes `stored` and saves the new pair over `conn`'s credentials. Null
 * when another refresh got there first (its pair is on the connection now).
 * Throws what `refresh` throws when nobody else has refreshed either.
 */
async function refreshOnce<T extends OAuthTokenSet>(
  opts: Parameters<typeof freshAccess<T>>[0],
  conn: ConnectionRecord,
  stored: T,
): Promise<FreshAccess<T> | null> {
  let tokens: OAuthTokenSet;
  try {
    tokens = await opts.refresh(stored.refreshToken ?? "");
  } catch (err) {
    // Another process may have used the same refresh token a moment ago and
    // not saved yet: give it the time to.
    for (const wait of [0, ...SETTLE_WAITS_MS]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const latest = await opts.store.getConnection(conn.id);
      if (!latest || latest.credentials !== conn.credentials) return null;
    }
    throw err;
  }
  const next: T = {
    ...stored,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? stored.refreshToken,
    expiresAt: tokens.expiresAt,
  };
  if (next.expiresAt === undefined) delete next.expiresAt;
  const sealed = await sealStoredTokens(opts.key, conn, next);
  if (await opts.store.replaceCredentials(conn.id, conn.credentials, sealed)) {
    if (opts.onRefreshed) {
      try {
        await opts.onRefreshed(conn, stored, next);
      } catch (err) {
        console.error(`[integrations] could not share connection ${conn.id}'s refreshed tokens:`, err);
      }
    }
    return { token: next.accessToken, stored: next, credentials: sealed };
  }
  // Another refresh was saved first. This access token works all the same
  // until it expires; theirs is the pair kept for next time.
  return { token: next.accessToken, stored: next, credentials: conn.credentials };
}

/**
 * Changes what a connection stores beside its tokens (a webhook's id), over
 * whatever it holds now: read, change, and swap only if nothing changed in
 * between, else again. Returns the connection as saved, or null when it is
 * gone or `change` returns null (nothing to change).
 */
export async function updateStoredTokens<T extends OAuthTokenSet>(opts: {
  key: string;
  store: CredentialStore;
  connectionId: string;
  change: (stored: T) => T | null;
}): Promise<{ conn: ConnectionRecord; stored: T } | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const conn = await opts.store.getConnection(opts.connectionId);
    if (!conn) return null;
    const stored = await openStoredTokens<T>(opts.key, conn);
    const next = opts.change(stored);
    if (!next) return null;
    const sealed = await sealStoredTokens(opts.key, conn, next);
    if (await opts.store.replaceCredentials(conn.id, conn.credentials, sealed)) {
      return { conn: { ...conn, credentials: sealed }, stored: next };
    }
  }
  throw new Error(`the credentials of connection ${opts.connectionId} kept changing while they were updated`);
}
