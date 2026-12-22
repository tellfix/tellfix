import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";

import { formatUserCode, hashToken, newDeviceCode, newToken } from "../auth/tokens.ts";
import { shopifyDataRequestEmail } from "../email/templates/shopify-data-request.ts";
import { projectAccess } from "../lib/access.ts";
import { checkRateLimit, clientIp, type RateRule } from "../lib/rate-limit.ts";
import { issueFileKeys } from "../lib/retention.ts";
import { sign, verify } from "../lib/signed.ts";
import {
  clearProjectKey,
  EMBED_HANDLE,
  embedActivationUrl,
  exchangeCode,
  freshGrant,
  openGrant,
  sealGrant,
  setProjectKey,
  shopHost,
  ShopifyApiError,
  shopInfo,
  verifyQueryHmac,
  verifySessionToken,
  verifyWebhookHmac,
  type ShopifyOptions,
} from "../lib/shopify.ts";
import { adminPage, exitFramePage } from "../shopify/admin-page.ts";
import { requireModule } from "../store/modules.ts";
import {
  cliTokenExpiry,
  DEVICE_CODE_LIFETIME_MS,
  POLL_INTERVAL_MS,
  pollOutcome,
  tokenExpired,
  tokenUse,
} from "../store/token-rules.ts";
import type { ShopifyCustomerRef, ShopifyShopRecord, ShopifyStore, Store } from "../store/types.ts";
import type { Deps } from "../deps.ts";
import type { AppEnv } from "../types.ts";
import { newGrant } from "./oauth.ts";
import { createProject, listProjects, origin as originSchema } from "./projects.ts";

// The Shopify app (integrations/shopify): its install, its page in the
// Shopify admin, and the webhooks Shopify sends it. Mounted at /shopify when
// SHOPIFY_API_KEY and SHOPIFY_API_SECRET are set (deps.ts), before the /api
// gate, because nothing here uses the dashboard's session:
//
// - /shopify/app is the app URL. Shopify signs the query it opens it with;
//   a shop with no Admin API grant yet goes straight to OAuth (App Store
//   rule 2.3.2: authenticate before anything else).
// - /shopify/auth and /shopify/auth/callback are the OAuth authorization
//   code grant, for an expiring offline token. The redirect is signed by
//   Shopify and tied to the browser that started it by a cookie.
// - /shopify/webhooks takes app/uninstalled and the three privacy
//   compliance topics, each signed with the app's secret (401 otherwise).
// - /shopify/api/* is what the admin page calls, with a session token from
//   App Bridge. A Tellfix Account is connected through the device login, the
//   same as `tellfix login`; the merchant signs in or signs up on the
//   dashboard, never from their Shopify identity.

export const SHOPIFY_PATH = "/shopify";

/** What the admin page's login is called on the dashboard, which words its
 *  approval for a store when it sees this (dashboard/src/lib/cli-login.ts). */
const shopifyClientName = (shop: string) => `Shopify: ${shop}`;

const STATE_COOKIE = "tellfix_shopify_state";
const STATE_LIFETIME_MS = 10 * 60_000;

const stateSchema = z.object({ shop: z.string(), nonce: z.string(), exp: z.number() });

// Starting a login writes a row, so a shop gets a speed bump, as the CLI
// does. Counted by `deps.hitCounter`, so it holds across instances.
const CONNECT_RATE: RateRule = { max: 10, windowMs: 60_000 };

/** A project holds at most this many allowed origins (routes/projects.ts). */
const MAX_ORIGINS = 20;

type ShopifyEnv = {
  Variables: AppEnv["Variables"] & {
    shopRecord: ShopifyShopRecord;
    /** The connected Account, when its token is still good. */
    account: { userId: string; email: string } | null;
  };
};

/** What every handler here reads off its context, whichever env it has. */
interface Reads {
  get(key: "store"): Store;
  get(key: "deps"): Deps;
}

function shopify(c: Reads): ShopifyStore {
  return requireModule(c.get("store"), "shopify");
}

function publicBase(c: Reads): string {
  return c.get("deps").options.publicUrl.replace(/\/+$/, "");
}

