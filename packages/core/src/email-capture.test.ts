import { afterEach, describe, expect, it, vi } from "vitest";
import { createTellfix, tellfixTransport } from "./index.ts";
import type { ProjectKey, Report, Transport } from "./index.ts";

function captureTransport() {
  const sent: Report[] = [];
  const transport: Transport = {
    async send(report) {
      sent.push(report);
      return { id: "iss_1" };
    },
  };
  return { transport, sent };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("widget email capture in @tellfix/core", () => {
  it("merges submit email and name into metadata.identity when host has not identified them", async () => {
    const { transport, sent } = captureTransport();
    const tf = createTellfix({ transport, consoleErrors: false, trail: false });
    try {
      const draft = tf.draft();
      await draft.submit({ text: "Checkout broken", email: "visitor@example.com", name: "  Taylor  " });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.metadata.identity).toEqual({ email: "visitor@example.com", name: "Taylor" });
    } finally {
      tf.destroy();
    }
  });

  it("does not overwrite an email or name provided by Tellfix.identify()", async () => {
    const { transport, sent } = captureTransport();
    const tf = createTellfix({
      transport,
      consoleErrors: false,
      trail: false,
      identity: { id: "u_1", name: "Alice", email: "alice@host.com" },
    });
    try {
      const draft = tf.draft();
      await draft.submit({ text: "Checkout broken", email: "other@example.com", name: "Other Name" });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.metadata.identity).toEqual({
        id: "u_1",
        name: "Alice",
        email: "alice@host.com",
      });
    } finally {
      tf.destroy();
    }
  });

  it("notifies subscribeIdentity listeners when identify() changes", () => {
    const { transport } = captureTransport();
    const tf = createTellfix({ transport, consoleErrors: false, trail: false });
    const listener = vi.fn();
    try {
      const unsubscribe = tf.subscribeIdentity?.(listener);
      expect(tf.getIdentity?.()).toBeUndefined();
      tf.identify({ email: "bob@example.com" });
      expect(tf.getIdentity?.()).toEqual({ email: "bob@example.com" });
      expect(listener).toHaveBeenCalledTimes(1);
      tf.identify(null);
      expect(tf.getIdentity?.()).toBeUndefined();
      expect(listener).toHaveBeenCalledTimes(2);
      unsubscribe?.();
      tf.identify({ email: "later@example.com" });
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      tf.destroy();
    }
  });

  it.each(["", "Acme"])("preserves the server's widget footer %s", async (widgetBrand) => {
    vi.stubGlobal("fetch", async () => Response.json({ show: true, review: "none", widgetBrand }));
    const transport = tellfixTransport({ endpoint: "https://api.tellfix.test/ingest", projectKey: "pk_test" });
    expect(await transport.access?.()).toMatchObject({ widgetBrand });
  });

  it("reads emailCapture and nameCapture from POST /ingest/access", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ show: true, review: "none", emailCapture: "required", nameCapture: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const transport = tellfixTransport({
      endpoint: "https://api.tellfix.test/ingest",
      projectKey: "pk_test" as ProjectKey,
    });
    const access = await transport.access?.();
    expect(access).toEqual({ show: true, review: "none", emailCapture: "required", nameCapture: true });
  });
});
