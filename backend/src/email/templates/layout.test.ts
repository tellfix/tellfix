import { describe, expect, it } from "vitest";

import { escapeHtml, renderCtaButton, renderEmailLayout } from "./layout.ts";

describe("escapeHtml", () => {
  it("escapes all five HTML-significant characters", () => {
    expect(escapeHtml(`& < > " '`)).toBe("&amp; &lt; &gt; &quot; &#39;");
  });

  it("escapes repeated characters inside realistic strings", () => {
    expect(escapeHtml(`<a href="https://a.test?x=1&y=2">It's</a>`)).toBe(
      "&lt;a href=&quot;https://a.test?x=1&amp;y=2&quot;&gt;It&#39;s&lt;/a&gt;",
    );
  });

  it("leaves plain text untouched", () => {
    expect(escapeHtml("Hello Tellfix 123")).toBe("Hello Tellfix 123");
  });
});

describe("renderCtaButton", () => {
  it("renders the white CTA button table with escaped href and label", () => {
    const html = renderCtaButton("https://app.tellfix.app/invite?a=1&b=2", `Join <Acme> & "Co"'s team`);
    expect(html).toContain('role="presentation"');
    expect(html).toContain("background:#fafafa;");
    expect(html).toContain('href="https://app.tellfix.app/invite?a=1&amp;b=2"');
    expect(html).toContain("Join &lt;Acme&gt; &amp; &quot;Co&quot;&#39;s team");
    expect(html).not.toContain("&amp;amp;");
    expect(html).toContain("padding:12px 24px;font-size:15px;");
  });

  it("renders the smaller compact button when asked", () => {
    const html = renderCtaButton("https://app.tellfix.app/x", "View", { size: "compact" });
    expect(html).toContain("padding:10px 20px;font-size:14px;");
    expect(html).not.toContain("padding:12px 24px;");
  });
});

describe("renderEmailLayout", () => {
  it("uses the padded card variant by default without a footer", () => {
    const html = renderEmailLayout({ body: "<p>Hello</p>" });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("background:#0a0a0a;");
    expect(html).toContain(
      "max-width:480px;background:#111111;border:1px solid #262626;border-radius:16px;padding:32px;",
    );
    expect(html).toContain("<td>\n                <p>Hello</p>\n              </td>");
    expect(html).not.toContain("overflow:hidden;");
    expect(html).not.toContain("color:#6b6b6b;");
  });

  it("supports the rows card variant with overflow:hidden and no extra td wrapper", () => {
    const rows = '<tr><td style="padding:36px;"><p>Row content</p></td></tr>';
    const html = renderEmailLayout({ body: rows, cardVariant: "rows" });
    expect(html).toContain(
      "max-width:480px;background:#111111;border:1px solid #262626;border-radius:16px;overflow:hidden;",
    );
    expect(html).toContain(rows);
    expect(html).not.toContain("padding:32px;");
    expect(html).not.toContain("color:#6b6b6b;");
  });

  it("renders the optional footer below the card when provided", () => {
    const html = renderEmailLayout({
      body: "<tr><td>Body</td></tr>",
      cardVariant: "rows",
      footer: "You received this because you signed up.",
    });
    expect(html).toContain("max-width:480px;margin:20px auto 0 auto;font-size:12px;line-height:1.5;color:#6b6b6b;");
    expect(html).toContain("You received this because you signed up.");
  });
});
