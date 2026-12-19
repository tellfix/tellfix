import { describe, expect, it } from "vitest";

import { isOriginAllowed, isValidAllowedOrigin } from "./origins.ts";

describe("isValidAllowedOrigin", () => {
  it("accepts exact origins with optional ports", () => {
    expect(isValidAllowedOrigin("https://app.example.com")).toBe(true);
    expect(isValidAllowedOrigin("https://app.example")).toBe(true);
    expect(isValidAllowedOrigin("http://localhost:3000")).toBe(true);
    expect(isValidAllowedOrigin("http://127.0.0.1:5173")).toBe(true);
  });

  it("accepts leftmost subdomain wildcards with at least two domain labels", () => {
    expect(isValidAllowedOrigin("https://*.example.com")).toBe(true);
    expect(isValidAllowedOrigin("http://*.example.com")).toBe(true);
    expect(isValidAllowedOrigin("https://*.staging.example.com")).toBe(true);
    expect(isValidAllowedOrigin("https://*.example.com:8443")).toBe(true);
  });

  it("accepts localhost port wildcards", () => {
    expect(isValidAllowedOrigin("http://localhost:*")).toBe(true);
    expect(isValidAllowedOrigin("https://localhost:*")).toBe(true);
    expect(isValidAllowedOrigin("http://127.0.0.1:*")).toBe(true);
    expect(isValidAllowedOrigin("https://127.0.0.1:*")).toBe(true);
  });

  it("rejects wildcard TLDs, bare wildcards, non-leftmost wildcards, and paths", () => {
    expect(isValidAllowedOrigin("https://*.com")).toBe(false);
    expect(isValidAllowedOrigin("https://*")).toBe(false);
    expect(isValidAllowedOrigin("*")).toBe(false);
    expect(isValidAllowedOrigin("*.example.com")).toBe(false);
    expect(isValidAllowedOrigin("https://*.*.example.com")).toBe(false);
    expect(isValidAllowedOrigin("https://sub.*.example.com")).toBe(false);
    expect(isValidAllowedOrigin("https://foo*.example.com")).toBe(false);
    expect(isValidAllowedOrigin("https://example.com:*")).toBe(false);
    expect(isValidAllowedOrigin("https://*.example.com/path")).toBe(false);
    expect(isValidAllowedOrigin("https://app.example.com/path")).toBe(false);
    expect(isValidAllowedOrigin("ftp://*.example.com")).toBe(false);
  });

  it("rejects wildcards as wide as a public suffix or over an IP address", () => {
    expect(isValidAllowedOrigin("https://*.co.uk")).toBe(false);
    expect(isValidAllowedOrigin("https://*.com.au")).toBe(false);
    expect(isValidAllowedOrigin("https://*.0.0.1")).toBe(false);
    expect(isValidAllowedOrigin("https://*.example.co.uk")).toBe(true);
    expect(isValidAllowedOrigin("https://*.example.io")).toBe(true);
  });
});

describe("isOriginAllowed", () => {
  it("matches exact origins case-insensitively", () => {
    expect(isOriginAllowed("https://app.example.com", ["https://app.example.com"])).toBe(true);
    expect(isOriginAllowed("HTTPS://APP.EXAMPLE.COM", ["https://app.example.com"])).toBe(true);
    expect(isOriginAllowed("https://other.example.com", ["https://app.example.com"])).toBe(false);
  });

  it("matches wildcard subdomains and requires a leading dot", () => {
    const allowed = ["https://*.example.com"];
    expect(isOriginAllowed("https://app.example.com", allowed)).toBe(true);
    expect(isOriginAllowed("https://pr-42.staging.example.com", allowed)).toBe(true);
    // Rejects spoofing without leading dot, bare apex, scheme mismatch, and port mismatch.
    expect(isOriginAllowed("https://evil-example.com", allowed)).toBe(false);
    expect(isOriginAllowed("https://example.com", allowed)).toBe(false);
    expect(isOriginAllowed("http://app.example.com", allowed)).toBe(false);
    expect(isOriginAllowed("https://app.example.com:8443", allowed)).toBe(false);
  });

  it("matches wildcard subdomains with explicit ports", () => {
    const allowed = ["https://*.example.com:8443"];
    expect(isOriginAllowed("https://app.example.com:8443", allowed)).toBe(true);
    expect(isOriginAllowed("https://app.example.com", allowed)).toBe(false);
  });

  it("matches localhost and 127.0.0.1 on any port for http://localhost:*", () => {
    const allowed = ["http://localhost:*"];
    expect(isOriginAllowed("http://localhost", allowed)).toBe(true);
    expect(isOriginAllowed("http://localhost:3000", allowed)).toBe(true);
    expect(isOriginAllowed("http://localhost:5173", allowed)).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1", allowed)).toBe(true);
    expect(isOriginAllowed("http://127.0.0.1:8080", allowed)).toBe(true);
    // Rejects scheme mismatch and spoofed localhost subdomains.
    expect(isOriginAllowed("https://localhost:3000", allowed)).toBe(false);
    expect(isOriginAllowed("http://localhost.evil.com:3000", allowed)).toBe(false);
    expect(isOriginAllowed("http://127.0.0.1.evil.com:3000", allowed)).toBe(false);
  });

  it("matches the IPv6 loopback for a localhost wildcard, and only loopback hosts", () => {
    const allowed = ["http://localhost:*"];
    expect(isOriginAllowed("http://[::1]:3000", allowed)).toBe(true);
    expect(isOriginAllowed("http://[::2]:3000", allowed)).toBe(false);
    expect(isOriginAllowed("http://127.0.0.2:3000", allowed)).toBe(false);
    expect(isOriginAllowed("http://localhost.:3000", allowed)).toBe(false);
    expect(isOriginAllowed("http://evil.com@localhost:3000", allowed)).toBe(false);
  });

  it("cannot be bypassed by a look-alike host, user info, a trailing dot or another port", () => {
    const allowed = ["https://*.example.com"];
    for (const origin of [
      "https://evilexample.com",
      "https://example.com.evil.com",
      "https://app.example.com.evil.com",
      "https://app.example.com.",
      "https://app.example.com:444",
      "https://app.example.com@evil.com",
      "https://evil.com@app.example.com",
      "https://evil.com\\.example.com",
      "https://app.example.com/",
      "https://app.example.com?x",
      "wss://app.example.com",
      "null",
      "",
    ]) {
      expect(isOriginAllowed(origin, allowed), origin).toBe(false);
    }
    expect(isOriginAllowed("HTTPS://APP.EXAMPLE.COM", allowed)).toBe(true);
    expect(isOriginAllowed("https://app.example.com:443", ["https://*.example.com"])).toBe(false);
    expect(isOriginAllowed("https://xn--bcher-kva.example.com", allowed)).toBe(true);
  });

  it("ignores a stored wildcard that is too wide", () => {
    expect(isOriginAllowed("https://evil.co.uk", ["https://*.co.uk"])).toBe(false);
  });

  it("returns false for empty allowlists or malformed origins", () => {
    expect(isOriginAllowed("https://app.example.com", [])).toBe(false);
    expect(isOriginAllowed("not-a-url", ["https://*.example.com"])).toBe(false);
    expect(isOriginAllowed("https://app.example.com/path", ["https://*.example.com"])).toBe(false);
  });
});
