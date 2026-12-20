import { describe, expect, it } from "vitest";
import type { CapturedMetadata } from "@tellfix/shared";

import { issueTitle, pageLabel } from "./title.ts";

const metadata: Pick<CapturedMetadata, "title" | "url" | "app"> = {
  title: "Checkout",
  url: "https://app.acme.dev/checkout",
};

describe("issueTitle", () => {
  it("prefers the note, then a crash, then the page title, page, app and a placeholder", () => {
    expect(issueTitle({ text: "  Pay button stuck ", metadata })).toBe("Pay button stuck");
    expect(
      issueTitle({
        text: null,
        metadata,
        crash: {
          kind: "crash",
          at: 0,
          reason: "REASON_CRASH",
          exception: "IllegalStateException: Card token missing",
          appVersion: "2.3.0",
          build: "45",
          stackHead: "",
          stackLines: 0,
        },
      }),
    ).toBe("Crash: IllegalStateException: Card token missing");
    expect(issueTitle({ text: "", metadata })).toBe("Checkout");
    expect(issueTitle({ metadata: { ...metadata, title: "" } })).toBe("app.acme.dev/checkout");
    expect(
      issueTitle({
        metadata: { title: "", url: "", app: { id: "dev.acme", name: "Acme", version: "1.0", build: "1" } },
      }),
    ).toBe("Acme");
    expect(issueTitle({ metadata: { title: "", url: "" } })).toBe("Untitled report");
  });
});

describe("pageLabel", () => {
  it("drops the scheme and a bare root path, and keeps what it can't parse", () => {
    expect(pageLabel("https://app.acme.dev/")).toBe("app.acme.dev");
    expect(pageLabel("https://app.acme.dev/settings")).toBe("app.acme.dev/settings");
    expect(pageLabel("not a url")).toBe("not a url");
  });
});
