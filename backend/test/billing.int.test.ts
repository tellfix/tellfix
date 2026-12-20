import type { Me } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { env } from "../src/env.ts";
import type { DodoSettings } from "../src/lib/dodo.ts";
import { authCookie, expireTrial, makeProject, makeUser, seedTrial, subscribeUser } from "./helpers.ts";
import { getStore } from "../src/store/index.ts";
import { stored } from "./harness.ts";

/** An Account that has never paid - the state this whole file is about. */
function unpaidUser(email?: string) {
  return makeUser(email, { subscribed: false });
}

describe("GET /api/billing/subscription", () => {
  it("requires auth", async () => {
    expect((await app.request("/api/billing/subscription")).status).toBe(401);
  });

  it("starts a 14-day cardless free trial for a fresh account", async () => {
    const me = await unpaidUser();
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      subscription: null;
      exempt: boolean;
      hasAccess: boolean;
      trial: { status: string; totalDays: number; daysRemaining: number; startedAt: string; endsAt: string };
    };
    expect(body).toMatchObject({
      subscription: null,
      exempt: false,
      hasAccess: true,
      trial: {
        status: "active",
        totalDays: 14,
        daysRemaining: 14,
      },
    });
    // Subsequent calls never reset the trial clock.
    const second = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    const secondBody = (await second.json()) as typeof body;
    expect(secondBody.trial.startedAt).toBe(body.trial.startedAt);
    expect(secondBody.trial.endsAt).toBe(body.trial.endsAt);
  });

  it("reports expired trial and no access once trialEndsAt has passed", async () => {
    const me = await unpaidUser();
    await expireTrial(me);
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      subscription: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
      trial: {
        status: "expired",
        totalDays: 14,
        daysRemaining: 0,
      },
    });
  });

  it("ends trial state immediately when a paid subscription activates", async () => {
    const me = await unpaidUser();
    await seedTrial(me);
    await subscribeUser(me.id, "active");
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      exempt: false,
      hasAccess: true,
      trial: null,
      subscription: { status: "active", hasAccess: true },
    });
  });

  it("reports access once a subscription is active", async () => {
    const me = await unpaidUser();
    await subscribeUser(me.id, "active");
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    const body = (await res.json()) as {
      hasAccess: boolean;
      subscription: { plan: string; ticketsPerPeriod: number; hasAccess: boolean };
    };
    expect(body.hasAccess).toBe(true);
    expect(body.subscription.plan).toBe("pro");
    expect(body.subscription.ticketsPerPeriod).toBe(1_000);
  });

  // An allowance resets per billing cycle, and an annual cycle is a year -
  // which is why the annual Dodo products carry 12x the free threshold.
  // Reporting the monthly number would understate it by a factor of twelve.
  it("reports the annual allowance as 12x the monthly one", async () => {
    const me = await unpaidUser();
    await subscribeUser(me.id, "active", { plan: "pro", period: "annual" });
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    const body = (await res.json()) as { subscription: { ticketsPerPeriod: number } };
    expect(body.subscription.ticketsPerPeriod).toBe(12_000);
  });

  it("reports Business annual at 60,000", async () => {
    const me = await unpaidUser();
    await subscribeUser(me.id, "active", { plan: "business", period: "annual" });
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    const body = (await res.json()) as { subscription: { ticketsPerPeriod: number } };
    expect(body.subscription.ticketsPerPeriod).toBe(60_000);
  });

  it("leaves the monthly allowance unmultiplied", async () => {
    const me = await unpaidUser();
    await subscribeUser(me.id, "active", { plan: "business", period: "monthly" });
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    const body = (await res.json()) as { subscription: { ticketsPerPeriod: number } };
    expect(body.subscription.ticketsPerPeriod).toBe(5_000);
  });

  it.each(["cancelled", "expired", "on_hold", "pending"] as const)(
    "does not grant access or a new free trial while %s",
    async (status) => {
      const me = await unpaidUser();
      await subscribeUser(me.id, status);
      const res = await app.request("/api/billing/subscription", {
        headers: { cookie: await authCookie(me.id) },
      });
      const body = (await res.json()) as { hasAccess: boolean; trial: unknown };
      expect(body.hasAccess).toBe(false);
      expect(body.trial).toBeNull();
      expect(await stored.trial(me.email)).toBeNull();
    },
  );

  // A checkout that leaves a subscription granting nothing (left pending, or
  // a first payment that failed) must not cut a running trial short.
  it.each(["pending", "on_hold"] as const)(
    "keeps a running trial when a checkout leaves the subscription %s",
    async (status) => {
      const me = await unpaidUser();
      await seedTrial(me);
      await subscribeUser(me.id, status);
      const cookie = await authCookie(me.id);
      const res = await app.request("/api/billing/subscription", { headers: { cookie } });
      expect(await res.json()).toMatchObject({
        hasAccess: true,
        trial: { status: "active" },
        subscription: { status, hasAccess: false },
      });
      expect((await app.request("/api/projects", { headers: { cookie } })).status).toBe(200);
    },
  );

  it("ends access when the trial runs out, whatever the leftover subscription", async () => {
    const me = await unpaidUser();
    await expireTrial(me);
    await subscribeUser(me.id, "pending");
    const cookie = await authCookie(me.id);
    const res = await app.request("/api/billing/subscription", { headers: { cookie } });
    expect(await res.json()).toMatchObject({ hasAccess: false, trial: null });
    expect((await app.request("/api/projects", { headers: { cookie } })).status).toBe(402);
  });
});

