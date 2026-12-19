import {
  checkDiscordAddress,
  checkTeamsAddress,
  discordWebhookInfo,
  type DiscordTarget,
  type WebhookUrlCheck,
} from "@tellfix/integrations";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { openToken, sealToken } from "./tokens.ts";
import { type WebhookSettings, webhookTransport } from "./webhook.ts";

// Microsoft Teams and Discord, by a URL pasted from the channel: a connection
// is one channel's URL, and the one feature requests go to if the admin gave
// another, sealed together with INTEGRATIONS_ENCRYPTION_KEY (each URL is all
// it takes to post in the channel). They ride on the webhook destination's
// settings: the same key, the same address checks, the same pinned fetch.

export type ChatProvider = "teams" | "discord";

/** What a chat connection's credentials open to. */
export interface ChatEndpoint {
  url: string;
  /** Discord's server id, for links to the messages posted. */
  guildId?: string;
  feature?: { url: string; guildId?: string };
}

const CHECK: Record<ChatProvider, typeof checkTeamsAddress> = {
  teams: checkTeamsAddress,
  discord: checkDiscordAddress,
};

/** A new connection for `teamId`, ready for `saveConnection`; or why a URL
 *  can't be one. A Discord URL is looked up first, which proves it works and
 *  gives its name and server. */
export async function newChatConnection(
  settings: WebhookSettings,
  teamId: string,
  provider: ChatProvider,
  input: { url: string; featureUrl?: string },
): Promise<
  { ok: true; connection: Omit<ConnectionRecord, "id" | "createdAt" | "status"> } | { ok: false; error: string }
> {
  const transport = webhookTransport(settings);
  const check = (raw: string): Promise<WebhookUrlCheck> =>
    CHECK[provider](raw, { allowPrivate: settings.allowPrivateUrls, resolveHost: transport.resolveHost });

  const main = await check(input.url);
  if (!main.ok) return main;
  const feature = input.featureUrl?.trim() ? await check(input.featureUrl) : null;
  if (feature && !feature.ok) return { ok: false, error: `Feature requests URL: ${feature.error}` };

  let endpoint: ChatEndpoint;
  let label: string;
  if (provider === "discord") {
    const looked = await discordTarget(main.url, transport.fetch);
    if (!looked.ok) return looked;
    const featureTarget =
      feature?.ok && feature.url !== main.url ? await discordTarget(feature.url, transport.fetch) : null;
    if (featureTarget && !featureTarget.ok) return { ok: false, error: `Feature requests URL: ${featureTarget.error}` };
    endpoint = { ...looked.target, ...(featureTarget?.ok && { feature: featureTarget.target }) };
    label = looked.name ?? "Discord webhook";
  } else {
    endpoint = { url: main.url, ...(feature?.ok && feature.url !== main.url && { feature: { url: feature.url } }) };
    label = teamsLabel(main.url);
  }

  const identity = { teamId, provider, externalId: `${provider}_${crypto.randomUUID()}` };
  return {
    ok: true,
    connection: {
      ...identity,
      label,
      auth: "secret",
      credentials: await sealToken(settings.encryptionKey, identity, JSON.stringify(endpoint)),
    },
  };
}

async function discordTarget(
  url: string,
  fetch: WebhookSettings["fetch"],
): Promise<{ ok: true; target: DiscordTarget; name: string | null } | { ok: false; error: string }> {
  const info = await discordWebhookInfo(url, fetch ? { fetch } : {});
  if (!info.ok) return info;
  return {
    ok: true,
    target: { url, ...(info.webhook.guildId && { guildId: info.webhook.guildId }) },
    name: info.webhook.name,
  };
}

/** The endpoint a chat connection posts to. Throws
 *  `UnreadableCredentialsError` when the key doesn't open it. */
export async function openChatEndpoint(encryptionKey: string, conn: ConnectionRecord): Promise<ChatEndpoint> {
  const raw = await openToken(encryptionKey, conn);
  try {
    const parsed = JSON.parse(raw) as Partial<ChatEndpoint>;
    if (typeof parsed.url === "string") {
      const feature = parsed.feature && typeof parsed.feature.url === "string" ? parsed.feature : undefined;
      return {
        url: parsed.url,
        ...(typeof parsed.guildId === "string" && { guildId: parsed.guildId }),
        ...(feature && {
          feature: { url: feature.url, ...(typeof feature.guildId === "string" && { guildId: feature.guildId }) },
        }),
      };
    }
  } catch {
    // falls through
  }
  throw new UnreadableCredentialsError(`the ${conn.provider} connection's credentials are not an endpoint`);
}

/** What a Teams workflow is called where its URL isn't shown: the end of its
 *  workflow id, which tells two apart and posts nothing (the key is `sig`). */
export function teamsLabel(url: string): string {
  const id = /\/workflows\/([^/]+)/.exec(new URL(url).pathname)?.[1];
  return id && id.length >= 8 ? `Workflow …${id.slice(-4)}` : "Teams workflow";
}
