import type { Adapter } from "@auth/core/adapters";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../create-app.ts";
import { resolveDeps } from "../deps.ts";
import type { EmailMessage } from "../email/types.ts";
import type { Storage } from "../storage/types.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { AuthStore } from "../store/types.ts";
import { canonicalAuthOrigin, createAuthConfig } from "./config.ts";

const DASHBOARD_ORIGIN = "http://localhost:5173";
const SECRET = "test-secret-not-for-production-000000000000000=";

function memoryAuthStore(): AuthStore {
  const adapter: Adapter = {
    async getUserByEmail() {
      return null;
    },
    async createVerificationToken(token) {
      return token;
    },
    async useVerificationToken() {
      return null;
    },
  };
  return {
    adapter: () => adapter,
    recordAttempt: async () => 0,
    replaceCode: async () => {},
    revokeCodes: async () => {},
    forgetAttempts: async () => {},
  };
}

const noopStorage: Storage = {
  put: async () => {},
  presignGet: async (key) => `http://storage.internal/${key}`,
};

function createTestApp(options: { publicUrl: string; dashboardOrigin?: string }, sent: EmailMessage[]) {
  return createApp({
    store: { ...createMemoryStore(), auth: memoryAuthStore() },
    storage: noopStorage,
    emailer: {
      send: async (msg) => {
        sent.push(msg);
        return { id: "msg_test" };
      },
    },
    auth: {
      emailMode: "link",
      allowedEmailDomains: ["example.com"],
    },
    options: {
      secret: SECRET,
      publicUrl: options.publicUrl,
      dashboardOrigin: options.dashboardOrigin ?? DASHBOARD_ORIGIN,
    },
  });
}

function extractMagicLink(html: string): URL {
  const match = html.match(/href="([^"]+)"/);
  if (!match?.[1]) throw new Error(`No href found in email HTML: ${html}`);
  return new URL(match[1].replaceAll("&amp;", "&"));
}