describe("the paywall", () => {
  it("grants a fresh account immediate trial access to list and create projects", async () => {
    const me = await unpaidUser();
    const cookie = await authCookie(me.id);

    const listRes = await app.request("/api/projects", { headers: { cookie } });
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual([]);

    const createRes = await app.request("/api/projects", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme Store" }),
    });
    expect(createRes.status).toBe(201);
    expect(await stored.trial(me.email)).not.toBeNull();
  });

  it("never restarts a trial: not for a new Account with the same address, nor for a new project", async () => {
    const email = `Again-${crypto.randomUUID()}@test.local`;
    const first = await unpaidUser(email);
    await expireTrial(first);
    // The trial outlives its Account.
    const adapter = getStore().auth.adapter();
    expect(adapter.deleteUser).toBeDefined();
    await adapter.deleteUser!(first.id);
    expect(await stored.trial(email)).toMatchObject({ userId: null });

    const again = await unpaidUser(email.toLowerCase());
    const cookie = await authCookie(again.id);
    const state = await app.request("/api/billing/subscription", { headers: { cookie } });
    expect(await state.json()).toMatchObject({ hasAccess: false, trial: { status: "expired" } });
    expect((await app.request("/api/projects", { headers: { cookie } })).status).toBe(402);
    // A new project would be a new Team: it doesn't bring the trial back.
    const created = await app.request("/api/projects", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Second try" }),
    });
    expect(created.status).toBe(402);
    expect((await stored.trial(email))?.endsAt.getTime()).toBeLessThan(Date.now());
  });

  it("blocks /api/projects with 402 when the trial has expired", async () => {
    const me = await unpaidUser();
    await expireTrial(me);
    const res = await app.request("/api/projects", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "subscription_required" });
  });

  it("blocks the nested project route too when the trial has expired", async () => {
    const me = await unpaidUser();
    await expireTrial(me);
    const project = await makeProject(me.id);
    const res = await app.request(`/api/projects/${project.id}`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(402);
  });

  it("blocks /api/issues when the trial has expired", async () => {
    const me = await unpaidUser();
    await expireTrial(me);
    const res = await app.request("/api/issues", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(402);
  });

  it("keeps /ingest accepting widget reports even after the trial expires", async () => {
    const me = await unpaidUser();
    await expireTrial(me);
    const project = await makeProject(me.id);
    const fd = new FormData();
    fd.append(
      "json",
      JSON.stringify({
        projectKey: project.key,
        region: { x: 1, y: 2, width: 3, height: 4 },
        text: "still captured after trial expiry",
        metadata: {
          url: "http://host/app",
          title: "App",
          viewport: { width: 800, height: 600 },
          devicePixelRatio: 1,
          userAgent: "UA",
          language: "en",
          timezone: "UTC",
          consoleErrors: [],
        },
      }),
    );
    fd.append(
      "screenshot",
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], "s.png", { type: "image/png" }),
    );
    const res = await app.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
  });

  it("lets a subscriber through", async () => {
    const me = await unpaidUser();
    await subscribeUser(me.id, "active");
    const res = await app.request("/api/projects", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
  });

  it("still 401s before it 402s - auth is checked first", async () => {
    expect((await app.request("/api/projects")).status).toBe(401);
  });

  it("leaves /api/me open so the dashboard shell can render unpaid", async () => {
    const me = await unpaidUser();
    const res = await app.request("/api/me", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
  });

  it("leaves /api/billing open so the paywall has an exit", async () => {
    const me = await unpaidUser();
    const res = await app.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
  });
});