function authUrl(c: Reads, shop: string): string {
  return `${publicBase(c)}${SHOPIFY_PATH}/auth?shop=${encodeURIComponent(shop)}`;
}

/** The headers an embedded page needs: only the shop's admin may frame it. */
function frameHeaders(c: Context<AppEnv>, shop: string) {
  c.header("Content-Security-Policy", `frame-ancestors https://${shop} https://admin.shopify.com;`);
  c.header("Cache-Control", "no-store");
}

// --- install -------------------------------------------------------------

async function appUrl(c: Context<AppEnv>, opts: ShopifyOptions) {
  const query = new URL(c.req.url).searchParams;
  const shop = shopHost(query.get("shop"));
  if (!shop || !verifyQueryHmac(query, opts.apiSecret)) {
    return c.text("Open Tellfix from the Apps section of your Shopify admin.", 400);
  }
  frameHeaders(c, shop);
  const record = await shopify(c).get(shop);
  if (!record?.credentials) {
    const next = authUrl(c, shop);
    // Inside the admin's frame OAuth can't run: App Bridge takes the whole
    // window there. Opened on its own (as Shopify does right after an
    // install), a redirect is enough.
    if (query.get("embedded") === "1") return c.html(exitFramePage({ apiKey: opts.apiKey, url: next }));
    return c.redirect(next, 302);
  }
  return c.html(adminPage({ apiKey: opts.apiKey, shop, base: publicBase(c), embedHandle: EMBED_HANDLE }));
}

