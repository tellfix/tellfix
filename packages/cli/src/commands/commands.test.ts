import type { Delivery, Issue, Project } from "@tellfix/shared";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { EXIT } from "../errors.ts";
import { run } from "../run.ts";
import { CREDENTIALS, fakeIo, loggedIn, ME, SKILL_FILE, type Answer, type Call } from "../test/fake-io.ts";

const URL = "https://app.tellfix.app";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

function project(id: string, name: string, over: Partial<Project> = {}): Project {
  return {
    id,
    name,
    key: `pk_${name.toLowerCase().replaceAll(" ", "")}`,
    allowedOrigins: ["https://acme.test"],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    team: { id: "t1", name: "Acme", role: "owner" },
    createdAt: "2026-11-01T09:00:00.000Z",
    issueCount: 3,
    ...over,
  };
}

function issue(id: string, over: Partial<Issue> = {}): Issue {
  return {
    id,
    projectId: P1,
    createdAt: "2026-11-30T14:05:00.000Z",
    status: "new",
    priority: "none",
    kind: "bug",
    text: "Checkout button overlaps the total",
    metadata: {
      url: "https://acme.test/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent: "Mozilla/5.0 Chrome/141",
      language: "en-GB",
      timezone: "Europe/London",
      consoleErrors: [],
    },
    ...over,
  };
}

const ISSUES = [
  issue("i1"),
  issue("i2", { status: "open", priority: "high", text: "Totals are wrong\nafter a coupon" }),
  issue("i3", { kind: "feature", importance: "important", text: "Let me save my cart" }),
  issue("i4", {
    status: "closed",
    closeReason: "duplicate",
    text: undefined,
    audio: { key: "a", mime: "audio/webm", transcript: "The page is blank" },
  }),
];

/** A Tellfix with the given projects, and ISSUES in the first. */
function tellfix(projects: Project[] = [project(P1, "Acme Web")]) {
  return (call: Call): Answer => {
    if (call.headers.authorization !== "Bearer tfx_saved") return { status: 401, body: { error: "Unauthorized" } };
    if (call.path === "/api/me") return { status: 200, body: ME };
    if (call.path === "/api/projects") return { status: 200, body: projects };
    const one = projects.find((p) => call.path === `/api/projects/${p.id}`);
    if (one) return { status: 200, body: one };
    if (call.path === `/api/projects/${P1}/issues`) return { status: 200, body: ISSUES };
    const found = ISSUES.find((i) => call.path === `/api/issues/${i.id}`);
    if (found) return { status: 200, body: found };
    return { status: 404, body: { error: "Not found" } };
  };
}

describe("whoami", () => {
  it("asks the server who the saved login is", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    expect(await run(["whoami"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([`Logged in to ${URL} as dana@acme.test (Dana)`, "Token: saved by tellfix login"]);
    expect(io.calls).toHaveLength(1);
  });

  it("says when the token came from TELLFIX_TOKEN, and prints JSON on request", async () => {
    const io = fakeIo(tellfix());
    io.env.TELLFIX_TOKEN = "tfx_saved";
    expect(await run(["whoami", "--json"], io)).toBe(EXIT.ok);
    expect(JSON.parse(io.stdout.join("\n"))).toEqual({
      url: URL,
      email: "dana@acme.test",
      name: "Dana",
      tokenFrom: "TELLFIX_TOKEN",
      modules: ["teams", "triage", "tokens"],
    });
  });

  it("exits 4 without a request when nobody is logged in", async () => {
    const io = fakeIo(tellfix());
    expect(await run(["whoami"], io)).toBe(EXIT.auth);
    expect(io.stderr[0]).toBe(`error: Not logged in to ${URL}`);
    expect(io.stderr[1]).toContain("tellfix login");
    expect(io.calls).toEqual([]);
  });

  it("exits 4 when the server refuses the token, and says which to fix", async () => {
    const saved = loggedIn(fakeIo(tellfix()), URL, "tfx_revoked");
    expect(await run(["whoami"], saved)).toBe(EXIT.auth);
    expect(saved.stderr.at(-1)).toBe("Run `tellfix login` again.");

    const env = fakeIo(tellfix());
    env.env.TELLFIX_TOKEN = "tfx_revoked";
    expect(await run(["whoami"], env)).toBe(EXIT.auth);
    expect(env.stderr.at(-1)).toBe("Check TELLFIX_TOKEN.");
  });

  it("exits 1 for an account without a plan, and for a server that is not Tellfix", async () => {
    const unpaid = loggedIn(fakeIo(() => ({ status: 402, body: { error: "Subscription required" } })));
    expect(await run(["whoami"], unpaid)).toBe(EXIT.failure);
    expect(unpaid.stderr[0]).toContain("needs a plan");
    expect(unpaid.stderr[1]).toContain(`${URL}/billing`);

    const selfHosted = loggedIn(
      fakeIo(() => ({ status: 402, body: { error: "Subscription required" } })),
      "https://tellfix.example.com",
    );
    expect(await run(["whoami"], selfHosted)).toBe(EXIT.failure);
    expect(selfHosted.stderr[1]).toContain("https://tellfix.example.com/billing");

    const html = loggedIn(fakeIo(() => ({ status: 200, text: "<!doctype html>" })));
    expect(await run(["whoami"], html)).toBe(EXIT.failure);
    expect(html.stderr[0]).toContain("did not answer with JSON");
  });
});

describe("logout", () => {
  it("ends the token on the server and forgets it here", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 200, body: { ok: true } })));
    expect(await run(["logout"], io)).toBe(EXIT.ok);
    expect(io.calls).toHaveLength(1);
    expect(io.calls[0]).toMatchObject({ method: "POST", path: "/api/oauth/revoke", body: { token: "tfx_saved" } });
    expect(io.disk.has(CREDENTIALS)).toBe(false);
    expect(io.stderr).toEqual([`Logged out of ${URL}`]);
  });

  it("still forgets the login when the server cannot be reached, and says the token lives on", async () => {
    const io = loggedIn(fakeIo(() => new TypeError("fetch failed")));
    expect(await run(["logout", "--json"], io)).toBe(EXIT.ok);
    expect(io.disk.has(CREDENTIALS)).toBe(false);
    expect(io.stderr.join("\n")).toContain("revoke it in the dashboard");
    expect(JSON.parse(io.stdout.join("\n"))).toEqual({ url: URL, loggedOut: true, revoked: false });
  });

  it("has nothing to do when not logged in, and leaves TELLFIX_TOKEN alone", async () => {
    const io = fakeIo();
    io.env.TELLFIX_TOKEN = "tfx_env";
    expect(await run(["logout"], io)).toBe(EXIT.ok);
    expect(io.stderr).toEqual([`Not logged in to ${URL}`]);
    expect(io.calls).toEqual([]);
  });
});

