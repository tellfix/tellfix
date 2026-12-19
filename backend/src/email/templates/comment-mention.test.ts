import { describe, expect, it } from "vitest";

import { commentMentionEmail } from "./comment-mention.ts";

describe("commentMentionEmail", () => {
  it("renders subject, report link, and escaped HTML/text body", () => {
    const email = commentMentionEmail({
      author: "Alice <script>",
      reportTitle: "Checkout <b>fails</b>",
      body: "Can @bob check <img src=x onerror=alert(1)>?",
      url: "https://app.tellfix.dev/reports?issue=iss_123",
    });

    expect(email.subject).toBe('Alice <script> mentioned you on "Checkout <b>fails</b>"');
    expect(email.html).toContain("Alice &lt;script&gt;");
    expect(email.html).toContain("Checkout &lt;b&gt;fails&lt;/b&gt;");
    expect(email.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain('href="https://app.tellfix.dev/reports?issue=iss_123"');
    expect(email.text).toContain('Alice <script> mentioned you in a comment on "Checkout <b>fails</b>":');
    expect(email.text).toContain("https://app.tellfix.dev/reports?issue=iss_123");
  });

  it("truncates long excerpts cleanly", () => {
    const long = "a".repeat(320);
    const email = commentMentionEmail({
      author: null,
      reportTitle: "Report",
      body: long,
      url: "https://app.tellfix.dev/reports?issue=iss_123",
    });
    expect(email.subject).toBe('A teammate mentioned you on "Report"');
    expect(email.text).toContain(`${"a".repeat(279)}…`);
    expect(email.text).not.toContain("a".repeat(280));
  });
});
