import {
  linear,
  linearApp,
  LinearApiError,
  type LinearApp,
  type LinearCatalog,
  type LinearIssuesOptions,
  type LinearTokens,
} from "@tellfix/integrations";
import type { DestinationInputs, LinearDestinationConfig, LinearRef, LinearTeam } from "@tellfix/shared";

import {
  connectionContext,
  openCredentials,
  UnreadableCredentialsError,
  type SealedCredentials,
} from "../store/credentials.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";
import { reportUnreadableToken, sealToken, unreadableToken } from "./tokens.ts";

// The backend's side of Linear: our Linear OAuth app's settings, a
// connection's tokens (sealed at rest, like Slack's), and a stored destination
// turned into what @tellfix/integrations sends. A connection is one workspace
// per Team, made by approving the app with OAuth as an app actor, so issues are
// filed by "Tellfix" rather than by whoever connected it; its external id is
// Linear's organization id.
//
// Linear's access tokens last a day. The refresh token that comes with one
// makes a new pair, and is used up doing it, so a refresh is saved straight
// away, and only over the tokens it replaced (`replaceCredentials`).

/** A Linear OAuth app of your own. */
export interface LinearSettings {
  clientId: string;
  clientSecret: string;
  /** Verifies /webhooks/linear (the app's webhook signing secret). Without
   *  it every event is refused, and status changes in Linear stay there. */
  webhookSecret?: string;
  /** Seals stored tokens: 32 bytes, base64 (`openssl rand -base64 32`).
   *  Changing it makes every stored token unreadable. */
  encryptionKey: string;
  /** Linear's API (https://api.linear.app) unless set, e.g. to the local
   *  fake (`pnpm fake:linear`), whose consent screen is then there too. */
  apiUrl?: string;
}

const LINEAR_API = "https://api.linear.app";

/** Where Linear sends the browser back after someone approves the app. One
 *  of the Linear app's callback URLs has to be this. */
