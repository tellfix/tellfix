import { describe, expect, it } from "vitest";
import {
  detectDeviceType,
  evaluateWidgetTargeting,
  matchPathPattern,
  normalizeWidgetTargeting,
  parseWidgetTargeting,
  validateTargetingPathPattern,
} from "./targeting.ts";

describe("validateTargetingPathPattern", () => {
  it("accepts valid path patterns with * and ** wildcards", () => {
    expect(validateTargetingPathPattern("/checkout/*")).toEqual({ ok: true, pattern: "/checkout/*" });
    expect(validateTargetingPathPattern(" /app/** ")).toEqual({ ok: true, pattern: "/app/**" });
    expect(validateTargetingPathPattern("/pricing")).toEqual({ ok: true, pattern: "/pricing" });
    expect(validateTargetingPathPattern("/")).toEqual({ ok: true, pattern: "/" });
  });

  it("rejects empty, missing leading slash, spaces, query/hash, triple star, and overly long patterns", () => {
    expect(validateTargetingPathPattern("").ok).toBe(false);
    expect(validateTargetingPathPattern("checkout/*").ok).toBe(false);
    expect(validateTargetingPathPattern("https://app.acme.com/checkout").ok).toBe(false);
    expect(validateTargetingPathPattern("/checkout /billing").ok).toBe(false);
    expect(validateTargetingPathPattern("/checkout?step=1").ok).toBe(false);
    expect(validateTargetingPathPattern("/checkout#billing").ok).toBe(false);
    expect(validateTargetingPathPattern("/checkout/***").ok).toBe(false);
    expect(validateTargetingPathPattern(`/${"a".repeat(200)}`).ok).toBe(false);
  });
});

