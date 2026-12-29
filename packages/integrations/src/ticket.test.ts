import { describe, expect, it } from "vitest";
import type { CapturedMetadata } from "@tellfix/shared";

import {
  importanceLabel,
  kindLabel,
  renderTicket,
  renderTicketAdaptiveCard,
  renderTicketAdf,
  renderTicketAsana,
  renderTicketBlocks,
  renderTicketDiscordEmbed,
  renderTicketHtml,
  renderTicketNotion,
  type AdfNode,
  renderTicketMonday,
  renderTicketBasecamp,
  renderTicketWrike,
  renderTicketTeamwork,
  type SlackBlock,
  type Ticket,
} from "./ticket.ts";

const metadata: CapturedMetadata = {
  url: "https://app.example.com/billing",
  title: "Billing · Example",
  viewport: { width: 1440, height: 900 },
  devicePixelRatio: 2,
  userAgent: "Mozilla/5.0 (Macintosh) Chrome/130",
  language: "en-US",
  timezone: "Europe/Berlin",
  consoleErrors: [],
};

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: "iss_1",
    createdAt: "2026-10-11T09:30:00.000Z",
    metadata,
    links: { dashboard: "https://app.tellfix.app/projects/p1/issues/iss_1" },
    ...overrides,
  };
}

describe("renderTicket title", () => {
  it("uses the first non-empty line of the text, whitespace collapsed", () => {
    const t = ticket({ text: "\n\n  The save   button\tdoes nothing\nSecond line" });
    expect(renderTicket(t).title).toBe("The save button does nothing");
  });

  it("truncates a long first line with an ellipsis at 72 chars", () => {
    const t = ticket({ text: "a".repeat(100) });
    const { title } = renderTicket(t);
    expect(title).toHaveLength(72);
    expect(title.endsWith("…")).toBe(true);
  });

  it("cuts a long title after the last whole word", () => {
    const text = "I tap Pay and nothing happens. Tried twice, the button doesn’t even show a spinner.";
    expect(renderTicket(ticket({ text })).title).toBe(
      "I tap Pay and nothing happens. Tried twice, the button doesn’t even…",
    );
    // no comma left hanging before the ellipsis
    const commas = `${"word ".repeat(12)}clause, andromeda galaxy words after it`;
    expect(renderTicket(ticket({ text: commas })).title).toBe(`${"word ".repeat(12)}clause…`);
    // a word that ends right at the cut is kept whole
    const exact = `${"x".repeat(71)} tail`;
    expect(renderTicket(ticket({ text: exact })).title).toBe(`${"x".repeat(71)}…`);
  });

  it("says a wordless feature request is one in its fallback title", () => {
    expect(renderTicket(ticket({ kind: "feature" })).title).toBe("Feature request from Billing · Example");
  });

  it("falls back to the transcript, then to the page title, then to the URL", () => {
    expect(renderTicket(ticket({ transcript: "it crashed" })).title).toBe("it crashed");
    expect(renderTicket(ticket()).title).toBe("Feedback on Billing · Example");
    expect(renderTicket(ticket({ metadata: { ...metadata, title: "  " } })).title).toBe(
      "Feedback on https://app.example.com/billing",
    );
  });
});

describe("renderTicket body", () => {
  it("shows a tracker's own copy of a file in place of its public link, everywhere it appears", () => {
    const t = ticket({ links: { dashboard: "d", screenshot: "https://files/s.png", crop: "https://files/c.png" } });
    const { body } = renderTicket(t, { screenshot: "/uploads/a/screenshot.png", crop: "/uploads/b/crop.png" });
    expect(body).toContain("![Highlighted region](/uploads/b/crop.png)");
    expect(body).toContain("[Full screenshot](/uploads/a/screenshot.png)");
    expect(body).not.toContain("https://files/");
    // Without uploads, the public links as before.
    expect(renderTicket(t).body).toContain("![Highlighted region](https://files/c.png)");
  });

  it("renders the full layout for a complete ticket", () => {
    const t = ticket({
      text: "Clicking save does nothing.",
      transcript: "I pressed save\nand nothing happened",
      region: { x: 1, y: 2, width: 3, height: 4, selector: "form > button.save" },
      metadata: {
        ...metadata,
        identity: { email: "jane@example.com" },
        consoleErrors: ["TypeError: x is undefined"],
      },
      links: {
        dashboard: "https://app.tellfix.app/i/1",
        screenshot: "https://api.tellfix.app/f/shot",
        crop: "https://api.tellfix.app/f/crop",
        replay: "https://app.tellfix.app/i/1#replay",
      },
    });

    expect(renderTicket(t).body).toBe(
      [
        "![Highlighted region](https://api.tellfix.app/f/crop)",
        "",
        "Clicking save does nothing.",
        "",
        "**Voice note**",
        "",
        "> I pressed save",
        "> and nothing happened",
        "",
        "| | |",
        "|---|---|",
        "| Page | [Billing · Example](https://app.example.com/billing) |",
        "| Viewport | 1440 × 900 @2x |",
        "| Browser | Mozilla/5.0 (Macintosh) Chrome/130 |",
        "| Locale | en-US, Europe/Berlin |",
        "| User | jane@example.com |",
        "| Element | `form > button.save` |",
        "| Reported | 2026-10-11T09:30:00.000Z |",
        "",
        "<details>",
        "<summary>1 console error</summary>",
        "",
        "```",
        "TypeError: x is undefined",
        "```",
        "",
        "</details>",
        "",
        "[Open in Tellfix](https://app.tellfix.app/i/1) · [Session replay](https://app.tellfix.app/i/1#replay) · [Full screenshot](https://api.tellfix.app/f/shot)",
        "",
      ].join("\n"),
    );
  });

  it("shows the screenshot inline when there is no crop, and no image when there is neither", () => {
    const shot = renderTicket(ticket({ links: { dashboard: "d", screenshot: "https://x/shot" } })).body;
    expect(shot.startsWith("![Screenshot](https://x/shot)")).toBe(true);
    expect(shot).not.toContain("Full screenshot");

    const none = renderTicket(ticket()).body;
    expect(none).not.toContain("![");
    expect(none.startsWith("| | |")).toBe(true);
  });

  it("falls back to the metadata selector and to 'anonymous'", () => {
    const body = renderTicket(ticket({ metadata: { ...metadata, selector: "#root" } })).body;
    expect(body).toContain("| Element | `#root` |");
    expect(body).toContain("| User | anonymous |");
  });

  it("names the marked element's React component next to the element", () => {
    const component = {
      stack: ["SettingsPage", "SaveButton"],
      source: { file: "src/billing/Card.tsx", line: 42, column: 7 },
    };
    const body = renderTicket(
      ticket({ region: { x: 1, y: 2, width: 3, height: 4, selector: "#save", component } }),
    ).body;
    expect(body).toContain(
      "| Element | `#save` |\n| Component | `SettingsPage › SaveButton (src/billing/Card.tsx:42)` |",
    );
    const fromMetadata = renderTicket(ticket({ metadata: { ...metadata, component: { stack: ["App"] } } })).body;
    expect(fromMetadata).toContain("| Component | `App` |");
    expect(renderTicket(ticket()).body).not.toContain("Component");
  });

  it("names the reporter and lists the app's own fields as it labelled them", () => {
    const body = renderTicket(
      ticket({
        metadata: {
          ...metadata,
          identity: { email: "jane@example.com", name: "Jane Roe", phone: "+1 555 0100" },
          fields: [
            { label: "Clinic", value: "Acme | Vet" },
            { label: "Tenant ID", value: "t-1", type: "id" },
          ],
        },
      }),
    ).body;
    expect(body).toContain("| User | Jane Roe <jane@example.com> |");
    expect(body).toContain("| Phone | +1 555 0100 |");
    expect(body).toContain("| Clinic | Acme \\| Vet |");
    expect(body).toContain("| Tenant ID | t-1 |");
  });

  it("says which review link a report came through, and nothing of one without", () => {
    const through = renderTicket(
      ticket({ metadata: { ...metadata, reviewLink: { id: "l1", name: "Dana at Client" } } }),
    ).body;
    expect(through).toContain("| Review link | Dana at Client |");
    expect(renderTicket(ticket()).body).not.toContain("Review link");
  });

  it("names a reporter known only by phone instead of calling them anonymous", () => {
    const body = renderTicket(ticket({ metadata: { ...metadata, identity: { phone: "+1 555 0100" } } })).body;
    expect(body).toContain("| User | +1 555 0100 |");
  });

  it("skips a blank reporter name or phone rather than leaving cells blank", () => {
    for (const blank of ["", "   "]) {
      const body = renderTicket(
        ticket({ metadata: { ...metadata, identity: { name: blank, phone: blank, email: "jane@example.com" } } }),
      ).body;
      expect(body).toContain("| User | jane@example.com |");
      expect(body).not.toContain("| Phone |");
    }
  });

  it("escapes pipes and newlines inside table cells", () => {
    const body = renderTicket(ticket({ metadata: { ...metadata, title: "A | B\nC", userAgent: "UA|1" } })).body;
    expect(body).toContain("| Page | [A \\| B C](https://app.example.com/billing) |");
    expect(body).toContain("| Browser | UA\\|1 |");
  });

  it("folds the spaces around a line break into one, and keeps other spaces", () => {
    const body = renderTicket(ticket({ metadata: { ...metadata, title: "A  B \n\t\n  C", userAgent: "UA" } })).body;
    expect(body).toContain("| Page | [A  B C](https://app.example.com/billing) |");
  });

  it("links a voice note with no transcript, so a spoken request still reaches the ticket", () => {
    const body = renderTicket(ticket({ kind: "feature", links: { dashboard: "d", audio: "https://x/voice" } })).body;
    expect(body.startsWith("**Voice note**\n\n[Listen to the voice note](https://x/voice)")).toBe(true);
  });

  it("links a screen recording after the words", () => {
    const body = renderTicket(
      ticket({ text: "Chart is blank", links: { dashboard: "d", video: "https://x/rec" } }),
    ).body;
    expect(body.startsWith("Chart is blank\n\n**Screen recording**\n\n[Watch the recording](https://x/rec)")).toBe(
      true,
    );
    expect(renderTicketHtml(ticket({ links: { dashboard: "d", video: "https://x/rec" } })).body).toContain(
      '<p><strong>Screen recording</strong></p>\n<p><a href="https://x/rec">Watch the recording</a></p>',
    );
  });

  it("quotes a transcribed voice note and links the recording in the footer", () => {
    const body = renderTicket(
      ticket({ transcript: "add CSV export", links: { dashboard: "d", audio: "https://x/voice" } }),
    ).body;
    expect(body).toContain("> add CSV export");
    expect(body).not.toContain("Listen to the voice note");
    expect(body).toContain("[Open in Tellfix](d) · [Voice note](https://x/voice)");
  });

  it("marks a feature request and its importance at the top of the details", () => {
    const body = renderTicket(ticket({ kind: "feature", importance: "critical", text: "Bulk export" })).body;
    expect(body).toContain(
      ["|---|---|", "| Type | Feature request |", "| Importance | Blocking them |", "| Page |"].join("\n"),
    );
    expect(renderTicket(ticket({ kind: "feature" })).body).not.toContain("| Importance |");
    expect(renderTicket(ticket()).body).not.toContain("| Type |");
  });

  it("caps console errors at 20 and says how many more there were", () => {
    const errors = Array.from({ length: 23 }, (_, i) => `err ${i}`);
    const body = renderTicket(ticket({ metadata: { ...metadata, consoleErrors: errors } })).body;
    expect(body).toContain("<summary>23 console errors</summary>");
    expect(body).toContain("err 19");
    expect(body).not.toContain("err 20\n");
    expect(body).toContain("… and 3 more");
  });
});

