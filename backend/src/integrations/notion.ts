import {
  NOTION_API_URL,
  NOTION_APP_URL,
  NotionApiError,
  OAuth2Error,
  notion,
  notionApp,
  type NotionCatalog,
  type NotionPagesOptions,
  type OAuth2Client,
} from "@tellfix/integrations";
import type {
  DestinationInputs,
  NotionDestinationConfig,
  NotionProperty,
  NotionPropertyRef,
  NotionStatusMapping,
} from "@tellfix/shared";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";
import { freshAccess, sealStoredTokens, type FreshAccess, type OAuthTokenSet } from "./oauth-tokens.ts";
import { reportUnreadableToken, unreadableToken } from "./tokens.ts";

// The backend's side of Notion: our public integration's settings, a
// connection's tokens (sealed at rest, and refreshed: oauth-tokens.ts), and a
// stored destination turned into what @tellfix/integrations sends. A
// connection is one Notion workspace per Team, as the person who approved
// the integration shared it: its external id is the workspace's id. Its
// label is the workspace's name.
//
// Status comes back through the integration's one webhook subscription,
// which we make in Notion's settings (there is no API for it) and which
// covers every workspace the integration is in: routes/webhooks.ts. Its
// verification token, NOTION_WEBHOOK_TOKEN, signs every event.

/** A Notion public integration of your own. */
export interface NotionSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** The webhook subscription's verification token. Absent: events are
   *  refused, and status doesn't sync back from Notion. */
  webhookToken?: string;
  /** Notion itself unless set, e.g. to the local fake, which serves the
   *  sign-in page, the token endpoint, the API (under /v1) and the pages
   *  from one address. */
  url?: string;
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;
type TokenStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "setConnectionStatus">;

/** A Notion id (a data source's): 32 hex digits, with or without dashes. It
 *  goes into an API path, so nothing that could step out of it (`..`) is
 *  let through. */
export function isNotionId(value: string): boolean {
  return /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(value);
}

export function apiUrlOf(settings: NotionSettings): string {
  return settings.url ? `${settings.url}/v1` : NOTION_API_URL;
}

export function appUrlOf(settings: NotionSettings): string {
  return settings.url ?? NOTION_APP_URL;
}

/** Where Notion sends the browser back after someone approves the
 *  integration: one of its redirect URIs has to be this. */
