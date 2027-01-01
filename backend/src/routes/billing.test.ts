import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
import { memoryHitCounter } from "../lib/rate-limit.ts";
import type { BillingStore, SubscriptionRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { billing } from "./billing.ts";

function makeSubscription(over: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    id: "sub_1",
    userId: "user_1",
    dodoSubscriptionId: "dodo_sub_1",
    dodoCustomerId: "cus_123",
    dodoProductId: "pdt_pro_m",
    plan: "pro",
    period: "monthly",
    status: "active",
    currentPeriodEnd: new Date("2027-01-15T00:00:00.000Z"),
    lastEventAt: new Date("2026-12-15T00:00:00.000Z"),
    createdAt: new Date("2026-12-15T00:00:00.000Z"),
    updatedAt: new Date("2026-12-15T00:00:00.000Z"),
    ...over,
  };
}

function makeApp(opts: {
  token?: { sub?: string; email?: string } | null;
  store?: Partial<BillingStore>;
  teams?: {
    listForUser: (userId: string) => Promise<Array<{ id: string; name: string }>>;
    ownersForTeams: (teamIds: readonly string[]) => Promise<Array<{ teamId: string; userId: string; email: string }>>;
  };
  billing?: Partial<ResolvedBilling>;
}) {
  const resolvedBilling: ResolvedBilling = {
    store: {
      subscriptionFor: vi.fn().mockResolvedValue(null),
      subscriptionsForUsers: vi.fn().mockResolvedValue([]),
      countUsageForUser: vi.fn().mockResolvedValue(0),
      applySubscriptionEvent: vi.fn().mockResolvedValue("applied"),
      trialsForEmails: vi.fn().mockResolvedValue([]),
      ensureTrial: vi.fn(),
      claimTrialTranscription: vi.fn().mockResolvedValue(false),
      releaseTrialTranscription: vi.fn().mockResolvedValue(undefined),
      countProjectsForUser: vi.fn().mockResolvedValue(0),
      spendCapFor: vi.fn().mockResolvedValue(null),
      setSpendCap: vi.fn().mockResolvedValue(undefined),
      claimUsageAlert: vi.fn().mockResolvedValue(false),
      ...opts.store,
    },
    dodo: {
      apiKey: "dodo_key",
      environment: "test_mode",
      products: {
        "starter:monthly": "pdt_starter_m",
        "starter:annual": "pdt_starter_a",
        "team:monthly": "pdt_team_m",
        "team:annual": "pdt_team_a",
        "agency:monthly": "pdt_agency_m",
        "agency:annual": "pdt_agency_a",
        "pro:monthly": "pdt_pro_m",
        "pro:annual": "pdt_pro_a",
        "business:monthly": "pdt_biz_m",
        "business:annual": "pdt_biz_a",
      },
    },
    webhookSecret: "whsec_test",
    exemptEmails: [],
    reviewerEmail: null,
    disabled: false,
    trialTranscriptionCap: 100,
    reportUsage: vi.fn().mockResolvedValue(undefined),
    ...opts.billing,
  };

  const hitCounter = memoryHitCounter();
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", {
      billing: resolvedBilling,
      store: { teams: opts.teams },
      options: { dashboardOrigin: "https://app.test" },
      hitCounter,
    } as unknown as Deps);
    c.set("authUser", { token: opts.token ?? null } as never);
    await next();
  });
  app.route("/api/billing", billing);
  return app;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /api/billing/subscription", () => {
  it("reports coveredByTeam when a team member is covered by the owner's plan", async () => {
    const app = makeApp({
      token: { sub: "member_1", email: "member@acme.test" },
      store: {
        subscriptionFor: vi.fn().mockResolvedValue(null),
        subscriptionsForUsers: vi.fn().mockResolvedValue([makeSubscription({ userId: "owner_1" })]),
      },
      teams: {
        listForUser: vi.fn().mockResolvedValue([{ id: "team_1", name: "Acme" }]),
        ownersForTeams: vi.fn().mockResolvedValue([{ teamId: "team_1", userId: "owner_1", email: "owner@acme.test" }]),
      },
    });
    const res = await app.request("/api/billing/subscription");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: true,
      hasAccess: true,
    });
  });
});

