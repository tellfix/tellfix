import {
  CHAT_TIMEOUT_MS,
  checkChatAddress,
  checkChatUrl,
  defaultSleep,
  hostIs,
  postChat,
  type ChatUrlRule,
} from "../chat/post.ts";
import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { renderTicketDiscordEmbed, type Ticket } from "../ticket.ts";
import type { HostResolver, WebhookUrlCheck } from "../webhook/webhook.ts";

// Discord, through a channel webhook: Server Settings (or the channel's
// settings), Integrations, Webhooks, New Webhook, Copy Webhook URL. The URL
// carries the webhook's token, so it is kept sealed like a webhook's.

export interface DiscordTarget {
  url: string;
  /** The server the webhook's channel is in, for links to the message.
   *  Absent: the delivery has no link. */
  guildId?: string;
}

export interface DiscordOptions extends DiscordTarget {
  /** Where feature requests post instead. Absent: the same webhook. */
  feature?: DiscordTarget;
  /** Lifts the host and address checks (WEBHOOKS_ALLOW_PRIVATE_URLS). */
  allowPrivateUrls?: boolean;
  resolveHost?: HostResolver;
  fetch?: FetchLike;
  /** Per attempt. Default 8 seconds. */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** The picture beside each message. Default: none, so Discord shows its own. */
  avatarUrl?: string;
}

const DISCORD_HOSTS = ["discord.com", "discordapp.com"];
const DISCORD_PATH = /^\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/;

export const DISCORD_URL_ERROR =
  "That isn't a Discord webhook URL. In the channel's settings, open Integrations, then Webhooks, and copy the webhook's URL.";

const discordRule: ChatUrlRule = (url) =>
  DISCORD_HOSTS.some((d) => hostIs(url.hostname, d)) && DISCORD_PATH.test(url.pathname) ? null : DISCORD_URL_ERROR;

/** Whether a URL can be a Discord webhook: `checkWebhookUrl`'s rules, on
 *  discord.com, at /api/webhooks/{id}/{token}. */
export function checkDiscordUrl(raw: string, opts: { allowPrivate?: boolean } = {}): WebhookUrlCheck {
  return checkChatUrl(raw, discordRule, opts);
}

/** `checkDiscordUrl`, and each address its host resolves to. */
export function checkDiscordAddress(
  raw: string,
  opts: { allowPrivate?: boolean; resolveHost?: HostResolver } = {},
): Promise<WebhookUrlCheck> {
  return checkChatAddress(raw, discordRule, opts);
}

/** Discord's error code for a post to a forum channel without a thread. */
const NEEDS_THREAD = 220001;
const THREAD_NAME_MAX = 100;

/**
 * Posts each ticket as one embed, as "Tellfix", and waits for the message so
 * the delivery can link to it. Mentions are never parsed: whatever an
 * end-user typed, nobody is pinged. In a forum channel each report starts its
 * own post, named after it. A 404 (the webhook was deleted) or 401 (its token
 * changed) is passed on as is, which the backend shows as a URL that needs
 * replacing; a 429 is waited out once when the wait is short.
 */
export function discordMessages(options: DiscordOptions): Destination {
  const fetch = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? CHAT_TIMEOUT_MS;

  return {
    kind: "discord",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      const target = ticket.kind === "feature" && options.feature ? options.feature : options;
      const checked = await checkDiscordAddress(target.url, {
        allowPrivate: options.allowPrivateUrls,
        resolveHost: options.resolveHost,
      });
      if (!checked.ok) return { ok: false, error: checked.error };
      const url = new URL(checked.url);
      url.searchParams.set("wait", "true");

      const embed = renderTicketDiscordEmbed(ticket);
      const body = {
        username: "Tellfix",
        ...(options.avatarUrl && { avatar_url: options.avatarUrl }),
        embeds: [embed],
        allowed_mentions: { parse: [] },
      };
      const post = { name: "Discord", fetch, sleep, timeoutMs };
      let sent = await postChat(url.toString(), body, post);
      if (!sent.ok && sent.status === 400 && needsThread(sent.text)) {
        const threadName = embed.title.replace(/\\(.)/g, "$1").slice(0, THREAD_NAME_MAX) || "Report";
        sent = await postChat(url.toString(), { ...body, thread_name: threadName }, post);
      }
      if (!sent.ok) return { ok: false, ...(sent.status !== undefined && { status: sent.status }), error: sent.error };

      let message: { id?: unknown; channel_id?: unknown };
      try {
        message = JSON.parse(sent.text) as typeof message;
      } catch (err) {
        return { ok: false, status: sent.status, error: `Discord's answer wasn't a message: ${errorMessage(err)}` };
      }
      if (typeof message.id !== "string")
        return { ok: false, status: sent.status, error: "Discord didn't say what it posted" };
      const channel = typeof message.channel_id === "string" ? message.channel_id : null;
      return {
        ok: true,
        externalId: message.id,
        ...(target.guildId &&
          channel && { url: `https://discord.com/channels/${target.guildId}/${channel}/${message.id}` }),
      };
    },
  };
}

function needsThread(text: string | undefined): boolean {
  try {
    const parsed = JSON.parse(text ?? "") as { code?: unknown; message?: unknown };
    return (
      parsed.code === NEEDS_THREAD || (typeof parsed.message === "string" && parsed.message.includes("thread_name"))
    );
  } catch {
    return false;
  }
}

/** A Discord webhook as its own URL describes it. */
export interface DiscordWebhookInfo {
  id: string;
  /** What it was named in Discord ("Captain Hook" until renamed). */
  name: string | null;
  guildId: string | null;
  channelId: string | null;
}

/**
 * Looks a webhook up by its URL (no other key needed), to show its name and
 * link to the messages it posts. `gone` when Discord doesn't know it: the
 * webhook was deleted, or its token was reset.
 */
export async function discordWebhookInfo(
  url: string,
  opts: { fetch?: FetchLike; timeoutMs?: number } = {},
): Promise<{ ok: true; webhook: DiscordWebhookInfo } | { ok: false; gone: boolean; error: string }> {
  const fetch = opts.fetch ?? globalThis.fetch;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "user-agent": "Tellfix (+https://tellfix.app)" },
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? CHAT_TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, gone: false, error: `Couldn't reach Discord: ${errorMessage(err)}` };
  }
  const text = await res.text().catch(() => "");
  if (res.status === 401 || res.status === 404) {
    return {
      ok: false,
      gone: true,
      error: "Discord doesn't know this webhook: it was deleted, or its URL was reset. Copy its URL again.",
    };
  }
  if (!res.ok) return { ok: false, gone: false, error: `Discord answered HTTP ${res.status}` };
  try {
    const hook = JSON.parse(text) as { id?: unknown; name?: unknown; guild_id?: unknown; channel_id?: unknown };
    if (typeof hook.id !== "string") throw new Error("no id");
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    return {
      ok: true,
      webhook: { id: hook.id, name: str(hook.name), guildId: str(hook.guild_id), channelId: str(hook.channel_id) },
    };
  } catch {
    return { ok: false, gone: false, error: "Discord's answer wasn't a webhook" };
  }
}