describe("project list", () => {
  it("prints a table of every project", async () => {
    const io = loggedIn(fakeIo(tellfix([project(P1, "Acme Web"), project(P2, "Docs", { issueCount: 12 })])));
    expect(await run(["project", "list"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "ID                                    NAME      TEAM  ROLE   REPORTS",
      `${P1}  Acme Web  Acme  owner  3`,
      `${P2}  Docs      Acme  owner  12`,
    ]);
  });

  it("prints what the API gave with --json", async () => {
    const projects = [project(P1, "Acme Web")];
    const io = loggedIn(fakeIo(tellfix(projects)));
    await run(["project", "list", "--json"], io);
    expect(JSON.parse(io.stdout.join("\n"))).toEqual(projects);
  });

  it("says so on stderr, and prints an empty list as JSON, when there are none", async () => {
    const io = loggedIn(fakeIo(tellfix([])));
    expect(await run(["project", "list"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([]);
    expect(io.stderr[0]).toContain("No projects yet");
    expect(io.stderr[0]).toContain("tellfix project create <name>");
    expect(io.stderr[0]).toContain(URL);

    const asJson = loggedIn(fakeIo(tellfix([])));
    await run(["project", "list", "--json"], asJson);
    expect(asJson.stdout).toEqual(["[]"]);
  });
});

describe("project view", () => {
  it("shows a project by id, by name, or the only one there is", async () => {
    for (const argv of [
      ["project", "view", P1],
      ["project", "view", "acme web"],
      ["project", "view"],
    ]) {
      const io = loggedIn(fakeIo(tellfix()));
      expect(await run(argv, io)).toBe(EXIT.ok);
      expect(io.stdout).toEqual([
        "Acme Web",
        `ID:       ${P1}`,
        "Key:      pk_acmeweb",
        "Team:     Acme (you are owner)",
        "Domains:  https://acme.test",
        "Apps:     any (none are set)",
        "Created:  2026-11-01 09:00 UTC",
      ]);
    }
  });

  it("exits 1 for a project that is not there", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    expect(await run(["project", "view", "Nope"], io)).toBe(EXIT.failure);
    expect(io.stderr[0]).toBe("error: No project Nope");
  });

  it("suggests project create and includes client.url when an account has no projects", async () => {
    const io = loggedIn(fakeIo(tellfix([])), "https://tellfix.example.com");
    expect(await run(["project", "view"], io)).toBe(EXIT.failure);
    expect(io.stderr[0]).toBe("error: This account has no projects yet");
    expect(io.stderr[1]).toContain("tellfix project create <name>");
    expect(io.stderr[1]).toContain("https://tellfix.example.com");
  });
});

describe("project create", () => {
  function creator() {
    return (call: Call): Answer => {
      if (call.headers.authorization !== "Bearer tfx_saved") return { status: 401, body: { error: "Unauthorized" } };
      if (call.method === "POST" && call.path === "/api/projects") {
        const body = call.body as {
          name: string;
          teamId?: string;
          allowedOrigins?: string[];
          allowedApps?: string[];
        };
        return {
          status: 201,
          body: project(P1, body.name, {
            allowedOrigins: body.allowedOrigins ?? [],
            allowedApps: body.allowedApps ?? [],
            team: { id: body.teamId ?? "t1", name: "Acme", role: "owner" },
          }),
        };
      }
      return { status: 404, body: { error: "Not found" } };
    };
  }

  it("creates a project with name, origins, apps and team, and prints its ID and key", async () => {
    const io = loggedIn(fakeIo(creator()));
    expect(
      await run(
        [
          "project",
          "create",
          "Acme Web",
          "--origin",
          "https://acme.example",
          "--origin",
          "http://localhost:3000",
          "--app",
          "com.acme.ios,com.acme.android",
          "--team",
          "team-9",
        ],
        io,
      ),
    ).toBe(EXIT.ok);
    expect(io.calls[0]).toMatchObject({
      method: "POST",
      path: "/api/projects",
      body: {
        name: "Acme Web",
        teamId: "team-9",
        allowedOrigins: ["https://acme.example", "http://localhost:3000"],
        allowedApps: ["com.acme.ios", "com.acme.android"],
      },
    });
    expect(io.stdout).toEqual([
      "Acme Web",
      `ID:       ${P1}`,
      "Key:      pk_acmeweb",
      "Team:     Acme (you are owner)",
      "Domains:  https://acme.example, http://localhost:3000",
      "Apps:     com.acme.ios, com.acme.android",
    ]);
  });

  it("prints JSON with id and key when --json is set", async () => {
    const io = loggedIn(fakeIo(creator()));
    expect(await run(["project", "create", "Acme Web", "--origin", "https://acme.example", "--json"], io)).toBe(
      EXIT.ok,
    );
    expect(io.calls[0]?.body).toEqual({
      name: "Acme Web",
      allowedOrigins: ["https://acme.example"],
    });
    expect(JSON.parse(io.stdout.join("\n"))).toMatchObject({
      id: P1,
      name: "Acme Web",
      key: "pk_acmeweb",
      allowedOrigins: ["https://acme.example"],
    });
    expect(io.stderr).toEqual([]);
  });

  it("surfaces HTTP 402 with the server billing URL", async () => {
    const io = loggedIn(
      fakeIo(() => ({ status: 402, body: { error: "Subscription required" } })),
      "https://tellfix.example.com",
    );
    expect(await run(["project", "create", "Acme Web"], io)).toBe(EXIT.failure);
    expect(io.stderr[0]).toContain("needs a plan");
    expect(io.stderr[1]).toContain("https://tellfix.example.com/billing");
  });

  it("rejects missing or extra arguments and empty flag values before calling the API", async () => {
    for (const argv of [
      ["project", "create"],
      ["project", "create", "   "],
      ["project", "create", "Acme", "Web"],
      ["project", "create", "Acme Web", "--origin", " , "],
      ["project", "create", "Acme Web", "--origin", "https://acme.example", "--origin", ""],
      ["project", "create", "Acme Web", "--app", "com.a.app, ,com.b.app"],
      ["project", "create", "Acme Web", "--app", ""],
      ["project", "create", "Acme Web", "--team", "   "],
    ]) {
      const io = loggedIn(fakeIo(creator()));
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
    }
  });
});

describe("issue list", () => {
  it("lists the only project's reports, one per line, spoken ones by their transcript", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    expect(await run(["issue", "list"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "ID  KIND     STATUS  PRIORITY  CREATED               REPORT",
      "i1  bug      new     none      2026-11-30 14:05 UTC  Checkout button overlaps the total",
      "i2  bug      open    high      2026-11-30 14:05 UTC  Totals are wrong after a coupon",
      "i3  feature  new     none      2026-11-30 14:05 UTC  Let me save my cart",
      "i4  bug      closed  none      2026-11-30 14:05 UTC  The page is blank",
    ]);
    expect(io.stderr).toEqual([]);
  });

  it("filters by status and kind, and cuts to --limit with a note on stderr", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    await run(["issue", "list", "--status", "new,in-progress,open", "--kind", "bug", "--json"], io);
    expect((JSON.parse(io.stdout.join("\n")) as Issue[]).map((i) => i.id)).toEqual(["i1", "i2"]);

    const cut = loggedIn(fakeIo(tellfix()));
    await run(["issue", "list", "-L", "1", "--json"], cut);
    expect((JSON.parse(cut.stdout.join("\n")) as Issue[]).map((i) => i.id)).toEqual(["i1"]);
    expect(cut.stderr).toEqual(["Showing 1 of 4. Pass --limit 0 for all of them."]);

    const none = loggedIn(fakeIo(tellfix()));
    expect(await run(["issue", "list", "--status", "resolved"], none)).toBe(EXIT.ok);
    expect(none.stdout).toEqual([]);
    expect(none.stderr).toEqual(["No reports match."]);
  });

  it("lists only the reports sent to an agent with --for-agent, and stars them otherwise", async () => {
    const comment = issue("i5", {
      text: "Should say Buy now",
      metadata: { ...issue("x").metadata, forAgent: true, comment: { element: 'button "Buy"' } },
    });
    const answer = tellfix();
    const withComment = (call: Call): Answer =>
      call.path === `/api/projects/${P1}/issues` ? { status: 200, body: [comment, ...ISSUES] } : answer(call);

    const only = loggedIn(fakeIo(withComment));
    expect(await run(["issue", "list", "--for-agent", "--json"], only)).toBe(EXIT.ok);
    expect((JSON.parse(only.stdout.join("\n")) as Issue[]).map((i) => i.id)).toEqual(["i5"]);

    const all = loggedIn(fakeIo(withComment));
    await run(["issue", "list", "-L", "2"], all);
    expect(all.stdout[1]).toContain("i5  bug*");
    expect(all.stderr[0]).toBe("* sent to a coding agent. --for-agent lists only those.");
  });

  it("needs a project when there are several: by flag, by name or from TELLFIX_PROJECT", async () => {
    const two = [project(P1, "Acme Web"), project(P2, "Docs")];
    const unnamed = loggedIn(fakeIo(tellfix(two)));
    expect(await run(["issue", "list"], unnamed)).toBe(EXIT.usage);
    expect(unnamed.stderr[0]).toBe("error: Which project? This account has more than one");

    const byId = loggedIn(fakeIo(tellfix(two)));
    expect(await run(["issue", "list", "-p", P1], byId)).toBe(EXIT.ok);
    // an id needs no lookup
    expect(byId.calls.map((call) => call.path)).toEqual([`/api/projects/${P1}/issues`]);

    const byName = loggedIn(fakeIo(tellfix(two)));
    expect(await run(["issue", "list", "--project", "ACME WEB"], byName)).toBe(EXIT.ok);
    expect(byName.stdout).toHaveLength(5);

    const fromEnv = loggedIn(fakeIo(tellfix(two)));
    fromEnv.env.TELLFIX_PROJECT = "Acme Web";
    expect(await run(["issue", "list"], fromEnv)).toBe(EXIT.ok);
  });

  it("refuses two projects with one name rather than guess", async () => {
    const io = loggedIn(fakeIo(tellfix([project(P1, "Web"), project(P2, "web")])));
    expect(await run(["issue", "list", "-p", "web"], io)).toBe(EXIT.usage);
    expect(io.stderr.join("\n")).toContain(`${P1}, ${P2}`);
  });

  it("rejects flags it cannot read before asking the server anything", async () => {
    for (const argv of [
      ["issue", "list", "--status", "done"],
      ["issue", "list", "--kind", "task"],
      ["issue", "list", "--limit", "many"],
      ["issue", "list", "--limit", "-1"],
      ["issue", "list", "extra"],
    ]) {
      const io = loggedIn(fakeIo(tellfix()));
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
    }
  });
});

describe("issue view", () => {
  it("prints everything a report came with, and links to its files with --links", async () => {
    const full = issue("i9", {
      status: "closed",
      closeReason: "duplicate",
      priority: "urgent",
      text: "The total is wrong.\nIt shows £0.",
      screenshot: { key: "s", url: "https://files.test/s.png" },
      crop: { key: "c", url: "https://files.test/c.png" },
      session: { key: "r", url: "https://files.test/r.gz" },
      audio: { key: "a", url: "https://files.test/a.webm", mime: "audio/webm", transcript: "It shows zero pounds" },
      metadata: {
        ...issue("x").metadata,
        selector: "#total",
        consoleErrors: ["TypeError: total is undefined\n    at sum (cart.js:10)"],
        identity: { id: "u_77", email: "sam@shop.test", name: "Sam" },
        fields: [{ label: "Plan", value: "Pro" }],
      },
      deliveries: [
        {
          id: "d1",
          issueId: "i9",
          provider: "github",
          status: "sent",
          url: "https://github.com/acme/web/issues/12",
          attempts: 1,
          createdAt: "2026-11-30T14:06:00.000Z",
          updatedAt: "2026-11-30T14:06:00.000Z",
        },
      ],
    });
    const io = loggedIn(fakeIo(() => ({ status: 200, body: full })));
    expect(await run(["issue", "view", "i9", "--links"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "The total is wrong. It shows £0.",
      "ID:        i9",
      `Project:   ${P1}`,
      "Kind:      bug report",
      "Status:    closed (duplicate)",
      "Priority:  urgent",
      "Created:   2026-11-30 14:05 UTC",
      "Reporter:  Sam <sam@shop.test> id u_77",
      "Page:      https://acme.test/checkout (Checkout)",
      "Element:   #total",
      "Browser:   Mozilla/5.0 Chrome/141",
      "Viewport:  1280x800 at 2x",
      "Language:  en-GB, Europe/London",
      "Plan:      Pro",
      "",
      "Text:",
      "  The total is wrong.",
      "  It shows £0.",
      "",
      "Voice note transcript:",
      "  It shows zero pounds",
      "",
      "Console errors (1):",
      "  - TypeError: total is undefined",
      "      at sum (cart.js:10)",
      "",
      "Attachments (links expire; run the command again for new ones):",
      "  Screenshot:      https://files.test/s.png",
      "  Close-up:        https://files.test/c.png",
      "  Voice note:      https://files.test/a.webm",
      "  Session replay:  https://files.test/r.gz (gzipped rrweb events)",
      "",
      "Sent to:",
      "  github: sent https://github.com/acme/web/issues/12",
    ]);
    expect(io.calls.map((call) => call.path)).toEqual(["/api/issues/i9"]);
    expect([...io.disk.keys()]).toEqual([CREDENTIALS]);
  });

  it("shows a report from an app with its screen, app, device and recent logs, and no browser", async () => {
    const fromApp = issue("i10", {
      text: "Pay does nothing",
      metadata: {
        ...issue("x").metadata,
        url: "",
        title: "CheckoutViewController",
        userAgent: "Tellfix-iOS/0.1.0 (iPhone16,2; iOS 18.1) com.acme.app/2.3.0 (45)",
        selector: "PayButton",
        consoleErrors: ["PaymentService: HTTP 502"],
        platform: "ios",
        app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
        device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1", network: "cellular" },
      },
    });
    const io = loggedIn(fakeIo(() => ({ status: 200, body: fromApp })));
    expect(await run(["issue", "view", "i10", "--links"], io)).toBe(EXIT.ok);
    const head = io.stdout.slice(0, io.stdout.indexOf(""));
    expect(head.slice(-6)).toEqual([
      "Screen:    CheckoutViewController",
      "Element:   PayButton",
      "App:       Acme 2.3.0 (45), com.acme.app",
      "Device:    iPhone16,2, iOS 18.1",
      "Network:   Cellular",
      "Language:  en-GB, Europe/London",
    ]);
    expect(io.stdout.join("\n")).not.toMatch(/Browser|Viewport|Page:/);
    expect(io.stdout).toContain("Recent logs (1):");
  });

  it("prints the Sentry event, its links and the app's frames", async () => {
    const withSentry = issue("i8", {
      text: "Checkout broke",
      sentry: {
        eventId: "a".repeat(32),
        replayId: "b".repeat(32),
        org: "acme",
        event: {
          title: "TypeError: total is undefined",
          release: "web@1.2.3",
          frames: [{ file: "src/cart.ts", line: 10, column: 3, function: "sum" }],
        },
      },
    });
    const io = loggedIn(fakeIo(() => ({ status: 200, body: withSentry })));
    await run(["issue", "view", "i8"], io);
    const out = io.stdout.join("\n");
    expect(out).toContain(
      [
        "Sentry:",
        `  event:   ${"a".repeat(32)} https://acme.sentry.io/issues/?query=${"a".repeat(32)}`,
        `  replay:  ${"b".repeat(32)} https://acme.sentry.io/replays/${"b".repeat(32)}/`,
        "  TypeError: total is undefined",
        "  release web@1.2.3",
        "    src/cart.ts:10:3 in sum",
      ].join("\n"),
    );
  });

  it("prints the API's own JSON with --json, and keeps a bare report short", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    await run(["issue", "view", "i3", "--json"], io);
    expect(JSON.parse(io.stdout.join("\n"))).toEqual(ISSUES[2]);

    const bare = loggedIn(fakeIo(tellfix()));
    await run(["issue", "view", "i3"], bare);
    expect(bare.stdout).toContain("Kind:        feature request");
    expect(bare.stdout).toContain("Importance:  important");
    expect(bare.stdout.join("\n")).not.toContain("Attachments");
    expect(bare.stdout.join("\n")).not.toContain("Console errors");
  });

  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9]);
  const SESSION = {
    v: 1,
    audioOffsetMs: 420,
    events: [
      { type: 4, data: { href: "https://acme.test/checkout", width: 1280, height: 800 }, timestamp: 1000 },
      {
        type: 2,
        timestamp: 1001,
        data: {
          node: {
            type: 0,
            id: 1,
            childNodes: [
              {
                type: 2,
                id: 2,
                tagName: "button",
                attributes: {},
                childNodes: [{ type: 3, id: 3, textContent: "Pay now" }],
              },
            ],
          },
        },
      },
      { type: 3, data: { source: 2, type: 2, id: 3 }, timestamp: 4000 },
    ],
  };
  const DIR = "/work/shop/.tellfix/issues/i9";

  /** The report from the first test with files of each kind, served from
   *  our own API (which wants the login) and from a store that signs its links. */
  function withFiles(over: Partial<Issue> = {}): { report: Issue; server: (call: Call) => Answer } {
    const report = issue("i9", {
      screenshot: { key: `${P1}/i9/screenshot.png`, url: `${URL}/api/files/${P1}/i9/screenshot.png` },
      crop: { key: `${P1}/i9/crop.png`, url: `${URL}/api/files/${P1}/i9/crop.png` },
      session: { key: `${P1}/i9/session.json.gz`, url: "https://store.test/session.json.gz?sig=1" },
      audio: { key: `${P1}/i9/audio.m4a`, url: "https://store.test/audio.m4a?sig=2", mime: "audio/mp4" },
      ...over,
    });
    const server = (call: Call): Answer => {
      if (call.url.startsWith("https://store.test/")) {
        if (call.headers.authorization !== undefined) return { status: 400, body: { error: "two kinds of auth" } };
        if (call.path.startsWith("/session")) return { status: 200, bytes: gzipSync(JSON.stringify(SESSION)) };
        if (call.path.startsWith("/recording")) return { status: 200, bytes: WEBM };
        return { status: 200, bytes: WEBM };
      }
      if (call.headers.authorization !== "Bearer tfx_saved") return { status: 401, body: { error: "Unauthorized" } };
      if (call.path === "/api/issues/i9") return { status: 200, body: report };
      if (call.path.endsWith(".png")) return { status: 200, bytes: PNG };
      return { status: 404, body: { error: "Not found" } };
    };
    return { report, server };
  }

  it("saves every file a report came with where an agent can open it, and reads the replay into steps", async () => {
    const { server } = withFiles();
    const io = loggedIn(fakeIo(server));
    expect(await run(["issue", "view", "i9"], io)).toBe(EXIT.ok);

    const out = io.stdout.join("\n");
    expect(out).toContain(
      [
        "Steps (from the session replay, 0:03 long; typed text is masked):",
        "  0:00  opened https://acme.test/checkout (1280x800)",
        '  0:03  clicked the "Pay now" button',
        "  0:03  the recording ends",
        "",
        `Files (saved in ${DIR}):`,
        `  Screenshot:      ${DIR}/screenshot.png`,
        `  Close-up:        ${DIR}/close-up.png`,
        `  Voice note:      ${DIR}/voice-note.m4a`,
        `  Session replay:  ${DIR}/session.json (3 rrweb events)`,
        `  Steps:           ${DIR}/steps.txt`,
      ].join("\n"),
    );
    expect(out).not.toContain("Attachments");
    expect(io.disk.get(`${DIR}/screenshot.png`)).toEqual(PNG);
    expect(io.disk.get(`${DIR}/close-up.png`)).toEqual(PNG);
    expect(io.disk.get(`${DIR}/voice-note.m4a`)).toEqual(WEBM);
    expect(JSON.parse(String(io.disk.get(`${DIR}/session.json`)))).toEqual(SESSION);
    expect(io.disk.get(`${DIR}/steps.txt`)).toBe(
      '0:00  opened https://acme.test/checkout (1280x800)\n0:03  clicked the "Pay now" button\n0:03  the recording ends\n',
    );
    // the same report, on disk to read again later
    expect(io.disk.get(`${DIR}/report.txt`)).toBe(`${io.stdout.join("\n")}\n`);
    // out of git, without touching the repo's own .gitignore
    expect(io.disk.get("/work/shop/.tellfix/issues/.gitignore")).toContain("\n*\n");
    expect(io.disk.has("/work/shop/.tellfix/.gitignore")).toBe(false);

    // one that's already there but lets reports through gets the rule
    const partial = loggedIn(fakeIo(server));
    partial.disk.set("/work/shop/.tellfix/issues/.gitignore", "*.tmp");
    await run(["issue", "view", "i9"], partial);
    expect(partial.disk.get("/work/shop/.tellfix/issues/.gitignore")).toMatch(/^\*\.tmp\n#.*\n\*\n$/);
    // one that ignores everything, then lets a report back in, gets it again
    const negated = loggedIn(fakeIo(server));
    negated.disk.set("/work/shop/.tellfix/issues/.gitignore", "*\n!i9/\n");
    await run(["issue", "view", "i9"], negated);
    expect(negated.disk.get("/work/shop/.tellfix/issues/.gitignore")).toMatch(/^\*\n!i9\/\n#.*\n\*\n$/);
    // and one that already ignores everything is left as it is
    const whole = loggedIn(fakeIo(server));
    whole.disk.set("/work/shop/.tellfix/issues/.gitignore", "*\n");
    await run(["issue", "view", "i9"], whole);
    expect(whole.disk.get("/work/shop/.tellfix/issues/.gitignore")).toBe("*\n");
    // the login went to our API, and not to the store
    const files = io.calls.filter((call) => call.path !== "/api/issues/i9");
    expect(files).toHaveLength(4);
    for (const call of files) {
      expect(call.headers.authorization).toBe(call.url.startsWith(URL) ? "Bearer tfx_saved" : undefined);
    }
  });

  it("saves an app's steps and crash, reads the steps, and shows the crash", async () => {
    const events = {
      v: 1,
      events: [
        { at: 9_000, type: "screen", name: "Checkout" },
        { at: 4_000, type: "tap", label: "Pay now", element: "button" },
      ],
    };
    const crashFile = {
      kind: "crash",
      at: 2_000,
      reason: "REASON_CRASH",
      stack: "boom\n\tat Pay.pay",
      appVersion: "2.3.0",
      build: "45",
    };
    const report = issue("i9", {
      events: { key: `${P1}/i9/events.json`, url: "https://store.test/events.json?sig=3" },
      crash: {
        key: `${P1}/i9/crash.json`,
        url: "https://store.test/crash.json?sig=4",
        kind: "crash",
        at: 2_000,
        reason: "REASON_CRASH",
        appVersion: "2.3.0",
        build: "45",
        stackHead: "boom\n\tat Pay.pay",
        stackLines: 2,
      },
    });
    const io = loggedIn(
      fakeIo((call) => {
        if (call.path.startsWith("/events"))
          return { status: 200, bytes: new TextEncoder().encode(JSON.stringify(events)) };
        if (call.path.startsWith("/crash"))
          return { status: 200, bytes: new TextEncoder().encode(JSON.stringify(crashFile)) };
        if (call.path === "/api/issues/i9") return { status: 200, body: report };
        return { status: 404, body: { error: "Not found" } };
      }),
    );
    expect(await run(["issue", "view", "i9"], io)).toBe(EXIT.ok);
    const out = io.stdout.join("\n");
    expect(out).toContain(
      [
        "Crash (the app's last exit, recorded by the system):",
        "  Kind:     Crash",
        "  When:     2 s before the report",
        "  Reason:   REASON_CRASH",
        "  Version:  2.3.0 (45)",
        "  Stack (2 lines, raw: unsymbolicated on iOS, possibly obfuscated on Android; all of it: crash.json):",
        "    boom",
        "    \tat Pay.pay",
        "",
        "Steps (from the app, the last 0:09 before the report; typed text is never recorded):",
        '  0:00  opened the "Checkout" screen',
        '  0:05  tapped the "Pay now" button',
        "  0:07  the app crashed",
        "  0:09  started the report",
      ].join("\n"),
    );
    expect(out).toContain(`  App steps:  ${DIR}/events.json (2 events)`);
    expect(out).toContain(`  Crash:      ${DIR}/crash.json (the whole stack)`);
    expect(JSON.parse(String(io.disk.get(`${DIR}/events.json`)))).toEqual(events);
    expect(JSON.parse(new TextDecoder().decode(io.disk.get(`${DIR}/crash.json`) as Uint8Array))).toEqual(crashFile);
    expect(io.disk.get(`${DIR}/steps.txt`)).toContain('0:05  tapped the "Pay now" button\n');
    expect(io.disk.get(`${DIR}/.tellfix-files`)).toBe("events.json\nsteps.txt\ncrash.json\nreport.txt\n");
  });

  it("merges the page's requests and console into the steps, on the replay's clock", async () => {
    const base = issue("i9").metadata;
    const metadata = {
      ...base,
      consoleErrors: ["cart is undefined"],
      console: [{ at: 4_000, level: "error" as const, text: "cart is undefined" }],
      requests: [
        { at: 500, method: "GET", url: "https://acme.test/api/cart", status: 200, ms: 40 },
        { at: 4_000, method: "POST", url: "https://acme.test/api/pay", status: 500, ms: 120 },
      ],
    };
    const { server } = withFiles({ metadata });
    const io = loggedIn(fakeIo(server));
    expect(await run(["issue", "view", "i9"], io)).toBe(EXIT.ok);

    const out = io.stdout.join("\n");
    expect(out).toContain("Requests:  2 (1 failed)");
    expect(out).toContain(
      [
        "Steps (from the session replay, 0:03 long, with the page's requests and console messages; typed text is masked):",
        // half a second before Record: rounds to 0:00
        "  0:00  GET /api/cart → 200 (40 ms)",
        "  0:00  opened https://acme.test/checkout (1280x800)",
        '  0:03  clicked the "Pay now" button',
        "  0:03  console.error: cart is undefined",
        "  0:03  POST /api/pay → 500 (120 ms)",
        "  0:03  the recording ends",
      ].join("\n"),
    );
    // on the timeline with its time, so not again on its own
    expect(out).not.toContain("Console errors (1):");
    expect(io.disk.get(`${DIR}/steps.txt`)).toContain("0:03  POST /api/pay → 500 (120 ms)\n");
  });

  it("lists the requests and console on their own for a report without a replay", async () => {
    const metadata = {
      ...issue("i9").metadata,
      console: [{ at: 9_000, level: "warn" as const, text: "stock is low", repeats: 2 }],
      requests: [{ at: 1_000, method: "GET", url: "https://api.other.test/stock", failed: "network" as const, ms: 5 }],
    };
    const { server } = withFiles({ session: undefined, metadata });
    const io = loggedIn(fakeIo(server));
    expect(await run(["issue", "view", "i9"], io)).toBe(EXIT.ok);
    expect(io.stdout.join("\n")).toContain(
      [
        "Requests, console and user actions (oldest first, times from the first):",
        "  0:00  GET https://api.other.test/stock → failed: network (5 ms)",
        "  0:08  console.warn: stock is low (x2)",
      ].join("\n"),
    );
  });

  it("names the marked element's React component", async () => {
    const metadata = {
      ...issue("i9").metadata,
      selector: "#save",
      component: {
        stack: ["SettingsPage", "SaveButton"],
        source: { file: "src/billing/Card.tsx", line: 42, column: 7 },
      },
    };
    const { server } = withFiles({ session: undefined, metadata });
    const io = loggedIn(fakeIo(server));
    expect(await run(["issue", "view", "i9"], io)).toBe(EXIT.ok);
    expect(io.stdout).toContain("Component:  SettingsPage › SaveButton (src/billing/Card.tsx:42)");
  });

  it("makes stills from a recording when ffmpeg is installed, and says how to get them when it isn't", async () => {
    const recording = {
      video: { key: `${P1}/i9/recording.webm`, url: "https://store.test/recording.webm", mime: "video/webm" },
    };
    const { server } = withFiles({
      screenshot: undefined,
      crop: undefined,
      session: undefined,
      audio: undefined,
      ...recording,
    });

    const io = loggedIn(fakeIo(server));
    io.programs.ffmpeg = (args) => {
      const pattern = args.at(-1) ?? "";
      for (const n of ["01", "02", "03"]) void io.files.write(pattern.replace("%02d", n), new Uint8Array([n.length]));
      return "ok";
    };
    // stills from an earlier, longer recording in the same folder
    io.disk.set(`${DIR}/frames/04.jpg`, new Uint8Array([4]));
    io.disk.set(`${DIR}/.tellfix-files`, "recording.webm\nframes/01.jpg\nframes/04.jpg\nreport.txt\n");
    await run(["issue", "view", "i9"], io);
    expect(io.ran).toEqual([
      `ffmpeg -v error -y -i ${DIR}/recording.webm -vf fps=1/2,scale='min(1280,iw)':-2 -frames:v 40 ${DIR}/frames/%02d.jpg`,
    ]);
    expect(io.stdout).toContain(`  Recording:  ${DIR}/recording.webm`);
    expect(io.stdout).toContain(
      `  Frames:     ${DIR}/frames (3 stills, one every 2 s: 01.jpg is 0:00, 03.jpg is 0:04)`,
    );
    expect(io.disk.has(`${DIR}/frames/04.jpg`)).toBe(false);
    expect(io.disk.has(`${DIR}/frames/.keep`)).toBe(false);

    const bare = loggedIn(fakeIo(server));
    await run(["issue", "view", "i9", "--json"], bare);
    expect(JSON.parse(bare.stdout.join("\n")).files).toEqual({
      recording: `${DIR}/recording.webm`,
      report: `${DIR}/report.txt`,
    });
    const saved = loggedIn(fakeIo(server));
    await run(["issue", "view", "i9"], saved);
    expect(saved.stdout).toContain("  Frames:     none: install ffmpeg to get stills from the recording");

    const broken = loggedIn(fakeIo(server));
    // a --dir that holds stills of the person's own
    const theirs = loggedIn(fakeIo(server));
    theirs.programs.ffmpeg = () => "ok";
    theirs.disk.set("/srv/r/frames/01.JPG", "mine");
    await run(["issue", "view", "i9", "--dir", "/srv/r"], theirs);
    expect(theirs.ran).toEqual([]);
    expect(theirs.disk.get("/srv/r/frames/01.JPG")).toBe("mine");
    expect(theirs.stdout).toContain("  Frames:     none: /srv/r/frames already holds stills of its own");
    expect(theirs.disk.get("/srv/r/.tellfix-files")).toBe("recording.webm\nreport.txt\n");

    // it wrote two stills, then gave up
    broken.programs.ffmpeg = (args) => {
      const pattern = args.at(-1) ?? "";
      for (const n of ["01", "02"]) void broken.files.write(pattern.replace("%02d", n), new Uint8Array([1]));
      return "failed";
    };
    await run(["issue", "view", "i9"], broken);
    expect(broken.stdout).toContain("  Frames:     none: ffmpeg could not read the recording");
    expect([...broken.disk.keys()].filter((path) => path.includes("/frames/"))).toEqual([]);
  });

  it("adds the saved files and the steps to --json, and saves where --dir says", async () => {
    const { report, server } = withFiles({ crop: undefined, audio: undefined });
    const io = loggedIn(fakeIo(server));
    await run(["issue", "view", "i9", "--json", "--dir", "out/r"], io);
    const dir = "/work/shop/out/r";
    expect(JSON.parse(io.stdout.join("\n"))).toEqual({
      ...report,
      files: {
        screenshot: `${dir}/screenshot.png`,
        session: `${dir}/session.json`,
        steps: `${dir}/steps.txt`,
        report: `${dir}/report.txt`,
      },
      steps: [
        { at: 0, text: "opened https://acme.test/checkout (1280x800)" },
        { at: 3000, text: 'clicked the "Pay now" button' },
        { at: 3000, text: "the recording ends" },
      ],
    });
    // a folder of the person's choosing gets no .gitignore from us
    expect(io.disk.has("/work/shop/.tellfix/issues/.gitignore")).toBe(false);

    const absolute = loggedIn(fakeIo(server));
    await run(["issue", "view", "i9", "--dir", "/srv/report"], absolute);
    expect(absolute.disk.has("/srv/report/screenshot.png")).toBe(true);
  });

  it("says why a file wasn't saved, and still shows the rest", async () => {
    const { server } = withFiles({ crop: undefined, audio: undefined, session: undefined });
    const io = loggedIn(
      fakeIo((call) => (call.path.endsWith(".png") ? { status: 403, body: { error: "expired" } } : server(call))),
    );
    expect(await run(["issue", "view", "i9"], io)).toBe(EXIT.ok);
    expect(io.stdout).toContain("  Screenshot:  not saved: HTTP 403; run the command again for a fresh link");
    expect(io.stdout[0]).toBe("Checkout button overlaps the total");

    const refused = loggedIn(fakeIo((call) => (call.path.endsWith(".png") ? { status: 401, body: {} } : server(call))));
    await run(["issue", "view", "i9"], refused);
    expect(refused.stdout).toContain("  Screenshot:  not saved: HTTP 401; the server wouldn't give it to this login");
  });

  it("fetches its own file route from the server it logged in to, and sends the login nowhere else", async () => {
    const { server } = withFiles({
      screenshot: { key: "s.png", url: "https://tellfix.internal/api/files/p/i9/screenshot.png?v=1" },
      crop: { key: "c.png", url: "https://tellfix.internal/elsewhere/crop.png" },
      session: undefined,
      audio: undefined,
    });
    const io = loggedIn(
      fakeIo((call) => {
        if (call.url.startsWith("https://tellfix.internal/")) return { status: 200, bytes: PNG };
        if (call.path === "/api/files/p/i9/screenshot.png?v=1") return { status: 200, bytes: PNG };
        return server(call);
      }),
    );
    await run(["issue", "view", "i9"], io);
    const files = io.calls.filter((call) => call.path !== "/api/issues/i9");
    expect(files.map((call) => [call.url, call.headers.authorization])).toEqual([
      [`${URL}/api/files/p/i9/screenshot.png?v=1`, "Bearer tfx_saved"],
      ["https://tellfix.internal/elsewhere/crop.png", undefined],
    ]);
    expect(io.disk.get(`${DIR}/screenshot.png`)).toEqual(PNG);
  });

  it("prints the report with links when it can't write the files, out of git first", async () => {
    const { server } = withFiles({ crop: undefined, audio: undefined, session: undefined });
    const io = loggedIn(fakeIo(server));
    const write = io.files.write;
    io.files.write = async (path, body) => {
      if (path.startsWith(DIR)) throw new Error("EACCES: permission denied");
      await write(path, body);
    };
    expect(await run(["issue", "view", "i9", "--json"], io)).toBe(EXIT.ok);
    expect(JSON.parse(io.stdout.join("\n")).id).toBe("i9");
    expect(io.stderr).toEqual([
      `Could not save the files in ${DIR} (EACCES: permission denied), so here are links to them.`,
    ]);
    expect(io.disk.has("/work/shop/.tellfix/issues/.gitignore")).toBe(true);
  });

  it("clears only what an earlier run wrote, never the person's own files in --dir", async () => {
    const { server } = withFiles({ crop: undefined, audio: undefined, session: undefined });
    const io = loggedIn(fakeIo(server));
    io.disk.set("/srv/r/notes.md", "mine");
    // the person's own steps.txt, which no run of ours wrote
    io.disk.set("/srv/r/steps.txt", "my steps");
    await run(["issue", "view", "i9", "--dir", "/srv/r"], io);
    expect(io.disk.get("/srv/r/notes.md")).toBe("mine");
    expect(io.disk.get("/srv/r/steps.txt")).toBe("my steps");
    expect(io.disk.get("/srv/r/.tellfix-files")).toBe("screenshot.png\nreport.txt\n");

    // their own screenshot.png, which this report would write: nothing is written, and it says why
    const clash = loggedIn(fakeIo(server));
    clash.disk.set("/srv/c/screenshot.png", "my screenshot");
    expect(await run(["issue", "view", "i9", "--dir", "/srv/c"], clash)).toBe(EXIT.ok);
    expect(clash.disk.get("/srv/c/screenshot.png")).toBe("my screenshot");
    expect([...clash.disk.keys()].filter((path) => path.startsWith("/srv/c/"))).toEqual(["/srv/c/screenshot.png"]);
    expect(clash.stderr).toEqual([
      "Could not save the files in /srv/c (screenshot.png is already there, and isn't from an earlier tellfix run; pick another --dir), so here are links to them.",
    ]);
    expect(clash.stdout.join("\n")).toContain("Attachments (links expire");
    // and its own folder is its own: a second run there replaces the first
    const twice = loggedIn(fakeIo(server));
    await run(["issue", "view", "i9"], twice);
    await run(["issue", "view", "i9"], twice);
    expect(twice.stderr).toEqual([]);

    // an earlier report's replay, and a list that names more than it may
    const again = loggedIn(fakeIo(server));
    again.disk.set("/srv/r/session.json", "[]");
    again.disk.set("/srv/r/notes.md", "mine");
    again.disk.set("/srv/r/.tellfix-files", "session.json\nnotes.md\n../outside.txt\nreport.txt\n");
    again.disk.set("/srv/outside.txt", "theirs");
    await run(["issue", "view", "i9", "--dir", "/srv/r"], again);
    expect(again.disk.has("/srv/r/session.json")).toBe(false);
    expect(again.disk.get("/srv/r/notes.md")).toBe("mine");
    expect(again.disk.get("/srv/outside.txt")).toBe("theirs");
  });

  it("lists what it wrote in a --dir with . and .. in it", async () => {
    const { server } = withFiles({ crop: undefined, audio: undefined, session: undefined });
    const io = loggedIn(fakeIo(server));
    // as node's path.join does: the files' paths come out normalized, the folder as typed
    io.join = (...parts) => {
      const out: string[] = [];
      for (const part of parts.join("/").split("/")) {
        if (part === "..") out.pop();
        else if (part !== ".") out.push(part);
      }
      return out.join("/").replaceAll(/\/+/g, "/") || "/";
    };
    await run(["issue", "view", "i9", "--dir", "/srv/./x/../r"], io);
    expect(io.disk.get("/srv/r/.tellfix-files")).toBe("screenshot.png\nreport.txt\n");
  });

  it("lists what it wrote in a root folder too", async () => {
    const { server } = withFiles({ crop: undefined, audio: undefined, session: undefined });
    const io = loggedIn(fakeIo(server));
    io.join = (...parts) => parts.join("/").replaceAll(/\/+/g, "/");
    await run(["issue", "view", "i9", "--dir", "/"], io);
    expect(io.disk.get("/.tellfix-files")).toBe("screenshot.png\nreport.txt\n");
  });

  it("clears an earlier report's files when the next has none, and takes --dir with a trailing slash", async () => {
    const { server } = withFiles({ crop: undefined, audio: undefined });
    const io = loggedIn(fakeIo(server));
    await run(["issue", "view", "i9", "--dir", "/srv/r/"], io);
    expect(io.stdout).toContain("Files (saved in /srv/r):");
    expect(io.disk.get("/srv/r/.tellfix-files")).toBe("screenshot.png\nsession.json\nsteps.txt\nreport.txt\n");

    // the same folder, for a report that came with no files
    const bare = loggedIn(fakeIo(tellfix()));
    for (const [path, body] of io.disk) if (path.startsWith("/srv/r/")) bare.disk.set(path, body);
    bare.disk.set("/srv/r/notes.md", "mine");
    await run(["issue", "view", "i1", "--dir", "/srv/r/"], bare);
    expect([...bare.disk.keys()].filter((path) => path.startsWith("/srv/r/"))).toEqual(["/srv/r/notes.md"]);
  });

  it("saves nothing for a report with no files, and won't take --dir with --links", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    await run(["issue", "view", "i1"], io);
    expect([...io.disk.keys()]).toEqual([CREDENTIALS]);
    expect(io.stdout.join("\n")).not.toContain("Files");

    const both = loggedIn(fakeIo(tellfix()));
    expect(await run(["issue", "view", "i1", "--links", "--dir", "x"], both)).toBe(EXIT.usage);
    expect(both.calls).toEqual([]);

    const empty = loggedIn(fakeIo(tellfix()));
    expect(await run(["issue", "view", "i1", "--dir", ""], empty)).toBe(EXIT.usage);
    expect(empty.calls).toEqual([]);
  });

  it("exits 1 with the server's words for a report that is not there, and 2 without an id", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    expect(await run(["issue", "view", "nope"], io)).toBe(EXIT.failure);
    expect(io.stderr).toEqual(["error: Not found"]);

    const missing = loggedIn(fakeIo(tellfix()));
    expect(await run(["issue", "view"], missing)).toBe(EXIT.usage);
    expect(missing.calls).toEqual([]);
  });

  it("escapes an id so it cannot reach another path", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    await run(["issue", "view", "../projects"], io);
    expect(io.calls[0]?.path).toBe("/api/issues/..%2Fprojects");
  });
});

