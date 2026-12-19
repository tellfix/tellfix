import { createHmac, timingSafeEqual } from "node:crypto";

import { openCredentials, sealCredentials, type SealedCredentials } from "../store/credentials.ts";

// The parts of Shopify's app platform the Shopify routes (routes/shopify.ts)
// lean on, each small enough to test on its own: the shop name check, the two
// HMACs Shopify signs requests with, the session tokens App Bridge hands the
// embedded admin page, and the Admin API grant (OAuth's access token, which
// expires, and the refresh token that renews it).
//
// Everything is keyed on the app's credentials from the Partner Dashboard:
// SHOPIFY_API_KEY (the client id) and SHOPIFY_API_SECRET.

export interface ShopifyOptions {
  /** The app's client id (SHOPIFY_API_KEY). */
  apiKey: string;
  /** The app's client secret (SHOPIFY_API_SECRET). Signs every webhook,
   *  OAuth redirect and session token. */
  apiSecret: string;
  /** Seals each shop's Admin API grant (INTEGRATIONS_ENCRYPTION_KEY). */
  encryptionKey: string;
  /** Access scopes asked for at install, comma-separated. The app needs
   *  none: it writes only its own metafield and reads the shop's domain. */
  scopes?: string;
}

/** The Admin API version the routes call; also in shopify.app.toml. */
export const ADMIN_API_VERSION = "2026-10";

/** The handle of the app embed block: its file name in
 *  integrations/shopify/extensions/tellfix-embed/blocks/. */
export const EMBED_HANDLE = "tellfix";

/** Where the app keeps the project key, on its own installation: an
 *  app-data metafield the embed block reads as
 *  `app.metafields.tellfix.project_key`. */
export const KEY_METAFIELD = { namespace: "tellfix", key: "project_key" } as const;

// Shopify's own pattern for a shop's permanent host: a letter or digit, then
// letters, digits and hyphens, then .myshopify.com, and nothing after it.
const SHOP_HOST = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** The shop's permanent `*.myshopify.com` host, lower-cased, or null when
 *  `value` is anything else: a custom domain, a URL, a path. Every shop name
 *  that arrives in a request goes through here before it reaches a URL. */
