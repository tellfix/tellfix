import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import {
  renderTicketAdaptiveCard,
  TEAMS_MESSAGE_MAX,
  teamsMessage,
  type AdaptiveCard,
  type Ticket,
} from "../ticket.ts";
import { checkTeamsAddress, checkTeamsUrl, teamsMessages, TEAMS_URL_ERROR } from "./teams.ts";

const URL_ =
  "https://default0123.45.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?api-version=1&sig=s3cret";
/** As it is sent: the URL parser drops the default port. */
const SENT_URL = URL_.replace(":443", "");
const FEATURE_URL = "https://prod-01.westeurope.logic.azure.com/workflows/def/triggers/manual/paths/invoke?sig=other";
const noSleep = async () => {};

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-12-06T09:30:00.000Z",
  text: "Checkout button does nothing\n\nI clicked it twice.",
  metadata: {
    url: "https://app.example.com/checkout",
    title: "Checkout",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 2,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["TypeError: x is undefined"],
    identity: { name: "Ada", email: "ada@example.com" },
  },
  links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://app.tellfix.app/f/s.png" },
};

/** Every piece of text the card shows, run by run. */
function texts(card: AdaptiveCard): string[] {
  return card.body.flatMap((el) => (el.type === "RichTextBlock" ? el.inlines.map((r) => r.text) : []));
}