describe("api", () => {
  it("makes the request as the logged-in person and prints the answer as it came", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    expect(await run(["api", "/api/me"], io)).toBe(EXIT.ok);
    expect(io.calls[0]).toMatchObject({
      method: "GET",
      path: "/api/me",
      headers: { authorization: "Bearer tfx_saved" },
    });
    expect(JSON.parse(io.stdout.join("\n"))).toEqual(ME);
  });

  it("posts --data, takes the method from --method, and reads - from stdin", async () => {
    const echo = (call: Call): Answer => ({ status: 200, body: { method: call.method, got: call.body } });
    const post = loggedIn(fakeIo(echo));
    await run(["api", "/api/projects", "--data", '{"name":"New"}'], post);
    expect(JSON.parse(post.stdout.join("\n"))).toEqual({ method: "POST", got: { name: "New" } });
    expect(post.calls[0]?.headers["content-type"]).toBe("application/json");

    const patch = loggedIn(fakeIo(echo));
    patch.stdin = '{"status":"resolved"}';
    await run(["api", "/api/issues/i1", "-X", "patch", "-d", "-"], patch);
    expect(JSON.parse(patch.stdout.join("\n"))).toEqual({ method: "PATCH", got: { status: "resolved" } });
  });

  it("prints a refusal's body too, and exits 1, or 4 when it is the token", async () => {
    const io = loggedIn(fakeIo(tellfix()));
    expect(await run(["api", "/api/nope"], io)).toBe(EXIT.failure);
    expect(io.stdout).toEqual(['{"error":"Not found"}']);
    expect(io.stderr).toEqual(["error: GET /api/nope answered HTTP 404"]);

    const revoked = loggedIn(fakeIo(tellfix()), URL, "tfx_revoked");
    expect(await run(["api", "/api/me"], revoked)).toBe(EXIT.auth);
  });

  it("rejects a path, a method or a body it cannot send, before sending anything", async () => {
    for (const argv of [
      ["api"],
      ["api", "api/me"],
      ["api", "/api/me", "--method", "TRACE"],
      ["api", "/api/me", "--data", "{not json"],
      ["api", "/api/me", "/api/projects"],
    ]) {
      const io = loggedIn(fakeIo(tellfix()));
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
    }
  });

  it("exits 2 with a piping hint instead of hanging when --data - is used with a TTY stdin", async () => {
    for (const argv of [
      ["api", "/api/me", "--data", "-"],
      ["api", "/api/me", "-d", "-"],
    ]) {
      const io = loggedIn(fakeIo(tellfix()));
      io.stdinIsTTY = true;
      io.readStdin = async () => {
        throw new Error("readStdin should not be called when stdin is a TTY");
      };
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
      expect(io.stdout).toEqual([]);
      const stderr = io.stderr.join("\n");
      expect(stderr).toContain("stdin is a terminal");
      expect(stderr).toContain("--data -");
      expect(stderr).toContain("--data");
    }
  });
});

