import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../src/create-app.ts";
import type { EmailMessage } from "../src/email/types.ts";
import { fromEnv } from "../src/from-env.ts";
import { openGrant } from "../src/lib/shopify.ts";
import { getStore } from "../src/store/index.ts";
import { testEnv } from "./env.ts";
import {
  authCookie,
  expireTrial,
  makeIssue,
  makeProject,
  makeUser,
  REPORT_METADATA,
  subscribeUser,
} from "./helpers.ts";
import { fakeShopify, PRIMARY_DOMAIN, SHOP, signQuery, signSessionToken, webhookHmac } from "./shopify-fake.ts";

// A new app per test. Rate limits are counted in the store, which each test
// starts empty, so every test here can start logins for the one shop.
let app = createApp(fromEnv());
beforeEach(() => {
  app = createApp(fromEnv());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const API_KEY = testEnv.SHOPIFY_API_KEY!;
const SECRET = testEnv.SHOPIFY_API_SECRET!;
const ENCRYPTION_KEY = testEnv.INTEGRATIONS_ENCRYPTION_KEY!;
const JSON_HEADERS = { "content-type": "application/json" };

/** Shopify's own signed query, as it opens the app URL or redirects back. */
function signed(params: Record<string, string>, secret = SECRET): string {
  return signQuery({ timestamp: String(Math.floor(Date.now() / 1000)), ...params }, secret).toString();
}

/** Runs the OAuth install for SHOP: what a merchant's click on Install does. */
async function install(on?: typeof app) {
  const target = on ?? app;
  const begin = await target.request(`/shopify/auth?shop=${SHOP}`);
  const state = new URL(begin.headers.get("location")!).searchParams.get("state")!;
  const cookie = begin.headers.get("set-cookie")!.split(";")[0]!;
  const res = await target.request(
    `/shopify/auth/callback?${signed({ code: "good-code", shop: SHOP, state, host: "abc" })}`,
    {
      headers: { cookie },
    },
  );
  expect(res.status).toBe(302);
  return res;
}

function session(over: Record<string, unknown> = {}) {
  return { authorization: `Bearer ${signSessionToken({ shop: SHOP, apiKey: API_KEY, apiSecret: SECRET }, over)}` };
}

function call(path: string, body?: unknown, target?: typeof app) {
  return (target ?? app).request(`/shopify/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...session(), ...JSON_HEADERS },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

/** Connects SHOP to `userId`'s Account through the device login. */
async function connect(userId: string) {
  const start = await call("/connect", {});
  expect(start.status).toBe(200);
  const login = (await start.json()) as { device_code: string; user_code: string; verification_uri_complete: string };
  const approved = await app.request(`/api/cli/grants/${login.user_code}`, {
    method: "POST",
    headers: { ...JSON_HEADERS, cookie: await authCookie(userId) },
    body: JSON.stringify({ decision: "approve" }),
  });
  expect(approved.status).toBe(200);
  const poll = await call("/connect/poll", { device_code: login.device_code });
  expect(await poll.json()).toEqual({ status: "connected" });
  return login;
}

function webhook(topic: string, payload: unknown, opts: { hmac?: string | null; target?: typeof app } = {}) {
  const raw = JSON.stringify(payload);
  const headers: Record<string, string> = {
    ...JSON_HEADERS,
    "x-shopify-topic": topic,
    "x-shopify-shop-domain": SHOP,
  };
  const hmac = opts.hmac === undefined ? webhookHmac(raw, SECRET) : opts.hmac;
  if (hmac !== null) headers["x-shopify-hmac-sha256"] = hmac;
  return (opts.target ?? app).request("/shopify/webhooks", { method: "POST", headers, body: raw });
}

describe("installing the app", () => {
  it("sends a shop that has not installed it to OAuth first", async () => {
    fakeShopify();
    const res = await app.request(`/shopify/app?${signed({ shop: SHOP, host: "abc" })}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${testEnv.PUBLIC_API_URL}/shopify/auth?shop=${SHOP}`);
  });

  it("leaves the admin's frame for OAuth when opened inside it", async () => {
    const res = await app.request(`/shopify/app?${signed({ shop: SHOP, host: "abc", embedded: "1" })}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<meta name="shopify-api-key" content="${API_KEY}">`);
    expect(html).toContain(`window.open("${testEnv.PUBLIC_API_URL}/shopify/auth?shop=${SHOP}", "_top")`);
    expect(res.headers.get("content-security-policy")).toBe(
      `frame-ancestors https://${SHOP} https://admin.shopify.com;`,
    );
  });

  it("refuses an app URL Shopify did not sign, or for a host that is no shop", async () => {
    expect((await app.request(`/shopify/app?shop=${SHOP}&host=abc`)).status).toBe(400);
    expect((await app.request(`/shopify/app?${signed({ shop: SHOP }, "another-secret")}`)).status).toBe(400);
    expect((await app.request(`/shopify/app?${signed({ shop: "evil.example.com" })}`)).status).toBe(400);
    expect((await app.request("/shopify/auth?shop=evil.example.com%2F.myshopify.com")).status).toBe(400);
  });

  it("asks the shop for access with a signed state tied to this browser", async () => {
    const res = await app.request(`/shopify/auth?shop=${SHOP}`);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(`${to.origin}${to.pathname}`).toBe(`https://${SHOP}/admin/oauth/authorize`);
    expect(to.searchParams.get("client_id")).toBe(API_KEY);
    expect(to.searchParams.get("redirect_uri")).toBe(`${testEnv.PUBLIC_API_URL}/shopify/auth/callback`);
    expect(to.searchParams.get("state")).toBeTruthy();
    expect(res.headers.get("set-cookie")).toMatch(/^tellfix_shopify_state=[^;]+;.*HttpOnly/);
  });

  it("trades the code for an expiring offline grant, keeps it sealed, and opens the app", async () => {
    const shopify = fakeShopify();
    const res = await install();
    expect(res.headers.get("location")).toBe(`https://${SHOP}/admin/apps/${API_KEY}`);
    expect(shopify.tokenRequests()).toEqual([
      { client_id: API_KEY, client_secret: SECRET, code: "good-code", expiring: 1 },
    ]);

    const record = (await getStore().shopify.get(SHOP))!;
    expect(record.credentials).not.toContain("shpat_");
    expect(record.uninstalledAt).toBeNull();
    const grant = await openGrant(ENCRYPTION_KEY, SHOP, record.credentials!);
    expect(grant).toMatchObject({ accessToken: "shpat_1", refreshToken: "shprt_1" });

    const page = await app.request(`/shopify/app?${signed({ shop: SHOP, host: "abc", embedded: "1" })}`);
    const html = await page.text();
    expect(html).toContain("https://cdn.shopify.com/shopifycloud/app-bridge.js");
    expect(html).toContain('id="tellfix-config"');
    expect(page.headers.get("content-security-policy")).toContain(`https://${SHOP}`);
  });

  it("refuses a callback that is not Shopify's, or not this browser's", async () => {
    fakeShopify();
    const begin = await app.request(`/shopify/auth?shop=${SHOP}`);
    const state = new URL(begin.headers.get("location")!).searchParams.get("state")!;
    const cookie = begin.headers.get("set-cookie")!.split(";")[0]!;
    const callback = (query: string, headers: Record<string, string> = { cookie }) =>
      app.request(`/shopify/auth/callback?${query}`, { headers });

    // Signed with another secret.
    expect((await callback(signed({ code: "good-code", shop: SHOP, state }, "nope"))).status).toBe(400);
    // Without the cookie that started it: someone else's browser.
    expect((await callback(signed({ code: "good-code", shop: SHOP, state }), {})).status).toBe(400);
    // A state made for another shop.
    expect((await callback(signed({ code: "good-code", shop: "other.myshopify.com", state }))).status).toBe(400);
    // A state we never signed.
    expect((await callback(signed({ code: "good-code", shop: SHOP, state: "forged.x" }))).status).toBe(400);
    expect(await getStore().shopify.get(SHOP)).toBeNull();
  });

  it("does not install when Shopify refuses the code", async () => {
    fakeShopify();
    const begin = await app.request(`/shopify/auth?shop=${SHOP}`);
    const state = new URL(begin.headers.get("location")!).searchParams.get("state")!;
    const cookie = begin.headers.get("set-cookie")!.split(";")[0]!;
    const res = await app.request(`/shopify/auth/callback?${signed({ code: "bad-code", shop: SHOP, state })}`, {
      headers: { cookie },
    });
    expect(res.status).toBe(502);
    expect(await getStore().shopify.get(SHOP)).toBeNull();
  });
});