describe("POST /api/billing/portal", () => {
  it("returns 401 when unauthenticated", async () => {
    const app = makeApp({ token: null });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(401);
  });

  it("returns 404 for an account without a subscription", async () => {
    const app = makeApp({ token: { sub: "user_1", email: "user@example.com" } });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("returns 404 for an account whose subscription lacks a dodoCustomerId", async () => {
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ dodoCustomerId: "" })) },
    });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("returns 409 for an exempt comped account without a Dodo customer", async () => {
    const app = makeApp({
      token: { sub: "user_1", email: "founder@tellfix.io" },
      billing: { exemptEmails: ["founder@tellfix.io"] },
    });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(409);
  });

  it("returns 503 when Dodo billing is not configured", async () => {
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription()) },
      billing: {
        dodo: {
          apiKey: "",
          environment: "test_mode",
          products: {
            "pro:monthly": "",
            "pro:annual": "",
            "business:monthly": "",
            "business:annual": "",
          },
        },
      },
    });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(503);
  });

  it("returns 200 with portalUrl for an active subscriber", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ link: "https://test.dodopayments.com/portal/p_123" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription()) },
    });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ portalUrl: "https://test.dodopayments.com/portal/p_123" });
  });

  it("returns 200 with portalUrl for an on_hold subscriber so they can update their card", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ link: "https://test.dodopayments.com/portal/p_on_hold" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ status: "on_hold" })) },
    });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ portalUrl: "https://test.dodopayments.com/portal/p_on_hold" });
  });

  it("returns 502 without leaking upstream details when Dodo fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("secret upstream error", { status: 500 })));
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription()) },
    });
    const res = await app.request("/api/billing/portal", { method: "POST" });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not open billing portal" });
    errSpy.mockRestore();
  });
});

describe("PUT /api/billing/spend-cap", () => {
  const put = (app: ReturnType<typeof makeApp>, body: unknown) =>
    app.request("/api/billing/spend-cap", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("saves a cap in cents for a subscriber, and clears it with null", async () => {
    const setSpendCap = vi.fn().mockResolvedValue(undefined);
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "starter" })), setSpendCap },
    });
    const res = await put(app, { spendCapCents: 2_500 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ spendCapCents: 2_500 });
    expect(setSpendCap).toHaveBeenCalledWith("user_1", 2_500);

    expect((await put(app, { spendCapCents: null })).status).toBe(200);
    expect(setSpendCap).toHaveBeenLastCalledWith("user_1", null);
  });

  it("refuses a negative, fractional or huge cap", async () => {
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription()) },
    });
    for (const spendCapCents of [-1, 1.5, 1_000_001, "10"]) {
      expect((await put(app, { spendCapCents })).status).toBe(400);
    }
  });

  it("refuses a cap on Founding and legacy Business, which have no overage", async () => {
    for (const plan of ["pro", "business"] as const) {
      const setSpendCap = vi.fn();
      const app = makeApp({
        token: { sub: "user_1", email: "user@example.com" },
        store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan })), setSpendCap },
      });
      const res = await put(app, { spendCapCents: 2_500 });
      expect(res.status, plan).toBe(409);
      expect(await res.json()).toEqual({ error: "Your plan has no overage, so there is nothing to cap." });
      expect(setSpendCap).not.toHaveBeenCalled();
    }
  });

  it("returns 404 without a subscription and 401 signed out", async () => {
    expect((await put(makeApp({ token: { sub: "user_1", email: "u@x.test" } }), { spendCapCents: 100 })).status).toBe(
      404,
    );
    expect((await put(makeApp({ token: null }), { spendCapCents: 100 })).status).toBe(401);
  });
});

