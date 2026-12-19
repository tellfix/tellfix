import {
  AsanaApiError,
  type AsanaCatalog,
  AzureDevopsApiError,
  BasecampApiError,
  ClickupApiError,
  type ClickupCatalog,
  GithubApiError,
  GitlabApiError,
  JiraApiError,
  LinearApiError,
  MondayApiError,
  type MondayCatalog,
  NotionApiError,
  type NotionCatalog,
  OAuth2Error,
  ShortcutApiError,
  SlackApiError,
  type ShortcutCatalog,
  type AzureDevopsAuth,
  type AzureDevopsCatalog,
  type JiraCatalog,
  TrelloApiError,
  type TrelloCatalog,
  WrikeApiError,
  TeamworkApiError,
  teamworkIdentity,
} from "@tellfix/integrations";
import type { IntegrationProvider, IntegrationRepo } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import {
  authFor,
  catalogFor,
  isValidAdoSegment,
  organizationOf,
  parseOrganization,
  patExternalId,
} from "../integrations/azure-devops.ts";
import {
  checkGitlabServer,
  gitlabAccess,
  gitlabAppFor,
  gitlabCatalogFor,
  gitlabExternalId,
  gitlabLabel,
  gitlabOauthServer,
  gitlabPkce,
  hasGitlabOauth,
  parseGitlabServer,
  removeGitlabHook,
  sealGitlabCredentials,
} from "../integrations/gitlab.ts";
import {
  isJiraId,
  jiraAccess,
  jiraAppFor,
  jiraCatalogFor,
  openJira,
  removeJiraWebhook,
  sealJira,
  syncJiraWebhook,
  type StoredJira,
} from "../integrations/jira.ts";
import { linearAccess, linearAppFor, linearCatalogFor, sealLinearTokens } from "../integrations/linear.ts";
import {
  basecampAccess,
  basecampAppFor,
  basecampAuthorizationFor,
  basecampCatalogFor,
  isBasecampId,
  removeConnectionWebhooks as removeBasecampWebhooks,
  sealBasecampTokens,
} from "../integrations/basecamp.ts";
import {
  isMondayId,
  mondayAccess,
  mondayAppFor,
  mondayCatalogFor,
  mondayPkce,
  removeConnectionWebhooks as removeMondayWebhooks,
  sealMondayTokens,
} from "../integrations/monday.ts";
import { isNotionId, notionAccess, notionAppFor, notionCatalogFor, sealNotionTokens } from "../integrations/notion.ts";
import {
  asanaAccess,
  asanaAppFor,
  asanaCatalogFor,
  asanaPkce,
  isAsanaId,
  removeConnectionWebhooks as removeAsanaWebhooks,
  sealAsanaTokens,
} from "../integrations/asana.ts";
import { clickupAppFor, clickupCatalogFor, removeConnectionWebhooks } from "../integrations/clickup.ts";
import {
  newShortcutSecret,
  openShortcut,
  sealShortcut,
  shortcutCatalogFor,
  shortcutWebhookUrl,
  webhookSetup,
  type ShortcutCredentials,
} from "../integrations/shortcut.ts";
import { slackAppFor, slackCatalogFor } from "../integrations/slack.ts";
import {
  isTrelloId,
  sealTrelloTokens,
  trelloAccess,
  trelloAppFor,
  trelloCatalogFor,
  trelloPkce,
} from "../integrations/trello.ts";
import {
  apiBaseOf as wrikeApiBaseOf,
  isWrikeId,
  removeConnectionWebhooks as removeWrikeWebhooks,
  sealWrikeTokens,
  wrikeAppFor,
  wrikeCatalogFor,
  wrikeExternalId,
  wrikeGrant,
  wrikeIdentityFor,
} from "../integrations/wrike.ts";
import {
  isTeamworkId,
  markRejected as markTeamworkRejected,
  removeConnectionWebhooks as removeTeamworkWebhooks,
  sealTeamworkGrant,
  signInError as teamworkSignInError,
  teamworkAppFor,
  teamworkCatalogFor,
  teamworkExternalId,
  teamworkGrant,
  type TeamworkGrant,
} from "../integrations/teamwork.ts";
import { openToken, reportUnreadableToken, sealToken, unreadableToken } from "../integrations/tokens.ts";
import { newChatConnection, type ChatProvider } from "../integrations/chat.ts";
import { newEndpoint, openEndpoint, rolledEndpoint } from "../integrations/webhook.ts";
import { projectAccess, teamAccess } from "../lib/access.ts";
import { runInBackground } from "../runtime/background.ts";
import { toConnection } from "../lib/serialize.ts";
import { sign, verify } from "../lib/signed.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import { requireModule } from "../store/modules.ts";
import type { AppEnv } from "../types.ts";

const STATE_TTL_MS = 15 * 60 * 1000;

const installSchema = z.object({ projectId: z.string().min(1) });

const patSchema = z.object({
  teamId: z.string().min(1),
  /** The organization's URL as pasted, or its name. */
  organization: z.string().min(1).max(300),
  token: z.string().trim().min(1).max(500),
});

const shortcutTokenSchema = z.object({
  teamId: z.string().min(1),
  token: z.string().trim().min(1).max(500),
  /** The connection a new token is for ("Change token"): refused when the
   *  token is for another workspace, rather than quietly adding one. */
  replaces: z.string().min(1).optional(),
});

const webhookSchema = z.object({
  teamId: z.string().min(1),
  url: z.string().trim().min(1).max(2000),
});

const WEBHOOK_UNAVAILABLE = "Webhooks are not configured on this deployment";

const chatSchema = z.object({
  teamId: z.string().min(1),
  url: z.string().trim().min(1).max(2000),
  /** Where feature requests post instead, if not the same channel. */
  featureUrl: z.string().trim().max(2000).optional(),
});

const CHAT_UNAVAILABLE: Record<ChatProvider, string> = {
  teams: "Microsoft Teams is not configured on this deployment",
  discord: "Discord is not configured on this deployment",
};

/** Adds a Teams or Discord connection to a Team from its pasted URL (and
 *  the feature requests one). Answers the connection: the URLs stay sealed. */
async function addChat(c: Context<AppEnv>, provider: ChatProvider): Promise<Response> {
  const deps = c.get("deps");
  const settings = deps.integrations.webhook;
  if (!settings) return c.json({ error: CHAT_UNAVAILABLE[provider] }, 503);
  const parsed = chatSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  const access = await teamAccess(c, parsed.data.teamId, "admin");
  if (access instanceof Response) return access;
  const made = await newChatConnection(settings, access.team.id, provider, parsed.data);
  if (!made.ok) return c.json({ error: made.error }, 400);
  const row = await requireModule(deps.store, "integrations").saveConnection(made.connection);
  return c.json({ connection: toConnection(row) }, 201);
}

const ADO_UNAVAILABLE = "Azure DevOps is not configured on this deployment";
const ADO_REJECTED = "Azure DevOps rejected the token. Connect Azure DevOps again with a new one.";

/**
 * An Azure DevOps connection the caller administers, with a catalog that
 * calls Azure DevOps as it; otherwise the response to send. A connection
 * whose token was rejected answers 409 until it is connected again; one whose
 * token can't be opened answers 409 until the key is fixed or it is.
 */
async function azureDevopsConnection(
  c: Context<AppEnv>,
): Promise<{ catalog: AzureDevopsCatalog; organization: string; markRejected: () => Promise<void> } | Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "azure-devops") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const ado = deps.integrations.azureDevops;
  if (!ado) return c.json({ error: ADO_UNAVAILABLE }, 503);
  if (conn.status === "needs_reauth") return c.json({ error: ADO_REJECTED, code: "needs_reauth" }, 409);
  // Only the token this request used: a reconnect since has sealed a new one.
  const markRejected = async () => {
    await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  };
  let auth: AzureDevopsAuth;
  try {
    auth = await authFor(ado, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // Not marked: restoring the right key has to be enough to heal it.
    reportUnreadableToken(conn, err);
    return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
  }
  return { catalog: catalogFor(ado, auth), organization: organizationOf(conn), markRejected };
}

/** One catalog lookup as a response: Azure DevOps' own message on failure,
 *  and a rejected token marks the connection. Never a 401, which the
 *  dashboard reads as its own session ending. */
