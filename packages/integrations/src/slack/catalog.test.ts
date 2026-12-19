import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { slack } from "./catalog.ts";
import { SlackApiError } from "./client.ts";

const channel = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  is_channel: true,
  is_private: false,
  is_member: false,
  is_archived: false,
  ...extra,
});

const page = (channels: unknown[], next = "") => ({
  status: 200,
  body: { ok: true, channels, response_metadata: { next_cursor: next } },
});

describe("slack catalog", () => {
  it("lists public and private channels by name, across pages", async () => {
    const fetch = fakeFetch(
      page([channel("C2", "support"), channel("G1", "leads", { is_private: true, is_member: true })], "cur-2"),
      page([channel("C1", "bugs", { is_member: true })]),
    );
    const channels = await slack({ token: "xoxb-1", fetch }).channels();

    expect(channels).toEqual([
      { id: "C1", name: "bugs", private: false, member: true },
      { id: "G1", name: "leads", private: true, member: true },
      { id: "C2", name: "support", private: false, member: false },
    ]);
    const [first, second] = fetch.calls;
    expect(first!.url).toBe("https://slack.com/api/conversations.list");
    expect(first!.headers.authorization).toBe("Bearer xoxb-1");
    expect(Object.fromEntries(new URLSearchParams(first!.body as string))).toEqual({
      types: "public_channel,private_channel",
      exclude_archived: "true",
      limit: "200",
    });
    expect(new URLSearchParams(second!.body as string).get("cursor")).toBe("cur-2");
  });

  it("leaves out archived channels and rows that aren't channels", async () => {
    const fetch = fakeFetch(
      page([channel("C1", "old", { is_archived: true }), { id: "C2" }, null, channel("C3", "live")]),
    );
    expect(await slack({ token: "t", fetch }).channels()).toEqual([
      { id: "C3", name: "live", private: false, member: false },
    ]);
  });

  it("stops paging a Slack that never runs out", async () => {
    const pages = Array.from({ length: 20 }, (_, i) => page([channel(`C${i}`, `c${i}`)], "more"));
    const fetch = fakeFetch(...pages);
    const channels = await slack({ token: "t", fetch }).channels();
    expect(fetch.calls).toHaveLength(15);
    expect(channels).toHaveLength(15);
  });

  it("looks one channel up by id, archived or not", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { ok: true, channel: channel("C9", "retired", { is_archived: true, is_member: true }) },
    });
    expect(await slack({ token: "t", fetch }).channel("C9")).toEqual({
      id: "C9",
      name: "retired",
      private: false,
      member: true,
      archived: true,
    });
    expect(fetch.calls[0]!.url).toBe("https://slack.com/api/conversations.info");
    expect(fetch.calls[0]!.body).toBe("channel=C9");
  });

  it("throws a SlackApiError: a private channel the app isn't in is a 404, a dead token a 401", async () => {
    const refusing = (body: Record<string, unknown>) =>
      slack({ token: "t", fetch: fakeFetch({ status: 200, body: { ok: false, ...body } }) });

    await expect(refusing({ error: "channel_not_found" }).channel("G1")).rejects.toBeInstanceOf(SlackApiError);
    await expect(refusing({ error: "channel_not_found" }).channel("G1")).rejects.toMatchObject({
      status: 404,
      code: "channel_not_found",
    });
    await expect(refusing({ error: "invalid_auth" }).channel("G1")).rejects.toMatchObject({ status: 401 });
    await expect(refusing({ error: "missing_scope", needed: "groups:read" }).channels()).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining("groups:read"),
    });
  });
});
