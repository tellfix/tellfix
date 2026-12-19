import {
  SHORTCUT_API_URL,
  SHORTCUT_APP_URL,
  shortcut,
  ShortcutApiError,
  type ShortcutCatalog,
  type ShortcutStoriesOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, ShortcutDestinationConfig, ShortcutWebhookSetup } from "@tellfix/shared";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { openToken, reportUnreadableToken, sealToken, unreadableToken } from "./tokens.ts";

// The backend's side of Shortcut. A connection is one workspace per Team,
// made when a Team admin pastes an API token (Shortcut has no OAuth apps).
// Its external id is the workspace's id and its label the workspace's name.
// Sealed together as its credentials: the token, the workspace's URL slug
// (story links are made from it), and the secret its outgoing webhook signs
// events with. The webhook goes to /webhooks/shortcut/<connection id>, so
// the route knows which secret to check before it reads anything else.

export interface ShortcutSettings {
  /** INTEGRATIONS_ENCRYPTION_KEY: seals each workspace's token. */
  encryptionKey: string;
  /** Shortcut itself unless set, e.g. to the local fake, which serves the
   *  API and the story pages from one address. */
  url?: string;
}

/** What a connection keeps sealed. */
export interface ShortcutCredentials {
  token: string;
  /** The workspace's URL slug, as when the token was pasted. */
  slug: string;
  /** Slugs the workspace had at earlier pastes, newest first: stories filed
   *  then were stored with links under them, and a webhook finds them so. */
  pastSlugs: string[];
  /** Signs the workspace's outgoing webhook events to Tellfix. */
  webhookSecret: string;
  /** Whether Tellfix added the webhook in Shortcut with the token. When not,
   *  a workspace admin adds it by hand, and the dashboard shows how. */
  webhookRegistered: boolean;
}

export function apiUrlOf(settings: ShortcutSettings): string {
  return settings.url ?? SHORTCUT_API_URL;
}

export function appUrlOf(settings: ShortcutSettings): string {
  return settings.url ?? SHORTCUT_APP_URL;
}

export function shortcutCatalogFor(settings: ShortcutSettings, token: string): ShortcutCatalog {
  return shortcut({ token, apiUrl: apiUrlOf(settings) });
}

/** Where a connection's workspace sends story events. */
export function shortcutWebhookUrl(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/webhooks/shortcut/${encodeURIComponent(connectionId)}`;
}

/** A new signing secret: 32 random bytes as hex. */
export function newShortcutSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;

export function sealShortcut(
  settings: ShortcutSettings,
  conn: ConnectionIdentity,
  credentials: ShortcutCredentials,
): ReturnType<typeof sealToken> {
  return sealToken(settings.encryptionKey, conn, JSON.stringify(credentials));
}

/** A connection's credentials. Throws `UnreadableCredentialsError` when the
 *  key doesn't open them. */
export async function openShortcut(settings: ShortcutSettings, conn: ConnectionRecord): Promise<ShortcutCredentials> {
  const raw = await openToken(settings.encryptionKey, conn);
  try {
    const parsed = JSON.parse(raw) as Partial<ShortcutCredentials>;
    if (
      typeof parsed.token === "string" &&
      typeof parsed.slug === "string" &&
      typeof parsed.webhookSecret === "string"
    ) {
      return {
        token: parsed.token,
        slug: parsed.slug,
        pastSlugs: Array.isArray(parsed.pastSlugs)
          ? parsed.pastSlugs.filter((x): x is string => typeof x === "string")
          : [],
        webhookSecret: parsed.webhookSecret,
        webhookRegistered: parsed.webhookRegistered === true,
      };
    }
  } catch {
    // falls through
  }
  throw new UnreadableCredentialsError("the Shortcut connection's credentials are not a token");
}

/** The webhook a connection's workspace needs, as its admins are shown it. */
export function webhookSetup(
  publicUrl: string,
  conn: ConnectionRecord,
  creds: ShortcutCredentials,
): ShortcutWebhookSetup {
  return {
    url: shortcutWebhookUrl(publicUrl, conn.id),
    secret: creds.webhookSecret,
    registered: creds.webhookRegistered,
  };
}

/** A stored destination as the options `shortcutStories()` takes. */
export function storiesOptions(
  settings: ShortcutSettings,
  config: ShortcutDestinationConfig,
  creds: ShortcutCredentials,
): ShortcutStoriesOptions {
  return {
    token: creds.token,
    workspaceSlug: creds.slug,
    workflowStateId: config.state.id,
    ...(config.group && { groupId: config.group.id }),
    labels: config.labels,
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

export type PreparedShortcutDestination =
  | { ok: true; config: ShortcutDestinationConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 422 | 502; error: string };

/**
 * What the dashboard picked, by id, as a destination to save: each one
 * looked up in Shortcut for its name, the states checked to be the
 * workflow's and the done state a done one. `rejected`: Shortcut no longer
 * accepts the token. `unreadable`: the stored token can't be opened.
 */
export async function prepareShortcutDestination(
  settings: ShortcutSettings,
  conn: ConnectionRecord,
  input: DestinationInputs["shortcut"],
): Promise<PreparedShortcutDestination> {
  let creds: ShortcutCredentials;
  try {
    creds = await openShortcut(settings, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(conn, err);
    return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
  }
  const catalog = shortcutCatalogFor(settings, creds.token);
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    const workflow = await catalog.workflow(input.workflowId);
    const state = workflow.states.find((s) => s.id === input.stateId);
    const doneState = workflow.states.find((s) => s.id === input.doneStateId);
    if (!state) return invalid(`That state isn't in the ${workflow.name} workflow any more. Pick another.`);
    if (!doneState) return invalid(`That done state isn't in the ${workflow.name} workflow any more. Pick another.`);
    if (doneState.type !== "done") return invalid(`${doneState.name} isn't a done state. Pick one of type Done.`);
    if (state.type === "done") return invalid(`New stories can't start in ${state.name}, a done state. Pick another.`);
    let group: ShortcutDestinationConfig["group"];
    if (input.groupId) {
      const found = (await catalog.groups()).find((g) => g.id === input.groupId);
      if (!found) return invalid("That team isn't in Shortcut any more, or is archived. Pick another.");
      // A team that names no workflows takes any.
      if (found.workflowIds.length > 0 && !found.workflowIds.includes(workflow.id)) {
        return invalid(`${found.name} doesn't use the ${workflow.name} workflow. Pick another team, or no team.`);
      }
      group = { id: found.id, name: found.name };
    }
    const labels = [...new Set(input.labels.map((l) => l.trim()).filter(Boolean))];
    return {
      ok: true,
      config: {
        workflow: { id: workflow.id, name: workflow.name },
        state: { id: state.id, name: state.name },
        doneState: { id: doneState.id, name: doneState.name },
        ...(group && { group }),
        labels,
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof ShortcutApiError)) throw err;
    if (err.status === 404) return invalid("That workflow isn't in Shortcut any more. Pick another.");
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}