function beginAuth(c: Context<AppEnv>, opts: ShopifyOptions) {
  const shop = shopHost(c.req.query("shop"));
  if (!shop) return c.text("That is not a Shopify store's address (name.myshopify.com).", 400);
  const nonce = crypto.randomUUID();
  const { secret } = c.get("deps").options;
  const state = sign(JSON.stringify({ shop, nonce, exp: Date.now() + STATE_LIFETIME_MS }), secret);
  setCookie(c, STATE_COOKIE, nonce, {
    path: `${SHOPIFY_PATH}/auth`,
    httpOnly: true,
    secure: publicBase(c).startsWith("https://"),
    sameSite: "Lax",
    maxAge: STATE_LIFETIME_MS / 1000,
  });
  const url = new URL(`https://${shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", opts.apiKey);
  url.searchParams.set("scope", opts.scopes ?? "");
  url.searchParams.set("redirect_uri", `${publicBase(c)}${SHOPIFY_PATH}/auth/callback`);
  url.searchParams.set("state", state);
  return c.redirect(url.toString(), 302);
}

async function finishAuth(c: Context<AppEnv>, opts: ShopifyOptions) {
  const query = new URL(c.req.url).searchParams;
  const shop = shopHost(query.get("shop"));
  const code = query.get("code");
  if (!shop || !code || !verifyQueryHmac(query, opts.apiSecret)) {
    return c.text("This link was not signed by Shopify. Install Tellfix again from your Shopify admin.", 400);
  }
  const raw = verify(query.get("state") ?? "", c.get("deps").options.secret);
  const state = raw === null ? null : stateSchema.safeParse(JSON.parse(raw));
  const nonce = getCookie(c, STATE_COOKIE);
  if (
    !state?.success ||
    state.data.shop !== shop ||
    state.data.exp < Date.now() ||
    !nonce ||
    nonce !== state.data.nonce
  ) {
    return c.text(
      "This install was started somewhere else or took too long. Open Tellfix from your Shopify admin again.",
      400,
    );
  }

  let grant;
  try {
    grant = await exchangeCode(shop, code, opts);
  } catch (err) {
    console.error(`[shopify] token exchange for ${shop} failed:`, err);
    return c.text("Shopify did not complete the install. Open Tellfix from your Shopify admin to try again.", 502);
  }
  const record = await shopify(c).install({
    shop,
    credentials: await sealGrant(opts.encryptionKey, shop, grant),
    scopes: grant.scopes,
    installedAt: new Date(),
  });
  await restoreKey(c, record, grant.accessToken);
  setCookie(c, STATE_COOKIE, "", { path: `${SHOPIFY_PATH}/auth`, maxAge: 0 });
  // Into the app, inside the admin.
  return c.redirect(`https://${shop}/admin/apps/${encodeURIComponent(opts.apiKey)}`, 302);
}

/** Uninstalling deletes the app's metafields with its installation, so a
 *  shop that installs again, still pointed at a project, gets the key back.
 *  A failure leaves the store without reports until a project is chosen
 *  again in the app, which says so; it does not fail the install. */
async function restoreKey(c: Context<AppEnv>, record: ShopifyShopRecord, accessToken: string) {
  if (!record.projectId) return;
  const project = await c.get("store").projects.get(record.projectId);
  if (!project) return;
  try {
    const info = await shopInfo(record.shop, accessToken);
    await setProjectKey(record.shop, accessToken, info.installationId, project.key);
  } catch (err) {
    console.error(`[shopify] restoring ${record.shop}'s project key failed:`, err);
  }
}

// --- webhooks ------------------------------------------------------------

const customerSchema = z.object({
  id: z.union([z.number(), z.string()]).transform(String),
  email: z
    .string()
    .nullish()
    .transform((e) => e ?? null),
});

const customerPayload = z.object({ shop_domain: z.string(), customer: customerSchema });
const shopPayload = z.object({ shop_domain: z.string() });

/** The Account behind a shop's link, when its token is still good. */
async function accountOf(store: Store, record: ShopifyShopRecord): Promise<{ userId: string; email: string } | null> {
  if (!record.tokenHash || !store.tokens) return null;
  const found = await store.tokens.find(record.tokenHash);
  const now = new Date();
  if (!found || tokenExpired(found, now)) return null;
  const use = tokenUse(found, now);
  if (use) await store.tokens.touch(found.id, use);
  return { userId: found.userId, email: found.email };
}

async function webhook(c: Context<AppEnv>, opts: ShopifyOptions) {
  const raw = await c.req.text();
  if (!verifyWebhookHmac(raw, c.req.header("x-shopify-hmac-sha256"), opts.apiSecret)) {
    return c.json({ error: "Invalid signature" }, 401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const topic = c.req.header("x-shopify-topic") ?? "";
  const shop = shopHost(c.req.header("x-shopify-shop-domain") ?? shopPayload.safeParse(body).data?.shop_domain);
  if (!shop) return c.json({ error: "No shop" }, 400);
  const store = c.get("store");
  const shops = shopify(c);

  switch (topic) {
    case "app/uninstalled": {
      // The grant is dead now. The link and project stay until shop/redact,
      // so a merchant who reinstalls finds their store as they left it.
      await shops.update(shop, { credentials: null, uninstalledAt: new Date() });
      break;
    }
    case "customers/redact": {
      const parsed = customerPayload.safeParse(body);
      if (!parsed.success) return c.json({ error: "Invalid payload" }, 400);
      const record = await shops.get(shop);
      if (record?.projectId) {
        // Their files first, then the rows, as retention deletes them
        // (lib/retention.ts): a redaction that stops halfway leaves rows the
        // next one finds again, never files nothing points at.
        const reports = await shops.listCustomer(record.projectId, parsed.data.customer);
        const keys = reports.flatMap(issueFileKeys);
        const { storage } = c.get("deps");
        if (keys.length > 0) {
          if (storage.delete) await storage.delete(keys);
          else
            console.warn(
              `[shopify] customers/redact for ${shop}: the file storage cannot delete files; ${keys.length} kept`,
            );
        }
        const gone = await requireModule(store, "retention").deleteIssues(reports.map((r) => r.id));
        console.info(`[shopify] customers/redact for ${shop}: deleted ${gone} report(s) and ${keys.length} file(s)`);
      }
      break;
    }
    case "customers/data_request": {
      const parsed = customerPayload.safeParse(body);
      if (!parsed.success) return c.json({ error: "Invalid payload" }, 400);
      await tellMerchant(c, shop, parsed.data.customer);
      break;
    }
    case "shop/redact": {
      const record = await shops.get(shop);
      if (record?.tokenHash && store.tokens) await store.tokens.revokeByHash(record.tokenHash);
      await shops.delete(shop);
      break;
    }
    default:
      // A topic this app did not subscribe to: nothing to do.
      break;
  }
  return c.json({ ok: true });
}

/** customers/data_request: email the connected Account what Tellfix holds for
 *  this customer and where to find it. Shopify only needs the receipt; the
 *  merchant answers their customer. */
async function tellMerchant(c: Context<AppEnv>, shop: string, customer: ShopifyCustomerRef) {
  const store = c.get("store");
  const record = await shopify(c).get(shop);
  if (!record?.projectId) return;
  const [account, project] = await Promise.all([accountOf(store, record), store.projects.get(record.projectId)]);
  if (!account || !project) {
    console.info(`[shopify] customers/data_request for ${shop}: no connected account to tell`);
    return;
  }
  const { emailer, options } = c.get("deps");
  const reports = await shopify(c).countCustomer(project.id, customer);
  const email = shopifyDataRequestEmail({
    shop,
    projectName: project.name,
    reportsUrl: `${options.dashboardOrigin}/projects/${project.id}`,
    customerId: customer.id,
    customerEmail: customer.email,
    reports,
  });
  try {
    await emailer.send({ to: account.email, ...email, ...(options.replyTo && { replyTo: options.replyTo }) });
  } catch (err) {
    // Shopify retries a failed delivery; a lost email is better reported here.
    console.error(`[shopify] customers/data_request email for ${shop} failed:`, err);
  }
}

// --- the admin page's API -----------------------------------------------

function reauthorize(c: Context<ShopifyEnv>, shop: string) {
  return c.json(
    { error: "The app's access to your store has lapsed", code: "reauthorize", url: authUrl(c, shop) },
    401,
  );
}

function sessionGate(opts: ShopifyOptions) {
  return createMiddleware<ShopifyEnv>(async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    const session = token ? verifySessionToken(token, opts) : null;
    if (!session) {
      // App Bridge fetches a new session token and retries once on this.
      c.header("X-Shopify-Retry-Invalid-Session-Request", "1");
      return c.json({ error: "Open Tellfix from your Shopify admin", code: "invalid_session" }, 401);
    }
    const record = await shopify(c).get(session.shop);
    if (!record?.credentials) return reauthorize(c, session.shop);
    const account = await accountOf(c.get("store"), record);
    c.set("shopRecord", record);
    c.set("account", account);
    if (account) {
      // So the project helpers (lib/access.ts) see who is asking, as /api's
      // gate would have told them for the same token.
      c.set("authUser", {
        session: { user: { id: account.userId, email: account.email }, expires: new Date().toISOString() },
        token: { sub: account.userId, email: account.email },
      });
      c.set("authVia", "token");
    }
    return next();
  });
}

function requireAccount(c: Context<ShopifyEnv>): { userId: string; email: string } | Response {
  return c.get("account") ?? c.json({ error: "Connect your Tellfix account first", code: "not_connected" }, 409);
}

/** The shop's Admin API token, renewed and saved when it has expired. */
async function adminToken(c: Context<ShopifyEnv>, opts: ShopifyOptions): Promise<string> {
  const record = c.get("shopRecord");
  if (!record.credentials) throw new ShopifyApiError("The app is not installed", 401);
  const stored = await openGrant(opts.encryptionKey, record.shop, record.credentials);
  const { grant, renewed } = await freshGrant(record.shop, stored, opts);
  if (renewed) {
    await shopify(c).update(record.shop, { credentials: await sealGrant(opts.encryptionKey, record.shop, grant) });
  }
  return grant.accessToken;
}

/** A failed Admin API call, as the page should hear of it. */
function shopifyFailure(c: Context<ShopifyEnv>, err: unknown) {
  if (err instanceof ShopifyApiError && err.status === 401) return reauthorize(c, c.get("shopRecord").shop);
  if (err instanceof ShopifyApiError) return c.json({ error: err.message, code: "shopify_error" }, 502);
  throw err;
}

async function status(c: Context<ShopifyEnv>, opts: ShopifyOptions) {
  const record = c.get("shopRecord");
  const account = c.get("account");
  const store = c.get("store");
  let info: Awaited<ReturnType<typeof shopInfo>> | null = null;
  try {
    info = await shopInfo(record.shop, await adminToken(c, opts));
  } catch (err) {
    if (err instanceof ShopifyApiError && err.status === 401) return reauthorize(c, record.shop);
    // The rest of the status is still worth showing.
    console.warn(`[shopify] reading ${record.shop} failed:`, err);
  }

  let project = null;
  let lastReportAt: string | null = null;
  if (account && record.projectId) {
    const access = await projectAccess(c as unknown as Context<AppEnv>, record.projectId, "member");
    if (!(access instanceof Response)) {
      const allowed = access.project.allowedOrigins;
      const missing = allowed.length === 0 || !info ? [] : info.origins.filter((o) => !allowed.includes(o));
      project = {
        id: access.project.id,
        name: access.project.name,
        team: access.team.name,
        allowedOrigins: allowed,
        originsOk: missing.length === 0,
        missingOrigins: missing,
        reportsUrl: `${c.get("deps").options.dashboardOrigin}/projects/${access.project.id}`,
      };
      const [latest] = await store.issues.listForProject(access.project.id, { limit: 1, since: access.benefits.since });
      lastReportAt = latest ? latest.createdAt.toISOString() : null;
    }
  }

  return c.json({
    shop: record.shop,
    shopName: info?.name ?? null,
    account: account ? { email: account.email } : null,
    projectChosen: record.projectId !== null,
    project,
    lastReportAt,
    embedUrl: embedActivationUrl(record.shop, opts.apiKey),
  });
}

async function startConnect(c: Context<ShopifyEnv>) {
  const record = c.get("shopRecord");
  const check = await checkRateLimit(
    c.get("deps").hitCounter,
    `shopify:connect:${record.shop}`,
    CONNECT_RATE,
    new Date(),
  );
  if (check.limited) {
    c.header("Retry-After", String(check.retryAfterSeconds));
    return c.json({ error: "Too many tries: wait a minute" }, 429);
  }
  const ip = clientIp(c as unknown as Context<AppEnv>);
  const deviceCode = newDeviceCode();
  const grant = await newGrant(
    requireModule(c.get("store"), "tokens"),
    {
      deviceCodeHash: await hashToken(deviceCode),
      clientName: shopifyClientName(record.shop),
      ip: ip === "unknown" ? null : ip,
    },
    new Date(),
  );
  if (!grant) return c.json({ error: "Could not start: try again" }, 503);
  const userCode = formatUserCode(grant.userCode);
  const page = new URL("/cli", c.get("deps").options.dashboardOrigin);
  page.searchParams.set("code", userCode);
  c.header("Cache-Control", "no-store");
  return c.json({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri_complete: page.toString(),
    expires_in: DEVICE_CODE_LIFETIME_MS / 1000,
    interval: POLL_INTERVAL_MS / 1000,
  });
}

const pollSchema = z.object({ device_code: z.string().min(1).max(200) });

async function pollConnect(c: Context<ShopifyEnv>) {
  const parsed = pollSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "device_code is required" }, 400);
  const record = c.get("shopRecord");
  const tokens = requireModule(c.get("store"), "tokens");
  const deviceCodeHash = await hashToken(parsed.data.device_code);
  const now = new Date();
  const before = await tokens.pollGrant(deviceCodeHash, now);
  // A login this shop did not start is no login of its own.
  if (!before || before.clientName !== shopifyClientName(record.shop)) return c.json({ status: "invalid_grant" });
  const outcome = pollOutcome(before, now);
  if (outcome !== "approved") return c.json({ status: outcome });

  const token = newToken();
  const tokenHash = await hashToken(token);
  const made = await tokens.redeemGrant(deviceCodeHash, {
    tokenHash,
    name: shopifyClientName(record.shop),
    expiresAt: cliTokenExpiry(now),
  });
  if (!made) return c.json({ status: "invalid_grant" });
  // Only the hash is kept: nothing here ever sends the token anywhere.
  if (record.tokenHash && record.tokenHash !== tokenHash) await tokens.revokeByHash(record.tokenHash);
  await shopify(c).update(record.shop, { tokenHash });
  return c.json({ status: "connected" });
}