export function linearRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/linear/callback`;
}

export function linearAppFor(settings: LinearSettings, publicUrl: string): LinearApp {
  return linearApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: linearRedirectUri(publicUrl),
    apiUrl: settings.apiUrl ?? LINEAR_API,
    // Another API (a fake) keeps its consent screen beside it.
    ...(settings.apiUrl && settings.apiUrl !== LINEAR_API && { authorizeUrl: `${settings.apiUrl}/oauth/authorize` }),
  });
}

export function linearCatalogFor(settings: LinearSettings, token: string): LinearCatalog {
  return linear({ token, apiUrl: settings.apiUrl ?? LINEAR_API });
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;

/** Seals a connection's tokens: they won't open on any other. */
export function sealLinearTokens(settings: LinearSettings, conn: ConnectionIdentity, tokens: LinearTokens) {
  const stored: StoredTokens = {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  };
  return sealToken(settings.encryptionKey, conn, JSON.stringify(stored));
}

interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

/** A connection's tokens. Throws `UnreadableCredentialsError` when it has
 *  none, or none this key opens. */
async function openLinearTokens(settings: LinearSettings, conn: ConnectionRecord): Promise<StoredTokens> {
  if (!conn.credentials) throw new UnreadableCredentialsError("the connection has no token");
  const plain = await openCredentials(conn.credentials, {
    key: settings.encryptionKey,
    context: connectionContext(conn),
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    throw new UnreadableCredentialsError("the stored Linear tokens are not JSON");
  }
  const t = parsed as Partial<StoredTokens> | null;
  if (!t || typeof t.accessToken !== "string")
    throw new UnreadableCredentialsError("the stored Linear tokens have no access token");
  return t as StoredTokens;
}

/** How long before it expires an access token is refreshed: long enough for
 *  the call it is wanted for to finish with it. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * A working access token for the connection, refreshed first when it is
 * about to expire, and the refresh saved over the tokens it replaced. When
 * another request refreshed (or someone reconnected) in the meantime, theirs
 * is used. Returns the sealed credentials the token came from too, for
 * marking exactly those rejected. Throws `UnreadableCredentialsError` when
 * the tokens can't be opened, and a 401 `LinearApiError` when Linear won't
 * refresh them.
 */
export async function linearAccess(
  settings: LinearSettings,
  store: Pick<IntegrationStore, "getConnection" | "replaceCredentials">,
  conn: ConnectionRecord,
  now: () => number = Date.now,
): Promise<{ token: string; credentials: SealedCredentials | null }> {
  let current = conn;
  // Twice at most: once with this connection, once with whatever beat it.
  for (let attempt = 0; attempt < 2; attempt++) {
    const tokens = await openLinearTokens(settings, current);
    if (tokens.expiresAt === undefined || tokens.expiresAt - REFRESH_MARGIN_MS > now()) {
      return { token: tokens.accessToken, credentials: current.credentials };
    }
    if (!tokens.refreshToken) throw new LinearApiError(401, "Linear's token has expired and can't be refreshed");
    // A refresh sends no redirect URI, so the app needs no public URL for it.
    const fresh = await linearAppFor(settings, "").refresh(tokens.refreshToken);
    const sealed = await sealLinearTokens(settings, current, {
      ...fresh,
      // Linear may keep the refresh token: the old one goes on working then.
      refreshToken: fresh.refreshToken ?? tokens.refreshToken,
    });
    if (await store.replaceCredentials(current.id, current.credentials, sealed)) {
      return { token: fresh.accessToken, credentials: sealed };
    }
    const latest = await store.getConnection(current.id);
    // Disconnected meanwhile: the token works, and nothing should keep it.
    if (!latest) return { token: fresh.accessToken, credentials: sealed };
    current = latest;
  }
  throw new LinearApiError(409, "Linear's token kept changing; try again");
}

/** `linearAccess()`, the token only. */
export async function linearAccessToken(
  settings: LinearSettings,
  store: Pick<IntegrationStore, "getConnection" | "replaceCredentials">,
  conn: ConnectionRecord,
): Promise<string> {
  return (await linearAccess(settings, store, conn)).token;
}

/** A stored destination as the options `linearIssues()` takes. */
export function issuesOptions(
  settings: LinearSettings,
  config: LinearDestinationConfig,
  token: LinearIssuesOptions["token"],
): LinearIssuesOptions {
  return {
    teamId: config.team.id,
    ...(config.project && { projectId: config.project.id }),
    labelIds: config.bug.labels.map((l) => l.id),
    ...(config.bug.state && { stateId: config.bug.state.id }),
    feature: {
      labelIds: config.feature.labels.map((l) => l.id),
      ...(config.feature.state && { stateId: config.feature.state.id }),
    },
    token,
    apiUrl: settings.apiUrl ?? LINEAR_API,
  };
}

/** Whether issues a destination filed follow their report's status, and
 *  the other way round. A destination saved without saying does. */
export function syncsLinearStatus(config: Pick<LinearDestinationConfig, "syncStatus">): boolean {
  return config.syncStatus !== false;
}

export type PreparedLinearDestination =
  | { ok: true; config: LinearDestinationConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | {
      ok: false;
      rejected: boolean;
      unreadable?: false;
      status: 422 | 502;
      error: string;
      /** The credentials Linear rejected, to mark only while they are the connection's. */
      credentials?: SealedCredentials | null;
    };

/**
 * What the dashboard picked, by id, as a destination to save: the team looked
 * up in Linear, and each label, state and project checked against it, which
 * also gives each its name. `rejected`: Linear no longer accepts the token.
 * `unreadable`: the stored token can't be opened (`unreadableToken()`).
 */
export async function prepareLinearDestination(
  settings: LinearSettings,
  store: Pick<IntegrationStore, "getConnection" | "replaceCredentials">,
  conn: ConnectionRecord,
  input: DestinationInputs["linear"],
): Promise<PreparedLinearDestination> {
  let team: LinearTeam;
  let credentials = conn.credentials;
  try {
    const access = await linearAccess(settings, store, conn);
    credentials = access.credentials;
    team = await linearCatalogFor(settings, access.token).team(input.teamId);
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
    }
    if (!(err instanceof LinearApiError)) throw err;
    if (err.status === 404) {
      return { ok: false, rejected: false, status: 422, error: "Tellfix can't see that team in Linear. Pick another." };
    }
    return {
      ok: false,
      rejected: err.status === 401,
      status: err.status === 403 ? 422 : 502,
      error: err.message,
      credentials,
    };
  }
  const project = input.projectId === undefined ? undefined : team.projects.find((p) => p.id === input.projectId);
  if (input.projectId !== undefined && !project) {
    return {
      ok: false,
      rejected: false,
      status: 422,
      error: `That project isn't an open project of ${team.name}. Pick another.`,
    };
  }
  const bug = issueConfig(team, input.bug, "bugs");
  if (typeof bug === "string") return { ok: false, rejected: false, status: 422, error: bug };
  const feature = issueConfig(team, input.feature, "feature requests");
  if (typeof feature === "string") return { ok: false, rejected: false, status: 422, error: feature };
  return {
    ok: true,
    config: {
      team: { id: team.id, name: team.name, key: team.key },
      ...(project && { project: { id: project.id, name: project.name } }),
      bug,
      feature,
      ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
    },
  };
}

function issueConfig(
  team: LinearTeam,
  input: DestinationInputs["linear"]["bug"],
  kind: string,
): LinearDestinationConfig["bug"] | string {
  const labels: LinearRef[] = [];
  for (const id of new Set(input.labelIds)) {
    const label = team.labels.find((l) => l.id === id);
    if (!label) return `A label for ${kind} isn't one ${team.name} can use. Pick the labels again.`;
    labels.push({ id: label.id, name: label.name });
  }
  if (input.stateId === undefined) return { labels };
  const state = team.states.find((s) => s.id === input.stateId);
  if (!state) return `The state for ${kind} isn't one of ${team.name}'s. Pick it again.`;
  return { labels, state: { id: state.id, name: state.name } };
}
