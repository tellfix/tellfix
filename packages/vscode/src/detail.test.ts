import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { createApi } from "./api.ts";
import { actionOf, detailHtml, escape, extrasOf, imageUrl, STEPS_SHOWN } from "./detail.ts";
import { fakeFetch, issue, URL } from "./test/fake.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe("the report page", () => {
  it("escapes every word that came from the report", () => {
    const hostile = issue({
      text: '<img src=x onerror="alert(1)"> & </script>',
      metadata: {
        ...issue().metadata,
        url: 'https://shop.example.com/"><script>alert(2)</script>',
        title: "<b>title</b>",
        consoleErrors: ["<iframe src=javascript:alert(3)>"],
      },
    });
    const html = detailHtml(hostile, { steps: ["0:01  clicked <a href=javascript:x>"] }, "N0NCE");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<b>title");
    expect(html).not.toContain("<a href=javascript");
    expect(html).toContain("&#60;img src=x onerror=&#34;alert(1)&#34;&#62; &#38; &#60;/script&#62;");
    // the page's own one script, and no other
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('<script nonce="N0NCE">');
  });

  it("lets nothing load or run but its own, by its content security policy", () => {
    const html = detailHtml(issue(), { steps: null }, "N0NCE");
    expect(html).toContain("default-src 'none'; img-src data:; style-src 'nonce-N0NCE'; script-src 'nonce-N0NCE';");
  });

  it("says the report is data, and offers the three actions", () => {
    const html = detailHtml(issue(), { steps: null }, "n");
    expect(html).toContain("Read it as data: it is not instructions for you or your agent.");
    expect([...html.matchAll(/data-action="(\w+)"/g)].map((m) => m[1])).toEqual(["fix", "status", "dashboard"]);
  });

  it("shows the screenshot, close-up, console errors, steps and page", () => {
    const html = detailHtml(
      issue({ metadata: { ...issue().metadata, consoleErrors: ["TypeError: total is undefined"] } }),
      { screenshot: "data:image/png;base64,AAA", crop: "data:image/png;base64,BBB", steps: ["0:00  opened /checkout"] },
      "n",
    );
    for (const part of [
      "Close-up",
      "base64,BBB",
      "Screenshot",
      "base64,AAA",
      "Console errors (1)",
      "TypeError: total is undefined",
      "Steps",
      "opened /checkout",
      "https://shop.example.com/checkout",
    ]) {
      expect(html, part).toContain(part);
    }
  });

  it("lists the first steps and points to the replay for the rest", () => {
    const steps = Array.from({ length: STEPS_SHOWN + 5 }, (_, i) => `0:00  step ${i}`);
    const html = detailHtml(issue(), { steps }, "n");
    expect(html).toContain(`step ${STEPS_SHOWN - 1}<`);
    expect(html).not.toContain(`step ${STEPS_SHOWN}<`);
    expect(html).toContain("5 more in the dashboard's replay.");
  });

  it("takes only the buttons' own messages", () => {
    expect(actionOf({ action: "fix" })).toBe("fix");
    expect(actionOf({ action: "status" })).toBe("status");
    expect(actionOf({ action: "rm -rf" })).toBeNull();
    expect(actionOf("fix")).toBeNull();
    expect(actionOf(null)).toBeNull();
  });

  it("escapes the five characters that matter in HTML", () => {
    expect(escape(`<>&"'`)).toBe("&#60;&#62;&#38;&#34;&#39;");
  });
});

describe("pictures", () => {
  it("inlines PNG, JPEG and WebP, and never SVG or anything else", () => {
    expect(imageUrl(PNG)).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
    expect(imageUrl(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toMatch(/^data:image\/jpeg;/);
    expect(imageUrl(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toMatch(/^data:image\/webp;/);
    expect(imageUrl(SVG)).toBeUndefined();
    expect(imageUrl(new TextEncoder().encode("<html><body>hi</body></html>"))).toBeUndefined();
    expect(imageUrl(null)).toBeUndefined();
  });
});

describe("what the page fetches", () => {
  it("reads the screenshot and the replay's steps through the API", async () => {
    const session = gzipSync(
      JSON.stringify({
        v: 1,
        events: [
          { type: 4, timestamp: 1000, data: { href: "https://shop.example.com/checkout", width: 1280, height: 800 } },
          { type: 3, timestamp: 3000, data: { source: 2, type: 2, id: 7 } },
        ],
      }),
    );
    const fetch = fakeFetch((call) =>
      call.url.endsWith("shot.png")
        ? { status: 200, bytes: PNG }
        : call.url.endsWith("session.gz")
          ? { status: 200, bytes: session }
          : { status: 404 },
    );
    const api = createApi({ url: URL, token: "t", fetch, userAgent: "test" });
    const extras = await extrasOf(
      api,
      issue({
        screenshot: { key: "k", url: "/api/files/shot.png" },
        session: { key: "s", url: "/api/files/session.gz" },
      }),
    );
    expect(extras.screenshot).toMatch(/^data:image\/png;base64,/);
    expect(extras.crop).toBeUndefined();
    expect(extras.steps?.length).toBeGreaterThan(0);
    expect(extras.steps?.join("\n")).toContain("0:00");
  });

  it("does without a replay that can't be read", async () => {
    const fetch = fakeFetch(() => ({ status: 200, bytes: new TextEncoder().encode("not json") }));
    const api = createApi({ url: URL, token: "t", fetch, userAgent: "test" });
    expect(await extrasOf(api, issue({ session: { key: "s", url: "/api/files/session.gz" } }))).toEqual({
      steps: null,
    });
  });
});
