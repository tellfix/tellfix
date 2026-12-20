import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  embedActivationUrl,
  freshGrant,
  shopHost,
  verifyQueryHmac,
  verifySessionToken,
  verifyWebhookHmac,
  type AdminGrant,
} from "./shopify.ts";

const SECRET = "hush";
const APP = { apiKey: "client-id", apiSecret: SECRET };

describe("shopHost", () => {
  it("takes a shop's permanent host, in any case", () => {
    expect(shopHost("demo-store.myshopify.com")).toBe("demo-store.myshopify.com");
    expect(shopHost(" Demo-Store.MyShopify.com ")).toBe("demo-store.myshopify.com");
  });

  it("refuses anything that would point a request elsewhere", () => {
    for (const bad of [
      null,
      "",
      "example.com",
      "-x.myshopify.com",
      "x.myshopify.com.evil.example",
      "evil.example/x.myshopify.com",
      "x.myshopify.com:443",
      "https://x.myshopify.com",
      "x_y.myshopify.com",
    ]) {
      expect(shopHost(bad), String(bad)).toBeNull();
    }
  });
});

describe("verifyQueryHmac", () => {
  // Worked by hand: the other parameters as key=value, sorted, joined with &.
  const message = "code=abc&shop=demo.myshopify.com&state=s1&timestamp=1700000000";
  const hmac = createHmac("sha256", SECRET).update(message).digest("hex");

  it("accepts Shopify's signature over the other parameters, in any order", () => {
    const query = new URLSearchParams({
      timestamp: "1700000000",
      hmac,
      state: "s1",
      shop: "demo.myshopify.com",
      code: "abc",
    });
    expect(verifyQueryHmac(query, SECRET)).toBe(true);
  });

  it("refuses a changed parameter, a missing hmac or another secret", () => {
    const base = { code: "abc", shop: "demo.myshopify.com", state: "s1", timestamp: "1700000000" };
    expect(verifyQueryHmac(new URLSearchParams({ ...base, shop: "evil.myshopify.com", hmac }), SECRET)).toBe(false);
    expect(verifyQueryHmac(new URLSearchParams(base), SECRET)).toBe(false);
    expect(verifyQueryHmac(new URLSearchParams({ ...base, hmac }), "other")).toBe(false);
    expect(verifyQueryHmac(new URLSearchParams({ ...base, hmac: "zz" }), SECRET)).toBe(false);
  });
});

describe("verifyWebhookHmac", () => {
  it("checks the base64 HMAC of the raw body", () => {
    const body = '{"shop_domain":"demo.myshopify.com"}';
    const header = createHmac("sha256", SECRET).update(body).digest("base64");
    expect(verifyWebhookHmac(body, header, SECRET)).toBe(true);
    expect(verifyWebhookHmac(`${body} `, header, SECRET)).toBe(false);
    expect(verifyWebhookHmac(body, undefined, SECRET)).toBe(false);
  });
});

describe("verifySessionToken", () => {
  const now = 1_800_000_000;
  function token(claims: Record<string, unknown>, alg = "HS256", secret = SECRET): string {
    const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const head = enc({ alg, typ: "JWT" });
    const body = enc({
      iss: "https://demo.myshopify.com/admin",
      dest: "https://demo.myshopify.com",
      aud: "client-id",
      sub: "42",
      exp: now + 60,
      nbf: now - 1,
      ...claims,
    });
    return `${head}.${body}.${createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url")}`;
  }

  it("gives the shop and staff member of a current token", () => {
    expect(verifySessionToken(token({}), APP, now * 1000)).toEqual({ shop: "demo.myshopify.com", userId: "42" });
  });

  it("refuses expired, early, foreign or tampered tokens", () => {
    const at = now * 1000;
    expect(verifySessionToken(token({ exp: now - 30 }), APP, at)).toBeNull();
    expect(verifySessionToken(token({ nbf: now + 30 }), APP, at)).toBeNull();
    expect(verifySessionToken(token({ aud: "another" }), APP, at)).toBeNull();
    expect(verifySessionToken(token({ dest: "https://evil.example" }), APP, at)).toBeNull();
    expect(verifySessionToken(token({ iss: "https://other.myshopify.com/admin" }), APP, at)).toBeNull();
    expect(verifySessionToken(token({}, "none"), APP, at)).toBeNull();
    expect(verifySessionToken(token({}, "HS256", "other"), APP, at)).toBeNull();
    expect(verifySessionToken("a.b", APP, at)).toBeNull();
  });
});

describe("freshGrant", () => {
  const grant: AdminGrant = {
    accessToken: "a",
    expiresAt: 10_000_000,
    refreshToken: null,
    refreshExpiresAt: null,
    scopes: "",
  };

  it("keeps a token that is still good, without a call", async () => {
    const opts = { ...APP, encryptionKey: "" };
    expect(await freshGrant("demo.myshopify.com", grant, opts, 0)).toEqual({ grant, renewed: false });
    expect(await freshGrant("demo.myshopify.com", { ...grant, expiresAt: null }, opts, 1e12)).toMatchObject({
      renewed: false,
    });
  });

  it("asks for the app to be opened again when there is nothing to renew with", async () => {
    await expect(
      freshGrant("demo.myshopify.com", grant, { ...APP, encryptionKey: "" }, 20_000_000),
    ).rejects.toMatchObject({
      status: 401,
    });
  });
});

it("links to the theme editor with the embed switched on", () => {
  expect(embedActivationUrl("demo.myshopify.com", "client-id")).toBe(
    "https://demo.myshopify.com/admin/themes/current/editor?context=apps&activateAppId=client-id/tellfix",
  );
});