describe("matchPathPattern", () => {
  it("matches exact paths and ignores trailing slashes", () => {
    expect(matchPathPattern("/pricing", "/pricing")).toBe(true);
    expect(matchPathPattern("/pricing", "/pricing/")).toBe(true);
    expect(matchPathPattern("/pricing/", "/pricing")).toBe(true);
    expect(matchPathPattern("/", "/")).toBe(true);
    expect(matchPathPattern("/", "/pricing")).toBe(false);
  });

  it("matches single-segment wildcards with *", () => {
    expect(matchPathPattern("/checkout/*", "/checkout/billing")).toBe(true);
    expect(matchPathPattern("/checkout/*", "/checkout/billing/confirm")).toBe(false);
    expect(matchPathPattern("/app/*/settings", "/app/123/settings")).toBe(true);
    expect(matchPathPattern("/app/*/settings", "/app/123/456/settings")).toBe(false);
    expect(matchPathPattern("/blog/post-*", "/blog/post-42")).toBe(true);
  });

  it("matches multi-segment wildcards with **", () => {
    expect(matchPathPattern("/checkout/**", "/checkout")).toBe(true);
    expect(matchPathPattern("/checkout/**", "/checkout/billing")).toBe(true);
    expect(matchPathPattern("/checkout/**", "/checkout/billing/confirm")).toBe(true);
    expect(matchPathPattern("/**", "/anything/at/all")).toBe(true);
    expect(matchPathPattern("/**/checkout/**", "/en/us/checkout/billing")).toBe(true);
  });

  it("strips query and hash from candidate pathnames", () => {
    expect(matchPathPattern("/checkout/*", "/checkout/billing?step=2#card")).toBe(true);
  });

  it("matches a typed path against the encoded one the browser reports", () => {
    expect(matchPathPattern("/café/*", "/caf%C3%A9/menu")).toBe(true);
    expect(matchPathPattern("/caf%C3%A9/*", "/café/menu")).toBe(true);
    // an escaped slash is no new segment, and a malformed escape matches as written
    expect(matchPathPattern("/files/*", "/files/a%2Fb")).toBe(true);
    expect(matchPathPattern("/100%", "/100%")).toBe(true);
  });

  it("takes a * in the address as a character, not as the wildcard's own", () => {
    expect(matchPathPattern("/*", "/*abc")).toBe(true);
  });

  it("handles pathological wildcard inputs in linear time without backtracking", () => {
    const start = performance.now();
    const pattern = `/${"a*".repeat(40)}b`;
    const candidate = `/${"a".repeat(100)}c`;
    expect(matchPathPattern(pattern, candidate)).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("detectDeviceType", () => {
  it("classifies mobile, tablet, and desktop breakpoints", () => {
    expect(detectDeviceType(375)).toBe("mobile");
    expect(detectDeviceType(767)).toBe("mobile");
    expect(detectDeviceType(768)).toBe("tablet");
    expect(detectDeviceType(1023)).toBe("tablet");
    expect(detectDeviceType(1024)).toBe("desktop");
    expect(detectDeviceType(1440)).toBe("desktop");
  });
});

describe("evaluateWidgetTargeting", () => {
  it("allows everything when policy is null or empty", () => {
    expect(evaluateWidgetTargeting(null, { pathname: "/checkout", device: "mobile" })).toEqual({
      matched: true,
      reason: "unrestricted",
    });
    expect(evaluateWidgetTargeting({}, { pathname: "/checkout", device: "mobile" })).toEqual({
      matched: true,
      reason: "unrestricted",
    });
  });

  it("gives excludePaths precedence over includePaths", () => {
    const policy = { includePaths: ["/app/**"], excludePaths: ["/app/checkout/*"] };
    expect(evaluateWidgetTargeting(policy, { pathname: "/app/dashboard", device: "desktop" })).toEqual({
      matched: true,
      reason: "included_path",
      matchedPattern: "/app/**",
    });
    expect(evaluateWidgetTargeting(policy, { pathname: "/app/checkout/billing", device: "desktop" })).toEqual({
      matched: false,
      reason: "excluded_path",
      matchedPattern: "/app/checkout/*",
    });
    expect(evaluateWidgetTargeting(policy, { pathname: "/marketing", device: "desktop" })).toEqual({
      matched: false,
      reason: "not_included_path",
    });
  });

  it("enforces device restrictions", () => {
    const policy = { devices: ["desktop" as const] };
    expect(evaluateWidgetTargeting(policy, { pathname: "/", device: "desktop" }).matched).toBe(true);
    expect(evaluateWidgetTargeting(policy, { pathname: "/", device: "mobile" })).toEqual({
      matched: false,
      reason: "device_mismatch",
    });
  });

  it("enforces AND-ed segment conditions for equals, not_equals, and contains", () => {
    const policy = {
      segments: [
        { field: "Plan", operator: "equals" as const, value: "Beta" },
        { field: "Role", operator: "not_equals" as const, value: "Guest" },
        { field: "Org", operator: "contains" as const, value: "acme" },
      ],
    };

    expect(
      evaluateWidgetTargeting(policy, {
        pathname: "/",
        device: "desktop",
        fields: [
          { label: "plan", value: "beta" },
          { label: "Role", value: "Admin" },
          { label: "Org", value: "Acme Corp" },
        ],
      }).matched,
    ).toBe(true);

    expect(
      evaluateWidgetTargeting(policy, {
        pathname: "/",
        device: "desktop",
        fields: [{ label: "Plan", value: "Pro" }],
      }),
    ).toEqual({ matched: false, reason: "segment_mismatch" });

    expect(
      evaluateWidgetTargeting(policy, {
        pathname: "/",
        device: "desktop",
        fields: [
          { label: "Plan", value: "Beta" },
          { label: "Role", value: "Guest" },
          { label: "Org", value: "Acme Corp" },
        ],
      }),
    ).toEqual({ matched: false, reason: "segment_mismatch" });
  });
});

describe("normalizeWidgetTargeting and parseWidgetTargeting", () => {
  it("normalizes empty policies or all-three-devices policies to null", () => {
    expect(normalizeWidgetTargeting({ devices: ["desktop", "tablet", "mobile"] })).toBeNull();
    expect(normalizeWidgetTargeting({ includePaths: [], excludePaths: [], segments: [] })).toBeNull();
  });

  it("deduplicates paths and strips invalid entries in parseWidgetTargeting", () => {
    expect(
      parseWidgetTargeting({
        includePaths: ["/app/*", "/app/*", 42],
        devices: ["desktop", "watch"],
        segments: [
          { field: "Plan", operator: "equals", value: "Beta" },
          { field: "Bad", operator: "regex", value: "x" },
        ],
      }),
    ).toEqual({
      includePaths: ["/app/*"],
      devices: ["desktop"],
      segments: [{ field: "Plan", operator: "equals", value: "Beta" }],
    });
  });
});
