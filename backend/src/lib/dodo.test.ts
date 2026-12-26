import { afterEach, describe, expect, it, vi } from "vitest";

import {
  billingConfigured,
  changeSubscriptionPlan,
  createCustomerPortalSession,
  DodoRefusedError,
  missingProducts,
  planForProductId,
  USAGE_EVENT_NAME,
  type DodoSettings,
} from "./dodo.ts";

const DODO: DodoSettings = {
  apiKey: "dodo_test_key",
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
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createCustomerPortalSession", () => {
  it("requests a portal session for the stored Dodo customer id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ link: "https://test.dodopayments.com/portal/sess_1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const session = await createCustomerPortalSession(DODO, { customerId: "cus_abc/123" });

    expect(session).toEqual({ portalUrl: "https://test.dodopayments.com/portal/sess_1" });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://test.dodopayments.com/customers/cus_abc%2F123/customer-portal/session",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer dodo_test_key",
        }),
      }),
    );
  });

  it("throws when Dodo returns no link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await expect(createCustomerPortalSession(DODO, { customerId: "cus_1" })).rejects.toThrow(/returned no link/);
  });

  it("throws with status when Dodo responds with an error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("customer not found", { status: 404 })));

    await expect(createCustomerPortalSession(DODO, { customerId: "cus_missing" })).rejects.toThrow(/-> 404/);
  });
});

describe("changeSubscriptionPlan", () => {
  it("posts the target product id to Dodo's subscription change-plan endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await changeSubscriptionPlan(DODO, {
      subscriptionId: "sub_abc/123",
      productId: "pdt_team_a",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://test.dodopayments.com/subscriptions/sub_abc%2F123/change-plan",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer dodo_test_key",
          "content-type": "application/json",
        }),
      }),
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      product_id: "pdt_team_a",
      quantity: 1,
      proration_billing_mode: "prorated_immediately",
      on_payment_failure: "prevent_change",
    });
  });

  it("tells a refusal from a failure that may have gone through", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("invalid product", { status: 422 })),
    );

    const change = { subscriptionId: "sub_1", productId: "pdt_bad" };
    await expect(changeSubscriptionPlan(DODO, change)).rejects.toThrow(DodoRefusedError);
    await expect(changeSubscriptionPlan(DODO, change)).rejects.toThrow(/-> 422/);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("oops", { status: 503 })));
    await expect(changeSubscriptionPlan(DODO, change)).rejects.not.toThrow(DodoRefusedError);
  });
});

describe("the tier products", () => {
  it("needs all six tier products to sell, but not the Founding or Business ones", () => {
    expect(billingConfigured(DODO)).toBe(true);
    const tiersOnly: DodoSettings = {
      ...DODO,
      products: { ...DODO.products, "pro:monthly": "", "business:annual": undefined },
    };
    expect(billingConfigured(tiersOnly)).toBe(true);
    const noTeam: DodoSettings = { ...DODO, products: { ...DODO.products, "team:annual": "" } };
    expect(billingConfigured(noTeam)).toBe(false);
    expect(missingProducts(noTeam)).toEqual(["DODO_PRODUCT_TEAM_ANNUAL"]);
  });

  it("maps a webhook's product back to its tier, and Founding subscribers' to pro", () => {
    expect(planForProductId(DODO, "pdt_team_a")).toEqual({ plan: "team", period: "annual" });
    expect(planForProductId(DODO, "pdt_pro_m")).toEqual({ plan: "pro", period: "monthly" });
    expect(planForProductId(DODO, "")).toBeNull();
  });
});

describe("ingestUsageEvent", () => {
  it("sends one event named for the meter, keyed by the report id", async () => {
    // The shared test setup swaps this out so no test reaches Dodo; this one
    // tests the real thing against a stubbed fetch.
    const { ingestUsageEvent } = await vi.importActual<typeof import("./dodo.ts")>("./dodo.ts");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ingested_count: 1 })));
    vi.stubGlobal("fetch", fetchMock);

    await ingestUsageEvent(DODO, {
      eventId: "issue_1",
      customerId: "cus_1",
      timestamp: new Date("2026-12-20T10:00:00.000Z"),
      projectId: "proj_1",
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://test.dodopayments.com/events/ingest");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      events: [
        {
          event_id: "issue_1",
          customer_id: "cus_1",
          event_name: USAGE_EVENT_NAME,
          timestamp: "2026-12-20T10:00:00.000Z",
          metadata: { project_id: "proj_1" },
        },
      ],
    });
  });
});