export function notionRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/notion/callback`;
}

export function notionAppFor(settings: NotionSettings, publicUrl: string): OAuth2Client {
  return notionApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: notionRedirectUri(publicUrl),
    ...(settings.url && { authorizeUrl: `${settings.url}/v1/oauth/authorize`, tokenUrl: `${settings.url}/v1/oauth/token` }),
  });
}

export function notionCatalogFor(settings: NotionSettings, token: string): NotionCatalog {
  return notion({ token, apiUrl: apiUrlOf(settings) });
}

/** Seals a connection's token pair: it won't open on any other connection.
 *  What else the token endpoint said (the workspace) isn't kept with it. */
export function sealNotionTokens(settings: NotionSettings, conn: ConnectionIdentity, tokens: OAuthTokenSet) {
  return sealStoredTokens(settings.encryptionKey, conn, {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  });
}

/**
 * A working access token for a Notion connection, refreshed (and the new
 * pair saved over the one it replaced) when it is about to run out, and the
 * sealed credentials it came from, to mark exactly those rejected. Throws
 * `UnreadableCredentialsError`, a 401 `NotionApiError` when Notion won't take
 * the refresh token any more (revoked or used: the connection needs
 * connecting again), and `OAuth2Error` when Notion can't be reached or
 * refuses our integration, which is ours to fix and marks nothing.
 */
export function notionAccess(settings: NotionSettings, store: CredentialStore, conn: ConnectionRecord): Promise<FreshAccess<OAuthTokenSet>> {
  // A refresh sends no redirect URI, so no public URL is needed here.
  const app = notionAppFor(settings, "");
  return freshAccess<OAuthTokenSet>({
    key: settings.encryptionKey,
    store,
    conn,
    async refresh(refreshToken) {
      try {
        const { accessToken, refreshToken: next, expiresAt } = await app.refresh(refreshToken);
        return { accessToken, refreshToken: next, expiresAt };
      } catch (err) {
        if (err instanceof OAuth2Error && err.rejected) throw new NotionApiError(401, err.message);
        throw err;
      }
    },
  });
}

/** A stored destination as the options `notionPages()` takes. */
export function pagesOptions(settings: NotionSettings, config: NotionDestinationConfig, token: string): NotionPagesOptions {
  return {
    token,
    dataSourceId: config.dataSource.id,
    mapping: {
      title: config.title,
      ...(config.status && { status: config.status }),
      ...(config.kind && { kind: config.kind }),
      ...(config.importance && { importance: config.importance }),
    },
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

export type PreparedNotionDestination =
  | { ok: true; config: NotionDestinationConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 409 | 422 | 502; error: string };

/**
 * What the dashboard picked, by id, as a destination to save: the data
 * source's schema read from Notion, and each pick named and checked against
 * it (the title is the title property; the status a status, select or
 * checkbox with its done and open options among its own; kind and
 * importance selects or multi-selects; no property mapped twice).
 * `rejected`: Notion no longer takes the connection (it is already marked).
 * `unreadable`: the stored token can't be opened.
 */
export async function prepareNotionDestination(
  settings: NotionSettings,
  store: TokenStore,
  conn: ConnectionRecord,
  input: DestinationInputs["notion"],
): Promise<PreparedNotionDestination> {
  let credentials = conn.credentials;
  let token: string;
  try {
    const access = await notionAccess(settings, store, conn);
    credentials = access.credentials;
    token = access.token;
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
    }
    if (err instanceof OAuth2Error) return { ok: false, rejected: false, status: 502, error: err.message };
    if (!(err instanceof NotionApiError)) throw err;
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  let schema;
  try {
    schema = await notionCatalogFor(settings, token).schema(input.dataSourceId);
  } catch (err) {
    if (!(err instanceof NotionApiError)) throw err;
    if (err.status === 404 || err.status === 400 || err.status === 403) {
      return invalid("Tellfix can't reach that database any more. Share it with the Tellfix connection in Notion, or pick another.");
    }
    // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
  const byId = new Map(schema.properties.map((p) => [p.id, p]));
  const ref = (p: NotionProperty): NotionPropertyRef => ({ id: p.id, name: p.name, type: p.type });
  const gone = `isn't in ${schema.name} any more. Pick it again.`;

  const title = byId.get(input.titlePropertyId);
  if (!title || title.type !== "title") return invalid(`The title property ${gone}`);

  let status: NotionStatusMapping | undefined;
  if (input.status) {
    const p = byId.get(input.status.propertyId);
    if (!p) return invalid(`The status property ${gone}`);
    const option = (id: string | undefined) => (id === undefined ? undefined : p.options?.find((o) => o.id === id));
    const done = option(input.status.doneOptionId);
    const open = option(input.status.openOptionId);
    if ((input.status.doneOptionId && !done) || (input.status.openOptionId && !open)) {
      return invalid(`An option you picked isn't one of ${p.name}'s any more. Pick it again.`);
    }
    if (done && open && done.id === open.id) return invalid(`Pick a different value for done and not done in ${p.name}.`);
    const named = (o: { id: string; name: string }) => ({ id: o.id, name: o.name });
    if (p.type === "checkbox") {
      status = { property: { ...ref(p), type: "checkbox" } };
    } else if (p.type === "status") {
      if (!done || !open) return invalid(`Pick which value of ${p.name} means done, and which a new page starts with.`);
      status = { property: { ...ref(p), type: "status" }, done: named(done), open: named(open) };
    } else if (p.type === "select") {
      if (!done) return invalid(`Pick which value of ${p.name} means done.`);
      status = { property: { ...ref(p), type: "select" }, done: named(done), ...(open && { open: named(open) }) };
    } else {
      return invalid(`${p.name} isn't a status, select or checkbox property. Pick another.`);
    }
  }

  const choice = (id: string | undefined, what: string): NotionPropertyRef | string | undefined => {
    if (id === undefined) return undefined;
    const p = byId.get(id);
    if (!p) return `The ${what} property ${gone}`;
    if (p.type !== "select" && p.type !== "multi_select") return `${p.name} isn't a select or multi-select property. Pick another for ${what}.`;
    return ref(p);
  };
  const kind = choice(input.kindPropertyId, "kind");
  if (typeof kind === "string") return invalid(kind);
  const importance = choice(input.importancePropertyId, "importance");
  if (typeof importance === "string") return invalid(importance);

  const used = [title.id, status?.property.id, kind?.id, importance?.id].filter((id) => id !== undefined);
  if (new Set(used).size !== used.length) return invalid("Map each property to one thing only.");

  return {
    ok: true,
    config: {
      workspace: { id: conn.externalId, name: conn.label },
      dataSource: { id: schema.id, name: schema.name },
      title: ref(title),
      ...(status && { status }),
      ...(kind && { kind }),
      ...(importance && { importance }),
      ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
    },
  };
}