export function shopHost(value: string | null | undefined): string | null {
  const host = value?.trim().toLowerCase() ?? "";
  return host.length <= 255 && SHOP_HOST.test(host) ? host : null;
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Whether a request's query string carries a valid `hmac`: what Shopify
 * signs the app URL and the OAuth redirect with. The message is every other
 * parameter as `key=value`, sorted and joined with `&`; the HMAC-SHA256 is
 * hex. `signature` (an older scheme's field) is left out as well.
 */
export function verifyQueryHmac(query: URLSearchParams, secret: string): boolean {
  const given = query.get("hmac");
  if (!given || !/^[0-9a-f]{64}$/i.test(given)) return false;
  const message = [...query.entries()]
    .filter(([key]) => key !== "hmac" && key !== "signature")
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join("&");
  const expected = createHmac("sha256", secret).update(message).digest();
  return sameBytes(Buffer.from(given, "hex"), expected);
}

/** Signs a query the way Shopify does, for tests and the fake. */
export function signQuery(params: Record<string, string>, secret: string): URLSearchParams {
  const query = new URLSearchParams(params);
  const message = [...query.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join("&");
  query.set("hmac", createHmac("sha256", secret).update(message).digest("hex"));
  return query;
}

/** Whether a webhook's `X-Shopify-Hmac-Sha256` header is the base64
 *  HMAC-SHA256 of its raw body. */
export function verifyWebhookHmac(rawBody: string, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  return sameBytes(Buffer.from(header, "base64"), expected);
}

/** The header Shopify would send with this body. */
export function webhookHmac(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

/** Session tokens live a minute; this much clock difference is forgiven. */
const CLOCK_SKEW_S = 10;

export interface SessionToken {
  /** The shop it was issued in. */
  shop: string;
  /** The Shopify staff member using the admin, by id. */
  userId: string | null;
}

function decodePart(part: string): unknown {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * The shop a session token from App Bridge (`shopify.idToken()`) speaks for,
 * or null when it is not one of ours: an HS256 JWT signed with the app's
 * secret, for the app's client id, issued by and for one shop, and current.
 */
export function verifySessionToken(
  token: string,
  { apiKey, apiSecret }: Pick<ShopifyOptions, "apiKey" | "apiSecret">,
  now = Date.now(),
): SessionToken | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  const head = decodePart(header) as { alg?: unknown } | null;
  if (head?.alg !== "HS256") return null;
  const expected = createHmac("sha256", apiSecret).update(`${header}.${payload}`).digest();
  if (!sameBytes(Buffer.from(signature, "base64url"), expected)) return null;

  const claims = decodePart(payload) as Record<string, unknown> | null;
  if (!claims) return null;
  const seconds = now / 1000;
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < seconds) return null;
  if (typeof claims.nbf !== "number" || claims.nbf - CLOCK_SKEW_S > seconds) return null;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(apiKey)) return null;

  // dest is the shop's origin; iss is its admin, on the same host.
  if (typeof claims.dest !== "string" || typeof claims.iss !== "string") return null;
  let dest: URL;
  let iss: URL;
  try {
    dest = new URL(claims.dest);
    iss = new URL(claims.iss);
  } catch {
    return null;
  }
  const shop = shopHost(dest.host);
  if (!shop || dest.protocol !== "https:" || iss.protocol !== "https:" || iss.host !== dest.host) return null;
  if (iss.pathname !== "/admin") return null;
  return { shop, userId: typeof claims.sub === "string" ? claims.sub : null };
}

/** A session token as App Bridge would issue one, for tests and the fake. */
export function signSessionToken(
  { shop, apiKey, apiSecret }: { shop: string; apiKey: string; apiSecret: string },
  over: Record<string, unknown> = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = enc({ alg: "HS256", typ: "JWT" });
  const payload = enc({
    iss: `https://${shop}/admin`,
    dest: `https://${shop}`,
    aud: apiKey,
    sub: "1",
    exp: now + 60,
    nbf: now,
    iat: now,
    jti: crypto.randomUUID(),
    sid: crypto.randomUUID(),
    ...over,
  });
  const signature = createHmac("sha256", apiSecret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** A shop's Admin API grant, as kept (sealed) between requests. Offline
 *  access tokens expire; the refresh token gets a new one. */
export interface AdminGrant {
  accessToken: string;
  /** Epoch milliseconds; null for a token that does not expire. */
  expiresAt: number | null;
  refreshToken: string | null;
  refreshExpiresAt: number | null;
  scopes: string;
}

/** Renew an access token this long before Shopify says it expires. */
const EXPIRY_MARGIN_MS = 60_000;

const grantContext = (shop: string) => `shopify:${shop}`;

export function sealGrant(key: string, shop: string, grant: AdminGrant): Promise<SealedCredentials> {
  return sealCredentials(JSON.stringify(grant), { key, context: grantContext(shop) });
}

export async function openGrant(key: string, shop: string, sealed: SealedCredentials): Promise<AdminGrant> {
  return JSON.parse(await openCredentials(sealed, { key, context: grantContext(shop) })) as AdminGrant;
}

/** Shopify refused or failed a call; `status` is its HTTP status. */
export class ShopifyApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ShopifyApiError";
    this.status = status;
  }
}

interface TokenResponse {
  access_token?: unknown;
  scope?: unknown;
  expires_in?: unknown;
  refresh_token?: unknown;
  refresh_token_expires_in?: unknown;
}

function toGrant(body: TokenResponse, now: number): AdminGrant {
  if (typeof body.access_token !== "string" || body.access_token === "") {
    throw new ShopifyApiError("Shopify sent no access token", 502);
  }
  const seconds = (value: unknown) => (typeof value === "number" && value > 0 ? now + value * 1000 : null);
  return {
    accessToken: body.access_token,
    expiresAt: seconds(body.expires_in),
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
    refreshExpiresAt: seconds(body.refresh_token_expires_in),
    scopes: typeof body.scope === "string" ? body.scope : "",
  };
}

async function tokenRequest(shop: string, body: Record<string, string | number>): Promise<AdminGrant> {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new ShopifyApiError(`Shopify refused the token request (${res.status})`, res.status);
  return toGrant((await res.json()) as TokenResponse, Date.now());
}

/** Trades the code from the OAuth redirect for an expiring offline grant. */
export function exchangeCode(shop: string, code: string, opts: ShopifyOptions): Promise<AdminGrant> {
  return tokenRequest(shop, { client_id: opts.apiKey, client_secret: opts.apiSecret, code, expiring: 1 });
}

/** The grant itself while its access token is good, else a renewed one;
 *  `renewed` says which, so the caller can save it. */
export async function freshGrant(
  shop: string,
  grant: AdminGrant,
  opts: ShopifyOptions,
  now = Date.now(),
): Promise<{ grant: AdminGrant; renewed: boolean }> {
  if (grant.expiresAt === null || grant.expiresAt - EXPIRY_MARGIN_MS > now) return { grant, renewed: false };
  if (!grant.refreshToken || (grant.refreshExpiresAt !== null && grant.refreshExpiresAt <= now)) {
    throw new ShopifyApiError("The shop's access has expired: open the app again to renew it", 401);
  }
  const renewed = await tokenRequest(shop, {
    client_id: opts.apiKey,
    client_secret: opts.apiSecret,
    grant_type: "refresh_token",
    refresh_token: grant.refreshToken,
  });
  return { grant: renewed, renewed: true };
}

/** One Admin GraphQL call. Throws on an HTTP failure or a GraphQL error. */
export async function adminGraphql<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(`https://${shop}/admin/api/${ADMIN_API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-shopify-access-token": accessToken,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new ShopifyApiError(`Shopify's Admin API answered ${res.status}`, res.status);
  const body = (await res.json()) as { data?: T; errors?: Array<{ message?: string }> };
  if (body.errors?.length || !body.data) {
    throw new ShopifyApiError(`Shopify's Admin API: ${body.errors?.[0]?.message ?? "no data"}`, 502);
  }
  return body.data;
}

const SHOP_QUERY = `query TellfixShop {
  currentAppInstallation { id }
  shop { name myshopifyDomain primaryDomain { host url } }
}`;

const SET_METAFIELD = `mutation TellfixSetKey($metafields: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $metafields) {
    metafields { id }
    userErrors { field message }
  }
}`;

export interface ShopInfo {
  installationId: string;
  name: string;
  /** Every origin the storefront answers on: the myshopify.com one, and the
   *  primary domain when it is another. */
  origins: string[];
}

/** What the routes need to know of the shop: its installation (where the
 *  key goes) and its storefront's origins (what the project must accept). */
export async function shopInfo(shop: string, accessToken: string): Promise<ShopInfo> {
  const data = await adminGraphql<{
    currentAppInstallation: { id: string };
    shop: { name: string; myshopifyDomain: string; primaryDomain: { host: string; url: string } | null };
  }>(shop, accessToken, SHOP_QUERY);
  const origins = new Set([`https://${data.shop.myshopifyDomain.toLowerCase()}`]);
  const primary = data.shop.primaryDomain?.url;
  if (primary) {
    try {
      origins.add(new URL(primary).origin.toLowerCase());
    } catch {
      // A primary domain Shopify gave no usable URL for adds nothing.
    }
  }
  return { installationId: data.currentAppInstallation.id, name: data.shop.name, origins: [...origins] };
}

/** Writes the project key where the embed block reads it. An empty key
 *  writes nothing: Shopify refuses an empty metafield, and the caller deletes
 *  the key with `clearProjectKey`. */
export async function setProjectKey(shop: string, accessToken: string, installationId: string, key: string) {
  const data = await adminGraphql<{ metafieldsSet: { userErrors: Array<{ message: string }> } }>(
    shop,
    accessToken,
    SET_METAFIELD,
    {
      metafields: [
        { ownerId: installationId, ...KEY_METAFIELD, type: "single_line_text_field", value: key },
      ],
    },
  );
  const error = data.metafieldsSet.userErrors[0];
  if (error) throw new ShopifyApiError(`Shopify would not save the project key: ${error.message}`, 422);
}

const DELETE_METAFIELD = `mutation TellfixClearKey($metafields: [MetafieldIdentifierInput!]!) {
  metafieldsDelete(metafields: $metafields) {
    userErrors { field message }
  }
}`;

/** Removes the project key, so the embed block prints nothing. */
export async function clearProjectKey(shop: string, accessToken: string, installationId: string) {
  const data = await adminGraphql<{ metafieldsDelete: { userErrors: Array<{ message: string }> } }>(
    shop,
    accessToken,
    DELETE_METAFIELD,
    { metafields: [{ ownerId: installationId, ...KEY_METAFIELD }] },
  );
  const error = data.metafieldsDelete.userErrors[0];
  if (error) throw new ShopifyApiError(`Shopify would not remove the project key: ${error.message}`, 422);
}

/** The theme editor, opened on the app embeds with ours switched on. Written
 *  out as Shopify documents it, with the slash as it is. */
export function embedActivationUrl(shop: string, apiKey: string): string {
  return `https://${shop}/admin/themes/current/editor?context=apps&activateAppId=${encodeURIComponent(apiKey)}/${EMBED_HANDLE}`;
}
