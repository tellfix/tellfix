import type { SlackChannel } from "@tellfix/shared";

import { resolveToken, type FetchLike, type TokenSource } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { SlackApiError, slackCall, str } from "./client.ts";

export interface SlackCatalogOptions {
  /** A bot token with `channels:read`, and `groups:read` for private channels. */
  token: TokenSource;
  apiUrl?: string;
  fetch?: FetchLike;
  /** Waits out a short rate limit. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** One channel, looked up by id. */
export interface SlackChannelInfo extends SlackChannel {
  archived: boolean;
}

/** Lookups for setting a destination up. These throw `SlackApiError`. */
export interface SlackCatalog {
  /**
   * Channels the app can post to, by name: every public channel, and the
   * private ones it has been invited to. Archived ones are left out. Stops
   * after 3,000, which is where Slack's rate limit for listing is; past that,
   * look one up with `channel(id)`.
   */
  channels(): Promise<SlackChannel[]>;
  /** One channel by id. A private channel the app isn't in is a 404
   *  (`channel_not_found`): Slack doesn't say it exists. */
  channel(id: string): Promise<SlackChannelInfo>;
}

/** Slack's advice for a page of channels. */
const PAGE_SIZE = 200;
/** `conversations.list` is allowed about 20 calls a minute. */
const MAX_PAGES = 15;

export function slack(options: SlackCatalogOptions): SlackCatalog {
  const call = async (method: string, form: Record<string, string>) =>
    slackCall({
      method,
      authorization: `Bearer ${await resolveToken(options.token)}`,
      form,
      apiUrl: options.apiUrl,
      fetch: options.fetch,
      sleep: options.sleep,
    });

  return {
    async channels() {
      const found: SlackChannel[] = [];
      let cursor = "";
      for (let page = 0; page < MAX_PAGES; page++) {
        const body = await call("conversations.list", {
          types: "public_channel,private_channel",
          exclude_archived: "true",
          limit: String(PAGE_SIZE),
          ...(cursor && { cursor }),
        });
        const rows = Array.isArray(body.channels) ? body.channels : [];
        for (const row of rows) {
          const channel = channelOf(row);
          if (channel && !channel.archived) found.push(listed(channel));
        }
        cursor = (isRecord(body.response_metadata) && str(body.response_metadata.next_cursor)) || "";
        if (!cursor) break;
      }
      return found.sort((a, b) => a.name.localeCompare(b.name));
    },
    async channel(id) {
      const body = await call("conversations.info", { channel: id });
      const channel = channelOf(body.channel);
      if (!channel) throw new SlackApiError(502, "unexpected_body", "Slack returned an unexpected channel body");
      return channel;
    },
  };
}

function channelOf(row: unknown): SlackChannelInfo | null {
  if (!isRecord(row)) return null;
  const id = str(row.id);
  const name = str(row.name);
  if (!id || !name) return null;
  return {
    id,
    name,
    private: row.is_private === true,
    member: row.is_member === true,
    archived: row.is_archived === true,
  };
}

function listed({ archived: _archived, ...channel }: SlackChannelInfo): SlackChannel {
  return channel;
}
