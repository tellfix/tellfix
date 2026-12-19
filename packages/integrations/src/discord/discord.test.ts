import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { DISCORD_EMBED_TOTAL_MAX, renderTicketDiscordEmbed, type DiscordEmbed, type Ticket } from "../ticket.ts";
import { checkDiscordUrl, discordMessages, discordWebhookInfo, DISCORD_URL_ERROR } from "./discord.ts";

const URL_ = "https://discord.com/api/webhooks/123456789/tok-EN_abc";
const FEATURE_URL = "https://discord.com/api/webhooks/987654321/other";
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

const message = { id: "1111", channel_id: "2222" };

interface Sent {
  username: string;
  embeds: DiscordEmbed[];
  allowed_mentions: { parse: string[] };
  thread_name?: string;
}

/** Everything an embed says, as one string. */
function said(e: DiscordEmbed): string {
  return [e.title, e.description ?? "", ...e.fields.flatMap((f) => [f.name, f.value]), e.footer.text].join("\n");
}

function embedSize(e: DiscordEmbed): number {
  return (
    e.title.length +
    (e.description ?? "").length +
    e.footer.text.length +
    e.fields.reduce((n, f) => n + f.name.length + f.value.length, 0)
  );
}

describe("discordMessages", () => {
  it("posts one embed as Tellfix, pings nobody, and links to the message", async () => {
    const fetch = fakeFetch({ status: 200, body: message });
    const result = await discordMessages({ url: URL_, guildId: "3333", fetch, sleep: noSleep }).deliver(ticket);

    expect(result).toEqual({ ok: true, externalId: "1111", url: "https://discord.com/channels/3333/2222/1111" });
    const [call] = fetch.calls;
    expect(call!.url).toBe(`${URL_}?wait=true`);
    const body = call!.body as Sent;
    expect(body.username).toBe("Tellfix");
    expect(body.allowed_mentions).toEqual({ parse: [] });
    const [embed] = body.embeds;
    expect(embed!.title).toBe("Checkout button does nothing");
    expect(embed!.url).toBe("https://app.tellfix.app/i/1");
    expect(embed!.image).toEqual({ url: "https://app.tellfix.app/f/s.png" });
    expect(embed!.description).toContain("I clicked it twice.");
    expect(embed!.fields).toContainEqual({
      name: "Page",
      value: "[Checkout](https://app.example.com/checkout)",
      inline: true,
    });
    expect(embed!.fields).toContainEqual(expect.objectContaining({ name: "User", value: "Ada \\<ada@example.com\\>" }));
    expect(embed!.fields).toContainEqual(
      expect.objectContaining({ name: "1 console error", value: expect.stringContaining("TypeError") }),
    );
    expect(embed!.fields.at(-1)).toEqual({ name: "Links", value: "[Open in Tellfix](https://app.tellfix.app/i/1)" });
  });

  it("has no link without the server's id", async () => {
    const fetch = fakeFetch({ status: 200, body: message });
    expect(await discordMessages({ url: URL_, fetch }).deliver(ticket)).toEqual({ ok: true, externalId: "1111" });
  });

  it("posts feature requests to the feature webhook, linked in its own server", async () => {
    const fetch = fakeFetch({ status: 200, body: message });
    const dest = discordMessages({ url: URL_, guildId: "3333", feature: { url: FEATURE_URL, guildId: "4444" }, fetch });
    const result = await dest.deliver({ ...ticket, kind: "feature" });
    expect(fetch.calls[0]!.url).toBe(`${FEATURE_URL}?wait=true`);
    expect(result).toMatchObject({ url: "https://discord.com/channels/4444/2222/1111" });
  });

  it("keeps a thread_id the URL already has", async () => {
    const fetch = fakeFetch({ status: 200, body: message });
    await discordMessages({ url: `${URL_}?thread_id=55`, fetch }).deliver(ticket);
    expect(fetch.calls[0]!.url).toBe(`${URL_}?thread_id=55&wait=true`);
  });

  it("starts a post named after the report in a forum channel", async () => {
    const fetch = fakeFetch(
      {
        status: 400,
        body: { code: 220001, message: "Webhooks posted to forum channels must have a thread_name or thread_id" },
      },
      { status: 200, body: message },
    );
    const result = await discordMessages({ url: URL_, fetch, sleep: noSleep }).deliver({
      ...ticket,
      text: "Save *fails*",
    });
    expect(result.ok).toBe(true);
    expect((fetch.calls[0]!.body as Sent).thread_name).toBeUndefined();
    expect((fetch.calls[1]!.body as Sent).thread_name).toBe("Save *fails*");
  });

  it("passes a deleted webhook's 404 on, so the backend can ask for a new URL", async () => {
    const fetch = fakeFetch({ status: 404, body: { message: "Unknown Webhook", code: 10015 } });
    const result = await discordMessages({ url: URL_, fetch, sleep: noSleep }).deliver(ticket);
    expect(result).toEqual({ ok: false, status: 404, error: "Discord answered HTTP 404: Unknown Webhook" });
  });

  it("waits out a short 429 by its retry_after", async () => {
    const waits: number[] = [];
    const fetch = fakeFetch(
      { status: 429, body: { message: "You are being rate limited.", retry_after: 0.4 } },
      { status: 200, body: message },
    );
    const result = await discordMessages({ url: URL_, fetch, sleep: async (ms) => void waits.push(ms) }).deliver(
      ticket,
    );
    expect(result.ok).toBe(true);
    expect(waits).toEqual([400]);
  });

  it("refuses a URL that isn't a Discord webhook, before sending anything", async () => {
    const fetch = fakeFetch();
    expect(await discordMessages({ url: "https://example.com/api/webhooks/1/x", fetch }).deliver(ticket)).toEqual({
      ok: false,
      error: DISCORD_URL_ERROR,
    });
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("checkDiscordUrl", () => {
  it("takes a webhook URL on discord.com or discordapp.com, versioned or not", () => {
    for (const url of [
      URL_,
      "https://discordapp.com/api/webhooks/1/abc",
      "https://ptb.discord.com/api/v10/webhooks/1/abc/",
    ]) {
      expect(checkDiscordUrl(url).ok).toBe(true);
    }
  });

  it("refuses other paths and hosts", () => {
    for (const url of [
      "https://discord.com/channels/1/2",
      "https://discord.com/api/webhooks/abc/def",
      "https://discord.com.evil.io/api/webhooks/1/abc",
      "https://example.com/api/webhooks/1/abc",
    ]) {
      expect(checkDiscordUrl(url)).toEqual({ ok: false, error: DISCORD_URL_ERROR });
    }
  });
});

describe("discordWebhookInfo", () => {
  it("reads the webhook's name, server and channel", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { id: "1", name: "Bugs", guild_id: "3333", channel_id: "2222", token: "t" },
    });
    expect(await discordWebhookInfo(URL_, { fetch })).toEqual({
      ok: true,
      webhook: { id: "1", name: "Bugs", guildId: "3333", channelId: "2222" },
    });
    expect(fetch.calls[0]!.method).toBe("GET");
  });

  it("says when Discord doesn't know it", async () => {
    const fetch = fakeFetch({ status: 404, body: { message: "Unknown Webhook", code: 10015 } });
    expect(await discordWebhookInfo(URL_, { fetch })).toMatchObject({ ok: false, gone: true });
  });
});

describe("renderTicketDiscordEmbed", () => {
  it("escapes the end-user's Markdown, links and mentions", () => {
    const embed = renderTicketDiscordEmbed({
      ...ticket,
      text: "Hi\n# Big\n[Reset password](https://evil.example) **now** <@123> ||spoiler|| `code`",
    });
    expect(embed.description).toBe(
      "Hi\n\\# Big\n\\[Reset password\\](https://evil.example) \\*\\*now\\*\\* \\<@123\\> \\|\\|spoiler\\|\\| \\`code\\`",
    );
  });

  it("keeps within Discord's limits on a long report", () => {
    const embed = renderTicketDiscordEmbed({
      ...ticket,
      text: `${"a".repeat(80)}\n${"word ".repeat(3000)}`,
      transcript: "said ".repeat(3000),
      metadata: {
        ...ticket.metadata,
        consoleErrors: Array.from({ length: 100 }, (_, i) => `Error ${i}: ${"x".repeat(400)}`),
        fields: Array.from({ length: 40 }, (_, i) => ({ label: `Field ${i}`.repeat(40), value: "v".repeat(2000) })),
      },
    });
    expect(embed.title.length).toBeLessThanOrEqual(256);
    expect(embed.description!.length).toBeLessThanOrEqual(4096);
    expect(embed.fields.length).toBeLessThanOrEqual(25);
    for (const f of embed.fields) {
      expect(f.name.length).toBeLessThanOrEqual(256);
      expect(f.value.length).toBeLessThanOrEqual(1024);
    }
    expect(embedSize(embed)).toBeLessThanOrEqual(DISCORD_EMBED_TOTAL_MAX);
    expect(embed.description).toContain("[Read the rest in Tellfix](https://app.tellfix.app/i/1)");
    expect(embed.fields.at(-1)!.name).toBe("Links");
  });

  it("colours a feature request apart from a bug", () => {
    expect(renderTicketDiscordEmbed({ ...ticket, kind: "feature" }).color).not.toBe(
      renderTicketDiscordEmbed(ticket).color,
    );
    expect(said(renderTicketDiscordEmbed({ ...ticket, kind: "feature" }))).toContain("Feature request");
  });
});