describe("the admin page's API", () => {
  it("takes only a current session token App Bridge issued for this app", async () => {
    fakeShopify();
    await install();
    const as = (headers: Record<string, string>) => app.request("/shopify/api/status", { headers });
    const now = Math.floor(Date.now() / 1000);

    const none = await as({});
    expect(none.status).toBe(401);
    expect(none.headers.get("x-shopify-retry-invalid-session-request")).toBe("1");
    expect((await as(session({ aud: "another-app" }))).status).toBe(401);
    expect((await as(session({ exp: now - 120 }))).status).toBe(401);
    expect((await as(session({ iss: "https://other.myshopify.com/admin" }))).status).toBe(401);
    const forged = signSessionToken({ shop: SHOP, apiKey: API_KEY, apiSecret: "not-ours" });
    expect((await as({ authorization: `Bearer ${forged}` })).status).toBe(401);
    expect((await as(session())).status).toBe(200);
  });

  it("asks for OAuth again for a shop with no grant", async () => {
    const res = await call("/status");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      code: "reauthorize",
      url: `${testEnv.PUBLIC_API_URL}/shopify/auth?shop=${SHOP}`,
    });
  });

  it("connects a Tellfix account through the device login, keeping only the token's hash", async () => {
    fakeShopify();
    await install();
    const before = (await (await call("/status")).json()) as Record<string, unknown>;
    expect(before).toMatchObject({
      shop: SHOP,
      shopName: "Demo Store",
      account: null,
      projectChosen: false,
      project: null,
    });
    expect(before.embedUrl).toBe(
      `https://${SHOP}/admin/themes/current/editor?context=apps&activateAppId=${API_KEY}/tellfix`,
    );

    const me = await makeUser("merchant@demo.example");
    const login = await connect(me.id);
    expect(login.verification_uri_complete).toContain("/cli?code=");

    const tokens = await getStore().tokens.listForUser(me.id);
    expect(tokens.map((t) => t.name)).toEqual([`Shopify: ${SHOP}`]);
    expect((await getStore().shopify.get(SHOP))!.tokenHash).toBe(tokens[0]!.tokenHash);
    const after = (await (await call("/status")).json()) as Record<string, unknown>;
    expect(after.account).toEqual({ email: "merchant@demo.example" });
  });

  it("will not finish a login this shop did not start", async () => {
    fakeShopify();
    await install();
    // A CLI's login, approved by its owner: not the shop's to redeem.
    const cli = await app.request("/api/oauth/device", { method: "POST", headers: JSON_HEADERS, body: "{}" });
    const { device_code, user_code } = (await cli.json()) as { device_code: string; user_code: string };
    const me = await makeUser();
    await app.request(`/api/cli/grants/${user_code}`, {
      method: "POST",
      headers: { ...JSON_HEADERS, cookie: await authCookie(me.id) },
      body: JSON.stringify({ decision: "approve" }),
    });
    expect(await (await call("/connect/poll", { device_code })).json()).toEqual({ status: "invalid_grant" });
    expect((await getStore().shopify.get(SHOP))!.tokenHash).toBeNull();
  });

  it("makes a project, writes its key where the embed reads it, and reports the status", async () => {
    const shopify = fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);

    const res = await call("/project", { name: "Demo storefront", restrictOrigins: false });
    expect(res.status).toBe(200);
    const { projectId } = (await res.json()) as { projectId: string };
    const project = (await getStore().projects.get(projectId))!;
    expect(project.name).toBe("Demo storefront");
    expect(project.allowedOrigins).toEqual([]);
    expect(shopify.metafields.get("tellfix.project_key")).toBe(project.key);
    expect((await getStore().shopify.get(SHOP))!.projectId).toBe(projectId);

    await makeIssue(projectId, { metadata: REPORT_METADATA });
    const status = (await (await call("/status")).json()) as {
      project: Record<string, unknown>;
      lastReportAt: string | null;
    };
    expect(status.project).toMatchObject({
      id: projectId,
      name: "Demo storefront",
      originsOk: true,
      missingOrigins: [],
    });
    expect(status.project.reportsUrl).toBe(
      `${testEnv.DASHBOARD_ORIGIN ?? "http://localhost:5173"}/projects/${projectId}`,
    );
    expect(status.lastReportAt).not.toBeNull();
  });

  it("adds the store's domains to the project's allowed list when asked, or when it already has one", async () => {
    fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);

    const made = await call("/project", { name: "Locked down", restrictOrigins: true });
    const { projectId } = (await made.json()) as { projectId: string };
    expect((await getStore().projects.get(projectId))!.allowedOrigins).toEqual([`https://${SHOP}`, PRIMARY_DOMAIN]);

    const listed = await makeProject(me.id, ["https://staging.demo.example"]);
    expect((await call("/project", { projectId: listed.id, restrictOrigins: false })).status).toBe(200);
    expect((await getStore().projects.get(listed.id))!.allowedOrigins).toEqual([
      "https://staging.demo.example",
      `https://${SHOP}`,
      PRIMARY_DOMAIN,
    ]);

    const open = await makeProject(me.id, []);
    expect((await call("/project", { projectId: open.id, restrictOrigins: false })).status).toBe(200);
    expect((await getStore().projects.get(open.id))!.allowedOrigins).toEqual([]);
  });

  it("lists only projects the account can point a store at, and refuses anyone else's", async () => {
    fakeShopify();
    await install();
    const me = await makeUser();
    const stranger = await makeUser();
    const mine = await makeProject(me.id);
    const theirs = await makeProject(stranger.id);
    await connect(me.id);

    const listed = (await (await call("/projects")).json()) as { projects: Array<{ id: string }> };
    expect(listed.projects.map((p) => p.id)).toEqual([mine.id]);
    expect((await call("/project", { projectId: theirs.id, restrictOrigins: false })).status).toBe(404);
    expect((await getStore().shopify.get(SHOP))!.projectId).toBeNull();
  });

  it("limits how often a store starts a login, across every instance of the app", async () => {
    fakeShopify();
    await install();
    const other = createApp(fromEnv());
    for (let i = 0; i < 10; i++) {
      expect((await call("/connect", {}, i % 2 === 0 ? app : other)).status).toBe(200);
    }
    const res = await call("/connect", {}, other);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("needs a connected account to see or choose projects", async () => {
    fakeShopify();
    await install();
    const res = await call("/projects");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "not_connected" });
  });

  it("says a plan is needed when the account has none", async () => {
    fakeShopify();
    await install();
    const me = await makeUser(undefined, { subscribed: false });
    await expireTrial(me);
    await connect(me.id);
    const res = await call("/project", { name: "Unpaid", restrictOrigins: false });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "subscription_required" });
    await subscribeUser(me.id);
    expect((await call("/project", { name: "Paid", restrictOrigins: false })).status).toBe(200);
  });

  it("stops reporting when the project is unset", async () => {
    const shopify = fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);
    await call("/project", { name: "Short-lived", restrictOrigins: false });
    expect(shopify.metafields.has("tellfix.project_key")).toBe(true);
    expect((await call("/project", { projectId: null })).status).toBe(200);
    expect(shopify.metafields.has("tellfix.project_key")).toBe(false);
    expect((await getStore().shopify.get(SHOP))!.projectId).toBeNull();
  });

  it("disconnects from the app, or when the token is revoked in the dashboard", async () => {
    fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);
    await call("/project", { name: "Keeps reporting", restrictOrigins: false });

    expect((await call("/disconnect", {})).status).toBe(200);
    expect(await getStore().tokens.listForUser(me.id)).toEqual([]);
    const status = (await (await call("/status")).json()) as Record<string, unknown>;
    expect(status).toMatchObject({ account: null, projectChosen: true, project: null });

    await connect(me.id);
    const [token] = await getStore().tokens.listForUser(me.id);
    await getStore().tokens.revoke(me.id, token!.id);
    expect(((await (await call("/status")).json()) as Record<string, unknown>).account).toBeNull();
  });

  it("renews an expired access token with its refresh token, and keeps the new grant", async () => {
    const shopify = fakeShopify({ expiresIn: 30 });
    await install();
    expect((await call("/status")).status).toBe(200);
    expect(shopify.tokenRequests().at(-1)).toMatchObject({ grant_type: "refresh_token", refresh_token: "shprt_1" });
    const grant = await openGrant(ENCRYPTION_KEY, SHOP, (await getStore().shopify.get(SHOP))!.credentials!);
    expect(grant.accessToken).toBe("shpat_2");
    const graphql = shopify.calls.filter((c) => c.path.endsWith("/graphql.json"));
    expect(graphql.at(-1)!.token).toBe("shpat_2");
  });

  it("says what Shopify refused when the key can't be saved", async () => {
    fakeShopify({ metafieldError: "Value is invalid" });
    await install();
    const me = await makeUser();
    await connect(me.id);
    const res = await call("/project", { name: "Refused", restrictOrigins: false });
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "shopify_error" });
    expect((await getStore().shopify.get(SHOP))!.projectId).toBeNull();
  });
});

