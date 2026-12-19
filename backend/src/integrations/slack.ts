import {
  slack,
  slackApp,
  SlackApiError,
  type SlackApp,
  type SlackCatalog,
  type SlackChannelInfo,
  type SlackMessagesOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, SlackDestinationConfig } from "@tellfix/shared";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { openToken, reportUnreadableToken, unreadableToken } from "./tokens.ts";

// The backend's side of Slack: our Slack app's settings, a connection's bot
// token (sealed at rest, like an Azure DevOps token), and a stored
// destination turned into what @tellfix/integrations sends. A
// connection is one workspace per Team, made by installing the app with
// OAuth; its external id is Slack's team id.

/** A Slack app of your own. */
export interface SlackSettings {
  clientId: string;
  clientSecret: string;
  /** Verifies /webhooks/slack. Without it every event is refused, and an
   *  uninstall is only noticed when the next report fails. */
  signingSecret?: string;
  /** Seals stored bot tokens: 32 bytes, base64 (`openssl rand -base64 32`).
   *  Changing it makes every stored token unreadable. */
  encryptionKey: string;
  /** Slack itself (https://slack.com) unless set, e.g. to the local fake. */
  url?: string;
}

const SLACK_URL = "https://slack.com";

/** Where Slack sends the browser back after someone approves the app. One of
 *  the Slack app's Redirect URLs has to be this, or a parent of it. */
function slackRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/slack/callback`;
}

export function slackAppFor(settings: SlackSettings, publicUrl: string): SlackApp {
  const url = settings.url ?? SLACK_URL;
  return slackApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: slackRedirectUri(publicUrl),
    authorizeUrl: `${url}/oauth/v2/authorize`,
    apiUrl: `${url}/api`,
  });
}

export function slackCatalogFor(settings: SlackSettings, token: string): SlackCatalog {
  return slack({ token, apiUrl: `${settings.url ?? SLACK_URL}/api` });
}

/** A stored destination as the options `slackMessages()` takes. */
export function messagesOptions(
  settings: SlackSettings,
  config: SlackDestinationConfig,
  token: string,
): SlackMessagesOptions {
  return {
    channel: config.channel.id,
    ...(config.featureChannel && { featureChannel: config.featureChannel.id }),
    token,
    apiUrl: `${settings.url ?? SLACK_URL}/api`,
  };
}

type PreparedSlackDestination =
  | { ok: true; config: SlackDestinationConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 422 | 502; error: string };

/**
 * The channels the dashboard picked, by id, as a destination to save: each
 * one looked up in Slack for its name and to prove a report can post there.
 * `rejected`: Slack no longer accepts the token. `unreadable`: the stored
 * token can't be opened (`unreadableToken()`).
 */
export async function prepareSlackDestination(
  settings: SlackSettings,
  conn: ConnectionRecord,
  input: DestinationInputs["slack"],
): Promise<PreparedSlackDestination> {
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(conn, err);
    return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
  }
  const catalog = slackCatalogFor(settings, token);
  // The same channel for both is the same as naming none for feature requests.
  const featureId = input.featureChannelId === input.channelId ? undefined : input.featureChannelId;
  try {
    const channel = await postable(catalog, input.channelId);
    if (typeof channel === "string") return { ok: false, rejected: false, status: 422, error: channel };
    const feature = featureId === undefined ? undefined : await postable(catalog, featureId);
    if (typeof feature === "string") return { ok: false, rejected: false, status: 422, error: feature };
    return {
      ok: true,
      config: {
        channel: { id: channel.id, name: channel.name },
        ...(feature && { featureChannel: { id: feature.id, name: feature.name } }),
      },
    };
  } catch (err) {
    if (!(err instanceof SlackApiError)) throw err;
    // A channel that isn't there, or a workspace whose setup forbids the
    // lookup (a missing scope, an archived channel), is the admin's to fix:
    // 422. Slack failing or rate limiting is a 502.
    const theirs = err.status === 403 || err.status === 404 || err.status === 410;
    return { ok: false, rejected: err.status === 401, status: theirs ? 422 : 502, error: err.message };
  }
}

/** The channel when a report can post there, else why it can't. A public
 *  channel takes posts from the app whether or not it is a member
 *  (`chat:write.public`); a private one only shows up at all once it is. */
async function postable(catalog: SlackCatalog, id: string): Promise<SlackChannelInfo | string> {
  const channel = await catalog.channel(id);
  if (channel.archived) return `#${channel.name} is archived. Pick another channel, or unarchive it in Slack.`;
  if (channel.private && !channel.member) {
    return `Tellfix isn't in #${channel.name}. Invite it to the channel in Slack, then save again.`;
  }
  return channel;
}