async function disconnect(c: Context<ShopifyEnv>) {
  const record = c.get("shopRecord");
  const tokens = c.get("store").tokens;
  if (record.tokenHash && tokens) await tokens.revokeByHash(record.tokenHash);
  await shopify(c).update(record.shop, { tokenHash: null });
  return c.json({ ok: true });
}

async function projects(c: Context<ShopifyEnv>) {
  const account = requireAccount(c);
  if (account instanceof Response) return account;
  const list = await listProjects(c as unknown as Context<AppEnv>, account.userId);
  return c.json({
    projects: list.filter((p) => p.team.role !== "member").map((p) => ({ id: p.id, name: p.name, team: p.team.name })),
  });
}

const chooseSchema = z.union([
  z.object({ projectId: z.string().min(1), restrictOrigins: z.boolean().default(false) }),
  z.object({ name: z.string().trim().min(1).max(100), restrictOrigins: z.boolean().default(false) }),
  z.object({ projectId: z.null() }),
]);

/** Points the store at a project: an existing one the Account administers,
 *  or a new one. Writes the key where the embed reads it, and adds the
 *  store's origins to the project's allowed list when asked to, or when the
 *  project already has a list (which would otherwise refuse the store). */
async function chooseProject(c: Context<ShopifyEnv>, opts: ShopifyOptions) {
  const account = requireAccount(c);
  if (account instanceof Response) return account;
  const parsed = chooseSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
  const record = c.get("shopRecord");
  const appCtx = c as unknown as Context<AppEnv>;
  const input = parsed.data;

  let accessToken: string;
  let info: Awaited<ReturnType<typeof shopInfo>>;
  try {
    accessToken = await adminToken(c, opts);
    info = await shopInfo(record.shop, accessToken);
  } catch (err) {
    return shopifyFailure(c, err);
  }

  if (!("restrictOrigins" in input)) {
    try {
      await clearProjectKey(record.shop, accessToken, info.installationId);
    } catch (err) {
      return shopifyFailure(c, err);
    }
    await shopify(c).update(record.shop, { projectId: null });
    return c.json({ ok: true });
  }

  const origins = info.origins.filter((o) => originSchema.safeParse(o).success);
  let project;
  if ("name" in input) {
    const made = await createProject(appCtx, {
      name: input.name,
      allowedOrigins: input.restrictOrigins ? origins : [],
    });
    if (made instanceof Response) return made;
    project = made;
  } else {
    const access = await projectAccess(appCtx, input.projectId, "admin");
    if (access instanceof Response) return access;
    project = access.project;
    const allowed = project.allowedOrigins;
    if (input.restrictOrigins || allowed.length > 0) {
      const merged = [...new Set([...allowed, ...origins])];
      if (merged.length > MAX_ORIGINS) {
        return c.json(
          { error: `The project allows ${MAX_ORIGINS} domains at most: remove some in Tellfix first` },
          422,
        );
      }
      if (merged.length !== allowed.length)
        await c.get("store").projects.update(project.id, { allowedOrigins: merged });
    }
  }

  try {
    await setProjectKey(record.shop, accessToken, info.installationId, project.key);
  } catch (err) {
    return shopifyFailure(c, err);
  }
  await shopify(c).update(record.shop, { projectId: project.id });
  return c.json({ ok: true, projectId: project.id });
}

/** The Shopify app's routes, for one app's credentials. */
export function createShopifyRoute(opts: ShopifyOptions) {
  const api = new Hono<ShopifyEnv>()
    .use("*", sessionGate(opts))
    .get("/status", (c) => status(c, opts))
    .post("/connect", (c) => startConnect(c))
    .post("/connect/poll", (c) => pollConnect(c))
    .post("/disconnect", (c) => disconnect(c))
    .get("/projects", (c) => projects(c))
    .post("/project", (c) => chooseProject(c, opts));

  return new Hono<AppEnv>()
    .get("/app", (c) => appUrl(c, opts))
    .get("/auth", (c) => beginAuth(c, opts))
    .get("/auth/callback", (c) => finishAuth(c, opts))
    .post("/webhooks", (c) => webhook(c, opts))
    .route("/api", api);
}
