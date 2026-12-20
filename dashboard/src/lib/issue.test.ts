import { describe, expect, it } from "vitest";
import type { CapturedMetadata, Issue, IssueSummary } from "@tellfix/shared";

import {
  environmentMeta,
  hasFailedDelivery,
  indexIssue,
  issueErrorCount,
  openableUrl,
  placeLine,
  issueTitle,
  matchesIssue,
  matchesSearch,
  narrowsSearch,
  newestFirst,
  pageLabel,
  importanceLabel,
  importSourceName,
  pagePath,
  shownFilters,
} from "./issue";

describe("shownFilters", () => {
  const issue = (overrides: Partial<Issue> & { id: string; projectId: string }): Issue => ({
    createdAt: "2026-07-24T10:00:00.000Z",
    status: "new",
    priority: "none",
    kind: "bug",
    metadata: meta(),
    ...overrides,
  });
  const issues = [
    issue({ id: "1", projectId: "p1", text: "save button dead", session: { key: "s" } }),
    issue({ id: "2", projectId: "p2", video: { key: "v", mime: "video/webm" } }),
    issue({ id: "3", projectId: "p2", metadata: meta({ consoleErrors: ["boom"] }) }),
  ];

  it("shows All, and the other pills only when they match something", () => {
    const keys = (list: Issue[]) => shownFilters(list).map((f) => f.key);
    expect(keys(issues)).toEqual(["all", "replay", "video", "errors"]);
    expect(keys([issue({ id: "4", projectId: "p1" })])).toEqual(["all"]);
  });

  it("has a Crashes pill for a list with a crash in it", () => {
    const crash = {
      kind: "crash" as const,
      at: 1,
      reason: "r",
      appVersion: "1",
      build: "2",
      stackHead: "",
      stackLines: 0,
      key: "k",
    };
    const withCrash = [...issues, issue({ id: "5", projectId: "p1", crash })];
    expect(shownFilters(withCrash).map((f) => f.key)).toContain("crash");
  });

  it("shows Failed delivery pill only when a report has a failed delivery and matches only those reports", () => {
    const sent = {
      id: "d1",
      issueId: "6",
      destinationId: "dest-1",
      provider: "slack" as const,
      status: "sent" as const,
      attempts: 1,
      createdAt: "2026-07-24T10:00:00.000Z",
      updatedAt: "2026-07-24T10:00:00.000Z",
    };
    const failed = {
      ...sent,
      id: "d2",
      issueId: "7",
      provider: "github" as const,
      status: "failed" as const,
      error: "403",
    };
    const pending = { ...sent, id: "d3", issueId: "8", provider: "linear" as const, status: "pending" as const };

    expect(hasFailedDelivery(issue({ id: "6", projectId: "p1" }))).toBe(false);
    expect(hasFailedDelivery(issue({ id: "6", projectId: "p1", deliveries: [sent, pending] }))).toBe(false);
    expect(hasFailedDelivery(issue({ id: "7", projectId: "p1", deliveries: [sent, failed] }))).toBe(true);
    // Its destination was removed since: nothing left to retry, so not flagged.
    const orphaned = { ...failed, destinationId: undefined };
    expect(hasFailedDelivery(issue({ id: "7", projectId: "p1", deliveries: [sent, orphaned] }))).toBe(false);

    expect(shownFilters(issues).map((f) => f.key)).not.toContain("failed_delivery");
    const withDeliveries = [
      ...issues,
      issue({ id: "6", projectId: "p1", deliveries: [sent] }),
      issue({ id: "7", projectId: "p1", deliveries: [sent, failed] }),
      issue({ id: "8", projectId: "p2", deliveries: [pending] }),
    ];
    const pill = shownFilters(withDeliveries).find((f) => f.key === "failed_delivery");
    expect(pill?.label).toBe("Failed delivery");
    expect(withDeliveries.filter((i) => pill?.match(i)).map((i) => i.id)).toEqual(["7"]);
  });

  it("reads consoleErrorCount and attachment flags from lean IssueSummary rows", () => {
    const summary: IssueSummary = {
      id: "s1",
      projectId: "p1",
      createdAt: "2026-07-24T10:00:00.000Z",
      status: "new",
      priority: "none",
      kind: "bug",
      text: "Checkout broken",
      session: true,
      audio: true,
      video: { url: "https://cdn.example.com/v.webm" },
      consoleErrorCount: 3,
      metadata: {
        url: "https://app.example.com/checkout",
        title: "Checkout",
        identity: { name: "Ada" },
      },
    };
    expect(issueErrorCount(summary)).toBe(3);
    expect(shownFilters([summary]).map((f) => f.key)).toEqual(["all", "replay", "video", "errors"]);
    expect(indexIssue(summary)).toMatchObject({
      title: "Checkout broken",
      path: "/checkout",
      reporter: "Ada",
    });
  });
});

