import { describe, expect, it } from "vitest";

import { endpointLabel } from "./webhook.ts";

// Every Team member sees the label; only admins see the URL, whose path can
// be all it takes to post to the receiver.
describe("endpointLabel", () => {
  it("shows the host and the end of a long path", () => {
    expect(endpointLabel("https://hooks.zapier.com/hooks/catch/123/abcdef/")).toBe("hooks.zapier.com/…cdef");
  });

  it("shows only the host when the path is short enough to guess from its end", () => {
    expect(endpointLabel("https://example.com/hook")).toBe("example.com");
    expect(endpointLabel("https://example.com/webhook/a1b2c3")).toBe("example.com");
    expect(endpointLabel("https://example.com/")).toBe("example.com");
  });

  it("leaves the query out", () => {
    expect(endpointLabel("https://example.com/hooks/inbound/long-path?token=s3cret")).toBe("example.com/…path");
  });
});