describe("issue update", () => {
  /** A server that applies whatever patch it is sent and answers with the result. */
  const patched = (call: Call): Answer => {
    const body = call.body as { ids?: string[]; patch?: Partial<Issue> } & Partial<Issue>;
    if (call.path === "/api/issues") {
      return { status: 200, body: (body.ids ?? []).map((id) => issue(id, body.patch)) };
    }
    return { status: 200, body: issue(call.path.split("/").at(-1) ?? "", body) };
  };

  it("patches one report and prints where it stands", async () => {
    const io = loggedIn(fakeIo(patched));
    expect(await run(["issue", "update", "i1", "--status", "in-progress", "--priority", "HIGH"], io)).toBe(EXIT.ok);
    expect(io.calls).toHaveLength(1);
    expect(io.calls[0]).toMatchObject({
      method: "PATCH",
      path: "/api/issues/i1",
      body: { status: "in_progress", priority: "high" },
      headers: { authorization: "Bearer tfx_saved", "content-type": "application/json" },
    });
    expect(io.stdout).toEqual(["i1  in_progress, priority high"]);
  });

  it("closes with a reason, which alone is enough to mean closed", async () => {
    const io = loggedIn(fakeIo(patched));
    expect(await run(["issue", "update", "i1", "--reason", "duplicate"], io)).toBe(EXIT.ok);
    expect(io.calls[0]?.body).toEqual({ status: "closed", closeReason: "duplicate" });
    expect(io.stdout).toEqual(["i1  closed (duplicate), priority none"]);
  });

  it("changes several together through the bulk edit, each id once", async () => {
    const io = loggedIn(fakeIo(patched));
    expect(await run(["issue", "update", "i1", "i2", "i1", "--status", "resolved", "--json"], io)).toBe(EXIT.ok);
    expect(io.calls[0]).toMatchObject({
      method: "PATCH",
      path: "/api/issues",
      body: { ids: ["i1", "i2"], patch: { status: "resolved" } },
    });
    expect((JSON.parse(io.stdout.join("\n")) as Issue[]).map((i) => [i.id, i.status])).toEqual([
      ["i1", "resolved"],
      ["i2", "resolved"],
    ]);
  });

  it("prints one report as a list too with --json, so the shape never changes", async () => {
    const io = loggedIn(fakeIo(patched));
    await run(["issue", "update", "i1", "--priority", "low", "--json"], io);
    expect(JSON.parse(io.stdout.join("\n"))).toHaveLength(1);
  });

  it("refuses a change it can tell is wrong, before asking the server", async () => {
    const cases: [string[], string][] = [
      [["issue", "update"], "at least one id"],
      [["issue", "update", "i1"], "Nothing to change"],
      [["issue", "update", "i1", "--status", "closed"], "Closing needs a reason"],
      [["issue", "update", "i1", "--status", "open", "--reason", "spam"], "--reason goes with closing"],
      [["issue", "update", "i1", "--status", "done"], "--status takes"],
      [["issue", "update", "i1", "--priority", "p0"], "--priority takes"],
      [["issue", "update", "i1", "--reason", "boring"], "--reason takes"],
      [["issue", "update", ...Array.from({ length: 101 }, (_, n) => `i${n}`), "--status", "open"], "up to 100"],
    ];
    for (const [argv, message] of cases) {
      const io = loggedIn(fakeIo(patched));
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.stderr.join("\n")).toContain(message);
      expect(io.calls).toEqual([]);
    }
  });

  it("exits 1 with the server's reason when it refuses", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 400, body: { error: "A close reason needs status closed" } })));
    expect(await run(["issue", "update", "i1", "--priority", "low"], io)).toBe(EXIT.failure);
    expect(io.stderr).toEqual(["error: A close reason needs status closed"]);
    expect(io.stdout).toEqual([]);
  });
});

