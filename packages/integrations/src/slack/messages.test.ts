import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket } from "../ticket.ts";
import { parseSlackExternalId, postSlackThreadReply, slackMessages, updateSlackMessage } from "./messages.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-10-11T09:30:00.000Z",
  text: "Save does nothing",
  metadata: {
    url: "https://app.example.com/",
    title: "Example",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  links: { dashboard: "https://app.tellfix.app/i/1" },
};

const posted = { status: 200, body: { ok: true, channel: "C111", ts: "1733030000.000200" } };
const link = "https://acme.slack.com/archives/C111/p1733030000000200";
const permalink = { status: 200, body: { ok: true, channel: "C111", permalink: link } };

describe("slackMessages", () => {
  it("posts the rendered message to the channel and returns where it landed", async () => {
    const fetch = fakeFetch(posted, permalink);
    const dest = slackMessages({ channel: "C111", token: "xoxb-1", fetch });

    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("slack");
    expect(result).toEqual({ ok: true, externalId: "C111/1733030000.000200", url: link });
    const [post, lookup] = fetch.calls;
    expect(post!.url).toBe("https://slack.com/api/chat.postMessage");
    expect(post!.headers.authorization).toBe("Bearer xoxb-1");
    expect(post!.body).toMatchObject({
      channel: "C111",
      text: "Save does nothing",
      unfurl_links: false,
      unfurl_media: false,
    });
    // Slack reads @channel into `text` only when asked to.
    expect(post!.body).not.toHaveProperty("link_names");
    const { blocks } = post!.body as { blocks: Array<{ type: string }> };
    expect(blocks[0]).toEqual({ type: "header", text: { type: "plain_text", text: "Save does nothing" } });
    expect(JSON.stringify(blocks)).toContain("<https://app.tellfix.app/i/1|Open in Tellfix>");
    expect(lookup!.url).toBe("https://slack.com/api/chat.getPermalink");
    expect(lookup!.body).toBe("channel=C111&message_ts=1733030000.000200");
  });

  it("posts a feature request to featureChannel, falling back to channel", async () => {
    const feature: Ticket = { ...ticket, kind: "feature" };
    const fetch = fakeFetch(posted, permalink, posted, permalink, posted, permalink);
    const both = slackMessages({ channel: "C111", featureChannel: "C222", token: "t", fetch });
    await both.deliver(feature);
    await both.deliver(ticket);
    await slackMessages({ channel: "C111", token: "t", fetch }).deliver(feature);
    const empty = fakeFetch(posted, permalink);
    await slackMessages({ channel: "C111", featureChannel: "", token: "t", fetch: empty }).deliver(feature);
    expect(empty.calls[0]!.body).toMatchObject({ channel: "C111" });

    expect(fetch.calls[0]!.body).toMatchObject({ channel: "C222" });
    expect(fetch.calls[2]!.body).toMatchObject({ channel: "C111" });
    expect(fetch.calls[4]!.body).toMatchObject({ channel: "C111" });
  });

  it("posts again without the screenshot when Slack can't fetch it", async () => {
    const shot: Ticket = { ...ticket, links: { ...ticket.links, screenshot: "https://files.internal/shot" } };
    const refused = { status: 200, body: { ok: false, error: "invalid_blocks" } };
    const fetch = fakeFetch(refused, posted, permalink);

    const result = await slackMessages({ channel: "C111", token: "t", fetch }).deliver(shot);

    expect(result).toMatchObject({ ok: true, externalId: "C111/1733030000.000200" });
    const types = (i: number) =>
      (fetch.calls[i]!.body as { blocks: Array<{ type: string }> }).blocks.map((b) => b.type);
    expect(types(0)).toContain("image");
    expect(types(1)).not.toContain("image");

    // Without an image there is nothing to drop: the failure stands.
    const plain = fakeFetch(refused);
    expect(await slackMessages({ channel: "C111", token: "t", fetch: plain }).deliver(ticket)).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(plain.calls).toHaveLength(1);
  });

  it("calls the token function at send time, and sends to another Slack when told to", async () => {
    const fetch = fakeFetch(posted, permalink);
    let calls = 0;
    const dest = slackMessages({
      channel: "C111",
      token: () => {
        calls += 1;
        return "xoxb-fresh";
      },
      apiUrl: "http://localhost:8791/api",
      fetch,
    });
    expect(calls).toBe(0);
    await dest.deliver(ticket);
    expect(calls).toBe(1);
    expect(fetch.calls[0]!.url).toBe("http://localhost:8791/api/chat.postMessage");
    expect(fetch.calls[0]!.headers.authorization).toBe("Bearer xoxb-fresh");
  });

  it("still succeeds when the permalink can't be had: the message is already posted", async () => {
    const channelLink = "https://slack.com/app_redirect?channel=C111";
    const refused = fakeFetch(posted, { status: 200, body: { ok: false, error: "channel_not_found" } });
    expect(await slackMessages({ channel: "C111", token: "t", fetch: refused }).deliver(ticket)).toEqual({
      ok: true,
      externalId: "C111/1733030000.000200",
      url: channelLink,
    });

    const dropped = fakeFetch(posted, new Error("socket hang up"));
    expect(await slackMessages({ channel: "C111", token: "t", fetch: dropped }).deliver(ticket)).toMatchObject({
      ok: true,
      url: channelLink,
    });
  });

  it("returns Slack's refusal as data, a dead token as a 401", async () => {
    const refusal = async (error: string) =>
      slackMessages({
        channel: "C111",
        token: "t",
        fetch: fakeFetch({ status: 200, body: { ok: false, error } }),
      }).deliver(ticket);

    expect(await refusal("token_revoked")).toEqual({ ok: false, status: 401, error: "Slack rejected the token" });
    expect(await refusal("account_inactive")).toMatchObject({ ok: false, status: 401 });
    expect(await refusal("channel_not_found")).toMatchObject({ ok: false, status: 404 });
    expect(await refusal("is_archived")).toEqual({ ok: false, status: 410, error: "That Slack channel is archived" });
  });

  it("never throws: a network failure, an empty token and an odd body are results", async () => {
    const network = slackMessages({ channel: "C111", token: "t", fetch: fakeFetch(new Error("ECONNRESET")) });
    expect(await network.deliver(ticket)).toEqual({ ok: false, error: "ECONNRESET" });

    const noToken = fakeFetch();
    expect(await slackMessages({ channel: "C111", token: "", fetch: noToken }).deliver(ticket)).toEqual({
      ok: false,
      error: "token: empty token",
    });
    expect(noToken.calls).toHaveLength(0);

    const odd = slackMessages({ channel: "C111", token: "t", fetch: fakeFetch({ status: 200, body: { ok: true } }) });
    expect(await odd.deliver(ticket)).toEqual({ ok: false, error: "Slack returned an unexpected message body" });
  });

  it("waits out a short rate limit instead of failing the delivery", async () => {
    const fetch = fakeFetch(
      { status: 429, body: { ok: false, error: "ratelimited" }, headers: { "retry-after": "1" } },
      posted,
      permalink,
    );
    const result = await slackMessages({ channel: "C111", token: "t", fetch, sleep: async () => {} }).deliver(ticket);
    expect(result).toMatchObject({ ok: true, url: link });
  });

  it("includes interactive actions by default and omits them when interactiveActions is false", async () => {
    const withActions = fakeFetch(posted, permalink);
    await slackMessages({ channel: "C111", token: "t", fetch: withActions }).deliver(ticket);
    const blocksOn = (withActions.calls[0]!.body as { blocks: Array<{ type: string }> }).blocks;
    expect(blocksOn.some((b) => b.type === "actions")).toBe(true);

    const withoutActions = fakeFetch(posted, permalink);
    await slackMessages({ channel: "C111", token: "t", interactiveActions: false, fetch: withoutActions }).deliver(
      ticket,
    );
    const blocksOff = (withoutActions.calls[0]!.body as { blocks: Array<{ type: string }> }).blocks;
    expect(blocksOff.some((b) => b.type === "actions")).toBe(false);
    expect(JSON.stringify(blocksOff)).toContain("Status: New · Priority: None · Assignee: Unassigned");
  });
});