describe("POST /api/billing/checkout", () => {
  const checkout = (app: ReturnType<typeof makeApp>, body: unknown) =>
    app.request("/api/billing/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("sells only the tiers: the Founding plan is never sold again", async () => {
    const app = makeApp({ token: { sub: "user_1", email: "user@example.com" } });
    expect((await checkout(app, { plan: "pro", period: "monthly" })).status).toBe(400);
    expect((await checkout(app, { plan: "business", period: "annual" })).status).toBe(400);
  });

  it("starts checkout for Agency with its own product", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ checkout_url: "https://test.dodopayments.com/c/1", session_id: "cs_1" })),
      );
    vi.stubGlobal("fetch", fetchMock);
    const app = makeApp({ token: { sub: "user_1", email: "user@example.com" } });
    const res = await checkout(app, { plan: "agency", period: "annual" });
    expect(res.status).toBe(200);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { product_cart: { product_id: string }[] };
    expect(body.product_cart[0]?.product_id).toBe("pdt_agency_a");
  });
});

describe("POST /api/billing/change-plan", () => {
  const changePlan = async (app: ReturnType<typeof makeApp>, body: unknown, path = "") =>
    app.request(`/api/billing/change-plan${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("returns 401 when unauthenticated", async () => {
    const app = makeApp({ token: null });
    const res = await changePlan(app, { plan: "team", period: "annual" });
    expect(res.status).toBe(401);
  });

  it("returns 400 for invalid plan or period, including Founding and legacy Business", async () => {
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "starter", period: "monthly" })) },
    });
    for (const body of [
      { plan: "pro", period: "monthly" },
      { plan: "business", period: "annual" },
      { plan: "enterprise", period: "monthly" },
      { plan: "team", period: "weekly" },
      null,
    ]) {
      expect((await changePlan(app, body)).status).toBe(400);
    }
  });

  it("returns 404 when the user has no subscription or no dodoSubscriptionId", async () => {
    const noSubApp = makeApp({ token: { sub: "user_1", email: "user@example.com" } });
    expect((await changePlan(noSubApp, { plan: "team", period: "monthly" })).status).toBe(404);

    const noIdApp = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ dodoSubscriptionId: "" })) },
    });
    expect((await changePlan(noIdApp, { plan: "team", period: "monthly" })).status).toBe(404);
  });

  it("returns 409 for exempt accounts, non-active subscriptions, or unchanged plan and period", async () => {
    const exemptApp = makeApp({
      token: { sub: "user_1", email: "founder@tellfix.io" },
      billing: { exemptEmails: ["founder@tellfix.io"] },
    });
    expect((await changePlan(exemptApp, { plan: "team", period: "monthly" })).status).toBe(409);

    const onHoldApp = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "starter", status: "on_hold" })) },
    });
    expect((await changePlan(onHoldApp, { plan: "team", period: "monthly" })).status).toBe(409);

    const samePlanApp = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "team", period: "annual" })) },
    });
    expect((await changePlan(samePlanApp, { plan: "team", period: "annual" })).status).toBe(409);
  });

  it("returns 503 when Dodo billing is not configured", async () => {
    const app = makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "starter", period: "monthly" })) },
      billing: {
        dodo: {
          apiKey: "",
          environment: "test_mode",
          products: {},
        },
      },
    });
    expect((await changePlan(app, { plan: "team", period: "monthly" })).status).toBe(503);
  });

  const LIVE = { product_id: "pdt_starter_m", status: "active", cancel_at_next_billing_date: false };
  const PREVIEW = { immediate_charge: { summary: { total_amount: 46_850, currency: "USD" } } };

  /** Dodo, answering each of the three calls a plan change makes. */
  function dodo(over: { live?: object | Response; preview?: object | Response; change?: Response | Error } = {}) {
    const calls: { path: string; method: string; body: unknown }[] = [];
    const reply = (value: object | Response) => (value instanceof Response ? value : Response.json(value));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const path = url.replace("https://test.dodopayments.com/subscriptions/dodo_sub_1", "");
        calls.push({ path, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
        await Promise.resolve();
        if (path === "") return reply({ ...LIVE, ...over.live });
        if (path === "/change-plan/preview") return reply(over.preview ?? PREVIEW);
        if (over.change instanceof Error) throw over.change;
        return over.change ?? Response.json({});
      }),
    );
    return { calls, changes: () => calls.filter((c) => c.path === "/change-plan") };
  }

  const starterApp = () =>
    makeApp({
      token: { sub: "user_1", email: "user@example.com" },
      store: { subscriptionFor: vi.fn().mockResolvedValue(makeSubscription({ plan: "starter", period: "monthly" })) },
    });

  it("asks Dodo for the change, keeping the old plan if the charge fails", async () => {
    const { calls } = dodo();
    const res = await changePlan(starterApp(), { plan: "team", period: "annual" });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ plan: "team", period: "annual" });
    expect(calls).toEqual([
      { path: "", method: "GET", body: null },
      {
        path: "/change-plan",
        method: "POST",
        body: {
          product_id: "pdt_team_a",
          quantity: 1,
          proration_billing_mode: "prorated_immediately",
          on_payment_failure: "prevent_change",
        },
      },
    ]);
  });

  it("previews the charge with the very request that makes it, and changes nothing", async () => {
    const { calls, changes } = dodo();
    const app = starterApp();
    const res = await changePlan(app, { plan: "team", period: "annual" }, "/preview");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ charge: { amount: 46_850, currency: "USD" } });
    expect(changes()).toEqual([]);

    await changePlan(app, { plan: "team", period: "annual" });
    expect(changes()[0]?.body).toEqual(calls.find((c) => c.path === "/change-plan/preview")?.body);
  });

  it("returns 502 when Dodo's preview names no amount", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    dodo({ preview: { immediate_charge: {} } });
    expect((await changePlan(starterApp(), { plan: "team", period: "monthly" }, "/preview")).status).toBe(502);
    errSpy.mockRestore();
  });

  it("allows switching billing cycle on the same tier", async () => {
    const { changes } = dodo();
    expect((await changePlan(starterApp(), { plan: "starter", period: "annual" })).status).toBe(202);
    expect(changes()[0]?.body).toMatchObject({ product_id: "pdt_starter_a" });
  });

  it("asks Dodo once for two requests at the same time, and for a retry after them", async () => {
    const { changes } = dodo();
    const app = starterApp();
    const both = await Promise.all([
      changePlan(app, { plan: "team", period: "annual" }),
      changePlan(app, { plan: "agency", period: "annual" }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
    expect((await changePlan(app, { plan: "team", period: "annual" })).status).toBe(409);
    expect(changes()).toHaveLength(1);
  });

  it.each([
    ["is already on the plan, before our webhook", { product_id: "pdt_team_m" }, "Already on this plan"],
    ["is on hold", { status: "on_hold" }, "Only active"],
    ["is set to cancel", { cancel_at_next_billing_date: true }, "set to cancel"],
    ["has a change scheduled", { scheduled_change: { id: "sch_1" } }, "already scheduled"],
  ])("refuses, for the preview too, when Dodo says the subscription %s", async (_, live, message) => {
    const { calls } = dodo({ live });
    for (const path of ["", "/preview"]) {
      const res = await changePlan(starterApp(), { plan: "team", period: "monthly" }, path);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain(message);
    }
    expect(calls.every((c) => c.path === "")).toBe(true);
  });

  it.each([
    ["a refusal", new Response("secret provider trace", { status: 422 }), 502, "still on your current one"],
    ["a pending change", new Response("secret provider trace", { status: 409 }), 409, "earlier plan change"],
    ["a Dodo failure", new Response("secret provider trace", { status: 500 }), 502, "may still go through"],
    ["a dropped connection", new TypeError("secret provider trace"), 502, "may still go through"],
  ])("says what is known after %s, without Dodo's own words", async (_, change, status, message) => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    dodo({ change });
    const res = await changePlan(starterApp(), { plan: "team", period: "monthly" });
    expect(res.status).toBe(status);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain(message);
    expect(error).not.toContain("secret");
    errSpy.mockRestore();
  });
});