describe("failed requests", () => {
  const requests = [
    { at: 1, method: "GET", url: "https://app.example.com/api/plan", status: 200, ms: 30 },
    { at: 2, method: "POST", url: "https://app.example.com/api/pay?x=1", status: 500, ms: 1_240 },
    { at: 3, method: "GET", url: "https://cdn.example.net/rates.json", failed: "network" as const, ms: 4 },
    { at: 4, method: "GET", url: "https://app.example.com/api/slow" },
  ];
  const withRequests = ticket({ metadata: { ...metadata, requests, consoleErrors: ["TypeError: x"] } });

  it("lists only the requests that went wrong, open and above the console errors, in Markdown", () => {
    const body = renderTicket(withRequests).body;
    expect(body).toContain(
      [
        "<details open>",
        "<summary>2 failed requests</summary>",
        "",
        "```",
        "POST /api/pay?x=1 → 500 (1.2 s)",
        "GET https://cdn.example.net/rates.json → failed: network (4 ms)",
        "```",
      ].join("\n"),
    );
    expect(body).not.toContain("/api/plan");
    expect(body).not.toContain("/api/slow");
    expect(body.indexOf("failed requests")).toBeLessThan(body.indexOf("console error"));
  });

  it("caps the list at 10 and says how many more there were", () => {
    const many = Array.from({ length: 13 }, (_, i) => ({
      at: i,
      method: "GET",
      url: `https://a.test/r${i}`,
      status: 503,
    }));
    const body = renderTicket(ticket({ metadata: { ...metadata, requests: many } })).body;
    expect(body).toContain("<summary>13 failed requests</summary>");
    expect(body).toContain("GET https://a.test/r9 → 503");
    expect(body).not.toContain("r10 ");
    expect(body).toContain("… and 3 more");
  });

  it("says the same in HTML and in Slack, escaped", () => {
    const html = renderTicketHtml(withRequests).body;
    expect(html).toContain(
      "<p><strong>2 failed requests</strong></p>\n<pre>POST /api/pay?x=1 → 500 (1.2 s)\nGET https://cdn.example.net/rates.json → failed: network (4 ms)</pre>",
    );
    const contexts = renderTicketBlocks(withRequests).blocks.flatMap((b) =>
      b.type === "context" ? b.elements.map((e) => e.text) : [],
    );
    expect(contexts[0]).toBe("*2 failed requests* · `POST /api/pay?x=1 → 500 (1.2 s)`");
  });

  it("adds nothing for a report with no failed requests, or from an older widget", () => {
    for (const m of [metadata, { ...metadata, requests: [requests[0]!] }]) {
      expect(renderTicket(ticket({ metadata: m })).body).not.toContain("failed request");
    }
  });
});

describe("renderTicket with uploaded files", () => {
  it("shows the tracker's copies in place of the public links, and links none of those", () => {
    const { body } = renderTicket(
      ticket({
        text: "Pay button does nothing",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          screenshot: "https://api.tellfix.app/f/shot",
          crop: "https://api.tellfix.app/f/crop",
          video: "https://api.tellfix.app/f/rec",
        },
      }),
      { crop: "https://media.example/crop.png", screenshot: "https://media.example/shot.png" },
    );
    expect(body).toContain("![Highlighted region](https://media.example/crop.png)");
    expect(body).toContain("[Full screenshot](https://media.example/shot.png)");
    // Not uploaded: still its public link.
    expect(body).toContain("[Watch the recording](https://api.tellfix.app/f/rec)");
    expect(body).not.toContain("https://api.tellfix.app/f/shot");
    expect(body).not.toContain("https://api.tellfix.app/f/crop");
  });

  it("is the plain Markdown body without any", () => {
    const t = ticket({ links: { dashboard: "d", screenshot: "https://api.tellfix.app/f/shot" } });
    expect(renderTicket(t, {})).toEqual(renderTicket(t));
  });
});

describe("slow interactions", () => {
  // The ticket's createdAt is 2026-10-11T09:30:00Z.
  const reported = Date.parse("2026-10-11T09:30:00.000Z");
  const slowInteractions = [
    { at: reported - 95_000, type: "keypress" as const, ms: 240 },
    { at: reported - 12_000, type: "click" as const, target: "form#pay > button<b>", ms: 1_480 },
  ];
  const slow = ticket({ metadata: { ...metadata, slowInteractions, consoleErrors: ["TypeError: x"] } });

  it("lists them newest first with how long before the report, folded below the console errors", () => {
    const body = renderTicket(slow).body;
    expect(body).toContain(
      [
        "<details>",
        "<summary>2 slow interactions</summary>",
        "",
        "```",
        "Click on form#pay > button<b> took 1.5 s (12 s before the report)",
        "Key press took 240 ms (2 min before the report)",
        "```",
        "",
        "</details>",
      ].join("\n"),
    );
    expect(body.indexOf("console error")).toBeLessThan(body.indexOf("slow interactions"));
  });

  it("caps the list at 10 and says how many more there were", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      at: reported - 1_000 * (12 - i),
      type: "click" as const,
      ms: 300,
    }));
    const body = renderTicket(ticket({ metadata: { ...metadata, slowInteractions: many } })).body;
    expect(body).toContain("<summary>12 slow interactions</summary>");
    expect(body).toContain("Click took 300 ms (1 s before the report)");
    expect(body).not.toContain("(11 s before");
    expect(body).toContain("… and 2 more");
  });

  it("says the same in HTML and in Slack, escaped", () => {
    const html = renderTicketHtml(slow).body;
    expect(html).toContain(
      "<p><strong>2 slow interactions</strong></p>\n<pre>Click on form#pay &gt; button&lt;b&gt; took 1.5 s (12 s before the report)\nKey press took 240 ms (2 min before the report)</pre>",
    );
    const contexts = renderTicketBlocks(slow).blocks.flatMap((b) =>
      b.type === "context" ? b.elements.map((e) => e.text) : [],
    );
    expect(contexts).toContain(
      "*2 slow interactions* · `Click on form#pay &gt; button&lt;b&gt; took 1.5 s (12 s before the report)`",
    );
  });

  it("adds nothing for a report with none, or from an older widget or a browser that can't time them", () => {
    for (const m of [metadata, { ...metadata, slowInteractions: [] }]) {
      expect(renderTicket(ticket({ metadata: m })).body).not.toContain("slow interaction");
      expect(renderTicketHtml(ticket({ metadata: m })).body).not.toContain("slow interaction");
    }
  });
});

describe("renderTicketHtml", () => {
  it("says what the Markdown says, as HTML", () => {
    const { title, body } = renderTicketHtml(
      ticket({
        text: "Clicking save does nothing.\n\nSecond paragraph",
        transcript: "I pressed save\nand nothing happened",
        region: { x: 1, y: 2, width: 3, height: 4, selector: "form > button.save" },
        metadata: { ...metadata, identity: { email: "jane@example.com" }, consoleErrors: ["TypeError: x"] },
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          screenshot: "https://api.tellfix.app/f/shot",
          crop: "https://api.tellfix.app/f/crop",
          replay: "https://app.tellfix.app/i/1#replay",
        },
      }),
    );
    expect(title).toBe("Clicking save does nothing.");
    expect(body).toContain('<img src="https://api.tellfix.app/f/crop" alt="Highlighted region"');
    expect(body).toContain("<p>Clicking save does nothing.</p>\n<p>Second paragraph</p>");
    expect(body).toContain("<blockquote>I pressed save<br>and nothing happened</blockquote>");
    expect(body).toContain(
      '<tr><th align="left">Page</th><td><a href="https://app.example.com/billing">Billing · Example</a></td></tr>',
    );
    expect(body).toContain("<td><code>form &gt; button.save</code></td>");
    expect(body).toContain("<strong>1 console error</strong></p>\n<pre>TypeError: x</pre>");
    expect(body).toContain(
      '<a href="https://app.tellfix.app/i/1">Open in Tellfix</a> · <a href="https://app.tellfix.app/i/1#replay">Session replay</a> · <a href="https://api.tellfix.app/f/shot">Full screenshot</a>',
    );
  });

  it("escapes everything the end-user and host app wrote", () => {
    const { body } = renderTicketHtml(
      ticket({
        text: '<script>alert("x")</script>',
        metadata: {
          ...metadata,
          title: "<b>T</b>",
          userAgent: "UA & co",
          fields: [{ label: "<i>Plan</i>", value: "'pro'" }],
          consoleErrors: ["<img onerror=x>"],
        },
      }),
    );
    expect(body).not.toMatch(/<script|<b>|<i>|<img onerror/);
    expect(body).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(body).toContain("UA &amp; co");
    expect(body).toContain('<th align="left">&lt;i&gt;Plan&lt;/i&gt;</th><td>&#39;pro&#39;</td>');
  });

  it("links a voice note with no transcript", () => {
    const { body } = renderTicketHtml(ticket({ links: { dashboard: "d", audio: "https://x/voice" } }));
    expect(body).toContain(
      '<p><strong>Voice note</strong></p>\n<p><a href="https://x/voice">Listen to the voice note</a></p>',
    );
  });

  it("does not link a page URL that isn't http(s)", () => {
    const { body } = renderTicketHtml(ticket({ metadata: { ...metadata, url: "javascript:alert(1)" } }));
    expect(body).not.toContain("javascript:");
    expect(body).toContain('<a href="#">Billing · Example</a>');
  });

  it("uses the tracker's own copies in place of every public link, and splits out the environment", () => {
    const { body, environment } = renderTicketHtml(
      ticket({ links: { dashboard: "d", crop: "https://x/crop", screenshot: "https://x/shot" } }),
      {
        crop: "https://dev.azure.com/o/_apis/wit/attachments/c",
        screenshot: "https://dev.azure.com/o/_apis/wit/attachments/s",
      },
    );
    expect(body).toContain('<img src="https://dev.azure.com/o/_apis/wit/attachments/c" alt="Highlighted region"');
    expect(body).toContain('<a href="https://dev.azure.com/o/_apis/wit/attachments/s">Full screenshot</a>');
    expect(body).not.toContain("https://x/");
    expect(environment).toContain(">Viewport</th><td>1440 × 900 @2x</td>");
    expect(environment).toContain(">Locale</th>");
    expect(environment).not.toContain(">User<");
  });

  it("keeps the public link for an image the tracker has no copy of", () => {
    const { body } = renderTicketHtml(
      ticket({ links: { dashboard: "d", crop: "https://x/crop", screenshot: "https://x/shot" } }),
      { crop: "https://dev.azure.com/o/_apis/wit/attachments/c" },
    );
    expect(body).toContain('<a href="https://x/shot">Full screenshot</a>');
  });
});

