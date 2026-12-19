import {
  checkWebhookAddress,
  createGitlabHook,
  deleteGitlabHook,
  gitlab,
  gitlabApp,
  GitlabApiError,
  GITLAB_DEVELOPER,
  GITLAB_MAINTAINER,
  GITLAB_URL,
  updateGitlabHook,
  WEBHOOK_NOT_PUBLIC,
  type FetchLike,
  type GitlabApp,
  type GitlabCatalog,
  type GitlabIssuesOptions,
  type GitlabTokens,
  type HostResolver,
} from "@tellfix/integrations";
import type { DestinationInputs, GitlabDestinationConfig, GitlabProject } from "@tellfix/shared";

import {
  connectionContext,
  openCredentials,
  UnreadableCredentialsError,
  type SealedCredentials,
} from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore } from "../store/types.ts";
import { reportUnreadableToken, sealToken, unreadableToken } from "./tokens.ts";
import { dnsResolver } from "./webhook.ts";
import { pinnedFetch } from "./webhook-fetch.ts";

// The backend's side of GitLab. A connection is one GitLab user on one
// server, made one of two ways:
//
// - gitlab.com, by approving our OAuth app (`auth: "oauth"`). Its access
//   token lasts two hours, and a refresh ends the old pair, so a refresh is
//   saved straight away, and only over the tokens it replaced
//   (`replaceCredentials`), as Linear's are.
// - a GitLab server of the Team's own, with an access token an admin pastes
//   (`auth: "pat"`): our OAuth app doesn't exist there. Nothing refreshes it;
//   when it stops working the connection asks for a new one. Its address is
//   held to what a webhook's is: https, and public, checked again on every
//   connection made to it.
//
// Either way the credentials keep the server's address with the tokens, and
// the external id is `<host>:<user id>`. Issues are filed, closed and
// reopened as that user: a project or group access token makes them a bot's.
// Each destination gets a project webhook for status sync, which takes the
// Maintainer role to add.

export interface GitlabSettings {
  /** Seals stored tokens (INTEGRATIONS_ENCRYPTION_KEY), and keys each
   *  project webhook's secret token. */
  encryptionKey: string;
  /** Our OAuth app on `url`. Without both, only a pasted token connects. */
  clientId?: string;
  clientSecret?: string;
  /** Where the OAuth app lives: https://gitlab.com unless set, e.g. to the
   *  local fake (`pnpm fake:gitlab`). Trusted: the address check is for
   *  servers a Team types in. */
  url?: string;
  /** Lets a Team's own server be http, or a private or local address
   *  (WEBHOOKS_ALLOW_PRIVATE_URLS). */
  allowPrivateUrls?: boolean;
  /** Resolves a server's host name, so a name pointing at a private address
   *  is refused like the address itself. `dnsResolver` when absent. */
  resolveHost?: HostResolver;
  /** Calls a Team's own server. When absent, `pinnedFetch` on Node, so the
   *  address connected to is one that was checked; the runtime's fetch on
   *  Workers, and with private addresses allowed. */
  fetch?: FetchLike;
}

/** The server our OAuth app is on. */
export function gitlabOauthServer(settings: GitlabSettings): string {
  return settings.url ?? GITLAB_URL;
}

/** Whether this deployment has an OAuth app to connect `gitlabOauthServer` with. */
export function hasGitlabOauth(
  settings: GitlabSettings,
): settings is GitlabSettings & { clientId: string; clientSecret: string } {
  return Boolean(settings.clientId && settings.clientSecret);
}

/** Where GitLab sends the browser back after someone approves the app: the
 *  app's redirect URI. */
export function gitlabRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/gitlab/callback`;
}

export function gitlabAppFor(
  settings: GitlabSettings & { clientId: string; clientSecret: string },
  publicUrl: string,
): GitlabApp {
  return gitlabApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: gitlabRedirectUri(publicUrl),
    baseUrl: gitlabOauthServer(settings),
  });
}

/**
 * The PKCE pair for one sign-in, worked out from its signed state with a
 * secret of ours, so nothing has to be kept between the redirect out and the
 * one back, and the verifier never travels with the code.
 */
export async function gitlabPkce(secret: string, state: string): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(await hmac(secret, `gitlab-pkce:${state}`));
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  return { verifier, challenge };
}

/**
 * A GitLab server's address from what someone typed: `gitlab.acme.com`,
 * `https://gitlab.acme.com/`, or a page on it. Only the origin is kept: a
 * server under a path of a host isn't supported. Null when it isn't one.
 */
export function parseGitlabServer(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname || url.username || url.password) return null;
  return url.origin;
}

export const GITLAB_NOT_PUBLIC =
  "Tellfix can only reach a GitLab server at a public https address, not a local or private one.";

