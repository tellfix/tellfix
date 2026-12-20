import { describe, expect, it } from "vitest";

import { resolveDeps, type AppDeps } from "../deps.ts";
import { isExempt } from "../lib/billing.ts";
import { PRODUCT_ENV_KEYS } from "../lib/dodo.ts";
import { activeReviewer } from "./reviewer.ts";
import type { Store } from "../store/types.ts";

// What resolveDeps refuses about the reviewers' account. The sign-in itself is
// in test/sign-in-code.int.test.ts.
function deps(auth: AppDeps["auth"]): AppDeps {
  const store = { auth: {}, teams: {} } as unknown as Store;
  return {
    store,
    storage: {} as AppDeps["storage"],
    auth,
    options: { secret: "s", dashboardOrigin: "https://app.test" },
  } as AppDeps;
}

const UNTIL = new Date("2099-01-01");

describe("the reviewers' account", () => {
  it("needs sign-in emails that carry a code, or the reviewer has nothing to type", () => {
    expect(() =>
      resolveDeps(deps({ emailMode: "link", reviewer: { email: "r@x.test", code: "314159", until: UNTIL } })),
    ).toThrow(/emailMode "code" or "both"/);
  });

  it("needs a 6-digit code, the length the login page takes", () => {
    expect(() =>
      resolveDeps(deps({ emailMode: "code", reviewer: { email: "r@x.test", code: "31415", until: UNTIL } })),
    ).toThrow(/6 digits/);
  });

  it("keeps the address lower-cased, the way Auth.js passes it along", () => {
    const resolved = resolveDeps(
      deps({ emailMode: "both", reviewer: { email: " R@X.test ", code: "314159", until: UNTIL } }),
    );
    expect(resolved.auth?.reviewer).toEqual({ email: "r@x.test", code: "314159", until: UNTIL });
  });

  it("refuses an address Auth.js would rewrite, which would then never match", () => {
    expect(() =>
      resolveDeps(
        deps({ emailMode: "code", reviewer: { email: "Reviewer <r@x.test>", code: "314159", until: UNTIL } }),
      ),
    ).toThrow(/plain address/);
  });

  it("needs a date for the code to stop working", () => {
    expect(() =>
      resolveDeps(
        deps({ emailMode: "code", reviewer: { email: "r@x.test", code: "314159", until: new Date("soon") } }),
      ),
    ).toThrow(/date to stop working/);
  });
});

describe("the reviewers' account and the paywall", () => {
  it("is let past it, since a reviewer can't pay", () => {
    const resolved = resolveDeps({
      ...deps({ emailMode: "code", reviewer: { email: "r@x.test", code: "314159", until: UNTIL } }),
      store: { auth: {}, teams: {}, billing: {} } as unknown as Store,
      billing: {
        // Fully configured, so the paywall is on and only the exempt get past.
        dodo: {
          apiKey: "k",
          environment: "test_mode",
          products: Object.fromEntries(Object.keys(PRODUCT_ENV_KEYS).map((pair) => [pair, `pdt_${pair}`])),
        },
        exemptEmails: ["us@x.test"],
      },
    } as unknown as AppDeps);
    expect(resolved.billing && isExempt(resolved.billing, "R@x.test")).toBe(true);
    expect(resolved.billing && isExempt(resolved.billing, "us@x.test")).toBe(true);
    expect(resolved.billing && isExempt(resolved.billing, "them@x.test")).toBe(false);
  });
});

describe("activeReviewer", () => {
  const reviewer = { email: "r@x.test", code: "314159", until: new Date("2027-01-31T00:00:00Z") };

  it("is the reviewer until the code stops working, then no one", () => {
    expect(activeReviewer(reviewer, new Date("2027-01-30T23:59:59Z"))).toBe(reviewer);
    expect(activeReviewer(reviewer, new Date("2027-01-31T00:00:00Z"))).toBeNull();
  });
});
