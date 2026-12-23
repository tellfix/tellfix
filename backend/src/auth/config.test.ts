import { createSign, generateKeyPairSync } from "node:crypto";
import type { Adapter, AdapterAccount, AdapterUser } from "@auth/core/adapters";
import type { GoogleProfile } from "@auth/core/providers/google";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../create-app.ts";
import { resolveDeps, type AppDeps } from "../deps.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { AuthStore, Store } from "../store/types.ts";
import { createAuthConfig } from "./config.ts";

const SECRET = "test-secret-that-is-long-enough-for-auth-js-32b";
const PUBLIC_URL = "http://localhost:8787";
const DASHBOARD_ORIGIN = "http://localhost:5173";
const GOOGLE_CLIENT_ID = "google-test-client-id";
const GOOGLE_CLIENT_SECRET = "google-test-client-secret";
const GOOGLE_ISSUER = "https://accounts.google.com";
const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS_URI = "https://www.googleapis.com/oauth2/v3/certs";

function createInMemoryAuthStore(seedUsers: AdapterUser[] = []): {
  store: AuthStore;
  users: AdapterUser[];
  accounts: AdapterAccount[];
} {
  const users: AdapterUser[] = seedUsers.map((u) => ({ ...u }));
  const accounts: AdapterAccount[] = [];

  const adapter: Adapter = {
    async createUser(user) {
      const created: AdapterUser = { ...user, id: user.id || crypto.randomUUID() };
      users.push(created);
      return created;
    },
    async getUser(id) {
      return users.find((u) => u.id === id) ?? null;
    },
    async getUserByEmail(email) {
      return users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null;
    },
    async getUserByAccount({ provider, providerAccountId }) {
      const account = accounts.find((a) => a.provider === provider && a.providerAccountId === providerAccountId);
      if (!account) return null;
      return users.find((u) => u.id === account.userId) ?? null;
    },
    async updateUser(user) {
      const existing = users.find((u) => u.id === user.id);
      if (!existing) throw new Error(`user ${user.id} not found`);
      Object.assign(existing, user);
      return existing;
    },
    async linkAccount(account) {
      accounts.push({ ...account });
      return account;
    },
  };

  return {
    users,
    accounts,
    store: {
      adapter: () => adapter,
      async recordAttempt() {
        return 1;
      },
      async replaceCode() {},
      async revokeCodes() {},
      async forgetAttempts() {},
    },
  };
}

function buildAuthConfig(allowedEmailDomains: readonly string[] = []) {
  const { store: authStore } = createInMemoryAuthStore();
  const store = {
    ...createMemoryStore(),
    auth: authStore,
    teams: {
      invitesForEmail: async () => [],
      listForUser: async () => [],
    },
  } as unknown as Store;
  const deps = resolveDeps({
    store,
    storage: {} as AppDeps["storage"],
    auth: {
      google: { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET },
      emailMode: "link",
      allowedEmailDomains,
    },
    options: {
      secret: SECRET,
      publicUrl: PUBLIC_URL,
      dashboardOrigin: DASHBOARD_ORIGIN,
    },
  });
  return createAuthConfig(deps, deps.auth!)();
}

function googleProfileFn() {
  const config = buildAuthConfig();
  const provider = config.providers.find((p) => "id" in p && p.id === "google");
  if (!provider || !("options" in provider)) {
    throw new Error("google provider is not registered");
  }
  const options = provider.options as {
    profile?: (profile: GoogleProfile) => {
      id: string;
      name: string;
      firstName: string | null;
      lastName: string | null;
      email: string | null;
      image: string;
    };
  };
  if (!options.profile) throw new Error("google profile mapper is missing");
  return options.profile;
}

function makeGoogleProfile(overrides: Record<string, unknown> = {}): GoogleProfile {
  return {
    aud: GOOGLE_CLIENT_ID,
    azp: GOOGLE_CLIENT_ID,
    email: "existing.user@example.com",
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 3600,
    family_name: "User",
    given_name: "Existing",
    iat: Math.floor(Date.now() / 1000),
    iss: GOOGLE_ISSUER,
    name: "Existing User",
    picture: "https://example.com/avatar.png",
    sub: "google-sub-123",
    ...overrides,
  } as GoogleProfile;
}