/** Whether Tellfix may call `baseUrl`: https and public, as a webhook's URL. */
export async function checkGitlabServer(
  settings: GitlabSettings,
  baseUrl: string,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const checked = await checkWebhookAddress(baseUrl, {
    allowPrivate: settings.allowPrivateUrls,
    resolveHost: settings.resolveHost ?? dnsResolver,
  });
  if (checked.ok) return { ok: true, url: new URL(checked.url).origin };
  return {
    ok: false,
    error: checked.error === WEBHOOK_NOT_PUBLIC ? GITLAB_NOT_PUBLIC : checked.error.replace(/webhook URL/gi, "address"),
  };
}

/** Big enough for a page of projects. */
const ANSWER_MAX = 4 * 1024 * 1024;

/** How calls to `baseUrl` are sent: the runtime's fetch for our OAuth app's
 *  server, and a pinned one, which checks each address it connects to, for
 *  any other. */
export function gitlabFetch(settings: GitlabSettings, baseUrl: string): FetchLike | undefined {
  if (baseUrl === gitlabOauthServer(settings)) return undefined;
  if (settings.fetch) return settings.fetch;
  if (settings.allowPrivateUrls || globalThis.navigator?.userAgent === "Cloudflare-Workers") return undefined;
  return pinnedFetch(undefined, { bodyMax: ANSWER_MAX });
}

export function gitlabCatalogFor(settings: GitlabSettings, baseUrl: string, token: string): GitlabCatalog {
  return gitlab({ baseUrl, token, fetch: gitlabFetch(settings, baseUrl) });
}

/** What a connection is called in GitLab's terms: one user on one server. */
export function gitlabExternalId(baseUrl: string, userId: number): string {
  return `${new URL(baseUrl).host}:${userId}`;
}

export function gitlabLabel(baseUrl: string, username: string): string {
  return `@${username} on ${new URL(baseUrl).host}`;
}