async function requestMagicLink(
  app: ReturnType<typeof createApp>,
  {
    headers = {},
    callbackUrl,
    email = "victim@example.com",
  }: { headers?: Record<string, string>; callbackUrl?: string; email?: string },
) {
  const csrfRes = await app.request("/api/auth/csrf", { headers });
  expect(csrfRes.status).toBe(200);
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
  const cookie = csrfRes.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  const body = new URLSearchParams({
    csrfToken,
    email,
    ...(callbackUrl ? { callbackUrl } : {}),
  }).toString();

  return app.request("/api/auth/signin/magic-link", {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookie,
      ...headers,
    },
    body,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("canonicalAuthOrigin", () => {
  it("normalizes trailing slashes and preserves non-default ports", () => {
    expect(canonicalAuthOrigin("http://canonical.internal/")).toBe("http://canonical.internal");
    expect(canonicalAuthOrigin("http://localhost:8787/")).toBe("http://localhost:8787");
    expect(canonicalAuthOrigin("https://api.tellfix.app:443/prefix")).toBe("https://api.tellfix.app");
  });

  it("prefers AUTH_URL over publicUrl when explicitly set", () => {
    expect(canonicalAuthOrigin("http://canonical.internal", "https://auth.example.com/api/auth")).toBe(
      "https://auth.example.com",
    );
    expect(canonicalAuthOrigin("http://canonical.internal", "   ")).toBe("http://canonical.internal");
  });
});

describe("forwarded host poisoning protection", () => {
  it("pins magic-link URLs and rejects untrusted callbackUrl when AUTH_URL is unset", async () => {
    vi.stubEnv("AUTH_URL", "");
    const sent: EmailMessage[] = [];
    const app = createTestApp({ publicUrl: "http://canonical.internal" }, sent);

    const res = await requestMagicLink(app, {
      headers: {
        Host: "untrusted.example",
        "X-Forwarded-Host": "untrusted.example",
        "X-Forwarded-Proto": "https",
      },
      callbackUrl: "https://untrusted.example/post-login",
    });

    expect(res.status).toBe(302);
    expect(sent).toHaveLength(1);
    const link = extractMagicLink(sent[0]!.html);
    expect(link.origin).toBe("http://canonical.internal");
    expect(link.pathname).toBe("/api/auth/callback/magic-link");
    const callbackUrl = link.searchParams.get("callbackUrl");
    expect(callbackUrl).toBe(DASHBOARD_ORIGIN);
    expect(callbackUrl).not.toContain("untrusted.example");
  });

  it("handles publicUrl with trailing slash and non-default port when AUTH_URL is unset", async () => {
    vi.stubEnv("AUTH_URL", "");
    const sent: EmailMessage[] = [];
    const app = createTestApp({ publicUrl: "http://localhost:8787/" }, sent);

    const res = await requestMagicLink(app, {
      headers: {
        "X-Forwarded-Host": "untrusted.example",
        "X-Forwarded-Proto": "https",
      },
      callbackUrl: `${DASHBOARD_ORIGIN}/billing?plan=pro`,
    });

    expect(res.status).toBe(302);
    expect(sent).toHaveLength(1);
    const link = extractMagicLink(sent[0]!.html);
    expect(link.origin).toBe("http://localhost:8787");
    expect(link.pathname).toBe("/api/auth/callback/magic-link");
    expect(link.searchParams.get("callbackUrl")).toBe(`${DASHBOARD_ORIGIN}/billing?plan=pro`);
  });

  it("preserves AUTH_URL precedence when AUTH_URL is explicitly configured", async () => {
    vi.stubEnv("AUTH_URL", "https://auth.example.com/api/auth");
    const sent: EmailMessage[] = [];
    const app = createTestApp({ publicUrl: "http://canonical.internal" }, sent);

    const res = await requestMagicLink(app, {
      headers: {
        "X-Forwarded-Host": "untrusted.example",
        "X-Forwarded-Proto": "http",
      },
      callbackUrl: "https://untrusted.example/post-login",
    });

    expect(res.status).toBe(302);
    expect(sent).toHaveLength(1);
    const link = extractMagicLink(sent[0]!.html);
    expect(link.origin).toBe("https://auth.example.com");
    expect(link.pathname).toBe("/api/auth/callback/magic-link");
    expect(link.searchParams.get("callbackUrl")).toBe(DASHBOARD_ORIGIN);
  });
});

describe("callbacks.redirect and trustHost", () => {
  function buildDeps(publicUrl = "http://canonical.internal/") {
    return resolveDeps({
      store: { ...createMemoryStore(), auth: memoryAuthStore() },
      storage: noopStorage,
      auth: { emailMode: "link", allowedEmailDomains: ["example.com"] },
      options: { secret: SECRET, publicUrl, dashboardOrigin: DASHBOARD_ORIGIN },
    });
  }

  it("resolves relative paths and validates origins against configured publicUrl rather than baseUrl", () => {
    const deps = buildDeps("http://canonical.internal/");
    const redirect = createAuthConfig(deps, deps.auth!)().callbacks.redirect;
    const spoofedBaseUrl = "https://untrusted.example";

    expect(redirect({ url: "/billing", baseUrl: spoofedBaseUrl })).toBe("http://canonical.internal/billing");
    expect(redirect({ url: "//untrusted.example/steal", baseUrl: spoofedBaseUrl })).toBe(DASHBOARD_ORIGIN);
    expect(redirect({ url: "http://canonical.internal/api/me", baseUrl: spoofedBaseUrl })).toBe(
      "http://canonical.internal/api/me",
    );
    expect(redirect({ url: `${DASHBOARD_ORIGIN}/billing?plan=pro`, baseUrl: spoofedBaseUrl })).toBe(
      `${DASHBOARD_ORIGIN}/billing?plan=pro`,
    );
    expect(redirect({ url: "https://untrusted.example/post-login", baseUrl: spoofedBaseUrl })).toBe(DASHBOARD_ORIGIN);
    expect(redirect({ url: "not a url", baseUrl: spoofedBaseUrl })).toBe(DASHBOARD_ORIGIN);
  });

  it("gates trustHost on the pinned canonical origin for /api/auth/* requests", async () => {
    vi.stubEnv("AUTH_URL", "");
    const deps = buildDeps("http://canonical.internal");
    const getConfig = createAuthConfig(deps, deps.auth!);
    const app = new Hono();
    app.get("/api/auth/check", (c) => c.json({ trustHost: getConfig(c).trustHost }));

    const unpinned = await app.request("http://untrusted.example/api/auth/check");
    expect(await unpinned.json()).toEqual({ trustHost: false });

    const pinned = await app.request("http://canonical.internal/api/auth/check");
    expect(await pinned.json()).toEqual({ trustHost: true });
  });
});
