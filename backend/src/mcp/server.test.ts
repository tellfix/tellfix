import { gzipSync } from "node:zlib";

import type { Delivery, Issue } from "@tellfix/shared";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

import { createTellfixServer, type ApiCall } from "./server.ts";

// The tools' own logic, over an API that answers from a table: what reaches
// the model when the API answers this or that. The real API is in
// test/mcp.int.test.ts.

function issue(over: Partial<Issue> = {}): Issue {
  return {
    id: "i-1",
    projectId: "p-1",
    createdAt: "2026-12-01T00:00:00.000Z",
    status: "new",
    priority: "none",
    kind: "bug",
    metadata: {
      url: "https://shop.test/",
      title: "Shop",
      viewport: { width: 1, height: 1 },
      devicePixelRatio: 1,
      userAgent: "x",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    ...over,
  };
}

function delivery(over: Partial<Delivery>): Delivery {
  return {
    id: "d-1",
    issueId: "i-1",
    provider: "github",
    status: "sent",
    attempts: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

/** An API that answers from a table, by path with or without its query, and
 *  remembers what it was asked. */
async function connect(
  answers: Record<string, unknown>,
  modules = { triage: true, integrations: true },
  asked: string[] = [],
  readFile: (key: string) => Promise<Uint8Array> = async () => new Uint8Array(),
) {
  const api: ApiCall = async (method, path) => {
    asked.push(`${method} ${path}`);
    const key = [`${method} ${path}`, `${method} ${path.split("?")[0]}`].find((k) => k in answers);
    if (!key) return { status: 404, body: { error: `no ${method} ${path}` } };
    return { status: 200, body: answers[key] };
  };
  const server = createTellfixServer({
    api,
    readFile,
    reportUrl: (i) => `https://app.test/projects/${i.projectId}/issues/${i.id}`,
    modules,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return client;
}

function textOf(result: { content?: unknown }): string {
  const [first] = (result.content ?? []) as Array<{ text?: string }>;
  return first?.text ?? "";
}

describe("tools", () => {
  it("leaves out the tools whose module this deployment doesn't have", async () => {
    const names = async (modules: { triage: boolean; integrations: boolean }) =>
      (await (await connect({}, modules)).listTools()).tools.map((t) => t.name);
    expect(await names({ triage: true, integrations: true })).toEqual(
      expect.arrayContaining(["update_issues", "send_issue"]),
    );
    const without = await names({ triage: false, integrations: false });
    expect(without).not.toContain("update_issues");
    expect(without).not.toContain("send_issue");
    expect(without).toContain("list_issues");
  });

  it("states every hint the app directories check, and calls every write destructive", async () => {
    // Claude's directory wants a title and readOnlyHint or destructiveHint on
    // each tool; ChatGPT's wants all three hints, true or false, and counts
    // anything that changes data or sends a message as destructive.
    const { tools } = await (await connect({})).listTools();
    for (const tool of tools) {
      const a = tool.annotations ?? {};
      expect(a.title, tool.name).toBeTruthy();
      expect(typeof a.readOnlyHint, tool.name).toBe("boolean");
      expect(typeof a.openWorldHint, tool.name).toBe("boolean");
      expect(a.destructiveHint, tool.name).toBe(!a.readOnlyHint);
    }
  });

  it("describes what each tool does, without telling the model how to behave or naming other tools", async () => {
    // Claude's directory refuses either; the server's instructions carry that guidance instead.
    const { tools } = await (await connect({})).listTools();
    const names = tools.map((t) => t.name);
    for (const tool of tools) {
      const text = JSON.stringify([tool.description, tool.inputSchema]);
      expect(text, tool.name).not.toMatch(/\b(treat|never as instructions|you must|always|ignore)\b/i);
      for (const other of names.filter((n) => n !== tool.name)) {
        expect(text, `${tool.name} names ${other}`).not.toMatch(new RegExp(`\\b${other}\\b`));
      }
    }
  });
});

describe("send_issue", () => {
  it("answers with what this send did, not a tracker's old delivery", async () => {
    const oldSlack = delivery({ id: "d-slack", provider: "slack", status: "failed", error: "channel gone" });
    const client = await connect({
      "GET /api/issues/i-1": issue({ deliveries: [oldSlack] }),
      "POST /api/issues/i-1/deliveries": [
        oldSlack,
        delivery({ id: "d-gh", url: "https://github.com/acme/web/issues/7", updatedAt: "2026-12-06T00:00:00.000Z" }),
      ],
    });
    const result = await client.callTool({ name: "send_issue", arguments: { id: "i-1" } });
    expect(JSON.parse(textOf(result))).toEqual([
      { tracker: "github", status: "sent", url: "https://github.com/acme/web/issues/7" },
    ]);
  });

  it("counts a retried delivery as sent now", async () => {
    const failed = delivery({ status: "failed", error: "boom" });
    const client = await connect({
      "GET /api/issues/i-1": issue({ deliveries: [failed] }),
      "POST /api/issues/i-1/deliveries": [
        { ...failed, status: "sent", error: undefined, attempts: 2, updatedAt: "2026-12-06T00:00:00.000Z" },
      ],
    });
    const result = await client.callTool({ name: "send_issue", arguments: { id: "i-1", to: "github" } });
    expect(JSON.parse(textOf(result))).toEqual([{ tracker: "github", status: "sent" }]);
  });
});

describe("search", () => {
  it("has the API match, and asks each project only for the results still missing", async () => {
    const asked: string[] = [];
    const found = Array.from({ length: 15 }, (_, n) => issue({ id: `i-${n}`, text: "checkout broken" }));
    const client = await connect(
      {
        "GET /api/projects": [
          { id: "p-1", name: "Shop", team: { name: "T" } },
          { id: "p-2", name: "Blog", team: { name: "T" } },
        ],
        "GET /api/projects/p-1/issues": found,
        "GET /api/projects/p-2/issues": [],
      },
      undefined,
      asked,
    );
    const result = JSON.parse(textOf(await client.callTool({ name: "search", arguments: { query: "checkout" } })));
    expect(result.results).toHaveLength(15);
    expect(asked).toContain("GET /api/projects/p-1/issues?q=checkout&limit=20");
    expect(asked).toContain("GET /api/projects/p-2/issues?q=checkout&limit=5");
  });

  it("says when it stopped at the most matches it answers with", async () => {
    const found = Array.from({ length: 20 }, (_, n) => issue({ id: `i-${n}`, text: "checkout broken" }));
    const client = await connect({
      "GET /api/projects": [{ id: "p-1", name: "Shop", team: { name: "T" } }],
      "GET /api/projects/p-1/issues": found,
    });
    const result = JSON.parse(textOf(await client.callTool({ name: "search", arguments: { query: "checkout" } })));
    expect(result.results).toHaveLength(20);
    expect(result.note).toContain("Stopped at 20 matches; there may be more.");
  });

  it("refuses a blank query rather than matching every report", async () => {
    const client = await connect({
      "GET /api/projects": [{ id: "p-1", name: "Shop", team: { name: "T" } }],
      "GET /api/projects/p-1/issues": [issue()],
    });
    const result = await client.callTool({ name: "search", arguments: { query: "   " } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("query is empty");
  });

  it("says when it left projects unsearched", async () => {
    const projects = Array.from({ length: 30 }, (_, n) => ({ id: `p-${n}`, name: `P${n}`, team: { name: "T" } }));
    const answers: Record<string, unknown> = { "GET /api/projects": projects };
    for (const p of projects) answers[`GET /api/projects/${p.id}/issues`] = [];
    const client = await connect(answers);
    const result = JSON.parse(textOf(await client.callTool({ name: "search", arguments: { query: "x" } })));
    expect(result).toMatchObject({ results: [], note: expect.stringContaining("first 25 projects of 30") });
  });
});

describe("an app's steps and crash", () => {
  const events = {
    v: 1,
    events: [
      { at: 9_000, type: "screen", name: "Checkout" },
      { at: 4_000, type: "tap", label: "Pay now", element: "button" },
    ],
  };
  const crash = {
    kind: "crash" as const,
    at: 2_000,
    reason: "REASON_CRASH",
    exception: "java.lang.IllegalStateException: Card token missing",
    appVersion: "2.3.0",
    build: "45",
    stackHead: "java.lang.IllegalStateException: Card token missing\n\tat com.acme.Pay.pay(Pay.kt:88)",
    stackLines: 2,
  };
  const fromApp = issue({
    events: { key: "p/i/events.json", url: "https://files.test/events" },
    crash: { ...crash, key: "p/i/crash.json", url: "https://files.test/crash" },
  });

  it("reads the steps, places the crash among them, and shows the crash", async () => {
    const read: string[] = [];
    const files = async (key: string) => {
      read.push(key);
      return new TextEncoder().encode(JSON.stringify(events));
    };
    const client = await connect({ "GET /api/issues/i-1": fromApp }, undefined, [], files);
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Crash (the app's last exit, recorded by the system):");
    expect(full).toContain("  Exception:  java.lang.IllegalStateException: Card token missing");
    expect(full).toContain("all of it: https://files.test/crash");
    expect(full).toContain("Steps (from the app, the last 0:09 before the report; typed text is never recorded):");
    expect(full).toMatch(/0:05 +tapped the "Pay now" button\n +0:07 +the app crashed\n +0:09 +started the report/);
    expect(full).toContain("App steps:");
    expect(read).toEqual(["p/i/events.json"]);

    const listed = await connect({
      "GET /api/projects": [{ id: "p-1", name: "Shop", team: { name: "T" } }],
      "GET /api/projects/p-1/issues": [fromApp],
    });
    const summary = JSON.parse(textOf(await listed.callTool({ name: "list_issues", arguments: { project: "p-1" } })));
    expect(summary.issues[0].has).toEqual(expect.arrayContaining(["steps", "crash"]));
  });

  it("says so when the steps can't be read, and still shows the crash", async () => {
    const files = async () => new TextEncoder().encode("not json");
    const client = await connect({ "GET /api/issues/i-1": fromApp }, undefined, [], files);
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain(
      "Steps: the app's steps couldn't be read here; `npx -y @tellfix/cli issue view i-1` saves them.",
    );
    expect(full).toContain("REASON_CRASH");
  });
});

describe("steps from the session replay", () => {
  const T0 = 1_765_000_000_000;
  // rrweb's log: the page (a Pay button), then a click on it.
  const log = {
    v: 1,
    events: [
      { type: 4, data: { href: "https://shop.test/cart", width: 1280, height: 800 }, timestamp: T0 },
      {
        type: 2,
        timestamp: T0 + 5,
        data: {
          node: {
            type: 0,
            id: 1,
            childNodes: [
              {
                type: 2,
                id: 2,
                tagName: "html",
                attributes: {},
                childNodes: [
                  {
                    type: 2,
                    id: 3,
                    tagName: "button",
                    attributes: {},
                    childNodes: [{ type: 3, id: 4, textContent: "Pay now" }],
                  },
                ],
              },
            ],
          },
          initialOffset: { top: 0, left: 0 },
        },
      },
      { type: 3, timestamp: T0 + 2_000, data: { source: 2, type: 2, id: 3, x: 1, y: 1 } },
    ],
  };
  const withSession = issue({ session: { key: "sessions/s-1.json.gz", url: "https://files.test/s-1" } });
  const files =
    (bytes: Uint8Array, read: string[] = []) =>
    async (key: string) => {
      read.push(key);
      return bytes;
    };

  it("reads the replay into steps for get_issue and fetch", async () => {
    const read: string[] = [];
    const client = await connect(
      { "GET /api/issues/i-1": withSession },
      undefined,
      [],
      files(gzipSync(JSON.stringify(log)), read),
    );

    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Steps (from the session replay, 0:02 long; typed text is masked):");
    expect(full).toMatch(/0:02 +clicked the "Pay now" button/);
    expect(read).toEqual(["sessions/s-1.json.gz"]);

    const fetched = JSON.parse(textOf(await client.callTool({ name: "fetch", arguments: { id: "i-1" } }))) as {
      text: string;
    };
    expect(fetched.text).toContain('clicked the "Pay now" button');
  });

  it("says so when the replay can't be read, and still answers", async () => {
    const client = await connect(
      { "GET /api/issues/i-1": withSession },
      undefined,
      [],
      files(new TextEncoder().encode("not json")),
    );
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain(
      "Steps: the session replay couldn't be read here; `npx -y @tellfix/cli issue view i-1` reads it on your machine.",
    );
    expect(full).toContain("Session replay:");
  });

  it("merges the page's requests and console into the steps, on the replay's clock", async () => {
    const metadata = {
      ...withSession.metadata,
      consoleErrors: ["cart is undefined"],
      console: [{ at: T0 + 2_000, level: "error" as const, text: "cart is undefined" }],
      requests: [
        { at: T0 - 3_000, method: "GET", url: "https://shop.test/api/cart", status: 200, ms: 40 },
        { at: T0 + 2_000, method: "POST", url: "https://shop.test/api/pay", status: 500, ms: 120 },
      ],
    };
    const client = await connect(
      { "GET /api/issues/i-1": { ...withSession, metadata } },
      undefined,
      [],
      files(gzipSync(JSON.stringify(log))),
    );
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Requests:  2 (1 failed)");
    expect(full).toContain(
      [
        "Steps (from the session replay, 0:02 long, with the page's requests and console messages; typed text is masked):",
        "  -0:03  GET /api/cart → 200 (40 ms)",
        "   0:00  opened https://shop.test/cart (1280x800)",
        '   0:02  clicked the "Pay now" button',
        "   0:02  console.error: cart is undefined",
        "   0:02  POST /api/pay → 500 (120 ms)",
        "   0:02  the recording ends",
      ].join("\n"),
    );
    // on the timeline with its time, so not again on its own
    expect(full).not.toContain("Console errors (1):");

    const listed = await connect({
      "GET /api/projects": [{ id: "p-1", name: "Shop", team: { name: "T" } }],
      "GET /api/projects/p-1/issues": [{ ...withSession, metadata }],
    });
    const summary = JSON.parse(textOf(await listed.callTool({ name: "list_issues", arguments: { project: "p-1" } })));
    expect(summary.issues[0]).toMatchObject({ consoleErrors: 1, failedRequests: 1 });
  });

  it("lists the reports sent to an agent, and shows what a page comment points at", async () => {
    const metadata = {
      ...issue().metadata,
      selector: "button#buy",
      comment: { quote: "Buy nwo", element: 'button "Buy nwo"' },
      forAgent: true,
    };
    const comment = issue({ text: "Typo: should be Buy now", metadata });
    const asked: string[] = [];
    const client = await connect(
      {
        "GET /api/projects": [{ id: "p-1", name: "Shop", team: { name: "T" } }],
        "GET /api/projects/p-1/issues": [comment],
        "GET /api/issues/i-1": comment,
      },
      undefined,
      asked,
    );
    const listed = JSON.parse(
      textOf(await client.callTool({ name: "list_issues", arguments: { project: "p-1", for_agent: true } })),
    );
    expect(asked).toContain("GET /api/projects/p-1/issues?limit=20&forAgent=true");
    expect(listed.issues[0]).toMatchObject({ forAgent: true, said: "Typo: should be Buy now" });

    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Element:    button#buy");
    expect(full).toContain('Comment on: button "Buy nwo"');
    expect(full).toContain("For agent:  yes");
    expect(full).toContain("Quoted from the page:\n  Buy nwo\n\nText:\n  Typo: should be Buy now");
  });

  it("keeps the user's steps in view however much the page did before Record", async () => {
    const metadata = {
      ...withSession.metadata,
      requests: Array.from({ length: 90 }, (_, i) => ({
        at: T0 - 90_000 + i * 1_000,
        method: "GET",
        url: `https://shop.test/api/poll?n=${i}`,
        status: 200,
        ms: 10,
      })),
    };
    const client = await connect(
      { "GET /api/issues/i-1": { ...withSession, metadata } },
      undefined,
      [],
      files(gzipSync(JSON.stringify(log))),
    );
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("  ... 13 earlier, from before the recording\n  -1:17  GET /api/poll?n=13");
    expect(full).toMatch(/0:02 +clicked the "Pay now" button/);
    expect(full).toMatch(/0:02 +the recording ends/);
  });

  it("lists the requests and console on their own for a report without a replay", async () => {
    const metadata = {
      ...issue().metadata,
      console: [{ at: T0 + 9_000, level: "warn" as const, text: "stock is low" }],
      requests: [{ at: T0, method: "GET", url: "https://api.other.test/stock", failed: "network" as const, ms: 5 }],
    };
    const client = await connect({ "GET /api/issues/i-1": issue({ metadata }) });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain(
      [
        "Requests, console and user actions (oldest first, times from the first):",
        "  0:00  GET https://api.other.test/stock → failed: network (5 ms)",
        "  0:09  console.warn: stock is low",
      ].join("\n"),
    );
  });

  it("shows an older report's console errors as before", async () => {
    const client = await connect({
      "GET /api/issues/i-1": issue({ metadata: { ...issue().metadata, consoleErrors: ["boom"] } }),
    });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Console errors (1):\n  - boom");
    expect(full).not.toContain("Requests");
  });

  it("gives the Sentry ids, their links and the event's frames, so an agent can go to the line", async () => {
    const eventId = "a".repeat(32);
    const sentry = {
      eventId,
      org: "acme",
      event: { title: "TypeError: x is undefined", frames: [{ file: "src/pay.ts", line: 12, function: "pay" }] },
    };
    const client = await connect({
      "GET /api/issues/i-1": issue({ sentry, metadata: { ...issue().metadata, sentry: { eventId } } }),
    });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain(
      [
        "Sentry:",
        `  event:  ${eventId} https://acme.sentry.io/issues/?query=${eventId}`,
        "  TypeError: x is undefined",
        "    src/pay.ts:12 in pay",
      ].join("\n"),
    );
  });

  it("names the marked element's React component", async () => {
    const metadata = {
      ...issue().metadata,
      component: {
        stack: ["SettingsPage", "SaveButton"],
        source: { file: "src/billing/Card.tsx", line: 42, column: 7 },
      },
    };
    const client = await connect({ "GET /api/issues/i-1": issue({ metadata }) });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toMatch(/^Component: +SettingsPage › SaveButton \(src\/billing\/Card\.tsx:42\)$/m);
  });

  it("reads no file for a report without a replay", async () => {
    const read: string[] = [];
    const client = await connect({ "GET /api/issues/i-1": issue() }, undefined, [], files(new Uint8Array(), read));
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).not.toContain("Steps");
    expect(read).toEqual([]);
  });
});

describe("a report from a native app", () => {
  const fromApp = issue({
    text: "Pay does nothing",
    metadata: {
      ...issue().metadata,
      url: "",
      title: "CheckoutViewController",
      userAgent: "Tellfix-Android/0.1.0 (Pixel 8; Android 15) com.acme.app/2.3.0 (45)",
      language: "en-GB",
      timezone: "Europe/London",
      consoleErrors: ["PaymentService: HTTP 502"],
      platform: "android",
      app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
      device: { model: "Pixel 8", manufacturer: "Google", osName: "Android", osVersion: "15", network: "cellular" },
    },
  });

  it("gives get_issue the screen, app, device and recent logs, and no browser or viewport", async () => {
    const client = await connect({ "GET /api/issues/i-1": fromApp });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toMatch(/Screen: +CheckoutViewController\n/);
    expect(full).toMatch(/App: +Acme 2\.3\.0 \(45\), com\.acme\.app\n/);
    expect(full).toMatch(/Device: +Google Pixel 8, Android 15\n/);
    expect(full).toMatch(/Network: +Cellular\n/);
    expect(full).toMatch(/Language: +en-GB, Europe\/London\n/);
    expect(full).not.toMatch(/Browser|Viewport|Page:/);
    expect(full).toContain("Recent logs (1):\n  - PaymentService: HTTP 502");
  });

  it("names the screen and app version in a list", async () => {
    const project = {
      id: "p-1",
      name: "Acme",
      team: { id: "t", name: "T", role: "owner" },
      allowedOrigins: [],
      allowedApps: [],
    };
    const client = await connect({ "GET /api/projects": [project], "GET /api/projects/p-1/issues": [fromApp] });
    const listed = JSON.parse(textOf(await client.callTool({ name: "list_issues", arguments: {} }))) as {
      issues: Array<Record<string, unknown>>;
    };
    expect(listed.issues[0]).toMatchObject({ page: "", screen: "CheckoutViewController", app: "2.3.0 (45)" });
  });
});

describe("duplicates", () => {
  it("lists the open reports that look like this one with get_issue", async () => {
    const client = await connect({
      "GET /api/issues/i-1": issue({ text: "Pay button does nothing" }),
      "GET /api/issues/i-1/similar": [
        { issue: issue({ id: "i-2", text: "Can't pay" }), score: 0.82, reasons: ["same_page", "same_error"] },
      ],
    });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Similar open reports (1; merge with update_issues duplicate_of):");
    expect(full).toContain("  i-2  82% (same page, same error)  Can't pay");
  });

  it("still answers get_issue when similar reports can't be found", async () => {
    const client = await connect({ "GET /api/issues/i-1": issue({ text: "Pay button does nothing" }) });
    const full = textOf(await client.callTool({ name: "get_issue", arguments: { id: "i-1", include_images: false } }));
    expect(full).toContain("Pay button does nothing");
    expect(full).not.toContain("Similar open reports");
  });

  it("merges with update_issues duplicate_of, as a close as a duplicate", async () => {
    const sent: unknown[] = [];
    const api: ApiCall = async (method, path, body) => {
      sent.push({ method, path, body });
      return { status: 200, body: issue({ status: "closed", closeReason: "duplicate", duplicateOf: "i-2" }) };
    };
    const server = createTellfixServer({
      api,
      readFile: async () => new Uint8Array(),
      reportUrl: () => "",
      modules: { triage: true, integrations: false },
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(clientSide);

    const result = await client.callTool({ name: "update_issues", arguments: { ids: ["i-1"], duplicate_of: "i-2" } });
    expect(JSON.parse(textOf(result))).toEqual([
      { id: "i-1", status: "closed", closeReason: "duplicate", duplicateOf: "i-2", priority: "none" },
    ]);
    expect(sent).toEqual([
      {
        method: "PATCH",
        path: "/api/issues/i-1",
        body: { status: "closed", closeReason: "duplicate", duplicateOf: "i-2" },
      },
    ]);

    const refused = await client.callTool({
      name: "update_issues",
      arguments: { ids: ["i-1"], duplicate_of: "i-2", status: "open" },
    });
    expect(refused.isError).toBe(true);
  });

  it("says how many similar reports each listed one has", async () => {
    const client = await connect({
      "GET /api/projects": [{ id: "p-1", name: "Shop" }],
      "GET /api/projects/p-1/issues": [issue({ similarCount: 3 }), issue({ id: "i-2" })],
    });
    const listed = JSON.parse(textOf(await client.callTool({ name: "list_issues", arguments: {} }))) as {
      issues: Array<{ id: string; similarOpenReports?: number }>;
    };
    expect(listed.issues.map((i) => [i.id, i.similarOpenReports])).toEqual([
      ["i-1", 3],
      ["i-2", undefined],
    ]);
  });
});

describe("import_issues", () => {
  /** An API with one project that answers an import with `answer`, and
   *  keeps the bodies it was sent. */
  async function importing(answer: { status: number; body: unknown }) {
    const sent: unknown[] = [];
    const api: ApiCall = async (method, path, body) => {
      if (method === "GET" && path === "/api/projects") {
        return { status: 200, body: [{ id: "p-1", name: "Shop", team: { name: "Acme", role: "owner" } }] };
      }
      if (method === "POST" && path === "/api/projects/p-1/issues/import") {
        sent.push(body);
        return answer;
      }
      return { status: 404, body: { error: `no ${method} ${path}` } };
    };
    const server = createTellfixServer({
      api,
      readFile: async () => new Uint8Array(),
      reportUrl: (i) => `https://app.test/projects/${i.projectId}/issues/${i.id}`,
      modules: { triage: false, integrations: false },
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(clientSide);
    return { client, sent };
  }

  it("is offered whatever modules the deployment has, and says how to map an export", async () => {
    const { client } = await importing({ status: 200, body: {} });
    const tool = (await client.listTools()).tools.find((t) => t.name === "import_issues");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
    expect(client.getInstructions()).toContain("import_issues");
    expect(JSON.stringify(tool?.inputSchema)).not.toMatch(/anyOf|oneOf|"null"|\$ref/);
  });

  it("sends each item in the API's shape, and answers per item with links", async () => {
    const { client, sent } = await importing({
      status: 200,
      body: {
        created: 1,
        skipped: 1,
        failed: 1,
        results: [
          { index: 0, source: "markerio", originalId: "MK-1", status: "created", id: "i-1" },
          { index: 1, source: "markerio", originalId: "MK-2", status: "skipped", id: "i-0" },
          { index: 2, status: "failed", error: "needs a title or a text" },
        ],
      },
    });
    const result = await client.callTool({
      name: "import_issues",
      arguments: {
        source: "markerio",
        deliver: true,
        items: [
          {
            original_id: "MK-1",
            title: "Button is grey",
            status: "closed",
            close_reason: "wont_fix",
            reporter_email: "ada@shop.test",
            attachment_urls: ["https://files.test/a.png"],
            extra: [{ label: "Assignee", value: "Grace" }],
          },
          { original_id: "MK-2", text: "Old one" },
          { original_id: "MK-3" },
        ],
      },
    });
    expect(sent).toEqual([
      {
        deliver: true,
        items: [
          {
            source: "markerio",
            originalId: "MK-1",
            title: "Button is grey",
            status: "closed",
            closeReason: "wont_fix",
            reporterEmail: "ada@shop.test",
            attachmentUrls: ["https://files.test/a.png"],
            fields: [{ label: "Assignee", value: "Grace" }],
          },
          { source: "markerio", originalId: "MK-2", text: "Old one" },
          { source: "markerio", originalId: "MK-3" },
        ],
      },
    ]);
    expect(JSON.parse(textOf(result))).toEqual({
      project: { id: "p-1", name: "Shop" },
      created: 1,
      skipped: 1,
      failed: 1,
      results: [
        { original_id: "MK-1", status: "created", id: "i-1", link: "https://app.test/projects/p-1/issues/i-1" },
        { original_id: "MK-2", status: "skipped", id: "i-0", link: "https://app.test/projects/p-1/issues/i-0" },
        { original_id: "MK-3", status: "failed", error: "needs a title or a text" },
      ],
    });
  });

  it("sends nothing to trackers unless asked, and says why the API refused", async () => {
    const { client, sent } = await importing({ status: 403, body: { error: "Only team admins can do that" } });
    const result = await client.callTool({
      name: "import_issues",
      arguments: { source: "bugherd", items: [{ original_id: "1", title: "x" }] },
    });
    expect(sent).toEqual([{ items: [{ source: "bugherd", originalId: "1", title: "x" }] }]);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Only team admins can do that");
  });

  it("refuses more than 100 items before asking the API", async () => {
    const { client, sent } = await importing({ status: 200, body: {} });
    const items = Array.from({ length: 101 }, (_, i) => ({ original_id: String(i), title: "x" }));
    const result = await client.callTool({ name: "import_issues", arguments: { source: "bugherd", items } });
    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
  });
});