interface StoredGitlab {
  baseUrl: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;

/** Seals a connection's server and tokens: they won't open on any other connection. */
export function sealGitlabCredentials(
  settings: GitlabSettings,
  conn: ConnectionIdentity,
  baseUrl: string,
  tokens: GitlabTokens,
): Promise<SealedCredentials> {
  const stored: StoredGitlab = {
    baseUrl,
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  };
  return sealToken(settings.encryptionKey, conn, JSON.stringify(stored));
}

async function openGitlabCredentials(settings: GitlabSettings, conn: ConnectionRecord): Promise<StoredGitlab> {
  if (!conn.credentials) throw new UnreadableCredentialsError("the connection has no token");
  const plain = await openCredentials(conn.credentials, {
    key: settings.encryptionKey,
    context: connectionContext(conn),
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    throw new UnreadableCredentialsError("the stored GitLab credentials are not JSON");
  }
  const t = parsed as Partial<StoredGitlab> | null;
  if (!t || typeof t.accessToken !== "string" || typeof t.baseUrl !== "string") {
    throw new UnreadableCredentialsError("the stored GitLab credentials have no server or token");
  }
  return t as StoredGitlab;
}

/** How long before it expires an access token is refreshed. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** A working token for a connection, and where and how to call its server. */
export interface GitlabAccess {
  token: string;
  baseUrl: string;
  fetch: FetchLike | undefined;
  /** The sealed credentials the token came from, to mark exactly those
   *  rejected. */
  credentials: SealedCredentials | null;
}

type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;

/**
 * A working access token for the connection, refreshed first when it is
 * about to expire, and the refresh saved over the tokens it replaced. When
 * another request refreshed (or someone reconnected) meanwhile, theirs is
 * used. Throws `UnreadableCredentialsError` when the credentials can't be
 * opened, and a 401 `GitlabApiError` when GitLab won't refresh them.
 */
export async function gitlabAccess(
  settings: GitlabSettings,
  store: CredentialStore,
  conn: ConnectionRecord,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<GitlabAccess> {
  let current = conn;
  // Twice at most: once with this connection, once with whatever beat it.
  for (let attempt = 0; attempt < 2; attempt++) {
    const stored = await openGitlabCredentials(settings, current);
    const fetch = gitlabFetch(settings, stored.baseUrl);
    const access = (token: string, credentials: SealedCredentials | null) => ({
      token,
      baseUrl: stored.baseUrl,
      fetch,
      credentials,
    });
    if (stored.expiresAt === undefined || stored.expiresAt - REFRESH_MARGIN_MS > now()) {
      return access(stored.accessToken, current.credentials);
    }
    if (!stored.refreshToken) throw new GitlabApiError(401, "GitLab's token has expired and can't be refreshed");
    if (!hasGitlabOauth(settings) || stored.baseUrl !== gitlabOauthServer(settings)) {
      throw new GitlabApiError(401, "GitLab's token has expired, and this deployment can't refresh it");
    }
    // A refresh sends no redirect URI, so no public URL is needed here.
    let fresh: GitlabTokens;
    try {
      fresh = await gitlabAppFor(settings, "").refresh(stored.refreshToken);
    } catch (err) {
      // GitLab ends a refresh token the first time it is used, so of two
      // refreshes at once the second is refused: take the pair the first
      // saves rather than calling the connection's tokens dead.
      if (!(err instanceof GitlabApiError && err.status === 401)) throw err;
      const latest = await savedSince(store, current, sleep);
      if (!latest) throw err;
      current = latest;
      continue;
    }
    const sealed = await sealGitlabCredentials(settings, current, stored.baseUrl, fresh);
    if (await store.replaceCredentials(current.id, current.credentials, sealed))
      return access(fresh.accessToken, sealed);
    const latest = await store.getConnection(current.id);
    // Disconnected meanwhile: the token works, and nothing should keep it.
    if (!latest) return access(fresh.accessToken, sealed);
    current = latest;
  }
  throw new GitlabApiError(409, "GitLab's token kept changing; try again");
}

/** How long a refused refresh waits for another request's to be saved. */
const RACE_WAIT_MS = [250, 500, 1000];

/** The connection once credentials other than `conn`'s are saved for it,
 *  waiting a little for a refresh still on its way; null when none come. */
async function savedSince(
  store: CredentialStore,
  conn: ConnectionRecord,
  sleep: (ms: number) => Promise<void>,
): Promise<ConnectionRecord | null> {
  for (const ms of [0, ...RACE_WAIT_MS]) {
    if (ms) await sleep(ms);
    const latest = await store.getConnection(conn.id);
    if (!latest) return null;
    if (latest.credentials !== conn.credentials) return latest;
  }
  return null;
}

/** What a destination sends with, ready for `gitlabIssues()`. */
export function issuesOptions(config: GitlabDestinationConfig, access: GitlabAccess): GitlabIssuesOptions {
  return {
    projectId: config.project.id,
    labels: config.labels,
    featureLabels: config.featureLabels,
    ...(config.confidential && { confidential: true }),
    token: access.token,
    baseUrl: access.baseUrl,
    ...(access.fetch && { fetch: access.fetch }),
  };
}

/** Whether issues a destination filed follow their report's status, and the
 *  other way round. Absent means on. */
export function syncsGitlabStatus(config: Pick<GitlabDestinationConfig, "syncStatus">): boolean {
  return config.syncStatus !== false;
}

/** Where a connection's project webhooks post. The connection in the path
 *  says whose secret to check the event's token against. */
export function gitlabHookUrl(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/webhooks/gitlab/${encodeURIComponent(connectionId)}`;
}

/**
 * The secret token one connection's hook on one project is made with, and
 * that comes back with each of its events. Worked out from the deployment's
 * key rather than stored, so it is the same each time it is checked; a hook
 * made with another key (or for another connection or project) won't match.
 */
export async function gitlabHookSecret(
  settings: GitlabSettings,
  connectionId: string,
  projectId: number,
): Promise<string> {
  return base64url(await hmac(settings.encryptionKey, `gitlab-hook:${connectionId}:${projectId}`));
}

export type PreparedGitlabDestination =
  | { ok: true; config: GitlabDestinationConfig; notice?: string }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | {
      ok: false;
      rejected: boolean;
      unreadable?: false;
      status: 422 | 502;
      error: string;
      /** The credentials GitLab rejected, to mark only while they are the connection's. */
      credentials?: SealedCredentials | null;
    };

export const SYNC_NEEDS_MAINTAINER =
  "Saved with status sync off: syncing needs a webhook on the project, and only a Maintainer can add one. " +
  "Connect as a Maintainer of the project to turn it on.";

/**
 * What the dashboard picked as a destination to save: the project looked up
 * in GitLab (which also gives its path), and, with sync on, the project
 * webhook that tells Tellfix about closed and reopened issues, made or set
 * again. `previous` is the project's GitLab destination before this save:
 * its hook is kept when it is on the same project through the same
 * connection. Without the Maintainer role the destination is saved with sync
 * off and a `notice` saying why. `rejected`: GitLab no longer accepts the
 * token; `unreadable`: it can't be opened.
 */
export async function prepareGitlabDestination(
  settings: GitlabSettings,
  store: CredentialStore,
  conn: ConnectionRecord,
  input: DestinationInputs["gitlab"],
  context: { publicUrl: string; previous?: DestinationRecord },
): Promise<PreparedGitlabDestination> {
  let access: GitlabAccess | undefined;
  let project: GitlabProject;
  try {
    access = await gitlabAccess(settings, store, conn);
    project = await gitlabCatalogFor(settings, access.baseUrl, access.token).project(input.projectId);
  } catch (err) {
    return failure(conn, err, access?.credentials ?? conn.credentials, "That project");
  }
  if (project.accessLevel > 0 && project.accessLevel < GITLAB_DEVELOPER) {
    return {
      ok: false,
      rejected: false,
      status: 422,
      error: `Filing issues in ${project.pathWithNamespace} needs the Developer role or higher. Pick another project.`,
    };
  }
  const base: GitlabDestinationConfig = {
    project: { id: project.id, pathWithNamespace: project.pathWithNamespace },
    labels: [...new Set(input.labels)],
    featureLabels: [...new Set(input.featureLabels)],
    ...(input.confidential && { confidential: true }),
  };
  if (input.syncStatus === false) return { ok: true, config: { ...base, syncStatus: false } };
  if (project.accessLevel > 0 && project.accessLevel < GITLAB_MAINTAINER) {
    return { ok: true, config: { ...base, syncStatus: false }, notice: SYNC_NEEDS_MAINTAINER };
  }

  const prev = context.previous;
  const kept =
    prev?.provider === "gitlab" && prev.connectionId === conn.id && prev.config.project.id === project.id
      ? prev.config.hook
      : undefined;
  const hook = {
    projectId: project.id,
    url: gitlabHookUrl(context.publicUrl, conn.id),
    secretToken: await gitlabHookSecret(settings, conn.id, project.id),
    // Always: an issue filed in the open can be made confidential later, and still syncs.
    confidentialIssues: true,
    token: access.token,
    baseUrl: access.baseUrl,
    ...(access.fetch && { fetch: access.fetch }),
  };
  try {
    let hookId: number | undefined;
    if (kept) {
      try {
        await updateGitlabHook({ ...hook, hookId: kept.id });
        hookId = kept.id;
      } catch (err) {
        // Deleted in GitLab since: make it again.
        if (!(err instanceof GitlabApiError && err.status === 404)) throw err;
      }
    }
    hookId ??= await createGitlabHook(hook);
    return { ok: true, config: { ...base, hook: { id: hookId } } };
  } catch (err) {
    if (err instanceof GitlabApiError && err.status === 403) {
      return { ok: true, config: { ...base, syncStatus: false }, notice: SYNC_NEEDS_MAINTAINER };
    }
    if (err instanceof GitlabApiError && err.status !== 401) {
      return {
        ok: false,
        rejected: false,
        status: 502,
        error: `GitLab wouldn't add the webhook status sync needs: ${err.message}`,
      };
    }
    return failure(conn, err, access.credentials, "That project");
  }
}