describe("renderTicketBlocks", () => {
  const md = (text: string) => ({ type: "mrkdwn", text, verbatim: true });
  const sections = (blocks: SlackBlock[]) =>
    blocks.flatMap((b) => (b.type === "section" && "text" in b ? [b.text.text] : []));
  const fields = (blocks: SlackBlock[]) =>
    blocks.flatMap((b) => (b.type === "section" && "fields" in b ? [b.fields.map((f) => f.text)] : []));

  it("renders the full layout for a complete ticket", () => {
    const t = ticket({
      text: "Clicking save does nothing.",
      transcript: "I pressed save\nand nothing happened",
      region: { x: 1, y: 2, width: 3, height: 4, selector: "form > button.save" },
      metadata: {
        ...metadata,
        identity: { email: "jane@example.com" },
        consoleErrors: ["TypeError: x is undefined\n    at save (app.js:1:2)", "second"],
      },
      links: {
        dashboard: "https://app.tellfix.app/i/1",
        screenshot: "https://api.tellfix.app/f/shot",
        crop: "https://api.tellfix.app/f/crop",
        replay: "https://app.tellfix.app/i/1#replay",
        video: "https://api.tellfix.app/f/video",
      },
    });

    expect(renderTicketBlocks(t)).toEqual({
      text: "Clicking save does nothing.",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Clicking save does nothing." } },
        {
          type: "section",
          text: md("*Voice note*\n> I pressed save\n> and nothing happened"),
        },
        {
          type: "section",
          text: md("*Screen recording*\n<https://api.tellfix.app/f/video|Watch the recording>"),
        },
        { type: "image", image_url: "https://api.tellfix.app/f/crop", alt_text: "Highlighted region" },
        {
          type: "section",
          fields: [
            md("*Page*\n<https://app.example.com/billing|Billing · Example>"),
            md("*Viewport*\n1440 × 900 @2x"),
            md("*Browser*\nMozilla/5.0 (Macintosh) Chrome/130"),
            md("*Locale*\nen-US, Europe/Berlin"),
            md("*User*\njane@example.com"),
            md("*Element*\n`form &gt; button.save`"),
            md("*Reported*\n2026-10-11T09:30:00.000Z"),
          ],
        },
        {
          type: "context",
          elements: [md("*2 console errors* · `TypeError: x is undefined`")],
        },
        {
          type: "context",
          elements: [
            md(
              "<https://app.tellfix.app/i/1|Open in Tellfix> · <https://app.tellfix.app/i/1#replay|Session replay> · <https://api.tellfix.app/f/shot|Full screenshot>",
            ),
          ],
        },
      ],
    });
  });

  it("is a header, the details and a link back for a report with nothing else", () => {
    const { text, blocks } = renderTicketBlocks(ticket());
    expect(text).toBe("Feedback on Billing · Example");
    expect(blocks.map((b) => b.type)).toEqual(["header", "section", "context"]);
  });

  it("says the words once: under the header only when there is more than the header says", () => {
    // One line, all of it in the header.
    expect(sections(renderTicketBlocks(ticket({ text: "Save does nothing" })).blocks)).toEqual([]);
    // More lines: the header has the first, the section has them all.
    const lines = "Save does nothing\nIt worked yesterday";
    expect(sections(renderTicketBlocks(ticket({ text: lines })).blocks)).toEqual([lines]);
    // One long line: the header's is cut, so the section says it whole.
    const long = `Save ${"does nothing ".repeat(10)}today`;
    const rendered = renderTicketBlocks(ticket({ text: long })).blocks;
    expect(sections(rendered)).toEqual([long]);
    expect(rendered[0]).toMatchObject({ type: "header" });
  });

  it("lets nothing the end-user wrote reach Slack as a mention, a link or a command", () => {
    const hostile = "<!channel> <!here> <@U123> <https://evil.example|click> & done";
    const t = ticket({
      // Two lines, so the words are in the header and in a section.
      text: `${hostile}\n${hostile}`,
      transcript: hostile,
      metadata: {
        ...metadata,
        title: hostile,
        userAgent: hostile,
        identity: { name: hostile },
        consoleErrors: [hostile],
        fields: [{ label: hostile, value: hostile }],
      },
      region: { x: 0, y: 0, width: 1, height: 1, selector: hostile },
    });
    const { text, blocks } = renderTicketBlocks(t);
    const escaped = "&lt;!channel&gt; &lt;!here&gt; &lt;@U123&gt; &lt;https://evil.example|click&gt; &amp; done";

    expect(text).toBe(escaped);
    expect(sections(blocks)).toEqual([`${escaped}\n${escaped}`, `*Voice note*\n> ${escaped}`]);
    // Every `<` left is one of ours: the page link and the footer.
    const written = JSON.stringify(blocks.filter((b) => b.type !== "header"));
    expect(written.match(/<[^|>]*\|/g)).toEqual([
      "<https://app.example.com/billing|",
      "<https://app.tellfix.app/projects/p1/issues/iss_1|",
    ]);
    expect(written).not.toMatch(/<[!@]/);
    // Slack decodes entities in plain text too, so the header is escaped like the rest.
    expect(blocks[0]).toEqual({
      type: "header",
      text: {
        type: "plain_text",
        text: "&lt;!channel&gt; &lt;!here&gt; &lt;@U123&gt; &lt;https://evil.example|click&gt; &amp; done",
      },
    });
  });

  it("marks every piece of text verbatim, so a typed @channel or #general is only words", () => {
    const t = ticket({
      text: "@channel @here @everyone #general",
      transcript: "@channel",
      metadata: { ...metadata, consoleErrors: ["@here"], identity: { name: "@everyone" } },
    });
    const texts = renderTicketBlocks(t).blocks.flatMap((b) => {
      if (b.type === "section") return "text" in b ? [b.text] : b.fields;
      return b.type === "context" ? b.elements : [];
    });
    expect(texts.length).toBeGreaterThan(8);
    for (const text of texts) expect(text.verbatim).toBe(true);
  });

  it("cuts a title to what a header takes, counted after escaping", () => {
    const { blocks } = renderTicketBlocks(ticket({ text: "&".repeat(72) }));
    const header = blocks[0] as Extract<SlackBlock, { type: "header" }>;
    expect(header.text.text.length).toBeLessThanOrEqual(150);
    expect(header.text.text).toMatch(/^(&amp;)+…$/);
  });

  it("keeps a quote a quote: the transcript is escaped before it is quoted", () => {
    const { blocks } = renderTicketBlocks(ticket({ transcript: "> not a nested quote\nline <two>" }));
    expect(sections(blocks)).toEqual(["*Voice note*\n> &gt; not a nested quote\n> line &lt;two&gt;"]);
  });

  it("links the voice note when there is no transcript, in the footer when there is", () => {
    const links = { dashboard: "https://app.tellfix.app/i/1", audio: "https://api.tellfix.app/f/audio" };
    const spoken = renderTicketBlocks(ticket({ links }));
    expect(sections(spoken.blocks)).toEqual([
      "*Voice note*\n<https://api.tellfix.app/f/audio|Listen to the voice note>",
    ]);

    const transcribed = renderTicketBlocks(ticket({ links, transcript: "hello" }));
    expect(sections(transcribed.blocks)).toEqual(["*Voice note*\n> hello"]);
    expect(JSON.stringify(transcribed.blocks.at(-1))).toContain("<https://api.tellfix.app/f/audio|Voice note>");
  });

  it("cuts long words to what a section takes and links to the rest", () => {
    const long = `${"word ".repeat(700)}end`;
    const [body] = sections(
      renderTicketBlocks(ticket({ text: long, links: { dashboard: "https://app.tellfix.app/i/1" } })).blocks,
    );
    expect(body!.length).toBeLessThanOrEqual(3000);
    expect(body!.length).toBeGreaterThan(2900);
    expect(body!.endsWith("…\n<https://app.tellfix.app/i/1|Read the rest in Tellfix>")).toBe(true);

    const [quoted] = sections(renderTicketBlocks(ticket({ transcript: "line\n".repeat(900) })).blocks);
    expect(quoted!.length).toBeLessThanOrEqual(3000);
    expect(quoted!.startsWith("*Voice note*\n> line\n> line")).toBe(true);
    expect(quoted).toContain("|Read the rest in Tellfix>");
  });

  it("keeps most of a transcript of many short lines, quoted", () => {
    const [quoted] = sections(renderTicketBlocks(ticket({ transcript: "a\n".repeat(1600) })).blocks);
    expect(quoted!.length).toBeLessThanOrEqual(3000);
    expect(quoted!.length).toBeGreaterThan(2900);
    expect(quoted!.startsWith("*Voice note*\n> a\n> a")).toBe(true);
  });

  it("never cuts an emoji in half", () => {
    const [body] = sections(renderTicketBlocks(ticket({ text: `${"x".repeat(2960)}${"😀".repeat(40)}` })).blocks);
    const cut = body!.slice(0, body!.indexOf("…"));
    expect(cut.length).toBeGreaterThan(2900);
    expect(/[\ud800-\udbff]$/.test(cut)).toBe(false);
  });

  it("keeps links too long for a message to their label, and the footer to what one text takes", () => {
    const huge = `https://files.example.com/${"s".repeat(2990)}`;
    const { blocks } = renderTicketBlocks(
      ticket({
        links: { dashboard: "https://app.tellfix.app/i/1", replay: huge, screenshot: huge, crop: huge, video: huge },
      }),
    );
    expect(sections(blocks)).toContain("*Screen recording*\nWatch the recording");
    const footer = JSON.stringify(blocks.at(-1));
    expect(footer).toContain("<https://app.tellfix.app/i/1|Open in Tellfix>");
    for (const b of blocks) {
      const texts =
        b.type === "context" ? b.elements.map((e) => e.text) : "text" in b && b.type === "section" ? [b.text.text] : [];
      for (const t of texts) expect(t.length).toBeLessThanOrEqual(3000);
    }
  });

  it("counts the limit after escaping and never cuts an entity in half", () => {
    const [body] = sections(renderTicketBlocks(ticket({ text: "&".repeat(3000) })).blocks);
    expect(body!.length).toBeLessThanOrEqual(3000);
    const words = body!.slice(0, body!.indexOf("…"));
    expect(words).toMatch(/^(&amp;)+$/);
    expect(words.length).toBeGreaterThan(2800);
  });

  it("shows the crop, else the screenshot, and only an image Slack can fetch", () => {
    const image = (links: Partial<Ticket["links"]>) =>
      renderTicketBlocks(ticket({ links: { dashboard: "https://app.tellfix.app/i/1", ...links } })).blocks.find(
        (b) => b.type === "image",
      );
    expect(image({ screenshot: "https://api.tellfix.app/f/shot" })).toEqual({
      type: "image",
      image_url: "https://api.tellfix.app/f/shot",
      alt_text: "Screenshot",
    });
    expect(image({ screenshot: "https://a/shot", crop: "https://a/crop" })).toMatchObject({
      image_url: "https://a/crop",
    });
    expect(image({})).toBeUndefined();
    expect(image({ crop: "data:image/png;base64,AAAA" })).toBeUndefined();
    expect(image({ crop: `https://a/${"x".repeat(3000)}` })).toBeUndefined();
  });

  it("says a feature request is one, and how much it matters", () => {
    const { blocks } = renderTicketBlocks(ticket({ kind: "feature", importance: "critical", text: "Dark mode" }));
    expect(fields(blocks)[0]!.slice(0, 2)).toEqual(["*Type*\nFeature request", "*Importance*\nBlocking them"]);
  });

  it("puts ten details in a section, and stays inside what a message takes", () => {
    const host = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Field ${i}`, value: `v${i}` }));
    const some = fields(renderTicketBlocks(ticket({ metadata: { ...metadata, fields: host(30) } })).blocks);
    // Page, Viewport, Browser, Locale, User, 30 of the host's, Reported.
    expect(some.map((f) => f.length)).toEqual([10, 10, 10, 6]);
    expect(some[0]![5]).toBe("*Field 0*\nv0");

    const many = renderTicketBlocks(
      ticket({ text: "t", transcript: "t", metadata: { ...metadata, consoleErrors: ["e"], fields: host(1000) } }),
    ).blocks;
    expect(many.length).toBeLessThanOrEqual(50);
    expect(many.at(-1)!.type).toBe("context");
  });

  it("cuts a detail to what a field takes, and writes a link that won't fit as its text", () => {
    const long = "x".repeat(5000);
    const { blocks } = renderTicketBlocks(
      ticket({
        metadata: { ...metadata, url: `https://app.example.com/${long}`, title: "Page", userAgent: long },
        region: { x: 0, y: 0, width: 1, height: 1, selector: `a\`b${long}` },
      }),
    );
    const all = fields(blocks).flat();
    for (const f of all) expect(f.length).toBeLessThanOrEqual(2000);
    expect(all.find((f) => f.startsWith("*Page*"))).toBe("*Page*\nPage");
    expect(all.find((f) => f.startsWith("*Browser*"))!.endsWith("x…")).toBe(true);
    const element = all.find((f) => f.startsWith("*Element*"))!;
    expect(element.startsWith("*Element*\n`a'bxxx")).toBe(true);
    expect(element.endsWith("…`")).toBe(true);
  });

  it("keeps a link's own characters from ending it early", () => {
    const { blocks } = renderTicketBlocks(
      ticket({ metadata: { ...metadata, url: "https://app.example.com/a?x=1&y=<2>|3", title: "A | B > C" } }),
    );
    expect(fields(blocks)[0]![0]).toBe("*Page*\n<https://app.example.com/a?x=1&amp;y=%3C2%3E%7C3|A | B &gt; C>");
  });

  it("writes a page that isn't a web link as its title, not as a link", () => {
    const { blocks } = renderTicketBlocks(ticket({ metadata: { ...metadata, url: "javascript:alert(1)" } }));
    expect(fields(blocks)[0]![0]).toBe("*Page*\nBilling · Example");
  });

  it("counts console errors and previews the first line of the first", () => {
    const errors = (consoleErrors: string[]) =>
      renderTicketBlocks(ticket({ metadata: { ...metadata, consoleErrors } })).blocks.filter(
        (b) => b.type === "context",
      );
    expect(errors([])).toHaveLength(1);
    expect(errors(["Boom `x` <b>"])[0]).toEqual({
      type: "context",
      elements: [md("*1 console error* · `Boom 'x' &lt;b&gt;`")],
    });
    const long = JSON.stringify(errors(["e".repeat(1000)])[0]);
    expect(long.length).toBeLessThan(300);
    expect(long).toContain("…`");
    // 25 errors: counted in full, though only 20 are kept for the other formats.
    expect(JSON.stringify(errors(Array.from({ length: 25 }, () => "e"))[0])).toContain("*25 console errors*");
  });

  it("renders triage summary context and interactive actions when enabled", () => {
    const { blocks } = renderTicketBlocks(
      ticket({
        status: "in_progress",
        priority: "high",
        assigneeName: "Maya <@U1> & Co",
      }),
      { interactiveActions: true, triageSummary: true },
    );

    const triageContext = blocks.find(
      (b) => b.type === "context" && b.elements.some((e) => e.text.startsWith("Status:")),
    );
    expect(triageContext).toEqual({
      type: "context",
      elements: [md("Status: In progress · Priority: High · Assignee: Maya &lt;@U1&gt; &amp; Co")],
    });

    const actions = blocks.find((b) => b.type === "actions");
    expect(actions).toEqual({
      type: "actions",
      block_id: "tellfix_triage_actions",
      elements: [
        {
          type: "static_select",
          action_id: "tellfix_set_status",
          placeholder: { type: "plain_text", text: "Status" },
          options: [
            { text: { type: "plain_text", text: "New" }, value: "new" },
            { text: { type: "plain_text", text: "Open" }, value: "open" },
            { text: { type: "plain_text", text: "In progress" }, value: "in_progress" },
            { text: { type: "plain_text", text: "Resolved" }, value: "resolved" },
            { text: { type: "plain_text", text: "Closed (Won't fix)" }, value: "closed:wont_fix" },
            { text: { type: "plain_text", text: "Closed (Duplicate)" }, value: "closed:duplicate" },
            { text: { type: "plain_text", text: "Closed (Can't reproduce)" }, value: "closed:not_reproducible" },
            { text: { type: "plain_text", text: "Closed (Spam)" }, value: "closed:spam" },
          ],
          initial_option: { text: { type: "plain_text", text: "In progress" }, value: "in_progress" },
        },
        {
          type: "static_select",
          action_id: "tellfix_set_priority",
          placeholder: { type: "plain_text", text: "Priority" },
          options: [
            { text: { type: "plain_text", text: "None" }, value: "none" },
            { text: { type: "plain_text", text: "Low" }, value: "low" },
            { text: { type: "plain_text", text: "Medium" }, value: "medium" },
            { text: { type: "plain_text", text: "High" }, value: "high" },
            { text: { type: "plain_text", text: "Urgent" }, value: "urgent" },
          ],
          initial_option: { text: { type: "plain_text", text: "High" }, value: "high" },
        },
        {
          type: "button",
          action_id: "tellfix_open_dashboard",
          text: { type: "plain_text", text: "Open in Tellfix" },
          url: "https://app.tellfix.app/projects/p1/issues/iss_1",
          style: "primary",
        },
      ],
    });

    // Triage summary without actions when interactiveActions is false.
    const staticOnly = renderTicketBlocks(ticket(), { interactiveActions: false, triageSummary: true }).blocks;
    expect(staticOnly.some((b) => b.type === "actions")).toBe(false);
    expect(
      staticOnly.find((b) => b.type === "context" && b.elements.some((e) => e.text.startsWith("Status:"))),
    ).toEqual({
      type: "context",
      elements: [md("Status: New · Priority: None · Assignee: Unassigned")],
    });
  });
});