describe("newestFirst", () => {
  it("sorts by createdAt descending without mutating the input", () => {
    const input = [
      { createdAt: "2026-07-01T10:00:00.000Z" },
      { createdAt: "2026-07-24T10:00:00.000Z" },
      { createdAt: "2026-07-05T10:00:00.000Z" },
    ];
    const sorted = newestFirst(input);
    expect(sorted.map((i) => i.createdAt.slice(8, 10))).toEqual(["24", "05", "01"]);
    expect(input[0]?.createdAt).toBe("2026-07-01T10:00:00.000Z");
  });
});

function meta(overrides: Partial<CapturedMetadata> = {}): CapturedMetadata {
  return {
    url: "https://app.example.com/billing",
    title: "Billing - Example",
    viewport: { width: 1280, height: 720 },
    devicePixelRatio: 2,
    userAgent: "test",
    language: "en-US",
    timezone: "UTC",
    consoleErrors: [],
    ...overrides,
  };
}

describe("issueTitle", () => {
  it("prefers the end-user's note", () => {
    expect(issueTitle({ text: "  The save button is dead  ", metadata: meta() })).toBe("The save button is dead");
  });

  it("names a wordless crash after the crash, and still prefers the note", () => {
    const crash = {
      kind: "anr" as const,
      at: 1,
      reason: "REASON_ANR",
      appVersion: "1",
      build: "2",
      stackHead: "",
      stackLines: 0,
      key: "k",
    };
    expect(issueTitle({ metadata: meta(), crash })).toBe("ANR: REASON_ANR");
    expect(issueTitle({ text: "it froze", metadata: meta(), crash })).toBe("it froze");
  });

  it("falls back to the document title when there is no note", () => {
    expect(issueTitle({ metadata: meta() })).toBe("Billing - Example");
  });

  it("falls back to the page label when the document title is empty", () => {
    expect(issueTitle({ metadata: meta({ title: "" }) })).toBe("app.example.com/billing");
  });

  it('renders "Untitled report" when nothing is available', () => {
    expect(issueTitle({ metadata: meta({ title: "", url: "" }) })).toBe("Untitled report");
  });
});

describe("pagePath", () => {
  it("returns just the path", () => {
    expect(pagePath("https://app.example.com/settings?tab=team")).toBe("/settings");
  });

  it("is empty for the root page", () => {
    expect(pagePath("https://app.example.com/")).toBe("");
  });

  it("is empty when unparseable", () => {
    expect(pagePath("not a url")).toBe("");
  });
});

describe("pageLabel", () => {
  it("strips scheme and keeps host + path", () => {
    expect(pageLabel("https://app.example.com/settings?tab=team")).toBe("app.example.com/settings");
  });

  it("drops the trailing slash for the root path", () => {
    expect(pageLabel("https://app.example.com/")).toBe("app.example.com");
  });

  it("returns the input when unparseable", () => {
    expect(pageLabel("not a url")).toBe("not a url");
  });
});

describe("narrowsSearch", () => {
  it("is true only when every word of the earlier search sits inside one of the later", () => {
    expect(narrowsSearch("", "anything")).toBe(true);
    expect(narrowsSearch("check", "checkout")).toBe(true);
    expect(narrowsSearch("check", "checkout error")).toBe(true);
    expect(narrowsSearch("Check ERR", "checkout error")).toBe(true);
    expect(narrowsSearch("checkout", "check")).toBe(false);
    expect(narrowsSearch("checkout", "")).toBe(false);
    expect(narrowsSearch("checkout error", "checkout")).toBe(false);
  });
});

describe("matchesIssue", () => {
  const issue = {
    text: "The save button is dead",
    metadata: meta({ identity: { email: "dana777@example.com" } }),
  };

  it("matches the note case-insensitively", () => {
    expect(matchesIssue(issue, "SAVE button")).toBe(true);
  });

  it("matches the page label", () => {
    expect(matchesIssue(issue, "example.com/billing")).toBe(true);
  });

  it("matches the reporter email", () => {
    expect(matchesIssue(issue, "dana777")).toBe(true);
  });

  it("matches the reporter's name and phone, and the app's own field values", () => {
    const fromClinic = {
      text: "Invoice total is wrong",
      metadata: meta({
        identity: { name: "Priya Shah", phone: "+1 555 201 8842" },
        fields: [{ label: "Clinic", value: "Acme Vet" }],
      }),
    };
    expect(matchesIssue(fromClinic, "priya")).toBe(true);
    expect(matchesIssue(fromClinic, "201 8842")).toBe(true);
    expect(matchesIssue(fromClinic, "acme vet")).toBe(true);
    expect(matchesIssue(fromClinic, "clinic")).toBe(false);
  });

  it("matches every word in any order, as the API searches", () => {
    expect(matchesIssue(issue, "dead save")).toBe(true);
    expect(matchesIssue(issue, "  save   DANA777 ")).toBe(true);
    expect(matchesIssue(issue, "save checkout")).toBe(false);
  });

  it("matches everything on an empty or whitespace query", () => {
    expect(matchesIssue(issue, "")).toBe(true);
    expect(matchesIssue(issue, "   ")).toBe(true);
  });

  it("rejects a query found nowhere", () => {
    expect(matchesIssue(issue, "checkout")).toBe(false);
  });

  it("survives a missing identity", () => {
    expect(matchesIssue({ metadata: meta() }, "billing")).toBe(true);
  });
});