/** A failed GitLab call while saving, as the route answers it. */
function failure(
  conn: ConnectionRecord,
  err: unknown,
  credentials: SealedCredentials | null,
  what: string,
): Exclude<PreparedGitlabDestination, { ok: true }> {
  if (err instanceof UnreadableCredentialsError) {
    reportUnreadableToken(conn, err);
    return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
  }
  if (!(err instanceof GitlabApiError)) throw err;
  if (err.status === 404) {
    return {
      ok: false,
      rejected: false,
      status: 422,
      error: `${what} isn't one Tellfix can see in GitLab. Pick another.`,
    };
  }
  return {
    ok: false,
    rejected: err.status === 401,
    status: err.status === 403 ? 422 : 502,
    error: err.message,
    credentials,
  };
}

/**
 * Removes the webhook a GitLab destination made, when it has one: it is
 * being removed, or moved to another project or connection. Never throws: a
 * hook that can't be removed is logged, and once its connection is gone the
 * events it sends are refused, which GitLab then stops sending.
 */
export async function removeGitlabHook(
  settings: GitlabSettings | null,
  store: CredentialStore,
  dest: DestinationRecord | undefined,
  keepHookId?: number,
): Promise<void> {
  if (!settings || dest?.provider !== "gitlab") return;
  const hook = dest.config.hook;
  if (!hook || hook.id === keepHookId) return;
  try {
    const conn = await store.getConnection(dest.connectionId);
    if (!conn || conn.status === "needs_reauth") return;
    const access = await gitlabAccess(settings, store, conn);
    await deleteGitlabHook({
      projectId: dest.config.project.id,
      hookId: hook.id,
      token: access.token,
      baseUrl: access.baseUrl,
      ...(access.fetch && { fetch: access.fetch }),
    });
  } catch (err) {
    console.error(
      `[integrations] could not remove GitLab hook ${hook.id} from project ${dest.config.project.pathWithNamespace}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

async function hmac(key: string, message: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message)));
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}