describe("renderTicketAdf", () => {
  /** Every text node in a document, in order. */
  function texts(nodes: unknown): Array<{ text: string; marks?: unknown[] }> {
    const out: Array<{ text: string; marks?: unknown[] }> = [];
    const walk = (n: unknown) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n !== "object" || n === null) return;
      const node = n as { type?: string; text?: string; marks?: unknown[]; content?: unknown };
      if (node.type === "text") out.push({ text: node.text ?? "", ...(node.marks && { marks: node.marks }) });
      walk(node.content);
    };
    walk(nodes);
    return out;
  }
  const said = (nodes: unknown) =>
    texts(nodes)
      .map((t) => t.text)
      .join("");
  const links = (nodes: unknown) =>
    texts(nodes).flatMap((t) =>
      (t.marks ?? []).flatMap((m) => {
        const mark = m as { type: string; attrs?: { href: string } };
        return mark.type === "link" && mark.attrs ? [{ text: t.text, href: mark.attrs.href }] : [];
      }),
    );

  it("writes a version 1 doc with the summary as the title", () => {
    const out = renderTicketAdf(ticket({ text: "Pay button does nothing\n\nTried twice." }));
    expect(out.title).toBe("Pay button does nothing");
    expect(out.description).toMatchObject({ type: "doc", version: 1 });
    expect(out.description.content[0]).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "Pay button does nothing" }],
    });
    expect(out.description.content[1]).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "Tried twice." }],
    });
  });

  it("keeps the report's words as plain text: markup and Jira wiki syntax are not read", () => {
    const text = "*bold* [link|https://evil.test] {code} <script>alert(1)</script> @channel";
    const out = renderTicketAdf(ticket({ text }));
    expect(out.description.content[0]).toEqual({ type: "paragraph", content: [{ type: "text", text }] });
    expect(links(out.description).map((l) => l.href)).not.toContain("https://evil.test");
  });

  it("keeps single line breaks as hard breaks and never writes an empty text node", () => {
    const out = renderTicketAdf(ticket({ text: "one\n\ntwo\nthree\n" }));
    expect(out.description.content[1]).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "two" }, { type: "hardBreak" }, { type: "text", text: "three" }],
    });
    expect(texts(out.description).every((t) => t.text.length > 0)).toBe(true);
  });

  it("links the page and Tellfix, but only web addresses", () => {
    const out = renderTicketAdf(
      ticket({ text: "x", metadata: { ...metadata, url: "javascript:alert(1)", title: "Evil" } }),
    );
    const hrefs = links(out.description).map((l) => l.href);
    expect(hrefs).toContain("https://app.tellfix.app/projects/p1/issues/iss_1");
    expect(hrefs.some((h) => h.startsWith("javascript:"))).toBe(false);
    expect(said(out.description)).toContain("Evil");
  });

  it("names attached screenshots instead of linking their public copies", () => {
    const t = ticket({
      text: "x",
      links: {
        dashboard: "https://app.tellfix.app/i/1",
        screenshot: "https://api.tellfix.app/f/shot",
        crop: "https://api.tellfix.app/f/crop",
      },
    });
    const attached = renderTicketAdf(t, { crop: "crop.png", screenshot: "screenshot.png" });
    expect(said(attached.description)).toContain("Screenshots attached: crop.png, screenshot.png");
    expect(
      links(attached.description)
        .map((l) => l.href)
        .some((h) => h.includes("/f/")),
    ).toBe(false);

    const linked = renderTicketAdf(t);
    expect(links(linked.description).map((l) => l.href)).toEqual(
      expect.arrayContaining(["https://api.tellfix.app/f/crop", "https://api.tellfix.app/f/shot"]),
    );
  });

  it("links a screenshot that couldn't be attached beside a crop that was", () => {
    const t = ticket({
      links: {
        dashboard: "https://app.tellfix.app/i/1",
        screenshot: "https://api.tellfix.app/f/shot",
        crop: "https://api.tellfix.app/f/crop",
      },
    });
    const out = renderTicketAdf(t, { crop: "crop.png" });
    expect(said(out.description)).toContain("Screenshot attached: crop.png");
    expect(links(out.description).map((l) => l.href)).toContain("https://api.tellfix.app/f/shot");
  });

  it("puts details in a bullet list, and console errors and failed requests in code blocks", () => {
    const out = renderTicketAdf(
      ticket({ text: "x", metadata: { ...metadata, consoleErrors: ["TypeError: x is undefined"] } }),
    );
    const list = out.description.content.find(
      (n): n is Extract<AdfNode, { type: "bulletList" }> => n.type === "bulletList",
    );
    expect(said(list)).toContain("Viewport: 1440 × 900 @2x");
    const code = out.description.content.find((n) => n.type === "codeBlock");
    expect(code).toEqual({ type: "codeBlock", content: [{ type: "text", text: "TypeError: x is undefined" }] });
    expect(said(out.description)).toContain("1 console error");
  });

  it("gives the environment on its own: page, viewport, browser and locale", () => {
    const out = renderTicketAdf(ticket({ text: "x", metadata: { ...metadata, identity: { name: "Ana" } } }));
    const env = said(out.environment);
    expect(env).toContain("Page: Billing · Example");
    expect(env).toContain("Browser: Mozilla/5.0 (Macintosh) Chrome/130");
    expect(env).toContain("Locale: en-US, Europe/Berlin");
    expect(env).not.toContain("Ana");
  });

  it("writes the voice note's transcript under a heading", () => {
    const out = renderTicketAdf(ticket({ transcript: "It froze on checkout" }));
    const i = out.description.content.findIndex((n) => n.type === "heading" && said(n) === "Voice note");
    expect(i).toBeGreaterThan(-1);
    expect(said(out.description.content[i + 1])).toBe("It froze on checkout");
  });
});