describe("indexIssue", () => {
  it("precomputes title, path, and reporter matching display helpers", () => {
    const withNote = indexIssue({
      text: "  Save button dead  ",
      metadata: meta({
        url: "https://app.example.com/settings?tab=team",
        identity: { name: "  Priya Shah ", email: "priya@example.com", phone: "+1 555" },
      }),
    });
    expect(withNote.title).toBe("Save button dead");
    expect(withNote.path).toBe("/settings");
    expect(withNote.reporter).toBe("Priya Shah");

    const titleIsPage = indexIssue({
      text: "   ",
      metadata: meta({
        title: "",
        url: "https://app.example.com/settings",
        identity: { name: "   ", email: "  ada@example.com  " },
      }),
    });
    expect(titleIsPage.title).toBe("app.example.com/settings");
    expect(titleIsPage.path).toBe("");
    expect(titleIsPage.reporter).toBe("ada@example.com");

    const phoneOnly = indexIssue({
      metadata: meta({
        url: "https://app.example.com/",
        identity: { phone: " +1 555 201 8842 " },
      }),
    });
    expect(phoneOnly.path).toBe("");
    expect(phoneOnly.reporter).toBe("+1 555 201 8842");

    const unparseable = indexIssue({
      text: "Broken page",
      metadata: meta({ url: "not a url" }),
    });
    expect(unparseable.path).toBe("");
    expect(unparseable.reporter).toBe("");

    const nativeApp = indexIssue({
      text: "Pay does nothing",
      metadata: meta({
        url: "",
        title: "CheckoutViewController",
        platform: "ios",
        app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
        device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1" },
      }),
    });
    expect(nativeApp.title).toBe("Pay does nothing");
    expect(nativeApp.path).toBe("CheckoutViewController");

    const nativeAppWordless = indexIssue({
      metadata: meta({
        url: "",
        title: "CheckoutViewController",
        platform: "ios",
        app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
      }),
    });
    expect(nativeAppWordless.title).toBe("CheckoutViewController");
    expect(nativeAppWordless.path).toBe("");
  });

  it("matches matchesIssue exactly across notes, URLs, identities, and custom fields", () => {
    const samples: Array<Pick<Issue, "text" | "metadata">> = [
      {
        text: "The save button is dead",
        metadata: meta({
          url: "https://app.example.com/billing?plan=pro",
          identity: { email: "dana777@example.com" },
        }),
      },
      {
        text: "Invoice total is wrong",
        metadata: meta({
          url: "https://app.example.com/",
          identity: { name: "Priya Shah", phone: "+1 555 201 8842" },
          fields: [
            { label: "Clinic", value: "Acme Vet" },
            { label: "Region", value: "EU-West" },
          ],
        }),
      },
      {
        metadata: meta({
          title: "",
          url: "not a url",
          identity: undefined,
          fields: undefined,
        }),
      },
      {
        text: "   ",
        metadata: meta({
          title: "",
          url: "",
          identity: { name: "   ", email: "", phone: "" },
        }),
      },
      {
        text: "Crash on checkout",
        metadata: meta({
          url: "",
          title: "CheckoutViewController",
          platform: "ios",
          app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
          device: { manufacturer: "Apple", model: "iPhone16,2", osName: "iOS", osVersion: "18.1" },
        }),
      },
    ];

    const queries = [
      "",
      "   ",
      "SAVE button",
      "example.com/billing",
      "dana777",
      "priya",
      "201 8842",
      "acme vet",
      "eu-west",
      "clinic",
      "not a url",
      "untitled report",
      "checkout",
      "2.3.0",
      "iphone16",
      "com.acme.app",
      "apple",
    ];

    for (const sample of samples) {
      const indexed = indexIssue(sample);
      for (const query of queries) {
        expect(matchesSearch(indexed.searchHaystack, query)).toBe(matchesIssue(sample, query));
      }
    }
  });
});

describe("importanceLabel", () => {
  it("names each importance in the ticket's words", () => {
    expect(importanceLabel("nice")).toBe("Nice to have");
    expect(importanceLabel("important")).toBe("Important");
    expect(importanceLabel("critical")).toBe("Blocking them");
  });
});