describe("issue similar and merge", () => {
  const similarTo = (call: Call): Answer => {
    if (call.path === "/api/issues/i1/similar") {
      return {
        status: 200,
        body: [
          {
            issue: issue("i2", { text: "Checkout button covers the total" }),
            score: 0.86,
            reasons: ["same_page", "similar_text"],
          },
        ],
      };
    }
    if (call.path === "/api/issues/i9/similar") return { status: 200, body: [] };
    const body = call.body as { ids?: string[]; patch?: Partial<Issue> } & Partial<Issue>;
    const merged = (id: string, patch: Partial<Issue> = {}) =>
      issue(id, { status: "closed", closeReason: "duplicate", duplicateOf: patch.duplicateOf ?? undefined });
    if (call.path === "/api/issues") return { status: 200, body: (body.ids ?? []).map((id) => merged(id, body.patch)) };
    return { status: 200, body: merged(call.path.split("/").at(-1) ?? "", body) };
  };

  it("lists the open reports that look alike, with how alike and why", async () => {
    const io = loggedIn(fakeIo(similarTo));
    expect(await run(["issue", "similar", "i1"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "ID  SCORE  WHY                      REPORT",
      "i2  86%    same page, similar text  Checkout button covers the total",
    ]);
    expect(io.stderr).toEqual(["Merge the ones that are the same: tellfix issue merge <id>... --into i1"]);

    const none = loggedIn(fakeIo(similarTo));
    expect(await run(["issue", "similar", "i9"], none)).toBe(EXIT.ok);
    expect(none.stderr).toEqual(["No open report looks like this one."]);
  });

  it("merges one report, or several together, into the one kept", async () => {
    const one = loggedIn(fakeIo(similarTo));
    expect(await run(["issue", "merge", "i2", "--into", "i1"], one)).toBe(EXIT.ok);
    expect(one.calls[0]).toMatchObject({ method: "PATCH", path: "/api/issues/i2", body: { duplicateOf: "i1" } });
    expect(one.stdout).toEqual(["i2  closed (duplicate) of i1, priority none"]);

    const two = loggedIn(fakeIo(similarTo));
    expect(await run(["issue", "merge", "i2", "i3", "--into", "i1"], two)).toBe(EXIT.ok);
    expect(two.calls[0]).toMatchObject({
      path: "/api/issues",
      body: { ids: ["i2", "i3"], patch: { duplicateOf: "i1" } },
    });
  });

  it("refuses a merge it can tell is wrong, before asking the server", async () => {
    for (const [argv, message] of [
      [["issue", "merge", "--into", "i1"], "at least one id"],
      [["issue", "merge", "i2"], "needs --into"],
      [["issue", "merge", "i1", "--into", "i1"], "into itself"],
      [["issue", "similar"], "takes one id"],
    ] as const) {
      const io = loggedIn(fakeIo(similarTo));
      expect(await run([...argv], io)).toBe(EXIT.usage);
      expect(io.stderr.join("\n")).toContain(message);
      expect(io.calls).toEqual([]);
    }
  });

  it("shows how many similar reports each listed one has, only when any do", async () => {
    const io = loggedIn(
      fakeIo((call) =>
        call.path === "/api/projects"
          ? { status: 200, body: [project(P1, "Acme Web")] }
          : { status: 200, body: [issue("i1", { similarCount: 2 }), issue("i2")] },
      ),
    );
    expect(await run(["issue", "list"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "ID  KIND  STATUS  PRIORITY  CREATED               SIMILAR  REPORT",
      "i1  bug   new     none      2026-11-30 14:05 UTC  2        Checkout button overlaps the total",
      "i2  bug   new     none      2026-11-30 14:05 UTC           Checkout button overlaps the total",
    ]);
  });
});

describe("issue send", () => {
  function delivery(provider: Delivery["provider"], over: Partial<Delivery> = {}): Delivery {
    return {
      id: `d_${provider}`,
      issueId: "i1",
      provider,
      status: "sent",
      url: `https://${provider}.test/1`,
      attempts: 1,
      createdAt: "2026-11-30T14:06:00.000Z",
      updatedAt: "2026-11-30T14:06:00.000Z",
      ...over,
    };
  }

  it("sends to every tracker and prints where the report landed", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [delivery("github"), delivery("azure-devops")] })));
    expect(await run(["issue", "send", "i1"], io)).toBe(EXIT.ok);
    expect(io.calls[0]).toMatchObject({ method: "POST", path: "/api/issues/i1/deliveries" });
    expect(io.calls[0]?.body).toBeUndefined();
    expect(io.stdout).toEqual(["github: sent https://github.test/1", "azure-devops: sent https://azure-devops.test/1"]);
  });

  it("sends to one tracker with --to, and reports only that one", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [delivery("github"), delivery("azure-devops")] })));
    expect(await run(["issue", "send", "i1", "--to", "Azure_DevOps", "--json"], io)).toBe(EXIT.ok);
    expect(io.calls[0]?.body).toEqual({ provider: "azure-devops" });
    expect((JSON.parse(io.stdout.join("\n")) as Delivery[]).map((d) => d.provider)).toEqual(["azure-devops"]);
  });

  it("prints a failed delivery and exits 1", async () => {
    const failed = delivery("github", { status: "failed", url: undefined, error: "Issues are disabled for this repo" });
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [failed] })));
    expect(await run(["issue", "send", "i1"], io)).toBe(EXIT.failure);
    expect(io.stdout).toEqual(["github: failed Issues are disabled for this repo"]);
    expect(io.stderr[0]).toBe("error: github did not take the report");
  });

  it("judges the newest delivery of each tracker, not one to a destination since removed", async () => {
    const old = delivery("github", {
      id: "d_old",
      status: "failed",
      url: undefined,
      error: "Bad credentials",
      updatedAt: "2026-11-01T09:00:00.000Z",
    });
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [old, delivery("github")] })));
    expect(await run(["issue", "send", "i1"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual(["github: sent https://github.test/1"]);
  });

  it("judges each of a project's webhooks on its own", async () => {
    const zap = delivery("webhook", {
      id: "d1",
      destinationId: "dst_zap",
      url: undefined,
      status: "failed",
      error: "HTTP 500",
    });
    const agent = delivery("webhook", {
      id: "d2",
      destinationId: "dst_agent",
      url: undefined,
      updatedAt: "2026-12-30T09:00:00.000Z",
    });
    const removed = delivery("webhook", {
      id: "d0",
      url: undefined,
      status: "failed",
      error: "gone",
      updatedAt: "2026-12-31T09:00:00.000Z",
    });
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [zap, agent, removed] })));
    expect(await run(["issue", "send", "i1", "--to", "webhook"], io)).toBe(EXIT.failure);
    expect(io.stdout).toEqual(["webhook: failed HTTP 500", "webhook: sent"]);
  });

  it("exits 1 with the server's words when the project sends nowhere", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 409, body: { error: "No destination configured" } })));
    expect(await run(["issue", "send", "i1"], io)).toBe(EXIT.failure);
    expect(io.stderr).toEqual(["error: No destination configured"]);
  });

  it("sends to Slack with --to slack", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [delivery("slack")] })));
    expect(await run(["issue", "send", "i1", "--to", "slack"], io)).toBe(EXIT.ok);
    expect(io.calls[0]?.body).toEqual({ provider: "slack" });
    expect(io.stdout).toEqual(["slack: sent https://slack.test/1"]);
  });

  it("sends to a webhook with --to webhook, which has no link to print", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [delivery("webhook", { url: undefined })] })));
    expect(await run(["issue", "send", "i1", "--to", "webhook"], io)).toBe(EXIT.ok);
    expect(io.calls[0]?.body).toEqual({ provider: "webhook" });
    expect(io.stdout).toEqual(["webhook: sent"]);
  });

  it("sends to Jira with --to jira", async () => {
    const io = loggedIn(fakeIo(() => ({ status: 200, body: [delivery("jira")] })));
    expect(await run(["issue", "send", "i1", "--to", "jira"], io)).toBe(EXIT.ok);
    expect(io.calls[0]?.body).toEqual({ provider: "jira" });
    expect(io.stdout).toEqual(["jira: sent https://jira.test/1"]);
  });

  it("takes one id and a tracker it knows", async () => {
    for (const argv of [
      ["issue", "send"],
      ["issue", "send", "i1", "i2"],
      ["issue", "send", "i1", "--to", "carrier-pigeon"],
    ]) {
      const io = loggedIn(fakeIo());
      expect(await run(argv, io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
    }
  });
});

