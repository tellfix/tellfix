import { describe, expect, it } from "vitest";

import { fromBrowserExtension, shopifyStoreOf, typedUserCode, userCodeFrom } from "./cli-login.ts";

describe("fromBrowserExtension", () => {
  it("knows the names the browser extension signs in under", () => {
    expect(fromBrowserExtension("Tellfix for Chrome")).toBe(true);
    expect(fromBrowserExtension("Tellfix for Firefox")).toBe(true);
    expect(fromBrowserExtension("Tellfix for Safari")).toBe(true);
  });

  it("takes anything else for the CLI, whatever it says", () => {
    expect(fromBrowserExtension("dana-laptop")).toBe(false);
    expect(fromBrowserExtension("Tellfix CLI")).toBe(false);
    expect(fromBrowserExtension("my Tellfix for Chrome box")).toBe(false);
  });
});

describe("userCodeFrom", () => {
  it("reads a code however it was typed", () => {
    expect(userCodeFrom("WDJB-MJHT")).toBe("WDJB-MJHT");
    expect(userCodeFrom("wdjbmjht")).toBe("WDJB-MJHT");
    expect(userCodeFrom("  wdjb mjht ")).toBe("WDJB-MJHT");
  });

  it("is null for what no terminal showed", () => {
    expect(userCodeFrom("")).toBeNull();
    expect(userCodeFrom("WDJB-MJH")).toBeNull();
    expect(userCodeFrom("WDJB-MJHTT")).toBeNull();
    // Vowels and digits are in no code: a typo, not something to drop.
    expect(userCodeFrom("WDJB-MJHA")).toBeNull();
    expect(userCodeFrom("WDJB-MJH7T")).toBeNull();
  });
});

describe("typedUserCode", () => {
  it("upper-cases, keeps only a code's letters and adds the dash", () => {
    expect(typedUserCode("wd")).toBe("WD");
    expect(typedUserCode("wdjb")).toBe("WDJB");
    expect(typedUserCode("wdjbm")).toBe("WDJB-M");
    expect(typedUserCode("wdjb-mjht")).toBe("WDJB-MJHT");
    expect(typedUserCode("w1d a j")).toBe("WDJ");
  });

  it("stops at eight letters", () => {
    expect(typedUserCode("WDJBMJHTXX")).toBe("WDJB-MJHT");
  });
});

describe("shopifyStoreOf", () => {
  it("names the store a Shopify app login is for", () => {
    expect(shopifyStoreOf("Shopify: demo-store.myshopify.com")).toBe("demo-store.myshopify.com");
  });

  it("is null for any other login, or a name that is no store's", () => {
    expect(shopifyStoreOf("ganesh-laptop")).toBeNull();
    expect(shopifyStoreOf("Shopify: example.com")).toBeNull();
    expect(shopifyStoreOf("Shopify: <b>x</b>.myshopify.com")).toBeNull();
  });
});
