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

describe("custom widget form fields in @tellfix/core", () => {
  it("appends non-empty formFields after host setFields() without overwriting matching labels", async () => {
    const { transport, sent } = captureTransport();
    const tf = createTellfix({
      transport,
      consoleErrors: false,
      trail: false,
      fields: [
        { label: "Plan", value: "Enterprise" },
        { label: "Priority", value: "P0-Host" },
      ],
    });
    try {
      const draft = tf.draft();
      await draft.submit({
        text: "Checkout button failed",
        formFields: [
          { label: "priority", value: "Low" },
          { label: "Category", value: "  Checkout  " },
          { label: "Empty", value: "   " },
          { label: "Allow support follow-up", value: "Yes" },
        ],
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.metadata.fields).toEqual([
        { label: "Plan", value: "Enterprise" },
        { label: "Priority", value: "P0-Host" },
        { label: "Category", value: "Checkout" },
        { label: "Allow support follow-up", value: "Yes" },
      ]);
    } finally {
      tf.destroy();
    }
  });

  it("reads formFields from POST /ingest/access and omits invalid entries", async () => {
    const formFields = [
      {
        id: "fld_priority",
        label: "Priority",
        type: "select" as const,
        options: ["Low", "High"],
        required: true,
        appliesTo: "bug" as const,
      },
      {
        id: "fld_consent",
        label: "Allow follow-up",
        type: "checkbox" as const,
        required: false,
        appliesTo: "both" as const,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            show: true,
            review: "none",
            formFields: [
              ...formFields,
              // Invalid select with no options should be ignored
              { id: "bad", label: "Broken", type: "select", options: [], required: false, appliesTo: "bug" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const transport = tellfixTransport({
      endpoint: "https://api.tellfix.test/ingest",
      projectKey: "pk_test" as ProjectKey,
    });
    const access = await transport.access?.();
    expect(access).toEqual({
      show: true,
      review: "none",
      formFields,
    });
  });
});