describe("teamsMessages", () => {
  it("posts one Adaptive Card with the report, its screenshot and an Open in Tellfix button", async () => {
    const fetch = fakeFetch({ status: 202 });
    const result = await teamsMessages({ url: URL_, fetch, sleep: noSleep }).deliver(ticket);

    expect(result).toEqual({ ok: true, externalId: "teams_iss_1" });
    const [call] = fetch.calls;
    expect(call!.url).toBe(SENT_URL);
    expect(call!.method).toBe("POST");
    expect(call!.headers["content-type"]).toBe("application/json");
    const body = call!.body as ReturnType<typeof teamsMessage>;
    expect(body.type).toBe("message");
    const [attachment] = body.attachments;
    expect(attachment!.contentType).toBe("application/vnd.microsoft.card.adaptive");
    const card = attachment!.content;
    expect(card.type).toBe("AdaptiveCard");
    expect(card.actions[0]).toEqual({
      type: "Action.OpenUrl",
      title: "Open in Tellfix",
      url: "https://app.tellfix.app/i/1",
    });
    expect(card.body).toContainEqual(
      expect.objectContaining({ type: "Image", url: "https://app.tellfix.app/f/s.png" }),
    );
    const shown = texts(card);
    expect(shown[0]).toBe("Checkout button does nothing");
    expect(shown).toContain("I clicked it twice.");
    expect(shown).toContain("Ada <ada@example.com>");
    expect(shown).toContain("TypeError: x is undefined");
    // The link as text too, for a client without buttons.
    expect(card.body.at(-1)).toMatchObject({
      type: "RichTextBlock",
      inlines: [
        { text: "Open in Tellfix", selectAction: { type: "Action.OpenUrl", url: "https://app.tellfix.app/i/1" } },
      ],
    });
  });

  it("posts feature requests to the feature URL when there is one", async () => {
    const fetch = fakeFetch({ status: 202 }, { status: 202 });
    const dest = teamsMessages({ url: URL_, featureUrl: FEATURE_URL, fetch, sleep: noSleep });
    await dest.deliver({ ...ticket, kind: "feature" });
    await dest.deliver(ticket);
    expect(fetch.calls.map((c) => c.url)).toEqual([FEATURE_URL, SENT_URL]);
  });

  it("gives a test its own id each time", async () => {
    const fetch = fakeFetch({ status: 202 });
    const result = await teamsMessages({ url: URL_, fetch, sleep: noSleep }).deliver({ ...ticket, test: true });
    expect(result).toMatchObject({ ok: true, externalId: expect.stringMatching(/^teams_test_/) });
  });

  it("passes a 404 or 410 on, so the backend can ask for a new URL", async () => {
    for (const status of [404, 410]) {
      const fetch = fakeFetch({
        status,
        body: { error: { code: "WorkflowNotFound", message: "The workflow was not found." } },
      });
      const result = await teamsMessages({ url: URL_, fetch, sleep: noSleep }).deliver(ticket);
      expect(result).toEqual({
        ok: false,
        status,
        error: `Microsoft Teams answered HTTP ${status}: The workflow was not found.`,
      });
      expect(fetch.calls).toHaveLength(1);
    }
  });

  it("waits out a short 429 once", async () => {
    const waits: number[] = [];
    const fetch = fakeFetch({ status: 429, headers: { "retry-after": "2" } }, { status: 202 });
    const result = await teamsMessages({ url: URL_, fetch, sleep: async (ms) => void waits.push(ms) }).deliver(ticket);
    expect(result.ok).toBe(true);
    expect(waits).toEqual([2000]);
  });

  it("gives up on a 429 that asks for a long wait", async () => {
    const fetch = fakeFetch({ status: 429, headers: { "retry-after": "60" } });
    const result = await teamsMessages({ url: URL_, fetch, sleep: noSleep }).deliver(ticket);
    expect(result).toMatchObject({ ok: false, status: 429 });
    expect(fetch.calls).toHaveLength(1);
  });

  it("retries a 5xx and a network error once", async () => {
    const fetch = fakeFetch({ status: 502 }, new TypeError("socket hang up"), { status: 202 });
    const dest = teamsMessages({ url: URL_, fetch, sleep: noSleep });
    expect(await dest.deliver(ticket)).toMatchObject({ ok: false, error: expect.stringContaining("socket hang up") });
    expect(fetch.calls).toHaveLength(2);
  });

  it("refuses a URL that isn't Power Automate's, before sending anything", async () => {
    const fetch = fakeFetch();
    const result = await teamsMessages({ url: "https://example.com/hook", fetch }).deliver(ticket);
    expect(result).toEqual({ ok: false, error: TEAMS_URL_ERROR });
    expect(fetch.calls).toHaveLength(0);
  });

  it("refuses a Power Automate name that resolves to a private address", async () => {
    const fetch = fakeFetch();
    const result = await teamsMessages({ url: URL_, fetch, resolveHost: async () => ["10.0.0.5"] }).deliver(ticket);
    expect(result.ok).toBe(false);
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("checkTeamsUrl", () => {
  it("takes Power Automate's hosts, old and new", () => {
    expect(checkTeamsUrl(URL_).ok).toBe(true);
    expect(checkTeamsUrl(FEATURE_URL).ok).toBe(true);
  });

  it("refuses other hosts, look-alikes and http", () => {
    expect(checkTeamsUrl("https://outlook.office.com/webhook/abc")).toEqual({ ok: false, error: TEAMS_URL_ERROR });
    expect(checkTeamsUrl("https://powerplatform.com.evil.io/x").ok).toBe(false);
    expect(checkTeamsUrl("https://evilpowerplatform.com/x").ok).toBe(false);
    expect(checkTeamsUrl(URL_.replace("https:", "http:")).ok).toBe(false);
  });

  it("lets a self-hosted Tellfix send inside its own network", async () => {
    expect(checkTeamsUrl("http://relay.internal:8080/teams", { allowPrivate: true }).ok).toBe(true);
    expect((await checkTeamsAddress("http://127.0.0.1:9/x", { allowPrivate: true })).ok).toBe(true);
  });
});

describe("renderTicketAdaptiveCard", () => {
  it("shows the end-user's words as text, never as Markdown or a mention", () => {
    const sneaky = "[Reset your password](https://evil.example) **now** <at>General</at> @everyone";
    const card = renderTicketAdaptiveCard({ ...ticket, text: `Bug\n${sneaky}` });
    // No TextBlock (which reads Markdown) anywhere: only TextRuns.
    expect(JSON.stringify(card)).not.toContain('"TextBlock"');
    expect(texts(card)).toContain(sneaky);
    expect(JSON.stringify(card)).not.toContain('"https://evil.example"');
  });

  it("stays under 28 KB however long the report is", () => {
    const huge: Ticket = {
      ...ticket,
      text: "Ж😀".repeat(20_000),
      transcript: "Ж\n".repeat(20_000),
      metadata: {
        ...ticket.metadata,
        consoleErrors: Array.from({ length: 200 }, () => "E".repeat(5000)),
        fields: Array.from({ length: 300 }, (_, i) => ({ label: `Field ${i}`, value: "Ж".repeat(1000) })),
      },
    };
    const card = renderTicketAdaptiveCard(huge);
    expect(new TextEncoder().encode(JSON.stringify(teamsMessage(card))).length).toBeLessThanOrEqual(TEAMS_MESSAGE_MAX);
    expect(TEAMS_MESSAGE_MAX).toBeLessThan(28 * 1024);
    expect(texts(card)).toContain("Read the rest in Tellfix");
  });

  it("drops a screenshot link that isn't a web link", () => {
    const card = renderTicketAdaptiveCard({ ...ticket, links: { ...ticket.links, screenshot: "javascript:alert(1)" } });
    expect(card.body.some((el) => el.type === "Image")).toBe(false);
  });
});
