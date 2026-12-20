import {
  CHAT_TIMEOUT_MS,
  checkChatAddress,
  checkChatUrl,
  defaultSleep,
  hostIs,
  postChat,
  type ChatUrlRule,
} from "../chat/post.ts";
import type { DeliveryResult, Destination, FetchLike } from "../destination.ts";
import { renderTicketAdaptiveCard, teamsMessage, type Ticket } from "../ticket.ts";
import type { HostResolver, WebhookUrlCheck } from "../webhook/webhook.ts";

// Microsoft Teams, through a Workflows webhook: in a channel, "Workflows",
// then the template "Send webhook alerts to a channel", gives a URL that
// posts an Adaptive Card there. (The older Office 365 connector webhooks
// stopped working in May 2026; Workflows is what replaced them.) The URL is
// the only key, so it is kept sealed like a webhook's.

export interface TeamsOptions {
  /** The Workflows URL bugs post to. */
  url: string;
  /** Where feature requests post instead. Absent: `url`. */
  featureUrl?: string;
  /** Lifts the host and address checks (WEBHOOKS_ALLOW_PRIVATE_URLS). */
  allowPrivateUrls?: boolean;
  resolveHost?: HostResolver;
  fetch?: FetchLike;
  /** Per attempt. Default 8 seconds. */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Where Power Automate's HTTP and Teams webhook triggers live: the
 *  environment hosts now, the Logic Apps hosts of flows made before them. */
const TEAMS_DOMAINS = ["powerplatform.com", "logic.azure.com"];

export const TEAMS_URL_ERROR =
  "That isn't a Teams Workflows URL. In the channel, open Workflows, pick \"Send webhook alerts to a channel\", and copy the URL it gives.";

const teamsRule: ChatUrlRule = (url) => (TEAMS_DOMAINS.some((d) => hostIs(url.hostname, d)) ? null : TEAMS_URL_ERROR);

/** Whether a URL can be a Teams Workflows webhook: `checkWebhookUrl`'s
 *  rules, on a Power Automate host. */
export function checkTeamsUrl(raw: string, opts: { allowPrivate?: boolean } = {}): WebhookUrlCheck {
  return checkChatUrl(raw, teamsRule, opts);
}

/** `checkTeamsUrl`, and each address its host resolves to. */
export function checkTeamsAddress(
  raw: string,
  opts: { allowPrivate?: boolean; resolveHost?: HostResolver } = {},
): Promise<WebhookUrlCheck> {
  return checkChatAddress(raw, teamsRule, opts);
}

/**
 * Posts each ticket as one Adaptive Card. Workflows answers 202 and keeps no
 * message id we could link to, so `externalId` is ours and there is no `url`.
 * A 404 or 410 is passed on as is: the workflow was deleted or turned off
 * (it belongs to whoever made it, and goes when they leave), which the
 * backend shows as a URL that needs replacing.
 */
export function teamsMessages(options: TeamsOptions): Destination {
  const fetch = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? CHAT_TIMEOUT_MS;

  return {
    kind: "teams",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      const url = ticket.kind === "feature" && options.featureUrl ? options.featureUrl : options.url;
      const checked = await checkTeamsAddress(url, {
        allowPrivate: options.allowPrivateUrls,
        resolveHost: options.resolveHost,
      });
      if (!checked.ok) return { ok: false, error: checked.error };
      const sent = await postChat(checked.url, teamsMessage(renderTicketAdaptiveCard(ticket)), {
        name: "Microsoft Teams",
        fetch,
        sleep,
        timeoutMs,
      });
      if (!sent.ok) return { ok: false, ...(sent.status !== undefined && { status: sent.status }), error: sent.error };
      return { ok: true, externalId: ticket.test ? `teams_test_${crypto.randomUUID()}` : `teams_${ticket.id}` };
    },
  };
}
