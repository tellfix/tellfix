import {
  checkWebhookAddress,
  type FetchLike,
  newWebhookSecret,
  type HostResolver,
  rollWebhookSecret,
} from "@tellfix/integrations";
import type { WebhookEndpoint } from "@tellfix/shared";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { openToken, sealToken } from "./tokens.ts";
import { pinnedFetch } from "./webhook-fetch.ts";

// The backend's side of webhooks. A connection is one endpoint, made when a
// Team admin pastes its URL: the URL and the signing secret Tellfix made for
// it are sealed together as its credentials (a Zapier or Make URL is itself
// the key to the automation, so it is kept like a token), and its label is
// what members see in its place. Its external id is random, so each URL
// added is its own endpoint with its own secret.

export interface WebhookSettings {
  /** INTEGRATIONS_ENCRYPTION_KEY: seals each endpoint. */
  encryptionKey: string;
  /** Lets an endpoint be http, or a private or local address (WEBHOOKS_ALLOW_PRIVATE_URLS). */
  allowPrivateUrls?: boolean;
  /** Pause an endpoint after this many events in a row failed for good; 0
   *  never does (WEBHOOK_AUTO_PAUSE_AFTER). Default
   *  `DEFAULT_WEBHOOK_AUTO_PAUSE_AFTER`, 20. */
  autoPauseAfter?: number;
  /** Resolves a URL's host so a name pointing at a private address is
   *  refused like the address itself. `dnsResolver` when absent. */
  resolveHost?: HostResolver;
  /** Sends the requests. When absent, `pinnedFetch` on Node, so the address
   *  connected to is one that was checked; the runtime's fetch on Workers. */
  fetch?: FetchLike;
}

/**
 * How a webhook's URL is checked and its requests are sent: what the
 * settings give, else the safe defaults, so an app built from parts gets
 * them as `fromEnv()`'s does. Workers' node:http ignores a custom lookup;
 * its requests leave over the public internet instead (webhook-fetch.ts).
 */
export function webhookTransport(settings: WebhookSettings): { resolveHost: HostResolver; fetch?: FetchLike } {
  const resolveHost = settings.resolveHost ?? dnsResolver;
  const fetch = settings.fetch ?? (settings.allowPrivateUrls || onWorkers() ? undefined : pinnedFetch());
  return fetch ? { resolveHost, fetch } : { resolveHost };
}

function onWorkers(): boolean {
  return globalThis.navigator?.userAgent === "Cloudflare-Workers";
}

/**
 * The host's addresses from the runtime's DNS (node:dns). Loaded on first
 * use, so a runtime without it only loses this check: it throws, and
 * `checkWebhookAddress` lets the URL through as it would with no resolver.
 */
export const dnsResolver: HostResolver = async (hostname) => {
  const { lookup } = await import("node:dns/promises");
  return (await lookup(hostname, { all: true })).map((a) => a.address);
};

/** A new endpoint for `teamId`, ready for `saveConnection`, and its secret;
 *  or why the URL can't be one. */
export async function newEndpoint(
  settings: WebhookSettings,
  teamId: string,
  rawUrl: string,
): Promise<
  | { ok: true; connection: Omit<ConnectionRecord, "id" | "createdAt" | "status">; endpoint: WebhookEndpoint }
  | { ok: false; error: string }
> {
  const checked = await checkWebhookAddress(rawUrl, {
    allowPrivate: settings.allowPrivateUrls,
    resolveHost: webhookTransport(settings).resolveHost,
  });
  if (!checked.ok) return checked;
  const endpoint: WebhookEndpoint = { url: checked.url, secret: newWebhookSecret() };
  const identity = { teamId, provider: "webhook" as const, externalId: `wh_${crypto.randomUUID()}` };
  return {
    ok: true,
    endpoint,
    connection: {
      ...identity,
      label: endpointLabel(checked.url),
      auth: "secret",
      credentials: await sealToken(settings.encryptionKey, identity, JSON.stringify(endpoint)),
    },
  };
}

/** The endpoint a webhook connection sends to, with the secret a roll
 *  replaced while it still signs at `now`. Throws `UnreadableCredentialsError`
 *  when the key doesn't open it. */
export async function openEndpoint(
  encryptionKey: string,
  conn: ConnectionRecord,
  now: Date = new Date(),
): Promise<WebhookEndpoint> {
  const raw = await openToken(encryptionKey, conn);
  let parsed: Partial<WebhookEndpoint> | null = null;
  try {
    parsed = JSON.parse(raw) as Partial<WebhookEndpoint>;
  } catch {
    // falls through
  }
  if (typeof parsed?.url !== "string" || typeof parsed.secret !== "string") {
    throw new UnreadableCredentialsError("the webhook connection's credentials are not an endpoint");
  }
  const endpoint: WebhookEndpoint = { url: parsed.url, secret: parsed.secret };
  const until = typeof parsed.previousSecretUntil === "string" ? new Date(parsed.previousSecretUntil) : null;
  // Once its day is over the old secret is as good as gone: nothing signs
  // with it, and it isn't shown. The next roll overwrites it.
  if (typeof parsed.previousSecret === "string" && until && until > now) {
    endpoint.previousSecret = parsed.previousSecret;
    endpoint.previousSecretUntil = until.toISOString();
  }
  return endpoint;
}

/** The connection with a new signing secret, the current one kept beside it
 *  for a day (`rollWebhookSecret`), ready for `saveConnection`; and the
 *  endpoint as its admins now see it. */
export async function rolledEndpoint(
  encryptionKey: string,
  conn: ConnectionRecord,
  now: Date = new Date(),
): Promise<{ connection: Omit<ConnectionRecord, "id" | "createdAt" | "status">; endpoint: WebhookEndpoint }> {
  const current = await openEndpoint(encryptionKey, conn, now);
  const endpoint: WebhookEndpoint = { url: current.url, ...rollWebhookSecret(current, now) };
  const identity = { teamId: conn.teamId, provider: conn.provider, externalId: conn.externalId };
  return {
    endpoint,
    connection: {
      ...identity,
      label: conn.label,
      auth: conn.auth,
      credentials: await sealToken(encryptionKey, identity, JSON.stringify(endpoint)),
    },
  };
}

/** What a webhook is called where its URL isn't shown: the host, and the
 *  last few characters of a long path to tell two on one host apart. A
 *  Zapier URL's path is what lets anyone post to the Zap, so the rest stays
 *  hidden, and a short path isn't shown at all. */
export function endpointLabel(url: string): string {
  const { host, pathname } = new URL(url);
  let path = pathname;
  while (path.endsWith("/")) path = path.slice(0, -1);
  return path.length >= LABEL_PATH_MIN ? `${host}/…${path.slice(-4)}` : host;
}

/** A path at least this long still has 12 characters hidden after its last 4 show. */
const LABEL_PATH_MIN = 16;
