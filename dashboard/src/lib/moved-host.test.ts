import { describe, expect, it } from "vitest";

import { movedTo } from "./moved-host";

const at = (url: string) => {
  const u = new URL(url);
  return { hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash };
};

describe("movedTo", () => {
  it("sends dashboard pages on api.tellfix.app to the same place on app.tellfix.app", () => {
    expect(movedTo(at("https://api.tellfix.app/projects/p1/issues/iss_1?tab=replay#t=4"))).toBe(
      "https://app.tellfix.app/projects/p1/issues/iss_1?tab=replay#t=4",
    );
  });

  it("keeps a path that starts with // on app.tellfix.app", () => {
    expect(movedTo(at("https://api.tellfix.app//evil.com"))).toBe("https://app.tellfix.app//evil.com");
  });

  it("leaves every other host alone", () => {
    expect(movedTo(at("https://app.tellfix.app/projects"))).toBeNull();
    expect(movedTo(at("http://localhost:5173/"))).toBeNull();
  });
});