describe("a report from a native app", () => {
  const fromApp: CapturedMetadata = {
    ...metadata,
    url: "",
    title: "CheckoutViewController",
    viewport: { width: 393, height: 852 },
    userAgent: "Tellfix-iOS/0.1.0 (iPhone16,2; iOS 18.1) com.acme.app/2.3.0 (45)",
    consoleErrors: ["PaymentService: HTTP 502"],
    platform: "ios",
    app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
    device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1", orientation: "portrait", network: "wifi" },
  };
  const appTicket = (over: Partial<CapturedMetadata> = {}) =>
    ticket({ text: "Pay does nothing", metadata: { ...fromApp, ...over } });

  it("shows the screen, app, device and network in Markdown, and no browser or viewport", () => {
    const { body } = renderTicket(appTicket());
    expect(body).toContain(
      [
        "| Screen | CheckoutViewController |",
        "| App | Acme 2.3.0 (45), com.acme.app |",
        "| Device | iPhone16,2, iOS 18.1, portrait |",
        "| Network | Wi-Fi |",
        "| Locale | en-US, Europe/Berlin |",
      ].join("\n"),
    );
    expect(body).not.toMatch(/Browser|Viewport|\| Page/);
    expect(body).toContain("<summary>Recent logs (1)</summary>");
    // an empty url is no link
    expect(body).not.toContain("]()");
  });

  it("writes a deep link out beside the screen's name", () => {
    const { body } = renderTicket(appTicket({ url: "acme://checkout" }));
    expect(body).toContain("| Screen | CheckoutViewController (acme://checkout) |");
  });

  it("puts the app's rows in Azure DevOps' system info, and nothing of the browser", () => {
    const { body, environment } = renderTicketHtml(appTicket());
    expect(environment).toBe(
      "<table>" +
        '<tr><th align="left">Screen</th><td>CheckoutViewController</td></tr>' +
        '<tr><th align="left">App</th><td>Acme 2.3.0 (45), com.acme.app</td></tr>' +
        '<tr><th align="left">Device</th><td>iPhone16,2, iOS 18.1, portrait</td></tr>' +
        '<tr><th align="left">Network</th><td>Wi-Fi</td></tr>' +
        '<tr><th align="left">Locale</th><td>en-US, Europe/Berlin</td></tr>' +
        "</table>",
    );
    expect(body).toContain("<strong>Recent logs (1)</strong>");
    expect(body).not.toContain('href="#"');
  });

  it("gives Slack the same fields", () => {
    const { blocks } = renderTicketBlocks(appTicket());
    const texts = blocks.flatMap((b) => (b.type === "section" && "fields" in b ? b.fields.map((f) => f.text) : []));
    expect(texts.slice(0, 5)).toEqual([
      "*Screen*\nCheckoutViewController",
      "*App*\nAcme 2.3.0 (45), com.acme.app",
      "*Device*\niPhone16,2, iOS 18.1, portrait",
      "*Network*\nWi-Fi",
      "*Locale*\nen-US, Europe/Berlin",
    ]);
    expect(JSON.stringify(blocks)).toContain("*Recent logs (1)*");
  });

  it("names a wordless report after the screen, then the app", () => {
    expect(renderTicket(ticket({ metadata: fromApp })).title).toBe("Feedback on CheckoutViewController");
    expect(renderTicket(ticket({ metadata: { ...fromApp, title: "" } })).title).toBe("Feedback on Acme");
    expect(renderTicket(ticket({ metadata: { ...fromApp, title: "", app: undefined } })).title).toBe("Feedback");
  });
});

