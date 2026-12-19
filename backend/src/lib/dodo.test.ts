import { afterEach, describe, expect, it, vi } from "vitest";

import { createCustomerPortalSession, type DodoSettings } from "./dodo.ts";

const DODO: DodoSettings = {
  apiKey: "dodo_test_key",
  environment: "test_mode",
  products: {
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

    await expect(createCustomerPortalSession(DODO, { customerId: "cus_1" })).rejects.toThrow(
      /returned no link/,
    );
  });

  it("throws with status when Dodo responds with an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("customer not found", { status: 404 })),
    );

    await expect(createCustomerPortalSession(DODO, { customerId: "cus_missing" })).rejects.toThrow(
      /-> 404/,
    );
  });
});
