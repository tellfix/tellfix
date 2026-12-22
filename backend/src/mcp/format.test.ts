import type { Issue } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { issueText } from "./format.ts";

const issue: Issue = {
  id: "iss_1",
  projectId: "p1",
  createdAt: "2026-12-01T10:00:00.000Z",
  status: "new",
  priority: "none",
  kind: "bug",
  text: "The total is wrong",
  metadata: {
    url: "https://staging.client.test/cart",
    title: "Cart",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 2,
    userAgent: "Chrome",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
    identity: { name: "Dana", email: "dana@client.test" },
  },
};

describe("issueText", () => {
  it("says which review link a report came through", () => {
    const text = issueText(
      { ...issue, metadata: { ...issue.metadata, reviewLink: { id: "l1", name: "Dana at Client" } } },
      "https://app.test/i",
    );
    expect(text).toMatch(/^Review link: +Dana at Client$/m);
    expect(issueText(issue, "https://app.test/i")).not.toContain("Review link");
  });

  it("renders user actions interleaved with console logs and network requests without session replay", () => {
    const t0 = 1_765_000_000_000;
    const text = issueText(
      {
        ...issue,
        metadata: {
          ...issue.metadata,
          actions: [
            { at: t0, type: "navigate", url: "https://staging.client.test/cart" },
            { at: t0 + 1_000, type: "input", target: "input#promo", repeats: 2 },
            { at: t0 + 2_000, type: "click", target: "button#apply", label: "Apply" },
          ],
          requests: [
            { at: t0 + 3_000, method: "POST", url: "https://staging.client.test/api/promo", status: 500, ms: 120 },
          ],
          console: [{ at: t0 + 4_000, level: "error", text: "Promo failed" }],
        },
      },
      "https://app.test/i",
    );
    expect(text).toContain("0:00  navigated to /cart");
    expect(text).toContain("0:01  input on input#promo (x2)");
    expect(text).toContain('0:02  clicked "Apply" (button#apply)');
    expect(text).toContain("0:03  POST /api/promo → 500 (120 ms)");
    expect(text).toContain("0:04  console.error: Promo failed");
  });
});