describe("an app's steps and crash", () => {
  const crash = {
    kind: "crash" as const,
    at: 5_400_000,
    reason: "REASON_CRASH",
    exception: "java.lang.IllegalStateException: Card token missing",
    appVersion: "2.3.0",
    build: "44",
    stackHead: Array.from({ length: 30 }, (_, i) => `\tat frame${i}`).join("\n"),
    stackLines: 120,
  };
  const steps = Array.from({ length: 14 }, (_, i) => ({ at: i * 1000, text: `tapped "Step ${i}"` }));

  it("names a wordless crash report after the crash", () => {
    expect(renderTicket(ticket({ crash })).title).toBe("Crash: java.lang.IllegalStateException: Card token missing");
    // words come first
    expect(renderTicket(ticket({ crash, text: "it closed" })).title).toBe("it closed");
  });

  it("gives the crash a row and the first lines of its stack, in Markdown", () => {
    const { body } = renderTicket(ticket({ crash }));
    expect(body).toContain(
      "| Crashed | Crash: java.lang.IllegalStateException: Card token missing, 1 h 30 min before the report, in 2.3.0 (44) |",
    );
    expect(body).toContain("<summary>Stack (first 10 of 120 lines)</summary>");
    expect(body).toContain("\tat frame9\n```");
    expect(body).not.toContain("frame10");
  });

  it("lists the last ten steps, and links to the rest", () => {
    const { body } = renderTicket(ticket({ steps }));
    expect(body).toContain("<summary>Last 10 of 14 steps</summary>");
    expect(body).toContain('0:04  tapped "Step 4"');
    expect(body).toContain('0:13  tapped "Step 13"');
    expect(body).not.toContain('"Step 3"');
    expect(body).toContain("[All 14 steps in Tellfix](https://app.tellfix.app/projects/p1/issues/iss_1)");
    // a short list has no link to more
    const few = renderTicket(ticket({ steps: steps.slice(0, 3) })).body;
    expect(few).toContain("<summary>Steps (3)</summary>");
    expect(few).not.toContain("All 3 steps");
  });

  it("writes both as HTML, escaped", () => {
    const { body } = renderTicketHtml(ticket({ crash: { ...crash, stackHead: "<script>" }, steps }));
    expect(body).toContain("<p><strong>Stack (first 1 of 120 lines)</strong></p>\n<pre>&lt;script&gt;</pre>");
    expect(body).toContain("<p><strong>Last 10 of 14 steps</strong></p>");
    expect(body).toContain(">All 14 steps in Tellfix</a>");
    expect(body).toContain('<th align="left">Crashed</th>');
  });

  it("gives Slack the crash's first line and a count of the steps", () => {
    const { blocks } = renderTicketBlocks(ticket({ crash, steps }));
    const context = blocks
      .filter((b): b is Extract<SlackBlock, { type: "context" }> => b.type === "context")
      .map((b) => b.elements[0]?.text ?? "");
    expect(context).toContain("*Stack (first 10 of 120 lines)* · `at frame0`");
    expect(context.some((text) => text.startsWith("*14 steps before the report* · <https://app.tellfix.app/"))).toBe(
      true,
    );
  });

  it("gives a Teams card and a Discord embed the crash and its stack", () => {
    const t = ticket({ crash });
    const card = JSON.stringify(renderTicketAdaptiveCard(t));
    expect(card).toContain(JSON.stringify("Stack (first 10 of 120 lines)"));
    expect(card).toContain(JSON.stringify("\tat frame0"));
    expect(card).toContain("Crashed: ");
    const embed = renderTicketDiscordEmbed(t);
    const stack = embed.fields.find((f) => f.name === "Stack (first 10 of 120 lines)");
    expect(stack?.value).toContain("\tat frame0\n\tat frame1");
    expect(stack?.value).not.toContain("frame10");
    expect(embed.fields.map((f) => f.name)).toContain("Crashed");
  });

  it("gives a Jira description the crash's stack and the last steps", () => {
    const doc = JSON.stringify(renderTicketAdf(ticket({ crash, steps })).description);
    expect(doc).toContain(JSON.stringify("Stack (first 10 of 120 lines)"));
    expect(doc).toContain(JSON.stringify("Crashed: "));
    expect(doc).toContain("\\tat frame9");
    expect(doc).not.toContain("frame10");
    expect(doc).toContain(JSON.stringify("Last 10 of 14 steps"));
    expect(doc).not.toContain('\\"Step 3\\"');
    expect(doc).toContain(JSON.stringify("All 14 steps in Tellfix"));
    expect(doc).toContain(JSON.stringify("https://app.tellfix.app/projects/p1/issues/iss_1"));
    const none = JSON.stringify(renderTicketAdf(ticket({ text: "x" })).description);
    expect(none).not.toContain("Crashed");
    expect(none).not.toContain("steps");
  });

  it("gives an Asana description the crash's stack and the last steps", () => {
    const { body } = renderTicketAsana(ticket({ crash: { ...crash, stackHead: "<script>" }, steps }));
    expect(body).toContain("<strong>Stack (first 1 of 120 lines)</strong>\n<pre>&lt;script&gt;</pre>");
    expect(body).toContain("<strong>Last 10 of 14 steps</strong>\n<pre>");
    expect(body).not.toContain("Step 3&quot;");
    expect(body).toContain('<a href="https://app.tellfix.app/projects/p1/issues/iss_1">All 14 steps in Tellfix</a>');
    const none = renderTicketAsana(ticket({ text: "x" })).body;
    expect(none).not.toContain("Stack");
    expect(none).not.toContain("steps");
  });

  it("gives a Notion page the crash's stack and the last steps", () => {
    const { blocks } = renderTicketNotion(ticket({ crash, steps }));
    const texts = blocks.map((b) => {
      const inner = (
        b as unknown as Record<string, { rich_text?: { text: { content: string; link?: { url: string } } }[] }>
      )[b.type];
      return (inner?.rich_text ?? []).map((r) => r.text.content).join("");
    });
    const stack = texts.indexOf("Stack (first 10 of 120 lines)");
    expect(blocks[stack]?.type).toBe("heading_3");
    expect(blocks[stack + 1]?.type).toBe("code");
    expect(texts[stack + 1]).toBe(crash.stackHead.split("\n").slice(0, 10).join("\n"));
    const last = texts.indexOf("Last 10 of 14 steps");
    expect(blocks[last]?.type).toBe("heading_3");
    expect(blocks[last + 1]?.type).toBe("code");
    expect(texts[last + 1]).not.toContain('Step 3"');
    expect(blocks[last + 2]).toMatchObject({
      type: "paragraph",
      paragraph: {
        rich_text: [
          {
            text: {
              content: "All 14 steps in Tellfix",
              link: { url: "https://app.tellfix.app/projects/p1/issues/iss_1" },
            },
          },
        ],
      },
    });
    const none = renderTicketNotion(ticket({ text: "x" }))
      .blocks.map((b) => JSON.stringify(b))
      .join("");
    expect(none).not.toContain("Stack");
    expect(none).not.toContain("steps");
  });

  it("gives a monday.com update the crash's stack and the last steps, as lists", () => {
    const { body } = renderTicketMonday(ticket({ crash: { ...crash, stackHead: "<script>" }, steps }));
    expect(body).toContain("<p><strong>Stack (first 1 of 120 lines)</strong></p>\n<ul><li>&lt;script&gt;</li></ul>");
    expect(body).toContain("<p><strong>Last 10 of 14 steps</strong></p>\n<ul><li>");
    expect(body).not.toContain("Step 3&quot;");
    expect(body).toContain(
      '<p><a href="https://app.tellfix.app/projects/p1/issues/iss_1">All 14 steps in Tellfix</a></p>',
    );
    expect(body).not.toContain("<pre>");
    const none = renderTicketMonday(ticket({ text: "x" })).body;
    expect(none).not.toContain("Stack");
    expect(none).not.toContain("steps");
  });

  it("never leaves half an emoji in a Basecamp to-do's title or description where a cut falls", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // The title is cut at 72 characters and the words at 20,000, each inside an emoji.
    const words = `${"a".repeat(70)}😀${"b".repeat(19_926)}😀${"c".repeat(100)}`;
    const { title, body } = renderTicketBasecamp(ticket({ text: words }));
    expect(lone.test(title)).toBe(false);
    expect(lone.test(body)).toBe(false);
    expect(title.length).toBeLessThanOrEqual(72);
  });

  it("gives a Basecamp to-do the crash's stack and the last steps", () => {
    const { body } = renderTicketBasecamp(ticket({ crash: { ...crash, stackHead: "<script>" }, steps }));
    expect(body).toContain("<div><strong>Stack (first 1 of 120 lines)</strong></div><pre>&lt;script&gt;</pre>");
    expect(body).toContain("<div><strong>Last 10 of 14 steps</strong></div><pre>");
    expect(body).not.toContain("Step 3&quot;");
    expect(body).toContain(
      '<div><a href="https://app.tellfix.app/projects/p1/issues/iss_1">All 14 steps in Tellfix</a></div>',
    );
    const none = renderTicketBasecamp(ticket({ text: "x" })).body;
    expect(none).not.toContain("Stack");
    expect(none).not.toContain("steps");
  });

  it("gives a Wrike task the crash's stack and the last steps", () => {
    const { body } = renderTicketWrike(ticket({ crash: { ...crash, stackHead: "<script>" }, steps }));
    expect(body).toContain("<h3>Stack (first 1 of 120 lines)</h3><ul><li>&lt;script&gt;</li></ul>");
    expect(body).toContain("<h3>Last 10 of 14 steps</h3><ul><li>");
    expect(body).not.toContain("Step 3&quot;");
    expect(body).toContain(
      '<br><a href="https://app.tellfix.app/projects/p1/issues/iss_1" rel="nofollow">All 14 steps in Tellfix</a>',
    );
    expect(body).not.toContain("<pre>");
    const none = renderTicketWrike(ticket({ text: "x" })).body;
    expect(none).not.toContain("Stack");
    expect(none).not.toContain("steps");
  });

  it("never leaves half an emoji or a control character in a Wrike task's title or description", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // The title is cut at 72 characters and the words at 20,000, each inside an emoji.
    const words = `${"a".repeat(70)}😀${"b".repeat(19_926)}😀${"c".repeat(100)}\u0007`;
    const { title, body } = renderTicketWrike(ticket({ text: words }));
    expect(lone.test(title)).toBe(false);
    expect(lone.test(body)).toBe(false);
    expect(body).not.toContain("\u0007");
    expect(title.length).toBeLessThanOrEqual(72);
    // Whole ones stay.
    expect(renderTicketWrike(ticket({ text: "Broken 😀 again" })).body).toContain("Broken 😀 again");
  });

  it("gives a Teamwork task the crash's stack and the last steps", () => {
    const { body } = renderTicketTeamwork(ticket({ crash: { ...crash, stackHead: "<script>" }, steps }));
    expect(body).toContain("<h3>Stack (first 1 of 120 lines)</h3><pre>&lt;script&gt;</pre>");
    expect(body).toContain("<h3>Last 10 of 14 steps</h3><pre>");
    expect(body).not.toContain("Step 3&quot;");
    expect(body).toContain(
      '<p><a href="https://app.tellfix.app/projects/p1/issues/iss_1" rel="noopener noreferrer">All 14 steps in Tellfix</a></p>',
    );
    const none = renderTicketTeamwork(ticket({ text: "x" })).body;
    expect(none).not.toContain("Stack");
    expect(none).not.toContain("steps");
  });

  it("never leaves half an emoji or a control character in a Teamwork task's name or description", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // The title is cut at 72 characters and the words at 20,000, each inside an emoji.
    const words = `${"a".repeat(70)}😀${"b".repeat(19_926)}😀${"c".repeat(100)}\u0007`;
    const { title, body } = renderTicketTeamwork(ticket({ text: words }));
    expect(lone.test(title)).toBe(false);
    expect(lone.test(body)).toBe(false);
    expect(body).not.toContain("\u0007");
    expect(title.length).toBeLessThanOrEqual(72);
    // Whole ones stay.
    expect(renderTicketTeamwork(ticket({ text: "Broken 😀 again" })).body).toContain("Broken 😀 again");
  });

  it("never leaves half an emoji in a monday.com item's name or update where a cut falls", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // The title is cut at 72 characters and the words at 20,000, each inside an emoji.
    const words = `${"a".repeat(70)}😀${"b".repeat(19_926)}😀${"c".repeat(100)}`;
    const { title, body } = renderTicketMonday(ticket({ text: words }));
    expect(lone.test(title)).toBe(false);
    expect(lone.test(body)).toBe(false);
    expect(title.length).toBeLessThanOrEqual(72);
  });

  it("says nothing of either on a report without them", () => {
    const { body } = renderTicket(ticket({ text: "x" }));
    expect(body).not.toContain("Crashed");
    expect(body).not.toContain("steps");
  });
});

