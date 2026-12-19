import { describe, expect, it } from "vitest";
import type { ProjectSummary } from "./api.ts";
import { EMPTY_MEMORY, originOf, pickProject, rememberPick, reportable } from "./projects.ts";

const project = (id: string, allowedOrigins: string[] = []): ProjectSummary => ({
  id,
  name: `Project ${id}`,
  key: `pk_${id}`,
  allowedOrigins,
});

const shop = project("shop", ["https://shop.acme.test"]);
const staging = project("staging");
const docs = project("docs");
const all = [shop, staging, docs];

describe("pickProject", () => {
  it("takes the project picked for this site first, over one that lists the site", () => {
    const memory = rememberPick(EMPTY_MEMORY, "https://shop.acme.test", "staging");
    expect(pickProject(all, "https://shop.acme.test", memory)).toEqual({ project: staging, reason: "remembered" });
  });

  it("takes the project that lists the site as an allowed origin", () => {
    expect(pickProject(all, "https://shop.acme.test", { byOrigin: {}, last: "docs" })).toEqual({
      project: shop,
      reason: "allowed-origin",
    });
  });

  it("takes the project whose wildcard covers the site, after one that lists it exactly", () => {
    const previews = project("previews", ["https://*.acme.test"]);
    expect(pickProject([staging, previews], "https://pr-7.acme.test", EMPTY_MEMORY)).toEqual({
      project: previews,
      reason: "allowed-origin",
    });
    expect(pickProject([previews, shop], "https://shop.acme.test", EMPTY_MEMORY)?.project).toBe(shop);
    for (const site of [
      "https://acme.test",
      "https://evilacme.test",
      "http://pr-7.acme.test",
      "https://pr-7.acme.test:8443",
    ]) {
      expect(pickProject([staging, previews], site, EMPTY_MEMORY)).toBeNull();
    }
  });

  it("takes the last pick on a site it knows nothing about", () => {
    const memory = rememberPick(EMPTY_MEMORY, "https://a.test", "docs");
    expect(pickProject(all, "https://b.test", memory)).toEqual({ project: docs, reason: "last" });
  });

  it("takes the only project there is", () => {
    expect(pickProject([staging], "https://b.test", EMPTY_MEMORY)).toEqual({ project: staging, reason: "only" });
  });

  it("leaves the pick to the person when there is nothing to go on", () => {
    expect(pickProject(all, "https://b.test", EMPTY_MEMORY)).toBeNull();
    expect(pickProject([], "https://b.test", EMPTY_MEMORY)).toBeNull();
  });

  it("forgets a pick whose project is gone", () => {
    const memory = rememberPick(EMPTY_MEMORY, "https://b.test", "deleted");
    expect(pickProject(all, "https://b.test", memory)).toBeNull();
  });
});

describe("rememberPick", () => {
  it("keeps one pick per site, and the latest as the last", () => {
    let memory = rememberPick(EMPTY_MEMORY, "https://a.test", "shop");
    memory = rememberPick(memory, "https://b.test", "docs");
    memory = rememberPick(memory, "https://a.test", "staging");
    expect(memory).toEqual({ byOrigin: { "https://a.test": "staging", "https://b.test": "docs" }, last: "staging" });
  });

  it("only sets the last pick for a page with no origin", () => {
    expect(rememberPick(EMPTY_MEMORY, null, "shop")).toEqual({ byOrigin: {}, last: "shop" });
  });
});

describe("originOf", () => {
  it("spells an origin as a project's allowed origins do", () => {
    expect(originOf("https://shop.acme.test/cart?x=1#y")).toBe("https://shop.acme.test");
    expect(originOf("http://localhost:3000/")).toBe("http://localhost:3000");
  });

  it("has none for other pages", () => {
    expect(originOf("file:///tmp/a.html")).toBeNull();
    expect(originOf("chrome://settings")).toBeNull();
    expect(originOf(undefined)).toBeNull();
    expect(originOf("not a url")).toBeNull();
  });
});

describe("reportable", () => {
  it("allows web pages and local files", () => {
    expect(reportable("https://shop.acme.test/")).toEqual({ ok: true });
    expect(reportable("http://localhost:5173/")).toEqual({ ok: true });
    expect(reportable("file:///home/me/page.html")).toEqual({ ok: true });
  });

  it("says why the browser's own pages and the add-on stores are out of reach", () => {
    for (const url of ["chrome://extensions", "about:addons", "edge://settings", "view-source:https://a.test"]) {
      expect(reportable(url)).toMatchObject({ ok: false, reason: expect.stringContaining("their own pages") });
    }
    for (const url of ["https://chromewebstore.google.com/detail/x", "https://addons.mozilla.org/en-US/firefox/"]) {
      expect(reportable(url)).toMatchObject({ ok: false, reason: expect.stringContaining("add-on stores") });
    }
    expect(reportable(undefined)).toMatchObject({ ok: false });
  });
});