async function lookup<T>(
  c: Context<AppEnv>,
  run: (catalog: AzureDevopsCatalog, organization: string) => Promise<T>,
): Promise<Response> {
  const conn = await azureDevopsConnection(c);
  if (conn instanceof Response) return conn;
  try {
    return c.json(await run(conn.catalog, conn.organization));
  } catch (err) {
    if (!(err instanceof AzureDevopsApiError)) throw err;
    if (err.status === 401) {
      await conn.markRejected();
      return c.json({ error: ADO_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

const SHORTCUT_UNAVAILABLE = "Shortcut is not configured on this deployment";
const SHORTCUT_REJECTED = "Shortcut rejected the token. Connect Shortcut again with a new one.";

/**
 * One lookup a Shortcut connection the caller administers makes, as a
 * response: Shortcut's own message on failure, and a rejected token marks
 * the connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function shortcutLookup<T>(c: Context<AppEnv>, run: (catalog: ShortcutCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "shortcut") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.shortcut;
  if (!settings) return c.json({ error: SHORTCUT_UNAVAILABLE }, 503);
  if (conn.status === "needs_reauth") return c.json({ error: SHORTCUT_REJECTED, code: "needs_reauth" }, 409);
  let creds: ShortcutCredentials;
  try {
    creds = await openShortcut(settings, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // Not marked: restoring the right key has to be enough to heal it.
    reportUnreadableToken(conn, err);
    return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
  }
  try {
    return c.json(await run(shortcutCatalogFor(settings, creds.token)));
  } catch (err) {
    if (!(err instanceof ShortcutApiError)) throw err;
    if (err.status === 401) {
      // Only the token this request used: a reconnect since has sealed a new one.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
      return c.json({ error: SHORTCUT_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, 502);
  }
}

const CLICKUP_UNAVAILABLE = "ClickUp is not configured on this deployment";
const CLICKUP_REJECTED = "ClickUp rejected the token. Connect ClickUp again.";

/**
 * One lookup a ClickUp connection the caller administers makes, as a
 * response: ClickUp's own message on failure, and a rejected token marks
 * the connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function clickupLookup<T>(c: Context<AppEnv>, run: (catalog: ClickupCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "clickup") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.clickup;
  if (!settings) return c.json({ error: CLICKUP_UNAVAILABLE }, 503);
  if (conn.status === "needs_reauth") return c.json({ error: CLICKUP_REJECTED, code: "needs_reauth" }, 409);
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // Not marked: restoring the right key has to be enough to heal it.
    reportUnreadableToken(conn, err);
    return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
  }
  try {
    return c.json(await run(clickupCatalogFor(settings, token)));
  } catch (err) {
    if (!(err instanceof ClickupApiError)) throw err;
    if (err.status === 401) {
      // Only the token this request used: a reconnect since has sealed a new one.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
      return c.json({ error: CLICKUP_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

/** How a Trello sign-in ended, as the dashboard is told in `?trello=`. */
type TrelloInstallResult = "connected" | "cancelled" | "error";

const TRELLO_UNAVAILABLE = "Trello is not configured on this deployment";
const TRELLO_REJECTED = "Trello rejected the connection. Connect Trello again.";

/**
 * One lookup a Trello connection the caller administers makes, as a
 * response: its token refreshed first if it has run out, Trello's own
 * message on failure, and a rejected token (or refresh token) marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function trelloLookup<T>(c: Context<AppEnv>, run: (catalog: TrelloCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "trello") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.trello;
  if (!settings) return c.json({ error: TRELLO_UNAVAILABLE }, 503);
  // A board id goes into an API path: nothing that could step out of it.
  const boardId = c.req.param("boardId");
  if (boardId !== undefined && !isTrelloId(boardId)) return c.json({ error: "Not found" }, 404);
  if (conn.status === "needs_reauth") return c.json({ error: TRELLO_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const fresh = await trelloAccess(settings, integrations, conn);
    credentials = fresh.credentials;
    return c.json(await run(trelloCatalogFor(settings, fresh.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    // Atlassian unreachable, or refusing our client: ours to fix, nothing marked.
    if (err instanceof OAuth2Error) return c.json({ error: err.message }, 502);
    if (!(err instanceof TrelloApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: TRELLO_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 || err.status === 400 ? 404 : 502);
  }
}

/** How an Asana sign-in ended, as the dashboard is told in `?asana=`. */
type AsanaInstallResult = "connected" | "cancelled" | "error";

const ASANA_UNAVAILABLE = "Asana is not configured on this deployment";
const ASANA_REJECTED = "Asana rejected the connection. Connect Asana again.";

/**
 * One lookup an Asana connection the caller administers makes, as a
 * response: its token refreshed first if it has run out, Asana's own message
 * on failure, and a rejected token (or refresh token) marks the connection.
 * Never a 401, which the dashboard reads as its own session ending.
 */
async function asanaLookup<T>(c: Context<AppEnv>, run: (catalog: AsanaCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "asana") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.asana;
  if (!settings) return c.json({ error: ASANA_UNAVAILABLE }, 503);
  // A workspace or project id goes into an API path: nothing that could step out of it.
  for (const name of ["workspaceId", "projectId"]) {
    const id = c.req.param(name);
    if (id !== undefined && !isAsanaId(id)) return c.json({ error: "Not found" }, 404);
  }
  if (conn.status === "needs_reauth") return c.json({ error: ASANA_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const fresh = await asanaAccess(settings, integrations, deps.options.publicUrl, conn);
    credentials = fresh.credentials;
    return c.json(await run(asanaCatalogFor(settings, fresh.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    // Asana unreachable, or refusing our app: ours to fix, nothing marked.
    if (err instanceof OAuth2Error) return c.json({ error: err.message }, 502);
    if (!(err instanceof AsanaApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: ASANA_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

/** How a Notion sign-in ended, as the dashboard is told in `?notion=`. */
type NotionInstallResult = "connected" | "cancelled" | "error";

const NOTION_UNAVAILABLE = "Notion is not configured on this deployment";
const NOTION_REJECTED = "Notion rejected the connection. Connect Notion again.";

/**
 * One lookup a Notion connection the caller administers makes, as a
 * response: its token refreshed first if it has run out, Notion's own
 * message on failure, and a rejected token (or refresh token) marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function notionLookup<T>(c: Context<AppEnv>, run: (catalog: NotionCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "notion") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.notion;
  if (!settings) return c.json({ error: NOTION_UNAVAILABLE }, 503);
  // A data source's id goes into an API path: nothing that could step out of it.
  const dataSourceId = c.req.param("dataSourceId");
  if (dataSourceId !== undefined && !isNotionId(dataSourceId)) return c.json({ error: "Not found" }, 404);
  if (conn.status === "needs_reauth") return c.json({ error: NOTION_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const fresh = await notionAccess(settings, integrations, conn);
    credentials = fresh.credentials;
    return c.json(await run(notionCatalogFor(settings, fresh.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    // Notion unreachable, or refusing our integration: ours to fix, nothing marked.
    if (err instanceof OAuth2Error) return c.json({ error: err.message }, 502);
    if (!(err instanceof NotionApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: NOTION_REJECTED, code: "needs_reauth" }, 409);
    }
    // A 400 is an id Notion won't take (an old database's, say): a pick to make again, like a 404.
    return c.json({ error: err.message }, err.status === 404 || err.status === 400 ? 404 : 502);
  }
}

/** How a monday.com sign-in ended, as the dashboard is told in `?monday=`. */
type MondayInstallResult = "connected" | "cancelled" | "error";

const MONDAY_UNAVAILABLE = "monday.com is not configured on this deployment";
const MONDAY_REJECTED = "monday.com rejected the connection. Connect monday.com again.";

/**
 * One lookup a monday connection the caller administers makes, as a
 * response: its token refreshed first if it has run out, monday's own
 * message on failure, and a rejected token (or refresh token) marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function mondayLookup<T>(c: Context<AppEnv>, run: (catalog: MondayCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "monday") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.monday;
  if (!settings) return c.json({ error: MONDAY_UNAVAILABLE }, 503);
  // A board's id is digits: anything else is no board of monday's.
  const boardId = c.req.param("boardId");
  if (boardId !== undefined && !isMondayId(boardId)) return c.json({ error: "Not found" }, 404);
  if (conn.status === "needs_reauth") return c.json({ error: MONDAY_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const fresh = await mondayAccess(settings, integrations, deps.options.publicUrl, conn);
    credentials = fresh.credentials;
    return c.json(await run(mondayCatalogFor(settings, fresh.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    // monday unreachable, or refusing our app: ours to fix, nothing marked.
    if (err instanceof OAuth2Error) return c.json({ error: err.message }, 502);
    if (!(err instanceof MondayApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: MONDAY_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

/** How a Basecamp sign-in ended, as the dashboard is told in `?basecamp=`.
 *  `no_account`: the person approved, but has no Basecamp 4 account. */
type BasecampInstallResult = "connected" | "cancelled" | "no_account" | "error";

const BASECAMP_UNAVAILABLE = "Basecamp is not configured on this deployment";
const BASECAMP_REJECTED = "Basecamp rejected the connection. Connect Basecamp again.";

class BasecampAccountGoneError extends Error {
  constructor() {
    super("This Basecamp sign-in can't reach that account any more. Pick another account.");
    this.name = "BasecampAccountGoneError";
  }
}

/**
 * One lookup a Basecamp connection the caller administers makes, as a
 * response: its token refreshed first if it has run out, Basecamp's own
 * message on failure, and a rejected token (or refresh token) marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function basecampLookup<T>(
  c: Context<AppEnv>,
  run: (use: { token: string; catalog: (accountId: string) => Promise<ReturnType<typeof basecampCatalogFor>> }) => Promise<T>,
): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "basecamp") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.basecamp;
  if (!settings) return c.json({ error: BASECAMP_UNAVAILABLE }, 503);
  // An account or project id goes into an API path: nothing that could step out of it.
  for (const name of ["accountId", "projectId"]) {
    const id = c.req.param(name);
    if (id !== undefined && !isBasecampId(id)) return c.json({ error: "Not found" }, 404);
  }
  if (conn.status === "needs_reauth") return c.json({ error: BASECAMP_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const fresh = await basecampAccess(settings, integrations, deps.options.publicUrl, conn);
    credentials = fresh.credentials;
    const token = fresh.token;
    // Only an account Launchpad says this sign-in reaches: one it has left
    // isn't the token's fault, so its answer mustn't mark the connection.
    const catalog = async (accountId: string) => {
      const { accounts } = await basecampAuthorizationFor(settings, token);
      if (!accounts.some((a) => a.id === accountId)) throw new BasecampAccountGoneError();
      return basecampCatalogFor(settings, token, accountId);
    };
    return c.json(await run({ token, catalog }));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    // Launchpad unreachable, or refusing our app: ours to fix, nothing marked.
    if (err instanceof OAuth2Error) return c.json({ error: err.message }, 502);
    if (err instanceof BasecampAccountGoneError) return c.json({ error: err.message }, 404);
    if (!(err instanceof BasecampApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: BASECAMP_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

/** How a Wrike sign-in ended, as the dashboard is told in `?wrike=`. */
type WrikeInstallResult = "connected" | "cancelled" | "error";

const WRIKE_UNAVAILABLE = "Wrike is not configured on this deployment";
const WRIKE_REJECTED = "Wrike rejected the connection. Connect Wrike again.";

/**
 * One lookup a Wrike connection the caller administers makes, as a
 * response: its token refreshed first if it has run out, Wrike's own
 * message on failure, and a rejected token (or refresh token) marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function wrikeLookup<T>(c: Context<AppEnv>, run: (catalog: ReturnType<typeof wrikeCatalogFor>) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "wrike") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.wrike;
  if (!settings) return c.json({ error: WRIKE_UNAVAILABLE }, 503);
  // A space's id goes into an API path: nothing that could step out of it.
  const spaceId = c.req.param("spaceId");
  if (spaceId !== undefined && !isWrikeId(spaceId)) return c.json({ error: "Not found" }, 404);
  if (conn.status === "needs_reauth") return c.json({ error: WRIKE_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const grant = await wrikeGrant(settings, integrations, deps.options.publicUrl, conn);
    credentials = grant.credentials ?? credentials;
    return c.json(await run(wrikeCatalogFor(grant)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    // Wrike unreachable, or refusing our app: ours to fix, nothing marked.
    if (err instanceof OAuth2Error) return c.json({ error: err.message }, 502);
    if (!(err instanceof WrikeApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: WRIKE_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

/** How a Teamwork sign-in ended, as the dashboard is told in `?teamwork=`. */
type TeamworkInstallResult = "connected" | "cancelled" | "error";

const TEAMWORK_UNAVAILABLE = "Teamwork is not configured on this deployment";
const TEAMWORK_REJECTED = "Teamwork rejected the connection. Connect Teamwork again.";

/**
 * One lookup a Teamwork connection the caller administers makes, as a
 * response: Teamwork's own message on failure, and a rejected token marks
 * the connection. Never a 401, which the dashboard reads as its own
 * session ending.
 */
async function teamworkLookup<T>(c: Context<AppEnv>, run: (catalog: ReturnType<typeof teamworkCatalogFor>) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "teamwork") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.teamwork;
  if (!settings) return c.json({ error: TEAMWORK_UNAVAILABLE }, 503);
  // A project's id goes into an API path: nothing that could step out of it.
  const projectId = c.req.param("projectId");
  if (projectId !== undefined && !isTeamworkId(projectId)) return c.json({ error: "Not found" }, 404);
  if (conn.status === "needs_reauth") return c.json({ error: TEAMWORK_REJECTED, code: "needs_reauth" }, 409);
  let grant: TeamworkGrant;
  try {
    // A site this server won't send the token to is marked, as a refused token is.
    grant = await teamworkGrant(settings, conn, integrations);
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    if (err instanceof TeamworkApiError && err.status === 401) return c.json({ error: TEAMWORK_REJECTED, code: "needs_reauth" }, 409);
    throw err;
  }
  try {
    return c.json(await run(teamworkCatalogFor(grant)));
  } catch (err) {
    if (!(err instanceof TeamworkApiError)) throw err;
    if (err.status === 401) {
      // Only the token this request used: a reconnect since has sealed a new one.
      await markTeamworkRejected(integrations, conn);
      return c.json({ error: TEAMWORK_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

const SLACK_UNAVAILABLE = "Slack is not configured on this deployment";
const SLACK_REJECTED = "Slack rejected the token. Connect Slack again.";

const stateSchema = z.object({
  uid: z.string(),
  teamId: z.string(),
  projectId: z.string(),
  exp: z.number(),
  /** Which tool's sign-in this is for. Absent on GitHub's, which came first. */
  provider: z.enum(["github", "slack", "linear", "gitlab", "jira", "clickup", "trello", "asana", "notion", "monday", "basecamp", "wrike", "teamwork"]).optional(),
});

type InstallProvider = Extract<
  IntegrationProvider,
  "github" | "slack" | "linear" | "gitlab" | "jira" | "clickup" | "trello" | "asana" | "notion" | "monday" | "basecamp" | "wrike" | "teamwork"
>;

/** The `state` that goes out with a sign-in and has to come back with it:
 *  who started it, for which Team and project, and for which tool. */
function signState(
  secret: string,
  provider: InstallProvider,
  from: { uid: string; teamId: string; projectId: string },
): string {
  return sign(
    JSON.stringify({
      uid: from.uid,
      teamId: from.teamId,
      projectId: from.projectId,
      exp: Date.now() + STATE_TTL_MS,
      ...(provider !== "github" && { provider }),
    }),
    secret,
  );
}

/** The state for an install started from a project's settings by one of
 *  its admins; otherwise the response to send. */
async function installState(c: Context<AppEnv>, provider: InstallProvider): Promise<string | Response> {
  const parsed = installSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  }
  const access = await projectAccess(c, parsed.data.projectId, "admin");
  if (access instanceof Response) return access;
  return signState(c.get("deps").options.secret, provider, {
    uid: access.uid,
    teamId: access.project.teamId,
    projectId: access.project.id,
  });
}

/** A state this backend signed for this tool's sign-in, not yet expired. */
function readState(
  token: string | undefined,
  secret: string,
  provider: InstallProvider,
): z.infer<typeof stateSchema> | null {
  const raw = token ? verify(token, secret) : null;
  if (!raw) return null;
  try {
    const parsed = stateSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.exp <= Date.now()) return null;
    return (parsed.data.provider ?? "github") === provider ? parsed.data : null;
  } catch {
    return null;
  }
}

/** How a Slack install ended, as the dashboard is told in `?slack=`. */
type SlackInstallResult = "connected" | "cancelled" | "org_install" | "error";

/** How a ClickUp sign-in ended, as the dashboard is told in `?clickup=`.
 *  `no_workspace`: the person allowed the app in no Workspace. */
type ClickupInstallResult = "connected" | "cancelled" | "no_workspace" | "error";

/** How a Jira sign-in ended, as the dashboard is told in `?jira=`.
 *  `no_sites`: the account reaches no Jira site. */
type JiraInstallResult = "connected" | "cancelled" | "no_sites" | "error";

const JIRA_UNAVAILABLE = "Jira is not configured on this deployment";
const JIRA_REJECTED = "Jira no longer accepts Tellfix's access. Connect Jira again.";

/** One Jira catalog lookup as a response, as the connection, for one of its
 *  Team's admins. A grant Atlassian refuses marks the connection; never a
 *  401, which the dashboard reads as its own session ending. */
async function jiraLookup<T>(c: Context<AppEnv>, run: (catalog: JiraCatalog) => Promise<T>): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "jira") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.jira;
  if (!settings) return c.json({ error: JIRA_UNAVAILABLE }, 503);
  if (conn.status === "needs_reauth") return c.json({ error: JIRA_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    // The token first, so an unreadable or refused one is told apart from a lookup failing.
    const access = await jiraAccess(settings, integrations, conn);
    credentials = access.credentials;
    return c.json(await run(jiraCatalogFor(settings, conn, access.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    if (!(err instanceof JiraApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: JIRA_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 || err.status === 400 ? 404 : 502);
  }
}

/** How a Linear install ended, as the dashboard is told in `?linear=`. */
type LinearInstallResult = "connected" | "cancelled" | "error";

const LINEAR_UNAVAILABLE = "Linear is not configured on this deployment";
const LINEAR_REJECTED = "Linear rejected the token. Connect Linear again.";

/**
 * One lookup in a Linear workspace the caller administers, as a response:
 * Linear's own message on failure, and a rejected token marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function linearLookup<T>(
  c: Context<AppEnv>,
  run: (catalog: ReturnType<typeof linearCatalogFor>) => Promise<T>,
): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "linear") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.linear;
  if (!settings) return c.json({ error: LINEAR_UNAVAILABLE }, 503);
  if (conn.status === "needs_reauth") return c.json({ error: LINEAR_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    const access = await linearAccess(settings, integrations, conn);
    credentials = access.credentials;
    return c.json(await run(linearCatalogFor(settings, access.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    if (!(err instanceof LinearApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a reconnect since has sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: LINEAR_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

/** How a gitlab.com sign-in ended, as the dashboard is told in `?gitlab=`. */
type GitlabInstallResult = "connected" | "cancelled" | "error";

const GITLAB_UNAVAILABLE = "GitLab is not configured on this deployment";
const GITLAB_OAUTH_UNAVAILABLE = "Signing in to GitLab is not set up on this deployment. Connect with an access token instead.";
const GITLAB_REJECTED = "GitLab rejected the token. Connect GitLab again.";

const gitlabTokenSchema = z.object({
  teamId: z.string().min(1),
  /** The server's address as typed: `gitlab.acme.com`, or a URL on it. */
  url: z.string().trim().min(1).max(2000),
  token: z.string().trim().min(1).max(500),
});

/**
 * One lookup through a GitLab connection the caller administers, as a
 * response: GitLab's own message on failure, and a rejected token marks the
 * connection. Never a 401, which the dashboard reads as its own session
 * ending.
 */
async function gitlabLookup<T>(
  c: Context<AppEnv>,
  run: (catalog: ReturnType<typeof gitlabCatalogFor>) => Promise<T>,
): Promise<Response> {
  const deps = c.get("deps");
  const integrations = requireModule(deps.store, "integrations");
  const conn = await integrations.getConnection(c.req.param("id") ?? "");
  if (!conn || conn.provider !== "gitlab") return c.json({ error: "Not found" }, 404);
  const access = await teamAccess(c, conn.teamId, "admin");
  if (access instanceof Response) return access;
  const settings = deps.integrations.gitlab;
  if (!settings) return c.json({ error: GITLAB_UNAVAILABLE }, 503);
  if (conn.status === "needs_reauth") return c.json({ error: GITLAB_REJECTED, code: "needs_reauth" }, 409);
  let credentials = conn.credentials;
  try {
    const gl = await gitlabAccess(settings, integrations, conn);
    credentials = gl.credentials;
    return c.json(await run(gitlabCatalogFor(settings, gl.baseUrl, gl.token)));
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    if (!(err instanceof GitlabApiError)) throw err;
    if (err.status === 401) {
      // Only the tokens this request used: a reconnect since has sealed new ones.
      await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials });
      return c.json({ error: GITLAB_REJECTED, code: "needs_reauth" }, 409);
    }
    return c.json({ error: err.message }, err.status === 404 ? 404 : 502);
  }
}

// Connections to trackers, and what each offers. Mounted with the
// integrations module.
export const integrationsRoute = new Hono<AppEnv>()
  // A Team's connections: ?teamId= names the Team.
  .get("/", async (c) => {
    const teamId = c.req.query("teamId");
    if (!teamId) return c.json({ error: "teamId is required" }, 400);
    const access = await teamAccess(c, teamId, "member");
    if (access instanceof Response) return access;
    const { integrations } = c.get("deps");
    const rows = await requireModule(c.get("store"), "integrations").listConnections(access.team.id);
    return c.json({
      github: { available: integrations.configured("github") },
      azureDevops: { available: integrations.configured("azure-devops") },
      slack: { available: integrations.configured("slack") },
      linear: { available: integrations.configured("linear") },
      gitlab: {
        available: integrations.configured("gitlab"),
        oauth: integrations.gitlab !== null && hasGitlabOauth(integrations.gitlab),
        url: integrations.gitlab ? gitlabOauthServer(integrations.gitlab) : "https://gitlab.com",
      },
      webhook: { available: integrations.configured("webhook") },
      jira: { available: integrations.configured("jira") },
      teams: { available: integrations.configured("teams") },
      discord: { available: integrations.configured("discord") },
      shortcut: { available: integrations.configured("shortcut") },
      clickup: { available: integrations.configured("clickup") },
      trello: { available: integrations.configured("trello") },
      asana: { available: integrations.configured("asana") },
      notion: { available: integrations.configured("notion") },
      monday: { available: integrations.configured("monday") },
      basecamp: { available: integrations.configured("basecamp") },
      wrike: { available: integrations.configured("wrike") },
      teamwork: { available: integrations.configured("teamwork") },
      connections: rows.map(toConnection),
    });
  })
  .post("/github/install", async (c) => {
    const { integrations } = c.get("deps");
    if (!integrations.github) {
      return c.json({ error: "GitHub is not configured on this deployment" }, 503);
    }
    const state = await installState(c, "github");
    if (state instanceof Response) return state;
    const url = new URL(`https://github.com/apps/${integrations.github.slug}/installations/new`);
    url.searchParams.set("state", state);
    return c.json({ url: url.toString() });
  })
  // GitHub redirects the browser here after an install. installation_id is
  // attacker-controllable; the OAuth code proves the user can see it.
  .get("/github/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "github");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: "connected" | "error") =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?github=${result}`, 302);

    const installationId = c.req.query("installation_id") ?? "";
    const code = c.req.query("code");
    if (!/^\d+$/.test(installationId) || !code) return back("error");
    // Still an admin of the Team: a role can change while GitHub is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const github = deps.integrations.githubApp();
      const userToken = await github.userToken(code);
      const mine = (await github.userInstallations(userToken)).find(
        (i) => String(i.id) === installationId,
      );
      if (!mine) return back("error");
      await requireModule(deps.store, "integrations").saveConnection({
        teamId: state.teamId,
        provider: "github",
        externalId: installationId,
        label: mine.account.login,
        auth: "app",
        credentials: null,
      });
    } catch (err) {
      console.error("[integrations] GitHub install callback failed:", err);
      return back("error");
    }
    return back("connected");
  })
  // Where to send the browser to add our Slack app to a workspace. The state
  // ties what comes back to the person, Team and project that started it.
  .post("/slack/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.slack) return c.json({ error: SLACK_UNAVAILABLE }, 503);
    const state = await installState(c, "slack");
    if (state instanceof Response) return state;
    return c.json({ url: slackAppFor(integrations.slack, options.publicUrl).authorizeUrl({ state }) });
  })
  // Slack redirects the browser here once someone approves the app, or
  // declines (`?error=access_denied`). The code is only worth anything with
  // our client secret; the state proves the redirect is the answer to an
  // install this person started. Connecting a workspace again replaces its
  // token and makes the connection active.
  .get("/slack/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "slack");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: SlackInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?slack=${result}`, 302);

    const slack = deps.integrations.slack;
    if (!slack) return back("error");
    const refused = c.req.query("error");
    // "Cancel" on Slack's screen. Anything else Slack sends back is ours to fix.
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Slack sent the install back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Slack is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const install = await slackAppFor(slack, deps.options.publicUrl).exchangeCode(code);
      // An org-wide install covers many workspaces and names none.
      if (install.enterpriseInstall || !install.team) return back("org_install");
      if (install.expiresIn !== undefined) {
        // The token would stop working in 12 hours, and nothing here renews it.
        console.error(
          "[integrations] the Slack app has token rotation turned on, which Tellfix does not support, and Slack " +
            "does not let it be turned off: create a Slack app without it (docs/self-hosting.md).",
        );
        return back("error");
      }
      const identity = { teamId: state.teamId, provider: "slack" as const, externalId: install.team.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: install.team.name,
        auth: "oauth",
        credentials: await sealToken(slack.encryptionKey, identity, install.accessToken),
      });
    } catch (err) {
      // Slack's code and message only: never the token or the client secret.
      const reason = err instanceof SlackApiError ? `${err.code}: ${err.message}` : err;
      console.error("[integrations] Slack install callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // Where to send the browser to let our Atlassian app into the person's
  // Jira sites. The state ties what comes back to the person, Team and
  // project that started it.
  .post("/jira/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.jira) return c.json({ error: JIRA_UNAVAILABLE }, 503);
    const state = await installState(c, "jira");
    if (state instanceof Response) return state;
    return c.json({ url: jiraAppFor(integrations.jira, options.publicUrl).authorizeUrl({ state }) });
  })
  // Atlassian sends the browser here once someone approves the app, or
  // declines (`?error=access_denied`). One grant can reach several sites:
  // each gets a connection of its own, holding the same tokens. Connecting a
  // site again replaces its tokens and makes the connection active.
  .get("/jira/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "jira");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: JiraInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?jira=${result}`, 302);

    const settings = deps.integrations.jira;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      console.error("[integrations] Atlassian sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Atlassian is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    const store = requireModule(deps.store, "integrations");
    const saved: string[] = [];
    try {
      const app = jiraAppFor(settings, deps.options.publicUrl);
      const tokens = await app.exchangeCode(code);
      // A grant reaches every Atlassian product the account has: Jira sites only.
      const sites = (await app.accessibleResources(tokens.accessToken)).filter(
        (site) => site.scopes.length === 0 || site.scopes.some((scope) => scope.includes("jira")),
      );
      if (sites.length === 0) return back("no_sites");
      const existing = await store.listConnections(state.teamId);
      for (const site of sites) {
        const identity = { teamId: state.teamId, provider: "jira" as const, externalId: site.id };
        // A site connected again keeps its webhook: it is the same site.
        const before = existing.find((conn) => conn.provider === "jira" && conn.externalId === site.id);
        let webhook: StoredJira["webhook"];
        if (before) webhook = await openJira(settings, before).then((s) => s.webhook).catch(() => undefined);
        const stored: StoredJira = {
          accessToken: tokens.accessToken,
          ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
          ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
          siteUrl: site.url,
          ...(webhook && { webhook }),
        };
        const row = await store.saveConnection({
          ...identity,
          label: site.name,
          auth: "oauth",
          credentials: await sealJira(settings, identity, stored),
        });
        saved.push(row.id);
      }
    } catch (err) {
      // Atlassian's message only: never a token or the client secret.
      const reason = err instanceof JiraApiError ? `${err.status}: ${err.message}` : err;
      console.error("[integrations] Jira sign-in callback failed:", reason);
      return back("error");
    }
    // A site connected again may have destinations whose webhook the old grant made.
    runInBackground(c, Promise.all(saved.map((id) => syncJiraWebhook(deps, id))));
    return back("connected");
  })
  // Where to send the browser to approve our Linear app for a workspace. The
  // state ties what comes back to the person, Team and project that started it.
  .post("/linear/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.linear) return c.json({ error: LINEAR_UNAVAILABLE }, 503);
    const state = await installState(c, "linear");
    if (state instanceof Response) return state;
    return c.json({ url: linearAppFor(integrations.linear, options.publicUrl).authorizeUrl({ state }) });
  })
  // Linear redirects the browser here once someone approves the app, or
  // declines (`?error=access_denied`). The code is only worth anything with
  // our client secret; the state proves the redirect is the answer to an
  // install this person started. Connecting a workspace again replaces its
  // tokens and makes the connection active.
  .get("/linear/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "linear");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: LinearInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?linear=${result}`, 302);

    const settings = deps.integrations.linear;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Linear sent the install back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Linear is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const tokens = await linearAppFor(settings, deps.options.publicUrl).exchangeCode(code);
      const org = await linearCatalogFor(settings, tokens.accessToken).organization();
      const identity = { teamId: state.teamId, provider: "linear" as const, externalId: org.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: org.name,
        auth: "oauth",
        credentials: await sealLinearTokens(settings, identity, tokens),
      });
    } catch (err) {
      // Linear's message only: never a token or the client secret.
      const reason = err instanceof LinearApiError ? `${err.status}: ${err.message}` : err;
      console.error("[integrations] Linear install callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // Where to send the browser to approve our ClickUp app. The state ties
  // what comes back to the person, Team and project that started it.
  .post("/clickup/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.clickup) return c.json({ error: CLICKUP_UNAVAILABLE }, 503);
    const state = await installState(c, "clickup");
    if (state instanceof Response) return state;
    return c.json({ url: clickupAppFor(integrations.clickup, options.publicUrl).authorizeUrl({ state }) });
  })
  // ClickUp redirects the browser here once someone approves the app for
  // the Workspaces they pick. The code is only worth anything with our
  // client secret; the state proves the redirect is the answer to a sign-in
  // this person started. The connection is the ClickUp user: approving
  // again (a revoked token, or another Workspace allowed) replaces its
  // token and makes it active.
  .get("/clickup/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "clickup");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: ClickupInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?clickup=${result}`, 302);

    const settings = deps.integrations.clickup;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] ClickUp sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while ClickUp is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const token = await clickupAppFor(settings, deps.options.publicUrl).exchangeCode(code);
      const catalog = clickupCatalogFor(settings, token);
      const [user, workspaces] = await Promise.all([catalog.user(), catalog.workspaces()]);
      if (workspaces.length === 0) return back("no_workspace");
      const identity = { teamId: state.teamId, provider: "clickup" as const, externalId: user.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: workspaces.map((w) => w.name).join(", "),
        auth: "oauth",
        credentials: await sealToken(settings.encryptionKey, identity, token),
      });
    } catch (err) {
      // ClickUp's message only: never the token or the client secret.
      const reason = err instanceof ClickupApiError ? err.message : err;
      console.error("[integrations] ClickUp sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What a ClickUp connection offers the destination pickers: the
  // Workspaces it was allowed, their spaces, a space's lists (in folders or
  // not) and tags, and one list's statuses.
  .get("/connections/:id/clickup-workspaces", (c) => clickupLookup(c, (catalog) => catalog.workspaces()))
  .get("/connections/:id/clickup-workspaces/:workspaceId/spaces", (c) =>
    clickupLookup(c, (catalog) => catalog.spaces(c.req.param("workspaceId"))),
  )
  .get("/connections/:id/clickup-spaces/:spaceId/lists", (c) =>
    clickupLookup(c, (catalog) => catalog.lists(c.req.param("spaceId"))),
  )
  .get("/connections/:id/clickup-spaces/:spaceId/tags", (c) =>
    clickupLookup(c, (catalog) => catalog.tags(c.req.param("spaceId"))),
  )
  .get("/connections/:id/clickup-lists/:listId", (c) => clickupLookup(c, (catalog) => catalog.list(c.req.param("listId"))))
  // Where to send the browser to approve our Trello app, on Atlassian's
  // sign-in. The state ties what comes back to the person, Team and project
  // that started it; the PKCE challenge is worked out from it (trelloPkce).
  .post("/trello/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.trello) return c.json({ error: TRELLO_UNAVAILABLE }, 503);
    const state = await installState(c, "trello");
    if (state instanceof Response) return state;
    const { challenge } = await trelloPkce(options.secret, state);
    return c.json({ url: trelloAppFor(integrations.trello, options.publicUrl).authorizeUrl({ state, codeChallenge: challenge }) });
  })
  // Atlassian redirects the browser here once someone approves the app. The
  // code is only worth anything with our client secret and the PKCE verifier,
  // which only this backend can make from the state. The connection is the
  // Trello member: approving again (a revoked grant) replaces its tokens and
  // makes it active.
  .get("/trello/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const stateToken = c.req.query("state");
    const state = readState(stateToken, deps.options.secret, "trello");
    if (!stateToken || !state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: TrelloInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?trello=${result}`, 302);

    const settings = deps.integrations.trello;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Trello sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Trello is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const { verifier } = await trelloPkce(deps.options.secret, stateToken);
      const tokens = await trelloAppFor(settings, deps.options.publicUrl).exchangeCode(code, verifier);
      const member = await trelloCatalogFor(settings, tokens.accessToken).me();
      const identity = { teamId: state.teamId, provider: "trello" as const, externalId: member.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: member.name,
        auth: "oauth",
        credentials: await sealTrelloTokens(settings, identity, tokens),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      const reason = err instanceof OAuth2Error || err instanceof TrelloApiError ? err.message : err;
      console.error("[integrations] Trello sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What a Trello connection offers the destination pickers: the member's
  // open boards, and a board's open lists and labels.
  .get("/connections/:id/trello-boards", (c) => trelloLookup(c, (catalog) => catalog.boards()))
  .get("/connections/:id/trello-boards/:boardId/lists", (c) => trelloLookup(c, (catalog) => catalog.lists(c.req.param("boardId"))))
  .get("/connections/:id/trello-boards/:boardId/labels", (c) => trelloLookup(c, (catalog) => catalog.labels(c.req.param("boardId"))))
  // Where to send the browser to approve our Asana app. The state ties what
  // comes back to the person, Team and project that started it; the PKCE
  // challenge is worked out from it (asanaPkce).
  .post("/asana/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.asana) return c.json({ error: ASANA_UNAVAILABLE }, 503);
    const state = await installState(c, "asana");
    if (state instanceof Response) return state;
    const { challenge } = await asanaPkce(options.secret, state);
    return c.json({ url: asanaAppFor(integrations.asana, options.publicUrl).authorizeUrl({ state, codeChallenge: challenge }) });
  })
  // Asana redirects the browser here once someone approves the app. The code
  // is only worth anything with our client secret and the PKCE verifier,
  // which only this backend can make from the state. The connection is the
  // Asana user: approving again (a revoked grant) replaces its tokens and
  // makes it active.
  .get("/asana/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const stateToken = c.req.query("state");
    const state = readState(stateToken, deps.options.secret, "asana");
    if (!stateToken || !state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: AsanaInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?asana=${result}`, 302);

    const settings = deps.integrations.asana;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Asana sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Asana is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const { verifier } = await asanaPkce(deps.options.secret, stateToken);
      const tokens = await asanaAppFor(settings, deps.options.publicUrl).exchangeCode(code, verifier);
      const user = await asanaCatalogFor(settings, tokens.accessToken).me();
      const identity = { teamId: state.teamId, provider: "asana" as const, externalId: user.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: user.name,
        auth: "oauth",
        credentials: await sealAsanaTokens(settings, identity, tokens),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      const reason = err instanceof OAuth2Error || err instanceof AsanaApiError ? err.message : err;
      console.error("[integrations] Asana sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What an Asana connection offers the destination pickers: the user's
  // workspaces, a workspace's projects, and a project's sections.
  .get("/connections/:id/asana-workspaces", (c) => asanaLookup(c, (catalog) => catalog.workspaces()))
  .get("/connections/:id/asana-workspaces/:workspaceId/projects", (c) =>
    asanaLookup(c, (catalog) => catalog.projects(c.req.param("workspaceId"))),
  )
  .get("/connections/:id/asana-projects/:projectId/sections", (c) =>
    asanaLookup(c, (catalog) => catalog.sections(c.req.param("projectId"))),
  )
  // Where to send the browser to approve our Notion integration. Notion has
  // no PKCE: the code is only worth anything with our client secret. The
  // state ties what comes back to the person, Team and project that started it.
  .post("/notion/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.notion) return c.json({ error: NOTION_UNAVAILABLE }, 503);
    const state = await installState(c, "notion");
    if (state instanceof Response) return state;
    return c.json({ url: notionAppFor(integrations.notion, options.publicUrl).authorizeUrl({ state }) });
  })
  // Notion redirects the browser here once someone approves the integration
  // and picks the pages and databases it may use. The connection is the
  // Notion workspace: approving again (a removed connection, or to share
  // more databases) replaces its tokens and makes it active.
  .get("/notion/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "notion");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: NotionInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?notion=${result}`, 302);

    const settings = deps.integrations.notion;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Notion sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Notion is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const tokens = await notionAppFor(settings, deps.options.publicUrl).exchangeCode(code);
      const workspaceId = typeof tokens.details?.workspace_id === "string" ? tokens.details.workspace_id : "";
      if (!workspaceId) throw new Error("Notion's token response named no workspace");
      const name = typeof tokens.details?.workspace_name === "string" && tokens.details.workspace_name.trim();
      const identity = { teamId: state.teamId, provider: "notion" as const, externalId: workspaceId };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: name || "Notion workspace",
        auth: "oauth",
        credentials: await sealNotionTokens(settings, identity, tokens),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      const reason = err instanceof OAuth2Error || err instanceof Error ? err.message : err;
      console.error("[integrations] Notion sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What a Notion connection offers the destination pickers: the data
  // sources shared with it, and one's properties for the mapping step.
  .get("/connections/:id/notion-data-sources", (c) => notionLookup(c, (catalog) => catalog.dataSources()))
  .get("/connections/:id/notion-data-sources/:dataSourceId", (c) =>
    notionLookup(c, (catalog) => catalog.schema(c.req.param("dataSourceId"))),
  )
  // Where to send the browser to approve our monday.com app (OAuth 2.1,
  // which requires PKCE). The state ties what comes back to the person, Team
  // and project that started it, and mondayPkce works the PKCE challenge
  // out from that state.
  .post("/monday/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.monday) return c.json({ error: MONDAY_UNAVAILABLE }, 503);
    const state = await installState(c, "monday");
    if (state instanceof Response) return state;
    const { challenge } = await mondayPkce(options.secret, state);
    return c.json({ url: mondayAppFor(integrations.monday, options.publicUrl).authorizeUrl({ state, codeChallenge: challenge }) });
  })
  // monday redirects the browser here once someone approves the app. The
  // code is only worth anything with our client secret and the PKCE
  // verifier, which only this backend can make from the state. The
  // connection is the monday account: approving again (a revoked grant, or
  // someone else in the account) replaces its tokens and makes it active.
  .get("/monday/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const stateToken = c.req.query("state");
    const state = readState(stateToken, deps.options.secret, "monday");
    if (!stateToken || !state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: MondayInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?monday=${result}`, 302);

    const settings = deps.integrations.monday;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] monday.com sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while monday is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const { verifier } = await mondayPkce(deps.options.secret, stateToken);
      const tokens = await mondayAppFor(settings, deps.options.publicUrl).exchangeCode(code, verifier);
      const me = await mondayCatalogFor(settings, tokens.accessToken).me();
      const identity = { teamId: state.teamId, provider: "monday" as const, externalId: me.account.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: me.account.name,
        auth: "oauth",
        credentials: await sealMondayTokens(settings, identity, tokens),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      const reason = err instanceof OAuth2Error || err instanceof MondayApiError ? err.message : err;
      console.error("[integrations] monday.com sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What a monday connection offers the destination pickers: its boards, and
  // one board's groups and status columns (with their labels).
  .get("/connections/:id/monday-boards", (c) => mondayLookup(c, (catalog) => catalog.boards()))
  .get("/connections/:id/monday-boards/:boardId", (c) => mondayLookup(c, (catalog) => catalog.board(c.req.param("boardId"))))
  // Where to send the browser to approve our Basecamp app on 37signals
  // Launchpad (no scopes, no PKCE). The state ties what comes back to the
  // person, Team and project that started it.
  .post("/basecamp/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.basecamp) return c.json({ error: BASECAMP_UNAVAILABLE }, 503);
    const state = await installState(c, "basecamp");
    if (state instanceof Response) return state;
    return c.json({ url: basecampAppFor(integrations.basecamp, options.publicUrl).authorizeUrl({ state }) });
  })
  // Launchpad redirects the browser here once someone approves the app. The
  // code is only worth anything with our client secret. The connection is
  // the 37signals identity, reaching each of its Basecamp 4 accounts:
  // approving again (a lapsed or revoked grant) replaces its tokens and
  // makes it active. Someone with no Basecamp 4 account isn't connected.
  .get("/basecamp/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "basecamp");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: BasecampInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?basecamp=${result}`, 302);

    const settings = deps.integrations.basecamp;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Basecamp sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Launchpad is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const tokens = await basecampAppFor(settings, deps.options.publicUrl).exchangeCode(code);
      const who = await basecampAuthorizationFor(settings, tokens.accessToken);
      if (who.accounts.length === 0) return back("no_account");
      const identity = { teamId: state.teamId, provider: "basecamp" as const, externalId: who.identity.id };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: who.identity.name,
        auth: "oauth",
        credentials: await sealBasecampTokens(settings, identity, tokens),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      const reason = err instanceof OAuth2Error || err instanceof BasecampApiError ? err.message : err;
      console.error("[integrations] Basecamp sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What a Basecamp connection offers the destination pickers: its Basecamp
  // 4 accounts, an account's projects, and a project's to-do lists.
  .get("/connections/:id/basecamp-accounts", (c) =>
    basecampLookup(c, async ({ token }) => {
      const settings = c.get("deps").integrations.basecamp;
      return settings ? (await basecampAuthorizationFor(settings, token)).accounts : [];
    }),
  )
  .get("/connections/:id/basecamp-accounts/:accountId/projects", (c) =>
    basecampLookup(c, async ({ catalog }) => (await catalog(c.req.param("accountId"))).projects()),
  )
  .get("/connections/:id/basecamp-accounts/:accountId/projects/:projectId/todolists", (c) =>
    basecampLookup(c, async ({ catalog }) => (await catalog(c.req.param("accountId"))).todolists(c.req.param("projectId"))),
  )
  // Where to send the browser to approve our Wrike app (the Default scope,
  // no PKCE). The state ties what comes back to the person, Team and
  // project that started it.
  .post("/wrike/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.wrike) return c.json({ error: WRIKE_UNAVAILABLE }, 503);
    const state = await installState(c, "wrike");
    if (state instanceof Response) return state;
    return c.json({ url: wrikeAppFor(integrations.wrike, options.publicUrl).authorizeUrl({ state }) });
  })
  // Wrike redirects the browser here once someone approves the app. The code
  // is only worth anything with our client secret. The connection is the
  // Wrike user in the account they chose, with the data centre the token
  // names (`host`): approving again (a lapsed or revoked grant) replaces its
  // tokens and makes it active.
  .get("/wrike/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "wrike");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: WrikeInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?wrike=${result}`, 302);

    const settings = deps.integrations.wrike;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Wrike sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while Wrike is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const tokens = await wrikeAppFor(settings, deps.options.publicUrl).exchangeCode(code);
      const who = await wrikeIdentityFor({ token: tokens.accessToken, apiBase: wrikeApiBaseOf(settings, tokens.host) });
      const identity = { teamId: state.teamId, provider: "wrike" as const, externalId: wrikeExternalId(who) };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: `${who.name} (${who.accountName})`,
        auth: "oauth",
        credentials: await sealWrikeTokens(settings, identity, tokens),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      const reason = err instanceof Error ? err.message : err;
      console.error("[integrations] Wrike sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // What a Wrike connection offers the destination pickers: its spaces, and
  // a space's folders and projects.
  .get("/connections/:id/wrike-spaces", (c) => wrikeLookup(c, (catalog) => catalog.spaces()))
  .get("/connections/:id/wrike-spaces/:spaceId/folders", (c) => wrikeLookup(c, (catalog) => catalog.folders(c.req.param("spaceId"))))
  // Where to send the browser to sign in to Teamwork and approve our app.
  // The state ties what comes back to the person, Team and project that
  // started it.
  .post("/teamwork/install", async (c) => {
    const { integrations, options } = c.get("deps");
    if (!integrations.teamwork) return c.json({ error: TEAMWORK_UNAVAILABLE }, 503);
    const state = await installState(c, "teamwork");
    if (state instanceof Response) return state;
    return c.json({ url: teamworkAppFor(integrations.teamwork, options.publicUrl).authorizeUrl({ state }) });
  })
  // Teamwork redirects the browser here once someone approves the app. The
  // code is only worth anything with our client secret. The connection is
  // the Teamwork user on the site they chose, with that site's API base
  // (`installation.apiEndPoint`): approving again (a revoked token) replaces
  // its token and makes it active.
  .get("/teamwork/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const state = readState(c.req.query("state"), deps.options.secret, "teamwork");
    if (!state || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: TeamworkInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?teamwork=${result}`, 302);

    const settings = deps.integrations.teamwork;
    if (!settings) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied" || refused === "declined") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] Teamwork sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("cancelled");
    // Still an admin of the Team: a role can change while Teamwork is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const signedIn = await teamworkAppFor(settings, deps.options.publicUrl).exchangeCode(code);
      const grant = { token: signedIn.accessToken, apiBase: signedIn.apiBase };
      const who = await teamworkIdentity({ token: grant.token, apiBase: grant.apiBase });
      const identity = { teamId: state.teamId, provider: "teamwork" as const, externalId: teamworkExternalId(signedIn.installation.id, who.userId) };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: `${who.name} (${signedIn.installation.name})`,
        auth: "oauth",
        credentials: await sealTeamworkGrant(settings.encryptionKey, identity, grant),
      });
    } catch (err) {
      // The tool's message only: never a token or the client secret.
      console.error("[integrations] Teamwork sign-in callback failed:", teamworkSignInError(err));
      return back("error");
    }
    return back("connected");
  })
  // What a Teamwork connection offers the destination pickers: its
  // projects, and a project's task lists.
  .get("/connections/:id/teamwork-projects", (c) => teamworkLookup(c, (catalog) => catalog.projects()))
  .get("/connections/:id/teamwork-projects/:projectId/tasklists", (c) => teamworkLookup(c, (catalog) => catalog.tasklists(c.req.param("projectId"))))
  // What a Linear connection offers the destination pickers: its teams, then
  // one team's states, labels and projects.
  .get("/connections/:id/linear/teams", (c) => linearLookup(c, (catalog) => catalog.teams()))
  .get("/connections/:id/linear/teams/:teamId", (c) =>
    linearLookup(c, (catalog) => catalog.team(c.req.param("teamId") ?? "")),
  )
  // Where to send the browser to sign in to gitlab.com with our OAuth app.
  // The state ties what comes back to the person, Team and project that
  // started it; the PKCE challenge is worked out from it (gitlabPkce).
  .post("/gitlab/install", async (c) => {
    const { integrations, options } = c.get("deps");
    const settings = integrations.gitlab;
    if (!settings) return c.json({ error: GITLAB_UNAVAILABLE }, 503);
    if (!hasGitlabOauth(settings)) return c.json({ error: GITLAB_OAUTH_UNAVAILABLE }, 503);
    const state = await installState(c, "gitlab");
    if (state instanceof Response) return state;
    const { challenge } = await gitlabPkce(options.secret, state);
    return c.json({ url: gitlabAppFor(settings, options.publicUrl).authorizeUrl({ state, codeChallenge: challenge }) });
  })
  // GitLab redirects the browser here once someone approves the app, or
  // declines (`?error=access_denied`). The code is only worth anything with
  // our client secret and the PKCE verifier; the state proves the redirect is
  // the answer to a sign-in this person started. Connecting the same user
  // again replaces the tokens and makes the connection active.
  .get("/gitlab/callback", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const deps = c.get("deps");
    const stateToken = c.req.query("state");
    const state = readState(stateToken, deps.options.secret, "gitlab");
    if (!state || !stateToken || state.uid !== uid) return c.json({ error: "Invalid state" }, 400);

    const back = (result: GitlabInstallResult) =>
      c.redirect(`${deps.options.dashboardOrigin}/projects/${state.projectId}/settings?gitlab=${result}`, 302);

    const settings = deps.integrations.gitlab;
    if (!settings || !hasGitlabOauth(settings)) return back("error");
    const refused = c.req.query("error");
    if (refused === "access_denied") return back("cancelled");
    if (refused) {
      // Quoted so a line break in it can't forge a log line.
      console.error("[integrations] GitLab sent the sign-in back with an error:", JSON.stringify(refused.slice(0, 100)));
      return back("error");
    }
    const code = c.req.query("code");
    if (!code) return back("error");
    // Still an admin of the Team: a role can change while GitLab is open.
    if ((await teamAccess(c, state.teamId, "admin")) instanceof Response) return back("error");

    try {
      const { verifier } = await gitlabPkce(deps.options.secret, stateToken);
      const tokens = await gitlabAppFor(settings, deps.options.publicUrl).exchangeCode(code, verifier);
      const server = gitlabOauthServer(settings);
      const user = await gitlabCatalogFor(settings, server, tokens.accessToken).user();
      const identity = { teamId: state.teamId, provider: "gitlab" as const, externalId: gitlabExternalId(server, user.id) };
      await requireModule(deps.store, "integrations").saveConnection({
        ...identity,
        label: gitlabLabel(server, user.username),
        auth: "oauth",
        credentials: await sealGitlabCredentials(settings, identity, server, tokens),
      });
    } catch (err) {
      // GitLab's message only: never a token or the client secret.
      const reason = err instanceof GitlabApiError ? `${err.status}: ${err.message}` : err;
      console.error("[integrations] GitLab sign-in callback failed:", reason);
      return back("error");
    }
    return back("connected");
  })
  // Connect (or reconnect) a GitLab server of the Team's own with an access
  // token: personal, project or group, with the api scope. The address is
  // held to what a webhook's is (https, public), and the token is tried
  // before it is kept.
  .post("/gitlab/token", async (c) => {
    const deps = c.get("deps");
    const settings = deps.integrations.gitlab;
    if (!settings) return c.json({ error: GITLAB_UNAVAILABLE }, 503);
    const parsed = gitlabTokenSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    const access = await teamAccess(c, parsed.data.teamId, "admin");
    if (access instanceof Response) return access;
    const typed = parseGitlabServer(parsed.data.url);
    if (!typed) return c.json({ error: "Enter your GitLab server's address, like https://gitlab.example.com" }, 400);
    const checked = await checkGitlabServer(settings, typed);
    if (!checked.ok) return c.json({ error: checked.error }, 400);
    const server = checked.url;
    const token = parsed.data.token;
    let user;
    try {
      const catalog = gitlabCatalogFor(settings, server, token);
      user = await catalog.user();
      const scopes = await catalog.tokenScopes();
      if (scopes && !scopes.includes("api")) {
        return c.json({ error: "That token doesn't have the api scope, which filing issues and adding the sync webhook need. Make one that has it." }, 400);
      }
    } catch (err) {
      if (!(err instanceof GitlabApiError)) throw err;
      const error =
        err.status === 401 || err.status === 403
          ? "GitLab rejected the token. Check it hasn't expired, and has the api scope."
          : err.status === 404
            ? `Tellfix couldn't find GitLab's API at ${server}. Check the address.`
            : `Couldn't reach GitLab at ${server}: ${err.message}`;
      return c.json({ error }, err.status === 401 || err.status === 403 || err.status === 404 ? 400 : 502);
    }
    const identity = { teamId: access.team.id, provider: "gitlab" as const, externalId: gitlabExternalId(server, user.id) };
    const row = await requireModule(deps.store, "integrations").saveConnection({
      ...identity,
      label: gitlabLabel(server, user.username),
      auth: "pat",
      credentials: await sealGitlabCredentials(settings, identity, server, { accessToken: token }),
    });
    return c.json(toConnection(row), 201);
  })
  // The projects a GitLab connection can file into, for the picker.
  .get("/connections/:id/gitlab-projects", (c) => gitlabLookup(c, (catalog) => catalog.projects(c.req.query("search"))))
  // Connect (or reconnect) an organization with a personal access token. The
  // token is tried first: listing projects needs "Project and Team (Read)".
  .post("/azure-devops/pat", async (c) => {
    const deps = c.get("deps");
    const ado = deps.integrations.azureDevops;
    if (!ado) return c.json({ error: ADO_UNAVAILABLE }, 503);
    const parsed = patSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const access = await teamAccess(c, parsed.data.teamId, "admin");
    if (access instanceof Response) return access;
    const organization = parseOrganization(parsed.data.organization);
    if (!organization) {
      return c.json({ error: "Enter the organization's URL, like https://dev.azure.com/acme" }, 400);
    }
    const token = parsed.data.token;
    try {
      await catalogFor(ado, { pat: token }).projects(organization);
    } catch (err) {
      if (!(err instanceof AzureDevopsApiError)) throw err;
      const error =
        err.status === 401
          ? "Azure DevOps rejected the token. Check it hasn't expired, belongs to this organization, and has Work Items (Read & write) and Project and Team (Read)."
          : err.status === 404
            ? `There's no Azure DevOps organization called ${organization}.`
            : err.message;
      return c.json({ error }, err.status === 401 || err.status === 404 ? 400 : 502);
    }
    const identity = { teamId: access.team.id, provider: "azure-devops" as const, externalId: patExternalId(organization) };
    const row = await requireModule(deps.store, "integrations").saveConnection({
      ...identity,
      label: organization,
      auth: "pat",
      credentials: await sealToken(ado.encryptionKey, identity, token),
    });
    return c.json(toConnection(row), 201);
  })
  // Connect (or reconnect) a Shortcut workspace with an API token. The token
  // is tried first; then the workspace's outgoing webhook, for status sync,
  // is added with it. Only a workspace admin's token may add one: with any
  // other the answer says so, and the dashboard shows the URL and secret to
  // add by hand. Reconnecting keeps the webhook's secret, since the webhook
  // in Shortcut signs with it, and doesn't add a second one.
  .post("/shortcut/token", async (c) => {
    const deps = c.get("deps");
    const settings = deps.integrations.shortcut;
    if (!settings) return c.json({ error: SHORTCUT_UNAVAILABLE }, 503);
    const parsed = shortcutTokenSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const access = await teamAccess(c, parsed.data.teamId, "admin");
    if (access instanceof Response) return access;
    const token = parsed.data.token;
    const catalog = shortcutCatalogFor(settings, token);
    let workspace;
    try {
      workspace = await catalog.workspace();
    } catch (err) {
      if (!(err instanceof ShortcutApiError)) throw err;
      if (err.status === 401) {
        return c.json(
          { error: "Shortcut rejected the token. Check it's a current API token, from Settings → API Tokens in Shortcut." },
          400,
        );
      }
      return c.json({ error: err.message }, 502);
    }
    const integrations = requireModule(deps.store, "integrations");
    const identity = { teamId: access.team.id, provider: "shortcut" as const, externalId: workspace.id };
    const connections = (await integrations.listConnections(access.team.id)).filter((conn) => conn.provider === "shortcut");
    const replacing = connections.find((conn) => conn.id === parsed.data.replaces);
    if (replacing && replacing.externalId !== workspace.id) {
      return c.json(
        {
          error: `That token is for the ${workspace.name} workspace, not ${replacing.label}. To send to ${workspace.name} instead, disconnect ${replacing.label} first.`,
        },
        409,
      );
    }
    const existing = connections.find((conn) => conn.externalId === workspace.id);
    let prior: ShortcutCredentials | null = null;
    try {
      prior = existing ? await openShortcut(settings, existing) : null;
    } catch (err) {
      // A key that changed: the webhook's secret is lost with the old token.
      if (!(err instanceof UnreadableCredentialsError)) throw err;
    }
    const creds: ShortcutCredentials = {
      token,
      slug: workspace.slug,
      pastSlugs: prior ? [prior.slug, ...prior.pastSlugs].filter((slug, i, all) => slug !== workspace.slug && all.indexOf(slug) === i) : [],
      webhookSecret: prior?.webhookSecret ?? newShortcutSecret(),
      webhookRegistered: prior?.webhookRegistered ?? false,
    };
    const save = async () =>
      integrations.saveConnection({
        ...identity,
        label: workspace.name,
        auth: "pat",
        credentials: await sealShortcut(settings, identity, creds),
      });
    // Saved first: the webhook's address has the connection's id in it.
    let row = await save();
    if (!creds.webhookRegistered) {
      try {
        creds.webhookRegistered = await catalog.addWebhook(shortcutWebhookUrl(deps.options.publicUrl, row.id), creds.webhookSecret);
      } catch (err) {
        console.error("[integrations] could not add the Shortcut webhook:", err instanceof Error ? err.message : err);
      }
      if (creds.webhookRegistered) row = await save();
    }
    return c.json({ connection: toConnection(row), webhook: webhookSetup(deps.options.publicUrl, row, creds) }, 201);
  })
  // What a Shortcut workspace needs to tell Tellfix a story moved: the
  // webhook's URL and secret, and whether Tellfix added it. Admins only.
  .get("/connections/:id/shortcut-webhook", async (c) => {
    const deps = c.get("deps");
    const conn = await requireModule(deps.store, "integrations").getConnection(c.req.param("id"));
    if (!conn || conn.provider !== "shortcut") return c.json({ error: "Not found" }, 404);
    const access = await teamAccess(c, conn.teamId, "admin");
    if (access instanceof Response) return access;
    const settings = deps.integrations.shortcut;
    if (!settings) return c.json({ error: SHORTCUT_UNAVAILABLE }, 503);
    try {
      return c.json(webhookSetup(deps.options.publicUrl, conn, await openShortcut(settings, conn)));
    } catch (err) {
      if (!(err instanceof UnreadableCredentialsError)) throw err;
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
  })
  // What a Shortcut connection offers the destination pickers.
  .get("/connections/:id/workflows", (c) => shortcutLookup(c, (catalog) => catalog.workflows()))
  .get("/connections/:id/groups", (c) => shortcutLookup(c, (catalog) => catalog.groups()))
  .get("/connections/:id/labels", (c) => shortcutLookup(c, (catalog) => catalog.labels()))
  // Add a webhook endpoint: its URL, and a signing secret made for it here.
  // The secret comes back so the dashboard can show it straight away; it can
  // be read again later by the Team's admins (below).
  .post("/webhook", async (c) => {
    const deps = c.get("deps");
    const settings = deps.integrations.webhook;
    if (!settings) return c.json({ error: WEBHOOK_UNAVAILABLE }, 503);
    const parsed = webhookSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const access = await teamAccess(c, parsed.data.teamId, "admin");
    if (access instanceof Response) return access;
    const made = await newEndpoint(settings, access.team.id, parsed.data.url);
    if (!made.ok) return c.json({ error: made.error }, 400);
    const row = await requireModule(deps.store, "integrations").saveConnection(made.connection);
    return c.json({ connection: toConnection(row), endpoint: made.endpoint }, 201);
  })
  // Microsoft Teams (a Workflows URL) and Discord (a channel webhook's URL).
  .post("/teams", (c) => addChat(c, "teams"))
  .post("/discord", (c) => addChat(c, "discord"))
  // A webhook's URL and signing secret, for its Team's admins only: members
  // see its label. The URL is as good as a key to the automation behind it.
  .get("/connections/:id/webhook", async (c) => {
    const deps = c.get("deps");
    const conn = await requireModule(deps.store, "integrations").getConnection(c.req.param("id"));
    if (!conn || conn.provider !== "webhook") return c.json({ error: "Not found" }, 404);
    const access = await teamAccess(c, conn.teamId, "admin");
    if (access instanceof Response) return access;
    const settings = deps.integrations.webhook;
    if (!settings) return c.json({ error: WEBHOOK_UNAVAILABLE }, 503);
    try {
      return c.json(await openEndpoint(settings.encryptionKey, conn));
    } catch (err) {
      if (!(err instanceof UnreadableCredentialsError)) throw err;
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
  })
  // "Roll secret": a new signing secret for the endpoint. For a day every
  // request is signed with the old one too, so receivers can switch without
  // dropping one; then only the new one signs. Team admins only, as the
  // secret comes back. A URL that is gone (410) isn't rolled: it needs
  // removing, and the new URL adding.
  .post("/connections/:id/webhook/roll", async (c) => {
    const deps = c.get("deps");
    const integrations = requireModule(deps.store, "integrations");
    const conn = await integrations.getConnection(c.req.param("id"));
    if (!conn || conn.provider !== "webhook") return c.json({ error: "Not found" }, 404);
    const access = await teamAccess(c, conn.teamId, "admin");
    if (access instanceof Response) return access;
    const settings = deps.integrations.webhook;
    if (!settings) return c.json({ error: WEBHOOK_UNAVAILABLE }, 503);
    if (conn.status === "needs_reauth") {
      return c.json({ error: "This webhook's URL is gone (HTTP 410). Remove it and add the new URL.", code: "needs_reauth" }, 409);
    }
    try {
      const rolled = await rolledEndpoint(settings.encryptionKey, conn);
      await integrations.saveConnection(rolled.connection);
      return c.json(rolled.endpoint);
    } catch (err) {
      if (!(err instanceof UnreadableCredentialsError)) throw err;
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
  })
  // What an Azure DevOps connection offers the destination pickers, each
  // step narrowed by the one before: project, then its teams and types.
  .get("/connections/:id/projects", (c) => lookup(c, (catalog, org) => catalog.projects(org)))
  .get("/connections/:id/teams", async (c) => {
    const { project } = c.req.query();
    if (!project) return c.json({ error: "project is required" }, 400);
    if (!isValidAdoSegment(project)) return c.json({ error: "Invalid project" }, 400);
    return lookup(c, (catalog, org) => catalog.teams(org, project));
  })
  .get("/connections/:id/team", async (c) => {
    const { project, projectName, team } = c.req.query();
    if (!project || !projectName || !team) return c.json({ error: "project, projectName and team are required" }, 400);
    if (!isValidAdoSegment(project) || !isValidAdoSegment(team)) {
      return c.json({ error: "Invalid project or team" }, 400);
    }
    return lookup(c, (catalog, org) => catalog.teamSettings(org, { id: project, name: projectName }, team));
  })
  .get("/connections/:id/work-item-types", async (c) => {
    const { project } = c.req.query();
    if (!project) return c.json({ error: "project is required" }, 400);
    if (!isValidAdoSegment(project)) return c.json({ error: "Invalid project" }, 400);
    return lookup(c, (catalog, org) => catalog.workItemTypes(org, project));
  })
  .get("/connections/:id/work-item-type", async (c) => {
    const { project, type } = c.req.query();
    if (!project || !type) return c.json({ error: "project and type are required" }, 400);
    if (!isValidAdoSegment(project) || !isValidAdoSegment(type)) {
      return c.json({ error: "Invalid project or type" }, 400);
    }
    return lookup(c, (catalog, org) => catalog.workItemType(org, project, type));
  })
  // What a Jira connection offers the destination pickers: projects, then a
  // project's issue types, then what a type demands.
  .get("/connections/:id/jira-projects", (c) => jiraLookup(c, (catalog) => catalog.projects()))
  .get("/connections/:id/jira-issue-types", async (c) => {
    const { project } = c.req.query();
    if (!project) return c.json({ error: "project is required" }, 400);
    if (!isJiraId(project)) return c.json({ error: "Invalid project" }, 400);
    return jiraLookup(c, (catalog) => catalog.issueTypes(project));
  })
  .get("/connections/:id/jira-issue-type", async (c) => {
    const { project, type } = c.req.query();
    if (!project || !type) return c.json({ error: "project and type are required" }, 400);
    if (!isJiraId(project) || !isJiraId(type)) return c.json({ error: "Invalid project or type" }, 400);
    return jiraLookup(c, (catalog) => catalog.issueType(project, type));
  })
  // The channels a Slack connection can post to, for the destination's
  // picker: public ones, and private ones the app has been invited to.
  .get("/connections/:id/channels", async (c) => {
    const deps = c.get("deps");
    const integrations = requireModule(deps.store, "integrations");
    const conn = await integrations.getConnection(c.req.param("id"));
    if (!conn || conn.provider !== "slack") return c.json({ error: "Not found" }, 404);
    const access = await teamAccess(c, conn.teamId, "admin");
    if (access instanceof Response) return access;
    const slack = deps.integrations.slack;
    if (!slack) return c.json({ error: SLACK_UNAVAILABLE }, 503);
    if (conn.status === "needs_reauth") return c.json({ error: SLACK_REJECTED, code: "needs_reauth" }, 409);
    let token: string;
    try {
      token = await openToken(slack.encryptionKey, conn);
    } catch (err) {
      if (!(err instanceof UnreadableCredentialsError)) throw err;
      // Not marked: restoring the right key has to be enough to heal it.
      reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken(conn.provider), code: "credentials_unreadable" }, 409);
    }
    try {
      return c.json(await slackCatalogFor(slack, token).channels());
    } catch (err) {
      if (!(err instanceof SlackApiError)) throw err;
      // Never a 401, which the dashboard reads as its own session ending.
      if (err.status === 401) {
        // Only the token this request used: a reconnect since has sealed a new one.
        await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
        return c.json({ error: SLACK_REJECTED, code: "needs_reauth" }, 409);
      }
      return c.json({ error: err.message }, 502);
    }
  })
  .get("/connections/:id/repos", async (c) => {
    const { integrations } = c.get("deps");
    const conn = await requireModule(c.get("store"), "integrations").getConnection(c.req.param("id"));
    if (!conn) return c.json({ error: "Not found" }, 404);
    const access = await teamAccess(c, conn.teamId, "admin");
    if (access instanceof Response) return access;
    if (conn.provider !== "github") return c.json({ error: "Not found" }, 404);
    if (!integrations.configured(conn.provider)) {
      return c.json({ error: "GitHub is not configured on this deployment" }, 503);
    }
    try {
      const repos = await integrations.githubApp().installationRepos(conn.externalId);
      return c.json(
        repos.map(
          (r): IntegrationRepo => ({ owner: r.owner, name: r.name, fullName: r.fullName, private: r.private }),
        ),
      );
    } catch (err) {
      console.error("[integrations] listing repos failed:", err);
      const message = err instanceof GithubApiError ? err.message : "GitHub request failed";
      return c.json({ error: message }, 502);
    }
  })
  .delete("/connections/:id", async (c) => {
    const integrations = requireModule(c.get("store"), "integrations");
    const conn = await integrations.getConnection(c.req.param("id"));
    if (!conn) return c.json({ error: "Not found" }, 404);
    const access = await teamAccess(c, conn.teamId, "admin");
    if (access instanceof Response) return access;
    // Its webhook first, while there is a token to remove it with.
    if (conn.provider === "jira") await removeJiraWebhook(c.get("deps"), conn);
    if (conn.provider === "gitlab") {
      // Its destinations go with it: take their project webhooks out of
      // GitLab first, while this connection can still reach them.
      const store = c.get("store");
      for (const project of await store.projects.listForTeams([conn.teamId])) {
        const dest = (await integrations.listDestinations(project.id)).find(
          (d) => d.provider === "gitlab" && d.connectionId === conn.id,
        );
        await removeGitlabHook(c.get("deps").integrations.gitlab, integrations, dest);
      }
    }
    // ClickUp's webhooks for this connection's destinations go with it.
    const deps = c.get("deps");
    if (conn.provider === "clickup" && deps.integrations.clickup && conn.status === "active") {
      await removeConnectionWebhooks(deps.integrations.clickup, deps.options.publicUrl, conn);
    }
    // So do Asana's.
    if (conn.provider === "asana" && deps.integrations.asana && conn.status === "active") {
      await removeAsanaWebhooks(deps.integrations.asana, integrations, deps.options.publicUrl, conn);
    }
    // And monday's, one per destination.
    if (conn.provider === "monday" && deps.integrations.monday && conn.status === "active") {
      await removeMondayWebhooks(deps.integrations.monday, deps.store, deps.options.publicUrl, conn);
    }
    // And Basecamp's, one per destination.
    if (conn.provider === "basecamp" && deps.integrations.basecamp && conn.status === "active") {
      await removeBasecampWebhooks(deps.integrations.basecamp, deps.store, deps.options.publicUrl, conn);
    }
    // And Wrike's, one per folder each destination files into.
    if (conn.provider === "wrike" && deps.integrations.wrike && conn.status === "active") {
      await removeWrikeWebhooks(deps.integrations.wrike, deps.store, deps.options.publicUrl, conn);
    }
    // And Teamwork's, two on each destination's project.
    if (conn.provider === "teamwork" && deps.integrations.teamwork && conn.status === "active") {
      await removeTeamworkWebhooks(deps.integrations.teamwork, deps.store, conn);
    }
    await integrations.deleteConnection(conn.id);
    return c.json({ ok: true });
  });