describe("Sentry", () => {
  const EVENT = "a".repeat(32);
  const REPLAY = "b".repeat(32);
  const event = {
    title: "TypeError: total is <undefined>",
    culprit: "sum",
    release: "web@1.2.3",
    frames: [{ file: "src/cart.ts", line: 10, column: 3, function: "sum" }],
  };

  it("links the event and replay as details once the organization is known", () => {
    const body = renderTicket(ticket({ sentry: { eventId: EVENT, replayId: REPLAY, org: "acme" } })).body;
    expect(body).toContain(`| Sentry event | [${EVENT}](https://acme.sentry.io/issues/?query=${EVENT}) |`);
    expect(body).toContain(`| Sentry replay | [${REPLAY}](https://acme.sentry.io/replays/${REPLAY}/) |`);
  });

  it("gives the bare id without one", () => {
    const body = renderTicket(ticket({ sentry: { eventId: EVENT } })).body;
    expect(body).toContain(`| Sentry event | \`${EVENT}\` |`);
  });

  it("shows the event Sentry recorded, open, in every format", () => {
    const t = ticket({ sentry: { eventId: EVENT, org: "acme", event } });
    expect(renderTicket(t).body).toContain(
      [
        "<details open>",
        "<summary>Sentry event</summary>",
        "",
        "```",
        "TypeError: total is <undefined>",
        "sum · release web@1.2.3",
        "  src/cart.ts:10:3 in sum",
        "```",
      ].join("\n"),
    );
    expect(renderTicketHtml(t).body).toContain(
      "<pre>TypeError: total is &lt;undefined&gt;\nsum · release web@1.2.3\n  src/cart.ts:10:3 in sum</pre>",
    );
    const context = renderTicketBlocks(t).blocks.find((b) => b.type === "context");
    expect(context).toEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "*Sentry* · `TypeError: total is &lt;undefined&gt;` · `src/cart.ts:10:3 in sum`",
          verbatim: true,
        },
      ],
    });
  });

  it("links the ids and shows the event in a Teams card and a Discord embed", () => {
    const t = ticket({ sentry: { eventId: EVENT, org: "acme", event } });
    const card = JSON.stringify(renderTicketAdaptiveCard(t));
    expect(card).toContain(`https://acme.sentry.io/issues/?query=${EVENT}`);
    for (const line of [
      "Sentry event",
      "TypeError: total is <undefined>",
      "sum · release web@1.2.3",
      "  src/cart.ts:10:3 in sum",
    ]) {
      expect(card).toContain(JSON.stringify(line));
    }
    const embed = renderTicketDiscordEmbed(t);
    expect(embed.fields).toContainEqual(
      expect.objectContaining({
        name: "Sentry event",
        value: expect.stringContaining(`(https://acme.sentry.io/issues/?query=${EVENT})`),
      }),
    );
    expect(embed.fields).toContainEqual({
      name: "Sentry event",
      value: "```\nTypeError: total is <undefined>\nsum · release web@1.2.3\n  src/cart.ts:10:3 in sum\n```",
    });
  });

  it("adds nothing for a report without Sentry", () => {
    expect(renderTicket(ticket()).body).not.toContain("Sentry");
    expect(JSON.stringify(renderTicketAdaptiveCard(ticket()))).not.toContain("Sentry");
    expect(JSON.stringify(renderTicketDiscordEmbed(ticket()))).not.toContain("Sentry");
  });
});

describe("renderTicketAsana", () => {
  it("writes one <body> of Asana's tags, with literal line breaks and the details as a list", () => {
    const { title, body } = renderTicketAsana(
      ticket({
        text: "Total is wrong\n\nIt shows 0 & then <b>NaN</b>",
        transcript: "Line one\nline two",
        kind: "feature",
        importance: "critical",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
        },
        metadata: { ...metadata, consoleErrors: ["TypeError: x is undefined"] },
      }),
    );
    expect(title).toBe("Total is wrong");
    expect(body.startsWith("<body>")).toBe(true);
    expect(body.endsWith("</body>")).toBe(true);
    expect(body).toContain("Total is wrong\n\nIt shows 0 &amp; then &lt;b&gt;NaN&lt;/b&gt;");
    expect(body).toContain("<strong>Voice note</strong>\n<blockquote>Line one\nline two</blockquote>");
    expect(body).toContain('<a href="https://api.tellfix.app/f/crop">Highlighted region</a>');
    expect(body).toContain("<li><strong>Type:</strong> Feature request</li>");
    expect(body).toContain("<li><strong>Importance:</strong> Blocking them</li>");
    expect(body).toContain(
      '<li><strong>Page:</strong> <a href="https://app.example.com/billing">Billing · Example</a></li>',
    );
    expect(body).toContain("<strong>1 console error</strong>\n<pre>TypeError: x is undefined</pre>");
    expect(body).toContain(
      '<a href="https://app.tellfix.app/i/1">Open in Tellfix</a> · <a href="https://api.tellfix.app/f/shot">Full screenshot</a>',
    );
    // Tags Asana refuses in a description.
    expect(body).not.toMatch(/<(p|br|table|tr|td|th|details|summary)\b/);
  });

  it("shows an uploaded image inline by its gid, and links the tracker's copies of the rest", () => {
    const { body } = renderTicketAsana(
      ticket({
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          screenshot: "https://api.tellfix.app/f/shot",
          video: "https://api.tellfix.app/f/v",
        },
      }),
      { uploaded: { screenshot: "https://app.asana.com/a/1", video: "https://app.asana.com/a/2" }, imageGid: "4001" },
    );
    expect(body).toContain('<body><img data-asana-gid="4001"/>');
    expect(body).toContain('<a href="https://app.asana.com/a/2">Watch the recording</a>');
    expect(body).not.toContain("api.tellfix.app/f/");
  });

  it("drops characters XML can't hold, and never links anything but a web address", () => {
    const { body } = renderTicketAsana(
      ticket({ text: "bell\u0007 here", metadata: { ...metadata, url: "javascript:alert(1)", title: "" } }),
    );
    expect(body).toContain("bell here");
    expect(body).not.toContain("\u0007");
    // Shown as text, never as a link.
    expect(body).toContain("<li><strong>Page:</strong> javascript:alert(1)</li>");
    expect(body).not.toContain('href="javascript:');
  });

  it("drops half an emoji that a long report's cut leaves, keeping whole ones", () => {
    // No space to cut at: the cut falls inside the emoji.
    const { body } = renderTicketAsana(ticket({ text: `${"a".repeat(19_998)}\u{1F600}${"b".repeat(5_000)}` }));
    expect(renderTicketAsana(ticket({ text: "ok \u{1F44D}" })).body).toContain("ok \u{1F44D}");
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(body)).toBe(false);
  });
});

describe("renderTicketNotion", () => {
  const text = (blocks: unknown) => JSON.stringify(blocks);

  it("writes the report as Notion blocks: the image, the words, the details as a list, and the links", () => {
    const { title, blocks } = renderTicketNotion(
      ticket({
        text: "Total is wrong\n\nIt shows <b>NaN</b>",
        transcript: "Line one\nline two",
        kind: "feature",
        importance: "critical",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
        },
        metadata: { ...metadata, consoleErrors: ["TypeError: x is undefined"] },
      }),
    );
    expect(title).toBe("Total is wrong");
    expect(blocks[0]).toEqual({
      object: "block",
      type: "image",
      image: { type: "external", external: { url: "https://api.tellfix.app/f/crop" } },
    });
    expect(blocks[1]).toEqual({
      object: "block",
      type: "paragraph",
      paragraph: { rich_text: [{ type: "text", text: { content: "Total is wrong" } }] },
    });
    // Nothing is escaped: Notion takes text, not markup.
    expect(blocks[2]).toMatchObject({ paragraph: { rich_text: [{ text: { content: "It shows <b>NaN</b>" } }] } });
    expect(blocks).toContainEqual({
      object: "block",
      type: "quote",
      quote: { rich_text: [{ type: "text", text: { content: "Line one\nline two" } }] },
    });
    expect(blocks).toContainEqual({
      object: "block",
      type: "bulleted_list_item",
      bulleted_list_item: {
        rich_text: [
          { type: "text", text: { content: "Importance: " }, annotations: { bold: true } },
          { type: "text", text: { content: "Blocking them" } },
        ],
      },
    });
    expect(text(blocks)).toContain('{"content":"Billing · Example","link":{"url":"https://app.example.com/billing"}}');
    expect(blocks).toContainEqual({
      object: "block",
      type: "code",
      code: { rich_text: [{ type: "text", text: { content: "TypeError: x is undefined" } }], language: "plain text" },
    });
    const footer = blocks.at(-1);
    expect(text(footer)).toContain('"Open in Tellfix","link":{"url":"https://app.tellfix.app/i/1"}');
    expect(text(footer)).toContain('"Full screenshot","link":{"url":"https://api.tellfix.app/f/shot"}');
  });

  it("shows an uploaded image by its file upload's id", () => {
    const { blocks } = renderTicketNotion(
      ticket({ links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://api.tellfix.app/f/shot" } }),
      { imageUpload: "fu_1" },
    );
    expect(blocks[0]).toEqual({
      object: "block",
      type: "image",
      image: { type: "file_upload", file_upload: { id: "fu_1" } },
    });
    expect(text(blocks)).not.toContain("api.tellfix.app/f/shot");
  });

  it("cuts long text into items Notion takes, without splitting a character, and links only web addresses", () => {
    const long = `${"a".repeat(1999)}😀${"b".repeat(3000)}`;
    const { blocks } = renderTicketNotion(
      ticket({ text: `${long}\u0007`, metadata: { ...metadata, url: "javascript:alert(1)", title: "" } }),
    );
    const words = blocks[0] as { paragraph: { rich_text: Array<{ text: { content: string } }> } };
    const items = words.paragraph.rich_text.map((r) => r.text.content);
    expect(items.every((c) => c.length <= 2000)).toBe(true);
    expect(items.join("")).toBe(long);
    expect(items[0]).toBe("a".repeat(1999));
    expect(text(blocks)).not.toContain("\\u0007");
    expect(text(blocks)).toContain('{"content":"javascript:alert(1)"}');
    expect(text(blocks)).not.toContain('"url":"javascript:');
  });

  it("leaves no half of an emoji where a title, the words or a link's text is cut", () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // An emoji across the title's cut, and across the 20,000-character cut of the words.
    const words = `${"a".repeat(70)}😀${"b".repeat(19_927)}😀${"c".repeat(100)}`;
    const { title, blocks } = renderTicketNotion(
      ticket({ text: words, metadata: { ...metadata, title: `${"t".repeat(1999)}😀 page` } }),
    );
    expect(lone.test(title)).toBe(false);
    expect(lone.test(text(blocks))).toBe(false);
    for (const item of blocks.flatMap((b) =>
      Object.values(b).flatMap((v) => (v as { rich_text?: { text: { content: string } }[] })?.rich_text ?? []),
    )) {
      expect(item.text.content.length).toBeLessThanOrEqual(2000);
      expect(lone.test(item.text.content)).toBe(false);
    }
  });

  it("names a report's kind and importance as a tracker's field shows them", () => {
    expect(kindLabel(undefined)).toBe("Bug");
    expect(kindLabel("feature")).toBe("Feature request");
    expect(importanceLabel("nice")).toBe("Nice to have");
  });
});