describe("exempt accounts", () => {
  it("gets access with no subscription at all", async () => {
    const me = await unpaidUser("founder@tellfix.test");
    env.BILLING_EXEMPT_EMAILS.push("founder@tellfix.test");
    try {
      const res = await app.request("/api/projects", {
        headers: { cookie: await authCookie(me.id, "founder@tellfix.test") },
      });
      expect(res.status).toBe(200);
      const state = await app.request("/api/billing/subscription", {
        headers: { cookie: await authCookie(me.id, "founder@tellfix.test") },
      });
      expect(await state.json()).toEqual({
        subscription: null,
        trial: null,
        exempt: true,
        coveredByTeam: false,
        hasAccess: true,
      });
      expect(await stored.trial(me.email)).toBeNull();
    } finally {
      env.BILLING_EXEMPT_EMAILS.pop();
    }
  });

  it("covers everyone while BILLING_DISABLED is on", async () => {
    const me = await unpaidUser("anyone@tellfix.test");
    const deps = fromEnv();
    const free = createApp({ ...deps, billing: { ...deps.billing!, disabled: true } });
    const res = await free.request("/api/projects", {
      headers: { cookie: await authCookie(me.id, "anyone@tellfix.test") },
    });
    expect(res.status).toBe(200);
    const state = await free.request("/api/billing/subscription", {
      headers: { cookie: await authCookie(me.id, "anyone@tellfix.test") },
    });
    expect(await state.json()).toMatchObject({ exempt: true, hasAccess: true });
  });

  it("matches case-insensitively - OAuth casing need not match the env var", async () => {
    const me = await unpaidUser("Mixed@Tellfix.test");
    env.BILLING_EXEMPT_EMAILS.push("mixed@tellfix.test");
    try {
      const res = await app.request("/api/projects", {
        headers: { cookie: await authCookie(me.id, "Mixed@Tellfix.test") },
      });
      expect(res.status).toBe(200);
    } finally {
      env.BILLING_EXEMPT_EMAILS.pop();
    }
  });
});

describe("POST /api/billing/checkout", () => {
  it("requires auth", async () => {
    expect((await app.request("/api/billing/checkout", { method: "POST" })).status).toBe(401);
  });

  it("rejects an unknown plan", async () => {
    const me = await unpaidUser();
    const res = await app.request("/api/billing/checkout", {
      method: "POST",
      headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
      body: JSON.stringify({ plan: "enterprise", period: "monthly" }),
    });
    expect(res.status).toBe(400);
  });

  it("refuses to double-bill an active subscriber", async () => {
    const me = await unpaidUser();
    await subscribeUser(me.id, "active");
    const res = await app.request("/api/billing/checkout", {
      method: "POST",
      headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
      body: JSON.stringify({ plan: "starter", period: "monthly" }),
    });
    expect(res.status).toBe(409);
  });
});

describe("POST /api/billing/portal", () => {
  it("requires auth", async () => {
    expect((await app.request("/api/billing/portal", { method: "POST" })).status).toBe(401);
  });

  it("returns 404 when the account has no subscription", async () => {
    const me = await unpaidUser();
    const res = await app.request("/api/billing/portal", {
      method: "POST",
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(404);
  });

  it("returns 409 for an exempt comped account", async () => {
    const me = await unpaidUser("comped@tellfix.test");
    env.BILLING_EXEMPT_EMAILS.push("comped@tellfix.test");
    try {
      const res = await app.request("/api/billing/portal", {
        method: "POST",
        headers: { cookie: await authCookie(me.id, "comped@tellfix.test") },
      });
      expect(res.status).toBe(409);
    } finally {
      env.BILLING_EXEMPT_EMAILS.pop();
    }
  });
});

describe("a deployment whose payments aren't set up", () => {
  // Nobody could pay, so a paywall would lock everyone out: a self-hosted
  // install that never set Dodo up has none.
  function unconfigured(dodo: Partial<DodoSettings>) {
    const deps = fromEnv();
    return createApp({
      ...deps,
      billing: { ...deps.billing!, dodo: { ...deps.billing!.dodo, ...dodo }, disabled: false },
    });
  }

  it("has no paywall without a Dodo key", async () => {
    const me = await unpaidUser("selfhost@tellfix.test");
    const cookie = await authCookie(me.id, "selfhost@tellfix.test");
    const selfHosted = unconfigured({ apiKey: "" });
    expect((await selfHosted.request("/api/projects", { headers: { cookie } })).status).toBe(200);
    const meRes = await selfHosted.request("/api/me", { headers: { cookie } });
    expect(((await meRes.json()) as Me).modules).not.toContain("billing");
  });

  it("has no paywall while a product is missing", async () => {
    const me = await unpaidUser("selfhost@tellfix.test");
    const deps = fromEnv();
    const selfHosted = unconfigured({ products: { ...deps.billing!.dodo.products, "agency:annual": "" } });
    const res = await selfHosted.request("/api/projects", {
      headers: { cookie: await authCookie(me.id, "selfhost@tellfix.test") },
    });
    expect(res.status).toBe(200);
  });

  it("keeps billing in the dashboard while the paywall is off but Dodo is set up", async () => {
    // Checkout can still be tried (e.g. Dodo's test mode) with nobody made to pay.
    const me = await unpaidUser();
    const deps = fromEnv();
    const free = createApp({ ...deps, billing: { ...deps.billing!, disabled: true } });
    const cookie = await authCookie(me.id);
    expect((await free.request("/api/projects", { headers: { cookie } })).status).toBe(200);
    const meRes = await free.request("/api/me", { headers: { cookie } });
    expect(((await meRes.json()) as Me).modules).toContain("billing");
  });
});
