import {
  INTERCOM_API_URL,
  INTERCOM_APP_URL,
  IntercomApiError,
  intercom,
  intercomApp,
  type IntercomApp,
  type IntercomCatalog,
  type IntercomConversationsOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, IntercomDestinationConfig } from "@tellfix/shared";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, ProjectRecord } from "../store/types.ts";
import { openToken, unreadableDestination, type PreparedDestination } from "./tokens.ts";

// The backend's side of Intercom: our public app's settings, a connection's
// token (sealed at rest, like ClickUp's: Intercom's don't expire), and a
// stored destination turned into what @tellfix/integrations sends. A
// connection is one Intercom workspace per Team, installed by one of its
// teammates; its external id is the workspace's app id (`id_code`), which
// every webhook notification names.
//
// Status comes back through the app's webhooks, which Intercom sends for
// every workspace the app is installed in to the one address set on the app
// in the Developer Hub, /webhooks/intercom, signed with the client secret.
// So there is nothing to make or remove per destination.
//
// Only workspaces hosted in Intercom's US region are supported: EU and
// Australian workspaces have their own API address (api.eu.intercom.io,
// api.au.intercom.io), and a token for one of them is refused here (a 401
// when the install is checked, so it never connects).

/** An Intercom app of your own. */
export interface IntercomSettings {
  /** While Intercom reviews the app, only this Tellfix team can install it. */
  reviewTeamId?: string;
  clientId: string;
  /** Also what Intercom signs webhook notifications with. */
  clientSecret: string;
  /** Seals stored tokens: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** app.intercom.com and api.intercom.io unless set, e.g. to the local
   *  fake, which serves the sign-in page, the API and the conversation pages
   *  from one address. */
  url?: string;
}

export function canInstallIntercom(settings: IntercomSettings | null, teamId: string): boolean {
  return settings !== null && (settings.reviewTeamId === undefined || settings.reviewTeamId === teamId);
}

export function apiUrlOf(settings: IntercomSettings): string {
  return settings.url ?? INTERCOM_API_URL;
}

export function appUrlOf(settings: IntercomSettings): string {
  return settings.url ?? INTERCOM_APP_URL;
}

/** Where Intercom sends the browser back after someone installs the app:
 *  the app's redirect URL has to be this. */
export function intercomRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/intercom/callback`;
}

export function intercomAppFor(settings: IntercomSettings, publicUrl: string): IntercomApp {
  return intercomApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: intercomRedirectUri(publicUrl),
    appUrl: appUrlOf(settings),
    apiUrl: apiUrlOf(settings),
  });
}

export function intercomCatalogFor(settings: IntercomSettings, token: string): IntercomCatalog {
  return intercom({ token, apiUrl: apiUrlOf(settings) });
}

/** What a project says about emailing the people who report to it. */
export type ReporterEmails = Pick<ProjectRecord, "sendReceiptEmail" | "sendResolutionEmail">;

/** A stored destination as the options `intercomConversations()` takes. The
 *  lead gets the reporter's email (and so Intercom's auto-replies and
 *  teammates' answers) only when the project already emails its reporters,
 *  a receipt or a resolution email: nothing proves the address `identify()`
 *  gave is the sender's, and that opt-in is where a project accepts it. */
export function conversationsOptions(
  settings: IntercomSettings,
  config: IntercomDestinationConfig,
  token: string,
  project?: ReporterEmails | null,
): IntercomConversationsOptions {
  return {
    token,
    emailLead: !!project && (project.sendReceiptEmail || project.sendResolutionEmail),
    workspaceId: config.workspace.id,
    adminId: config.admin.id,
    ...(config.team && { teamId: config.team.id }),
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

export type PreparedIntercomDestination = PreparedDestination<IntercomDestinationConfig>;

/**
 * What the dashboard picked, by id, as a destination to save: who the token
 * is now (the admin notes and status changes come from) and in which
 * workspace, checked to be the connection's, and the team looked up for its
 * name. `rejected`: Intercom no longer accepts the token (the app was
 * uninstalled). `unreadable`: the stored token can't be opened.
 */
export async function prepareIntercomDestination(
  settings: IntercomSettings,
  conn: ConnectionRecord,
  input: DestinationInputs["intercom"],
): Promise<PreparedIntercomDestination> {
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    return unreadableDestination(conn, err);
  }
  const catalog = intercomCatalogFor(settings, token);
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    const me = await catalog.me();
    if (me.workspace.id !== conn.externalId)
      return invalid("The token is for another Intercom workspace now. Connect Intercom again.");
    const team = input.teamId ? (await catalog.teams()).find((t) => t.id === input.teamId) : undefined;
    if (input.teamId && !team) return invalid(`That team isn't in ${me.workspace.name} any more. Pick another.`);
    return {
      ok: true,
      config: {
        workspace: me.workspace,
        admin: me.admin,
        ...(team && { team }),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof IntercomApiError)) throw err;
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}
