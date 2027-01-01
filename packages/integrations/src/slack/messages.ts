import {
  errorMessage,
  resolveToken,
  type DeliveryResult,
  type Destination,
  type FetchLike,
  type TokenSource,
} from "../destination.ts";
import { escapeSlack, renderTicketBlocks, type SlackBlock, type Ticket } from "../ticket.ts";
import { slackRequest, str, type SlackRequest } from "./client.ts";

export interface SlackMessagesOptions {
  /** The channel's id (`C0123...`), not its name: a name changes, and Slack
   *  asks for ids. */
  channel: string;
  /** Where feature requests post instead. Default: `channel`. */
  featureChannel?: string;
  /** Include interactive triage controls on posted alerts. Default: `false`,
   *  as they only work once the Slack app has Interactivity turned on. */
  interactiveActions?: boolean;
  /** A bot token (`xoxb-...`) with `chat:write`, and `chat:write.public` to
   *  post in public channels the app hasn't been invited to. */
  token: TokenSource;
  fetch?: FetchLike;
  apiUrl?: string;
  /** Waits out a short rate limit. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

export type SlackWriteResult = { ok: true } | { ok: false; status?: number; error: string };

export interface SlackMessageUpdateOptions {
  channel: string;
  ts: string;
  text: string;
  blocks: SlackBlock[];
  token: TokenSource;
  fetch?: FetchLike;
  apiUrl?: string;
  sleep?: (ms: number) => Promise<void>;
}

export interface SlackThreadReplyOptions {
  channel: string;
  threadTs: string;
  /** Plain text message; escaped for Slack and rendered with `verbatim: true`. */
  text: string;
  token: TokenSource;
  fetch?: FetchLike;
  apiUrl?: string;
  sleep?: (ms: number) => Promise<void>;
}

/** Splits `<channel>/<ts>` stored as a Slack delivery's `externalId`. */
export function parseSlackExternalId(externalId: string | null | undefined): { channel: string; ts: string } | null {
  if (!externalId) return null;
  const slash = externalId.indexOf("/");
  if (slash <= 0 || slash === externalId.length - 1) return null;
  const channel = externalId.slice(0, slash);
  const ts = externalId.slice(slash + 1);
  if (!channel || !ts || ts.includes("/")) return null;
  return { channel, ts };
}

/**
 * Posts one message per ticket. `externalId` is `<channel>/<ts>`, which is
 * what Slack needs to find the message again (to reply in its thread, say),
 * and `url` is its permalink.
 */
export function slackMessages(options: SlackMessagesOptions): Destination {
  return {
    kind: "slack",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      const { text, blocks } = renderTicketBlocks(ticket, {
        interactiveActions: options.interactiveActions === true,
        triageSummary: true,
      });
      const channel = ticket.kind === "feature" ? options.featureChannel || options.channel : options.channel;

      let authorization: string;
      try {
        authorization = `Bearer ${await resolveToken(options.token)}`;
      } catch (err) {
        return { ok: false, error: `token: ${errorMessage(err)}` };
      }
      const call = (method: string, body: Pick<SlackRequest, "json" | "form">) =>
        slackRequest({
          method,
          authorization,
          ...body,
          apiUrl: options.apiUrl,
          fetch: options.fetch,
          sleep: options.sleep,
        });

      // Links in a report are the end-user's page and our own: a preview of
      // each under the message would bury it.
      const post = (list: typeof blocks) =>
        call("chat.postMessage", { json: { channel, text, blocks: list, unfurl_links: false, unfurl_media: false } });
      let posted;
      try {
        posted = await post(blocks);
        // Slack fetches the screenshot itself and refuses the whole message
        // when it can't (a private or expired link). The report matters more
        // than its picture, which "Open in Tellfix" still shows.
        const withoutImage = blocks.filter((b) => b.type !== "image");
        if (!posted.ok && posted.code === "invalid_blocks" && withoutImage.length < blocks.length) {
          posted = await post(withoutImage);
        }
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
      if (!posted.ok) return { ok: false, status: posted.status, error: posted.error };

      const ts = str(posted.body.ts);
      // Slack answers with the id even when it was called with a name.
      const postedIn = str(posted.body.channel) ?? channel;
      if (!ts) return { ok: false, error: "Slack returned an unexpected message body" };

      return { ok: true, externalId: `${postedIn}/${ts}`, url: await permalink(call, postedIn, ts) };
    },
  };
}

/** Updates an existing Slack report alert in place via `chat.update`. */
export async function updateSlackMessage(options: SlackMessageUpdateOptions): Promise<SlackWriteResult> {
  let authorization: string;
  try {
    authorization = `Bearer ${await resolveToken(options.token)}`;
  } catch (err) {
    return { ok: false, error: `token: ${errorMessage(err)}` };
  }
  const update = (list: SlackBlock[]) =>
    slackRequest({
      method: "chat.update",
      authorization,
      json: { channel: options.channel, ts: options.ts, text: options.text, blocks: list },
      apiUrl: options.apiUrl,
      fetch: options.fetch,
      sleep: options.sleep,
    });
  try {
    let res = await update(options.blocks);
    const withoutImage = options.blocks.filter((b) => b.type !== "image");
    if (!res.ok && res.code === "invalid_blocks" && withoutImage.length < options.blocks.length) {
      res = await update(withoutImage);
    }
    return res.ok ? { ok: true } : { ok: false, status: res.status, error: res.error };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** Posts a threaded reply under an existing Slack alert via `chat.postMessage`.
 *  Text is escaped and rendered with `verbatim: true` so `@channel` mentions
 *  can never trigger. */
export async function postSlackThreadReply(options: SlackThreadReplyOptions): Promise<SlackWriteResult> {
  let authorization: string;
  try {
    authorization = `Bearer ${await resolveToken(options.token)}`;
  } catch (err) {
    return { ok: false, error: `token: ${errorMessage(err)}` };
  }
  const escaped = escapeSlack(options.text);
  const blocks: SlackBlock[] = [{ type: "section", text: { type: "mrkdwn", text: escaped, verbatim: true } }];
  try {
    const res = await slackRequest({
      method: "chat.postMessage",
      authorization,
      json: {
        channel: options.channel,
        thread_ts: options.threadTs,
        text: escaped,
        blocks,
        unfurl_links: false,
        unfurl_media: false,
      },
      apiUrl: options.apiUrl,
      fetch: options.fetch,
      sleep: options.sleep,
    });
    return res.ok ? { ok: true } : { ok: false, status: res.status, error: res.error };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * The link to a message. The message is already posted, so this never fails
 * the delivery: a retry would post it a second time. Without a permalink the
 * link opens the channel instead.
 */
async function permalink(
  call: (method: string, body: Pick<SlackRequest, "form">) => ReturnType<typeof slackRequest>,
  channel: string,
  ts: string,
): Promise<string> {
  try {
    const res = await call("chat.getPermalink", { form: { channel, message_ts: ts } });
    const url = res.ok ? str(res.body.permalink) : undefined;
    if (url) return url;
  } catch {
    // The channel link below.
  }
  return `https://slack.com/app_redirect?channel=${encodeURIComponent(channel)}`;
}