describe("Shopify's webhooks", () => {
  const TOPICS: Array<[string, unknown]> = [
    ["app/uninstalled", { id: 1, domain: SHOP }],
    [
      "customers/data_request",
      {
        shop_id: 1,
        shop_domain: SHOP,
        customer: { id: 7, email: "c@x.example" },
        orders_requested: [],
        data_request: { id: 9 },
      },
    ],
    [
      "customers/redact",
      { shop_id: 1, shop_domain: SHOP, customer: { id: 7, email: "c@x.example" }, orders_to_redact: [] },
    ],
    ["shop/redact", { shop_id: 1, shop_domain: SHOP }],
  ];

  it.each(TOPICS)("refuses %s with a bad or missing HMAC, and changes nothing", async (topic, payload) => {
    fakeShopify();
    await install();
    expect((await webhook(topic, payload, { hmac: webhookHmac("{}", SECRET) })).status).toBe(401);
    expect((await webhook(topic, payload, { hmac: webhookHmac(JSON.stringify(payload), "not-ours") })).status).toBe(
      401,
    );
    expect((await webhook(topic, payload, { hmac: null })).status).toBe(401);
    const record = (await getStore().shopify.get(SHOP))!;
    expect(record.credentials).not.toBeNull();
  });

  it("app/uninstalled drops the grant and keeps the store's link", async () => {
    fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);
    expect((await webhook("app/uninstalled", { id: 1, domain: SHOP })).status).toBe(200);
    const record = (await getStore().shopify.get(SHOP))!;
    expect(record.credentials).toBeNull();
    expect(record.uninstalledAt).not.toBeNull();
    expect(record.tokenHash).not.toBeNull();
    // Opening the app again goes back through OAuth.
    expect((await app.request(`/shopify/app?${signed({ shop: SHOP })}`)).status).toBe(302);
  });

  it("puts the project key back when the store installs the app again", async () => {
    const shopify = fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);
    const made = await call("/project", { name: "Back again", restrictOrigins: false });
    const { projectId } = (await made.json()) as { projectId: string };
    await webhook("app/uninstalled", { id: 1, domain: SHOP });
    // Shopify deletes the app's metafields with its installation.
    shopify.metafields.clear();

    await install();
    const project = (await getStore().projects.get(projectId))!;
    expect(shopify.metafields.get("tellfix.project_key")).toBe(project.key);
    expect((await getStore().shopify.get(SHOP))!.projectId).toBe(projectId);
  });

  it("customers/redact deletes that customer's reports and their files in the connected project, and only those", async () => {
    fakeShopify();
    // Records each delete, and which of the reports still existed then.
    const env = fromEnv();
    const deletes: Array<{ keys: string[]; rowsLeft: number }> = [];
    let watched: string[] = [];
    const storage = {
      ...env.storage,
      async delete(keys: readonly string[]) {
        const rowsLeft = (await Promise.all(watched.map((id) => getStore().issues.get(id)))).filter(Boolean).length;
        deletes.push({ keys: [...keys], rowsLeft });
      },
    };
    app = createApp({ ...env, storage });
    await install();
    const me = await makeUser();
    await connect(me.id);
    const made = await call("/project", { name: "Storefront", restrictOrigins: false });
    const { projectId } = (await made.json()) as { projectId: string };
    const other = await makeProject(me.id);
    const as = (identity: Record<string, string> | undefined, key: string) => ({
      metadata: { ...REPORT_METADATA, identity },
      screenshotKey: `${key}/screenshot.png`,
    });

    const { id: byId } = await makeIssue(projectId, {
      ...as({ id: "7", name: "Chloe" }, "by-id"),
      videoKey: "by-id/video.webm",
      sessionKey: "by-id/session.json",
    });
    const { id: byEmail } = await makeIssue(projectId, as({ id: "c-old", email: "C@X.example" }, "by-email"));
    const { id: someoneElse } = await makeIssue(projectId, as({ id: "8", email: "d@x.example" }, "someone-else"));
    const { id: anonymous } = await makeIssue(projectId, as(undefined, "anonymous"));
    const { id: otherProject } = await makeIssue(other.id, as({ id: "7", email: "c@x.example" }, "other-project"));
    watched = [byId, byEmail];

    const res = await webhook("customers/redact", TOPICS[2]![1]);
    expect(res.status).toBe(200);
    const left = async (id: string) => (await getStore().issues.get(id)) !== null;
    expect(await left(byId)).toBe(false);
    expect(await left(byEmail)).toBe(false);
    expect(await left(someoneElse)).toBe(true);
    expect(await left(anonymous)).toBe(true);
    expect(await left(otherProject)).toBe(true);
    // Their files, and only theirs, while their rows were still there.
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.keys.toSorted()).toEqual([
      "by-email/screenshot.png",
      "by-id/screenshot.png",
      "by-id/session.json",
      "by-id/video.webm",
    ]);
    expect(deletes[0]!.rowsLeft).toBe(2);
  });

  it("customers/redact keeps the report rows when deleting their files fails, for Shopify to send it again", async () => {
    fakeShopify();
    const env = fromEnv();
    app = createApp({
      ...env,
      storage: {
        ...env.storage,
        delete: async () => {
          throw new Error("storage down");
        },
      },
    });
    await install();
    const me = await makeUser();
    await connect(me.id);
    const made = await call("/project", { name: "Storefront", restrictOrigins: false });
    const { projectId } = (await made.json()) as { projectId: string };
    const { id } = await makeIssue(projectId, { metadata: { ...REPORT_METADATA, identity: { id: "7" } } });

    expect((await webhook("customers/redact", TOPICS[2]![1])).status).toBe(500);
    expect(await getStore().issues.get(id)).not.toBeNull();
  });

  it("customers/redact is answered for a store with no project", async () => {
    expect((await webhook("customers/redact", TOPICS[2]![1])).status).toBe(200);
  });

  it("customers/data_request tells the connected account what Tellfix holds", async () => {
    fakeShopify();
    const sent: EmailMessage[] = [];
    const withMail = createApp({
      ...fromEnv(),
      emailer: {
        send: async (m) => {
          sent.push(m);
          return { id: "msg_1" };
        },
      },
    });
    await install(withMail);
    const me = await makeUser("owner@demo.example");
    await connect(me.id);
    const made = await call("/project", { name: "Storefront", restrictOrigins: false }, withMail);
    const { projectId } = (await made.json()) as { projectId: string };
    await makeIssue(projectId, { metadata: { ...REPORT_METADATA, identity: { id: "7", email: "c@x.example" } } });

    expect((await webhook("customers/data_request", TOPICS[1]![1], { target: withMail })).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("owner@demo.example");
    expect(sent[0]!.subject).toBe(`Data request from a customer of ${SHOP}`);
    expect(sent[0]!.text).toContain("1 report in Storefront carries");
    expect(sent[0]!.text).toContain(`/projects/${projectId}`);
  });

  it("shop/redact forgets the store and ends its account link", async () => {
    fakeShopify();
    await install();
    const me = await makeUser();
    await connect(me.id);
    expect((await webhook("shop/redact", TOPICS[3]![1])).status).toBe(200);
    expect(await getStore().shopify.get(SHOP)).toBeNull();
    expect(await getStore().tokens.listForUser(me.id)).toEqual([]);
  });

  it("answers a topic it does not handle", async () => {
    expect((await webhook("orders/create", { id: 1 })).status).toBe(200);
  });
});