describe("a report from a native app", () => {
  const app = meta({
    url: "",
    title: "CheckoutViewController",
    userAgent: "Tellfix-iOS/0.1.0 (iPhone16,2; iOS 18.1) com.acme.app/2.3.0 (45)",
    selector: "PayButton",
    platform: "ios",
    app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
    device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1", network: "wifi" },
    sdk: { name: "tellfix-ios", version: "0.1.0" },
  });

  it("shows the screen, app, device and network in Environment, and no viewport or user agent", () => {
    expect(environmentMeta(app)).toEqual([
      { label: "Screen", value: "CheckoutViewController" },
      { label: "App", value: "Acme 2.3.0 (45), com.acme.app" },
      { label: "Device", value: "iPhone16,2, iOS 18.1" },
      { label: "Network", value: "Wi-Fi" },
      { label: "Language", value: "en-US" },
      { label: "Timezone", value: "UTC" },
      { label: "Element", value: "PayButton" },
      { label: "SDK", value: "tellfix-ios 0.1.0" },
    ]);
    expect(environmentMeta({ ...app, url: "acme://checkout" })[1]).toEqual({ label: "Link", value: "acme://checkout" });
  });

  it("keeps a web report's Environment as it was", () => {
    expect(environmentMeta(meta()).map((row) => row.label)).toEqual([
      "URL",
      "Title",
      "Viewport",
      "Language",
      "Timezone",
      "User agent",
    ]);
    expect(environmentMeta(meta({ selector: "#pay" })).map((row) => row.label)).toContain("Selector");
  });

  it("names the marked element's React component on web and app reports", () => {
    const component = { stack: ["App", "PayButton"], source: { file: "src/Pay.tsx", line: 12 } };
    const row = { label: "Component", value: "App › PayButton (src/Pay.tsx:12)" };
    expect(environmentMeta(meta({ component }))).toContainEqual(row);
    expect(environmentMeta({ ...app, component })).toContainEqual(row);
  });

  it("opens only a valid http or https address, never a deep link, custom scheme, relative path, or unparseable string", () => {
    expect(openableUrl(app)).toBeNull();
    expect(openableUrl({ url: "acme://checkout" })).toBeNull();
    expect(openableUrl({ url: "custom-handler://example/test" })).toBeNull();
    expect(openableUrl({ url: "javascript:alert(1)" })).toBeNull();
    expect(openableUrl({ url: "  javascript:alert(1)  " })).toBeNull();
    expect(openableUrl({ url: "data:text/html,<script>alert(1)</script>" })).toBeNull();
    expect(openableUrl({ url: "/api/auth/signout" })).toBeNull();
    expect(openableUrl({ url: "//example.com/path" })).toBeNull();
    expect(openableUrl({ url: "http://" })).toBeNull();
    expect(openableUrl({ url: "not a url" })).toBeNull();
    expect(openableUrl({ url: "   " })).toBeNull();
    expect(openableUrl({ url: "http://acme.test/x" })).toBe("http://acme.test/x");
    expect(openableUrl({ url: "https://acme.test/x" })).toBe("https://acme.test/x");
    expect(openableUrl({ url: "  https://acme.test/x  " })).toBe("https://acme.test/x");
    expect(openableUrl({ url: "HTTPS://ACME.TEST/Case" })).toBe("https://acme.test/Case");
  });

  it("puts no empty path under a row, and names the screen when the title is the note", () => {
    expect(placeLine({ text: "Pay does nothing", metadata: app })).toBe("CheckoutViewController");
    expect(placeLine({ metadata: app })).toBe("");
    expect(placeLine({ text: "note", metadata: meta({ url: "" }) })).toBe("");
    expect(placeLine({ text: "note", metadata: meta() })).toBe("/billing");
    expect(placeLine({ metadata: meta({ title: "" }) })).toBe("");
  });

  it("titles a wordless report by its screen, then its app", () => {
    expect(issueTitle({ metadata: app })).toBe("CheckoutViewController");
    expect(issueTitle({ metadata: { ...app, title: "" } })).toBe("Acme");
  });

  it("is found by its app version, build and device", () => {
    expect(matchesIssue({ metadata: app }, "2.3.0")).toBe(true);
    expect(matchesIssue({ metadata: app }, "iphone16")).toBe(true);
    expect(matchesIssue({ metadata: app }, "com.acme.app")).toBe(true);
    expect(matchesIssue({ metadata: app }, "2.4.0")).toBe(false);
  });
});

describe("importSourceName", () => {
  it("names the tools people move from as they write them, and any other as sent", () => {
    expect(importSourceName("bugherd")).toBe("BugHerd");
    expect(importSourceName("markerio")).toBe("Marker.io");
    expect(importSourceName("jira")).toBe("jira");
  });
});