describe("parseSlackExternalId", () => {
  it("parses <channel>/<ts> and rejects invalid values", () => {
    expect(parseSlackExternalId("C111/1733030000.000200")).toEqual({ channel: "C111", ts: "1733030000.000200" });
    expect(parseSlackExternalId(null)).toBeNull();
    expect(parseSlackExternalId("")).toBeNull();
    expect(parseSlackExternalId("C111")).toBeNull();
    expect(parseSlackExternalId("/123")).toBeNull();
    expect(parseSlackExternalId("C111/")).toBeNull();
    expect(parseSlackExternalId("C111/123/456")).toBeNull();
  });
});

describe("updateSlackMessage", () => {
  it("calls chat.update and retries without image blocks on invalid_blocks", async () => {
    const fetch = fakeFetch({ status: 200, body: { ok: false, error: "invalid_blocks" } }, posted);
    const res = await updateSlackMessage({
      channel: "C111",
      ts: "1733030000.000200",
      text: "Updated",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Updated" } },
        { type: "image", image_url: "https://files.internal/shot", alt_text: "Shot" },
      ],
      token: "xoxb-1",
      fetch,
    });
    expect(res).toEqual({ ok: true });
    expect(fetch.calls).toHaveLength(2);
    expect(fetch.calls[0]!.url).toBe("https://slack.com/api/chat.update");
    expect((fetch.calls[1]!.body as { blocks: Array<{ type: string }> }).blocks.map((b) => b.type)).toEqual(["header"]);
  });
});

describe("postSlackThreadReply", () => {
  it("posts an escaped verbatim thread reply with thread_ts", async () => {
    const fetch = fakeFetch(posted);
    const res = await postSlackThreadReply({
      channel: "C111",
      threadTs: "1733030000.000200",
      text: "Maya commented: ping <!channel> & <@U1>",
      token: "xoxb-1",
      fetch,
    });
    expect(res).toEqual({ ok: true });
    expect(fetch.calls[0]!.url).toBe("https://slack.com/api/chat.postMessage");
    expect(fetch.calls[0]!.body).toEqual({
      channel: "C111",
      thread_ts: "1733030000.000200",
      text: "Maya commented: ping &lt;!channel&gt; &amp; &lt;@U1&gt;",
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "Maya commented: ping &lt;!channel&gt; &amp; &lt;@U1&gt;",
            verbatim: true,
          },
        },
      ],
      unfurl_links: false,
      unfurl_media: false,
    });
  });
});
