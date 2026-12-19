import { describe, expect, it } from "vitest";

import { ALL_MODULES, EVERY_MODULE, modulesFrom } from "./modules.ts";

describe("modulesFrom", () => {
  it("is what /api/me lists", () => {
    expect([...modulesFrom({ modules: ["teams", "billing"] })]).toEqual(["teams", "billing"]);
  });

  it("is nothing optional for a backend of only the core", () => {
    expect(modulesFrom({ modules: [] }).size).toBe(0);
  });

  it("is everything for a backend from before modules were listed", () => {
    expect([...modulesFrom({ user: { email: "a@b.c" } })]).toEqual([...ALL_MODULES]);
    expect([...modulesFrom(null)]).toEqual([...ALL_MODULES]);
  });

  it("has API tokens only when the backend says so", () => {
    expect(modulesFrom({ modules: ["teams", "tokens"] }).has("tokens")).toBe(true);
    // An older backend lists nothing, and has no tokens to manage.
    expect(modulesFrom(null).has("tokens")).toBe(false);
  });

  it("has review links only when the backend says so", () => {
    expect(modulesFrom({ modules: ["reviewLinks"] }).has("reviewLinks")).toBe(true);
    expect(modulesFrom(null).has("reviewLinks")).toBe(false);
  });

  it("has collaboration only when the backend says so", () => {
    expect(modulesFrom({ modules: ["collaboration"] }).has("collaboration")).toBe(true);
    expect(modulesFrom(null).has("collaboration")).toBe(false);
  });

  it("has shares only when the backend says so", () => {
    expect(modulesFrom({ modules: ["shares"] }).has("shares")).toBe(true);
    expect(modulesFrom(null).has("shares")).toBe(false);
  });

  it("knows every part, so a failed /api/me can assume them all", () => {
    expect(EVERY_MODULE).toEqual([...ALL_MODULES, "tokens", "reviewLinks", "collaboration", "shares"]);
  });

  it("ignores modules this dashboard doesn't know", () => {
    expect([...modulesFrom({ modules: ["features", "chat", 7] })]).toEqual(["features"]);
  });
});
