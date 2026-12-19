import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Deps, ResolvedBilling } from "../deps.ts";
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
    members: (teamId: string) => Promise<Array<{ userId: string; email: string; role: string }>>;
  };
  billing?: Partial<ResolvedBilling>;
}) {
  const resolvedBilling: ResolvedBilling = {
    store: {
      subscriptionFor: vi.fn().mockResolvedValue(null),
      countUsageForUser: vi.fn().mockResolvedValue(0),
      applySubscriptionEvent: vi.fn().mockResolvedValue("applied"),
      trialFor: vi.fn().mockResolvedValue(null),
      ensureTrial: vi.fn(),
      claimTrialTranscription: vi.fn().mockResolvedValue(false),
      ...opts.store,
    },
    dodo: {
      apiKey: "dodo_key",
      environment: "test_mode",
      products: {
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
    ...opts.billing,
  };

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", { billing: resolvedBilling, store: { teams: opts.teams } } as unknown as Deps);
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
        subscriptionFor: vi.fn().mockImplementation(async (uid: string) =>
          uid === "owner_1" ? makeSubscription({ userId: "owner_1" }) : null,
        ),
      },
      teams: {
        listForUser: vi.fn().mockResolvedValue([{ id: "team_1", name: "Acme" }]),
        members: vi.fn().mockResolvedValue([
          { userId: "owner_1", email: "owner@acme.test", role: "owner" },
          { userId: "member_1", email: "member@acme.test", role: "member" },
        ]),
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