describe("renderTicketMonday", () => {
  it("writes the report in the plainest HTML: paragraphs, a list of details, and links", () => {
    const { title, body } = renderTicketMonday(
      ticket({
        text: "Total is wrong\n\nIt shows <b>NaN</b>\nagain",
        kind: "feature",
        importance: "critical",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
        },
        metadata: { ...metadata, consoleErrors: ["TypeError: <x> is undefined"] },
      }),
    );
    expect(title).toBe("Total is wrong");
    expect(body).toContain(
      '<p><strong>Highlighted region:</strong> <a href="https://api.tellfix.app/f/crop">View the highlighted region</a></p>',
    );
    expect(body).toContain("<p>Total is wrong</p>\n<p>It shows &lt;b&gt;NaN&lt;/b&gt;<br>again</p>");
    expect(body).toContain("<li><strong>Importance:</strong> Blocking them</li>");
    expect(body).toContain(
      '<li><strong>Page:</strong> <a href="https://app.example.com/billing">Billing · Example</a></li>',
    );
    expect(body).toContain(
      "<p><strong>1 console error</strong></p>\n<ul><li>TypeError: &lt;x&gt; is undefined</li></ul>",
    );
    expect(body).toContain('<a href="https://api.tellfix.app/f/shot">Full screenshot</a>');
    expect(body).not.toMatch(/<(table|img|pre|code|details)\b/);
  });

  it("names the files the update holds as attached, and never links them publicly", () => {
    const { body } = renderTicketMonday(
      ticket({
        transcript: "It broke",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
          video: "https://api.tellfix.app/f/video",
          audio: "https://api.tellfix.app/f/audio",
        },
      }),
      { attached: ["crop", "screenshot", "video", "audio"] },
    );
    expect(body).toContain("<p><strong>Highlighted region:</strong> attached below</p>");
    expect(body).toContain("<p><strong>Screen recording:</strong> Watch the recording (attached below)</p>");
    expect(body).toContain("Full screenshot (attached below)");
    expect(body).toContain("Voice note (attached below)");
    expect(body).not.toContain("api.tellfix.app/f/");
  });

  it("links nothing but web links", () => {
    const { body } = renderTicketMonday(ticket({ metadata: { ...metadata, url: "javascript:alert(1)", title: "" } }));
    expect(body).toContain("<li><strong>Page:</strong> javascript:alert(1)</li>");
    expect(body).not.toContain('href="javascript:');
  });
});

describe("renderTicketBasecamp", () => {
  it("writes the report in Basecamp's rich text: divs, a list of details, pre blocks and links", () => {
    const { title, body } = renderTicketBasecamp(
      ticket({
        text: "Total is wrong\n\nIt shows <b>NaN</b>\nagain",
        kind: "feature",
        importance: "critical",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
        },
        metadata: { ...metadata, consoleErrors: ["TypeError: <x> is undefined"] },
      }),
    );
    expect(title).toBe("Total is wrong");
    expect(body).toContain('<div><a href="https://api.tellfix.app/f/crop">View the highlighted region</a></div>');
    expect(body).toContain("<div>Total is wrong</div><br><div>It shows &lt;b&gt;NaN&lt;/b&gt;<br>again</div>");
    expect(body).toContain("<li><strong>Importance:</strong> Blocking them</li>");
    expect(body).toContain(
      '<li><strong>Page:</strong> <a href="https://app.example.com/billing">Billing · Example</a></li>',
    );
    expect(body).toContain("<div><strong>1 console error</strong></div><pre>TypeError: &lt;x&gt; is undefined</pre>");
    expect(body).toContain('<a href="https://api.tellfix.app/f/shot">Full screenshot</a>');
    expect(body).toContain('<a href="https://app.tellfix.app/i/1">Open in Tellfix</a>');
    // Only tags Basecamp keeps.
    const tags = new Set([...body.matchAll(/<\/?([a-z-]+)/g)].map((m) => m[1]));
    for (const tag of tags)
      expect(["div", "br", "strong", "a", "ul", "li", "pre", "blockquote", "bc-attachment"], tag).toContain(tag);
  });

  it("puts the uploaded screenshot in place with a bc-attachment, captioned", () => {
    const { body } = renderTicketBasecamp(
      ticket({ links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://api.tellfix.app/f/shot" } }),
      {
        imageSgid: 'BAh7"x',
      },
    );
    expect(body.startsWith('<bc-attachment sgid="BAh7&quot;x" caption="Screenshot"></bc-attachment>')).toBe(true);
    expect(body).not.toContain("/f/shot");
  });

  it("quotes a transcript, links a voice note and a recording, and never links anything but the web", () => {
    const { body } = renderTicketBasecamp(
      ticket({
        transcript: "It <crashed>\nagain",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          video: "https://api.tellfix.app/f/v",
          audio: "https://api.tellfix.app/f/a",
        },
        metadata: { ...metadata, url: "javascript:alert(1)", title: "" },
      }),
    );
    expect(body).toContain(
      "<div><strong>Voice note</strong></div><blockquote>It &lt;crashed&gt;<br>again</blockquote>",
    );
    expect(body).toContain(
      '<div><strong>Screen recording:</strong> <a href="https://api.tellfix.app/f/v">Watch the recording</a></div>',
    );
    expect(body).toContain('<a href="https://api.tellfix.app/f/a">Voice note</a>');
    // Shown as text, never as a link.
    expect(body).toContain("<li><strong>Page:</strong> javascript:alert(1)</li>");
    expect(body).not.toContain('href="javascript:');
  });
});

describe("renderTicketWrike", () => {
  it("writes the report in the HTML Wrike keeps: line breaks, headings, lists and nofollow links, everything escaped", () => {
    const { title, body } = renderTicketWrike(
      ticket({
        text: "Total is wrong\n\nIt shows <b>NaN</b>\nagain",
        kind: "feature",
        importance: "critical",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
        },
        metadata: { ...metadata, consoleErrors: ["TypeError: <x> is undefined"] },
      }),
    );
    expect(title).toBe("Total is wrong");
    expect(body).toContain(
      '<strong>Highlighted region:</strong> <a href="https://api.tellfix.app/f/crop" rel="nofollow">View the highlighted region</a>',
    );
    expect(body).toContain("Total is wrong<br><br>It shows &lt;b&gt;NaN&lt;/b&gt;<br>again");
    expect(body).toContain("<li><strong>Importance:</strong> Blocking them</li>");
    expect(body).toContain(
      '<li><strong>Page:</strong> <a href="https://app.example.com/billing" rel="nofollow">Billing · Example</a></li>',
    );
    expect(body).toContain("<h3>1 console error</h3><ul><li>TypeError: &lt;x&gt; is undefined</li></ul>");
    expect(body).toContain('<a href="https://api.tellfix.app/f/shot" rel="nofollow">Full screenshot</a>');
    // Only tags Wrike's descriptions take.
    const tags = new Set([...body.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));
    expect([...tags].every((t) => ["br", "h3", "strong", "em", "a", "ul", "li"].includes(t!))).toBe(true);
  });

  it("puts a transcript in italics, and leaves a link that isn't a web link as text", () => {
    const { body } = renderTicketWrike(
      ticket({ transcript: "It <froze>", metadata: { ...metadata, url: "javascript:alert(1)", title: "" } }),
    );
    expect(body).toContain("<h3>Voice note</h3><em>It &lt;froze&gt;</em>");
    expect(body).toContain("<li><strong>Page:</strong> javascript:alert(1)</li>");
    expect(body).not.toContain('href="javascript');
  });
});

describe("renderTicketTeamwork", () => {
  it("writes the report as plain HTML Teamwork shows: paragraphs, headings, lists, pre and links, everything escaped", () => {
    const { title, body } = renderTicketTeamwork(
      ticket({
        text: "Total is wrong\n\nIt shows <b>NaN</b>\nagain",
        kind: "feature",
        importance: "critical",
        links: {
          dashboard: "https://app.tellfix.app/i/1",
          crop: "https://api.tellfix.app/f/crop",
          screenshot: "https://api.tellfix.app/f/shot",
        },
        metadata: { ...metadata, consoleErrors: ["TypeError: <x> is undefined"] },
      }),
    );
    expect(title).toBe("Total is wrong");
    expect(body).toContain(
      '<p><strong>Highlighted region:</strong> <a href="https://api.tellfix.app/f/crop" rel="noopener noreferrer">View the highlighted region</a></p>',
    );
    expect(body).toContain("<p>Total is wrong</p>\n<p>It shows &lt;b&gt;NaN&lt;/b&gt;<br>again</p>");
    expect(body).toContain("<li><strong>Importance:</strong> Blocking them</li>");
    expect(body).toContain(
      '<li><strong>Page:</strong> <a href="https://app.example.com/billing" rel="noopener noreferrer">Billing · Example</a></li>',
    );
    expect(body).toContain("<h3>1 console error</h3><pre>TypeError: &lt;x&gt; is undefined</pre>");
    expect(body).toContain('<a href="https://api.tellfix.app/f/shot" rel="noopener noreferrer">Full screenshot</a>');
    const tags = new Set([...body.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));
    expect([...tags].every((t) => ["p", "br", "h3", "strong", "em", "a", "ul", "li", "pre"].includes(t!))).toBe(true);
  });

  it("puts a transcript in italics, and leaves a link that isn't a web link as text", () => {
    const { body } = renderTicketTeamwork(
      ticket({ transcript: "It <froze>", metadata: { ...metadata, url: "javascript:alert(1)", title: "" } }),
    );
    expect(body).toContain("<h3>Voice note</h3><p><em>It &lt;froze&gt;</em></p>");
    expect(body).toContain("<li><strong>Page:</strong> javascript:alert(1)</li>");
    expect(body).not.toContain('href="javascript');
  });
});