describe("skill", () => {
  const SKILL = "---\nname: tellfix\n---\n\n# Tellfix\n";

  function withSkill() {
    const io = fakeIo();
    io.disk.set(SKILL_FILE, SKILL);
    return io;
  }

  it("installs for Claude Code and the shared agents folder under the home directory, with no login needed", async () => {
    const io = withSkill();
    expect(await run(["skill", "install"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "/home/dana/.claude/skills/tellfix/SKILL.md",
      "/home/dana/.agents/skills/tellfix/SKILL.md",
    ]);
    for (const path of io.stdout) expect(io.disk.get(path)).toBe(SKILL);
    expect(io.calls).toEqual([]);
  });

  it("also installs for each agent with a folder of its own that is there", async () => {
    const io = withSkill();
    io.dirs.add("/home/dana/.cline");
    io.dirs.add("/home/dana/.gemini/config");
    expect(await run(["skill", "install"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "/home/dana/.claude/skills/tellfix/SKILL.md",
      "/home/dana/.agents/skills/tellfix/SKILL.md",
      "/home/dana/.cline/skills/tellfix/SKILL.md",
      "/home/dana/.gemini/config/skills/tellfix/SKILL.md",
    ]);
    expect(io.stderr).toContain("Installed the Tellfix skill for Cline");
    expect(io.disk.has("/home/dana/.kiro/skills/tellfix/SKILL.md")).toBe(false);
  });

  it("installs into the project with --project, for the agents --agent names", async () => {
    const io = withSkill();
    expect(await run(["skill", "install", "--project", "--agent", "Claude", "--json"], io)).toBe(EXIT.ok);
    expect(JSON.parse(io.stdout.join("\n"))).toEqual([
      { agent: "claude", path: "/work/shop/.claude/skills/tellfix/SKILL.md" },
    ]);
    expect(io.disk.has("/work/shop/.agents/skills/tellfix/SKILL.md")).toBe(false);
  });

  it("takes an agent's own name for the folder it reads, and writes a named folder even if it isn't there yet", async () => {
    const io = withSkill();
    expect(await run(["skill", "install", "--agent", "cursor,codex,kiro", "--json"], io)).toBe(EXIT.ok);
    expect(JSON.parse(io.stdout.join("\n"))).toEqual([
      { agent: "agents", path: "/home/dana/.agents/skills/tellfix/SKILL.md" },
      { agent: "kiro", path: "/home/dana/.kiro/skills/tellfix/SKILL.md" },
    ]);
    // Zed's agent reads the shared folder too.
    const zed = withSkill();
    expect(await run(["skill", "install", "--agent", "zed", "--json"], zed)).toBe(EXIT.ok);
    expect(JSON.parse(zed.stdout.join("\n"))).toEqual([
      { agent: "agents", path: "/home/dana/.agents/skills/tellfix/SKILL.md" },
    ]);
  });

  it("leaves Antigravity out of a project, which reads .agents/skills there", async () => {
    const io = withSkill();
    io.dirs.add("/work/shop/.gemini/config");
    expect(await run(["skill", "install", "--project"], io)).toBe(EXIT.ok);
    expect(io.stdout).toEqual([
      "/work/shop/.claude/skills/tellfix/SKILL.md",
      "/work/shop/.agents/skills/tellfix/SKILL.md",
    ]);
    const named = withSkill();
    expect(await run(["skill", "install", "--project", "--agent", "antigravity"], named)).toBe(EXIT.usage);
  });

  it("prints the skill file as it is", async () => {
    const io = withSkill();
    expect(await run(["skill", "print"], io)).toBe(EXIT.ok);
    expect(io.stdout.join("\n")).toBe(SKILL.trimEnd());
  });

  it("rejects an agent it does not know, and says so when the file is missing", async () => {
    const unknown = withSkill();
    expect(await run(["skill", "install", "--agent", "notepad"], unknown)).toBe(EXIT.usage);
    expect(unknown.disk.size).toBe(1);

    const missing = fakeIo();
    expect(await run(["skill", "print"], missing)).toBe(EXIT.failure);
    expect(missing.stderr[0]).toContain("The skill file is missing");
  });
});