function signIdToken(
  payload: Record<string, unknown>,
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  kid: string,
): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${header}.${body}`;
  const signature = createSign("RSA-SHA256").update(signingInput).sign(privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

function collectSetCookies(res: Response, jar: Map<string, string>) {
  const raw = res.headers.getSetCookie();
  for (const header of raw) {
    const first = header.split(";")[0];
    if (!first) continue;
    const eq = first.indexOf("=");
    if (eq === -1) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (value === "") jar.delete(name);
    else jar.set(name, value);
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

describe("callbacks.signIn Google email_verified enforcement", () => {
  it("allows Google sign-in when profile.email_verified is strictly true", async () => {
    const { callbacks } = buildAuthConfig();
    const allowed = await callbacks.signIn({
      user: { email: "verified@example.com" },
      account: { provider: "google" },
      profile: { email_verified: true },
    });
    expect(allowed).toBe(true);
  });

  it.each([
    ["false", { email_verified: false }],
    ["undefined", { email_verified: undefined }],
    ["missing property", {}],
    ["null", { email_verified: null }],
    ['string "true"', { email_verified: "true" }],
    ["missing profile", undefined],
  ])("rejects Google sign-in when email_verified is %s", async (_label, profile) => {
    const { callbacks } = buildAuthConfig();
    const allowed = await callbacks.signIn({
      user: { email: "unverified@example.com" },
      account: { provider: "google" },
      profile,
    });
    expect(allowed).toBe(false);
  });

  it("still enforces allowedEmailDomains for verified Google sign-ins", async () => {
    const { callbacks } = buildAuthConfig(["allowed.test"]);
    expect(
      await callbacks.signIn({
        user: { email: "person@allowed.test" },
        account: { provider: "google" },
        profile: { email_verified: true },
      }),
    ).toBe(true);
    expect(
      await callbacks.signIn({
        user: { email: "person@other.test" },
        account: { provider: "google" },
        profile: { email_verified: true },
      }),
    ).toBe(false);
  });

  it("does not require email_verified for non-Google providers", async () => {
    const { callbacks } = buildAuthConfig(["allowed.test"]);
    expect(
      await callbacks.signIn({
        user: { email: "person@allowed.test" },
        account: { provider: "magic-link" },
      }),
    ).toBe(true);
  });
});

describe("google().profile email_verified defense in depth", () => {
  it("keeps email when profile.email_verified is strictly true", () => {
    const profile = googleProfileFn();
    const mapped = profile(makeGoogleProfile({ email_verified: true }));
    expect(mapped.email).toBe("existing.user@example.com");
  });

  it.each([
    ["false", false],
    ["undefined", undefined],
    ["null", null],
    ['string "true"', "true"],
  ])("sets email to null when profile.email_verified is %s", (_label, emailVerified) => {
    const profile = googleProfileFn();
    const mapped = profile(makeGoogleProfile({ email_verified: emailVerified }));
    expect(mapped.email).toBeNull();
  });
});

describe("Google OAuth callback end-to-end verification", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function runGoogleCallbackFlow(emailVerified: unknown) {
    const kid = "test-google-key-1";
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };

    const seededUser: AdapterUser = {
      id: "user_existing",
      email: "existing.user@example.com",
      emailVerified: new Date("2026-01-01T00:00:00Z"),
      name: "Existing User",
    };
    const { store: authStore, accounts } = createInMemoryAuthStore([seededUser]);
    const app = createApp({
      store: { ...createMemoryStore(), auth: authStore },
      storage: {} as AppDeps["storage"],
      auth: {
        google: { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET },
        emailMode: "off",
        allowedEmailDomains: ["example.com"],
      },
      options: {
        secret: SECRET,
        publicUrl: PUBLIC_URL,
        dashboardOrigin: DASHBOARD_ORIGIN,
      },
    });

    let capturedNonce: string | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${GOOGLE_ISSUER}/.well-known/openid-configuration`) {
        return Response.json({
          issuer: GOOGLE_ISSUER,
          authorization_endpoint: GOOGLE_AUTH_ENDPOINT,
          token_endpoint: GOOGLE_TOKEN_ENDPOINT,
          userinfo_endpoint: "https://openidconnect.googleapis.com/v1/userinfo",
          jwks_uri: GOOGLE_JWKS_URI,
          id_token_signing_alg_values_supported: ["RS256"],
        });
      }
      if (url === GOOGLE_JWKS_URI) {
        return Response.json({ keys: [jwk] });
      }
      if (url === GOOGLE_TOKEN_ENDPOINT) {
        const now = Math.floor(Date.now() / 1000);
        const idToken = signIdToken(
          {
            iss: GOOGLE_ISSUER,
            aud: GOOGLE_CLIENT_ID,
            azp: GOOGLE_CLIENT_ID,
            sub: "google-attacker-sub-999",
            email: "existing.user@example.com",
            email_verified: emailVerified,
            name: "Existing User",
            given_name: "Existing",
            family_name: "User",
            picture: "https://example.com/avatar.png",
            iat: now,
            exp: now + 3600,
            ...(capturedNonce ? { nonce: capturedNonce } : {}),
          },
          privateKey,
          kid,
        );
        return Response.json({
          access_token: "google-access-token",
          token_type: "Bearer",
          expires_in: 3600,
          id_token: idToken,
        });
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    const jar = new Map<string, string>();

    const csrfRes = await app.request(`${PUBLIC_URL}/api/auth/csrf`);
    expect(csrfRes.status).toBe(200);
    collectSetCookies(csrfRes, jar);
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };

    const signinRes = await app.request(`${PUBLIC_URL}/api/auth/signin/google`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: cookieHeader(jar),
      },
      body: new URLSearchParams({ csrfToken, callbackUrl: `${DASHBOARD_ORIGIN}/` }).toString(),
    });
    expect(signinRes.status).toBe(302);
    collectSetCookies(signinRes, jar);

    const authRedirect = new URL(signinRes.headers.get("location")!);
    const state = authRedirect.searchParams.get("state");
    capturedNonce = authRedirect.searchParams.get("nonce");

    const callbackUrl = new URL(`${PUBLIC_URL}/api/auth/callback/google`);
    callbackUrl.searchParams.set("code", "test-auth-code");
    if (state) callbackUrl.searchParams.set("state", state);

    const callbackRes = await app.request(callbackUrl.toString(), {
      method: "GET",
      headers: { cookie: cookieHeader(jar) },
    });
    const callbackSetCookies = callbackRes.headers.getSetCookie();
    collectSetCookies(callbackRes, jar);

    const meRes = await app.request(`${PUBLIC_URL}/api/me`, {
      method: "GET",
      headers: { cookie: cookieHeader(jar) },
    });

    const sessionRes = await app.request(`${PUBLIC_URL}/api/auth/session`, { headers: { cookie: cookieHeader(jar) } });

    return { callbackRes, callbackSetCookies, accounts, meRes, session: await sessionRes.json() };
  }

  it("rejects an unverified Google OIDC id_token with AccessDenied and does not link or sign in", async () => {
    const { callbackRes, callbackSetCookies, accounts, meRes } = await runGoogleCallbackFlow(false);

    expect(callbackRes.status).toBe(302);
    const location = callbackRes.headers.get("location") ?? "";
    expect(location).toContain("error=AccessDenied");
    expect(callbackSetCookies.some((c) => c.startsWith("authjs.session-token="))).toBe(false);
    expect(accounts).toHaveLength(0);
    expect(meRes.status).toBe(401);
  });

  it("links and signs in an existing user when Google OIDC id_token has email_verified: true", async () => {
    const { callbackRes, callbackSetCookies, accounts, meRes, session } = await runGoogleCallbackFlow(true);

    expect(callbackRes.status).toBe(302);
    const location = callbackRes.headers.get("location") ?? "";
    expect(location).toBe(`${DASHBOARD_ORIGIN}/`);
    expect(callbackSetCookies.some((c) => c.startsWith("authjs.session-token="))).toBe(true);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.userId).toBe("user_existing");
    expect(accounts[0]?.provider).toBe("google");
    expect(meRes.status).toBe(200);
    // the id too: the dashboard shows Edit on your own comments by it
    expect(session).toMatchObject({ user: { id: "user_existing", email: "existing.user@example.com" } });
  });
});
