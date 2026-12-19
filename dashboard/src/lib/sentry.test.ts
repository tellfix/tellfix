import { describe, expect, it } from "vitest";

import { sentryOrgFrom } from "./sentry";

describe("sentryOrgFrom", () => {
  it("takes a slug, or reads it from a pasted Sentry address", () => {
    expect(sentryOrgFrom(" Acme ")).toBe("acme");
    expect(sentryOrgFrom("https://acme-inc.sentry.io/issues/?project=1")).toBe("acme-inc");
    expect(sentryOrgFrom("acme.sentry.io")).toBe("acme");
  });

  it("is empty for nothing, to clear it, and null for what isn't a slug", () => {
    expect(sentryOrgFrom("  ")).toBe("");
    expect(sentryOrgFrom("my org")).toBeNull();
    expect(sentryOrgFrom("https://example.com/acme")).toBeNull();
  });
});
