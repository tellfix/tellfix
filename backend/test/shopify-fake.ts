import { createHmac } from "node:crypto";
import { vi } from "vitest";

import { testEnv } from "./env.ts";

// A Shopify store, as far as the Shopify app's routes see one: OAuth's token
// endpoint and the slice of the Admin GraphQL API they call. Stubs global
// fetch; requests to any other host go to the real fetch.

export const SHOP = "demo-store.myshopify.com";
export const INSTALLATION_ID = "gid://shopify/AppInstallation/4242";
export const PRIMARY_DOMAIN = "https://shop.demo-brand.example";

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

/** The header Shopify would send with this body. */
export function webhookHmac(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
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

export interface ShopifyCall {
  path: string;
  /** The Admin API token sent, if any. */
  token: string | null;
  body: Record<string, unknown>;
}

export function fakeShopify(
  opts: {
    /** Every Admin API call answers this HTTP status. */
    adminStatus?: number;
    /** The access token expires this many seconds after it is issued. */
    expiresIn?: number;
    /** metafieldsSet answers with this user error. */
    metafieldError?: string;
  } = {},
) {
  const calls: ShopifyCall[] = [];
  /** The app-data metafields on the installation, by namespace.key. */
  const metafields = new Map<string, string>();
  let issued = 0;
  const live = new Set<string>();

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== SHOP) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>;
    const token = headers.get("x-shopify-access-token");
    calls.push({ path: url.pathname, token, body });
    const [status, answer] = route(url.pathname, token, body);
    return new Response(JSON.stringify(answer), { status, headers: { "content-type": "application/json" } });
  });

  function grant(): Record<string, unknown> {
    issued += 1;
    const accessToken = `shpat_${issued}`;
    live.add(accessToken);
    return {
      access_token: accessToken,
      scope: "",
      expires_in: opts.expiresIn ?? 3600,
      refresh_token: `shprt_${issued}`,
      refresh_token_expires_in: 7_776_000,
    };
  }

  function route(path: string, token: string | null, body: Record<string, unknown>): [number, unknown] {
    if (path === "/admin/oauth/access_token") {
      if (body.client_id !== testEnv.SHOPIFY_API_KEY || body.client_secret !== testEnv.SHOPIFY_API_SECRET) {
        return [400, { error: "invalid_client" }];
      }
      if (body.grant_type === "refresh_token") {
        return String(body.refresh_token).startsWith("shprt_") ? [200, grant()] : [400, { error: "invalid_grant" }];
      }
      if (body.code !== "good-code" || body.expiring !== 1) return [400, { error: "invalid_request" }];
      return [200, grant()];
    }
    if (path.endsWith("/graphql.json")) {
      if (opts.adminStatus) return [opts.adminStatus, { errors: "refused" }];
      if (!token || !live.has(token)) return [401, { errors: "[API] Invalid API key or access token" }];
      const query = String(body.query);
      const variables = (body.variables ?? {}) as { metafields?: Array<Record<string, string>> };
      if (query.includes("currentAppInstallation")) {
        return [
          200,
          {
            data: {
              currentAppInstallation: { id: INSTALLATION_ID },
              shop: {
                name: "Demo Store",
                myshopifyDomain: SHOP,
                primaryDomain: { host: new URL(PRIMARY_DOMAIN).host, url: PRIMARY_DOMAIN },
              },
            },
          },
        ];
      }
      if (query.includes("metafieldsSet")) {
        if (opts.metafieldError) {
          return [
            200,
            {
              data: {
                metafieldsSet: { metafields: [], userErrors: [{ field: ["value"], message: opts.metafieldError }] },
              },
            },
          ];
        }
        for (const m of variables.metafields ?? []) {
          if (m.ownerId !== INSTALLATION_ID) return [200, { errors: [{ message: "owner not found" }] }];
          metafields.set(`${m.namespace}.${m.key}`, String(m.value));
        }
        return [
          200,
          { data: { metafieldsSet: { metafields: [{ id: "gid://shopify/Metafield/1" }], userErrors: [] } } },
        ];
      }
      if (query.includes("metafieldsDelete")) {
        for (const m of variables.metafields ?? []) metafields.delete(`${m.namespace}.${m.key}`);
        return [200, { data: { metafieldsDelete: { userErrors: [] } } }];
      }
      return [200, { errors: [{ message: "unknown query" }] }];
    }
    return [404, { errors: "Not Found" }];
  }

  return {
    calls,
    metafields,
    /** The tokens' endpoint calls, in order. */
    tokenRequests: () => calls.filter((c) => c.path === "/admin/oauth/access_token").map((c) => c.body),
  };
}
