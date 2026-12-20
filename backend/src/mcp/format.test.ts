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
});
