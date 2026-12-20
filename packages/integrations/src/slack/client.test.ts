import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { SlackApiError, slackCall, slackRequest } from "./client.ts";

const authorization = "Bearer xoxb-1";

describe("slackRequest", () => {
  it("posts JSON to the method with the token in the header, never the body", async () => {
    const fetch = fakeFetch({ status: 200, body: { ok: true, ts: "1.2" } });
    const res = await slackRequest({ method: "chat.postMessage", authorization, json: { channel: "C1" }, fetch });

    expect(res).toEqual({ ok: true, body: { ok: true, ts: "1.2" } });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://slack.com/api/chat.postMessage");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe("Bearer xoxb-1");
    expect(call.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(call.body).toEqual({ channel: "C1" });
    expect(JSON.stringify(call)).not.toContain("token=");
  });

  it("sends a form when there is no JSON, to another Slack when told to", async () => {
    const fetch = fakeFetch({ status: 200, body: { ok: true } });
    await slackRequest({
      method: "conversations.info",
      authorization,
      form: { channel: "C1" },
      apiUrl: "http://localhost:8791/api",
      fetch,
    });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("http://localhost:8791/api/conversations.info");
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(call.body).toBe("channel=C1");
  });

  it.each([
    ["invalid_auth", 401],
    ["not_authed", 401],
    ["token_revoked", 401],
    ["token_expired", 401],
    ["account_inactive", 401],
    ["missing_scope", 403],
    ["not_in_channel", 403],
    ["restricted_action", 403],
    ["channel_not_found", 404],
    ["is_archived", 410],
    ["ratelimited", 429],
    ["invalid_blocks", 400],
  ])("reads %s in a 200 as a %i", async (code, status) => {
    const res = await slackRequest({
      method: "chat.postMessage",
      authorization,
      json: {},
      fetch: fakeFetch({ status: 200, body: { ok: false, error: code } }),
    });
    expect(res).toMatchObject({ ok: false, status, code });
  });

  it("calls Slack's own trouble a 503, worth trying again", async () => {
    for (const code of ["internal_error", "fatal_error", "service_unavailable", "request_timeout"]) {
      const res = await slackRequest({
        method: "chat.postMessage",
        authorization,
        json: {},
        fetch: fakeFetch({ status: 200, body: { ok: false, error: code } }),
      });
      expect(res).toMatchObject({ ok: false, status: 503, code });
    }
  });

  it("says what to do about the errors a person can fix", async () => {
    const error = async (body: Record<string, unknown>) => {
      const res = await slackRequest({
        method: "chat.postMessage",
        authorization,
        json: {},
        fetch: fakeFetch({ status: 200, body: { ok: false, ...body } }),
      });
      return res.ok ? "" : res.error;
    };
    expect(await error({ error: "token_revoked" })).toBe("Slack rejected the token");
    expect(await error({ error: "channel_not_found" })).toContain("hasn't been invited");
    expect(await error({ error: "not_in_channel" })).toContain("Invite it");
    expect(await error({ error: "is_archived" })).toBe("That Slack channel is archived");
    expect(await error({ error: "missing_scope", needed: "chat:write.public" })).toBe(
      "The Slack app is missing a permission (chat:write.public). Connect Slack again to grant it.",
    );
    expect(await error({ error: "something_new" })).toBe("Slack responded something_new");
  });

  it("keeps the HTTP status of a failure that isn't Slack's JSON", async () => {
    const res = await slackRequest({
      method: "chat.postMessage",
      authorization,
      json: {},
      fetch: fakeFetch({ status: 503, body: "upstream connect error" }),
    });
    expect(res).toMatchObject({ ok: false, status: 503, code: "http_503", error: "Slack responded http_503" });
  });

  it("waits out a short rate limit once, then sends again", async () => {
    const fetch = fakeFetch(
      { status: 429, body: { ok: false, error: "ratelimited" }, headers: { "retry-after": "2" } },
      { status: 200, body: { ok: true } },
    );
    const waits: number[] = [];
    const res = await slackRequest({
      method: "chat.postMessage",
      authorization,
      json: {},
      fetch,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(res.ok).toBe(true);
    expect(waits).toEqual([2000]);
    expect(fetch.calls).toHaveLength(2);
  });

  it("doesn't wait out a second rate limit, a long one, or one with no Retry-After", async () => {
    const limited = (retryAfter?: string) => ({
      status: 429,
      body: { ok: false, error: "ratelimited" },
      ...(retryAfter && { headers: { "retry-after": retryAfter } }),
    });
    const run = async (...queue: Array<ReturnType<typeof limited>>) => {
      const fetch = fakeFetch(...queue);
      const res = await slackRequest({ method: "m", authorization, json: {}, fetch, sleep: async () => {} });
      return { res, calls: fetch.calls.length };
    };

    const twice = await run(limited("1"), limited("1"));
    expect(twice.res).toMatchObject({
      ok: false,
      status: 429,
      error: "Slack is rate limiting requests; try again later",
    });
    expect(twice.calls).toBe(2);
    expect((await run(limited("60"))).calls).toBe(1);
    expect((await run(limited())).calls).toBe(1);
  });

  it("throws when fetch itself fails", async () => {
    await expect(
      slackRequest({ method: "m", authorization, json: {}, fetch: fakeFetch(new Error("socket hang up")) }),
    ).rejects.toThrow("socket hang up");
  });
});

describe("slackCall", () => {
  it("returns the body, or throws a SlackApiError with Slack's code", async () => {
    const ok = fakeFetch({ status: 200, body: { ok: true, channel: { id: "C1" } } });
    expect(await slackCall({ method: "conversations.info", authorization, form: {}, fetch: ok })).toEqual({
      ok: true,
      channel: { id: "C1" },
    });

    const refused = fakeFetch({ status: 200, body: { ok: false, error: "channel_not_found" } });
    const err = await slackCall({ method: "conversations.info", authorization, form: {}, fetch: refused }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SlackApiError);
    expect(err).toMatchObject({ status: 404, code: "channel_not_found" });
  });

  it("throws a SlackApiError when Slack can't be reached or doesn't answer in time", async () => {
    const call = (thrown: Error) =>
      slackCall({ method: "conversations.list", authorization, form: {}, fetch: fakeFetch(thrown) }).catch(
        (e: unknown) => e,
      );
    const down = await call(new TypeError("fetch failed"));
    expect(down).toBeInstanceOf(SlackApiError);
    expect(down).toMatchObject({ status: 502, code: "unreachable" });
    const slow = await call(new DOMException("The operation timed out.", "TimeoutError"));
    expect(slow).toBeInstanceOf(SlackApiError);
    expect(slow).toMatchObject({ status: 504, code: "timeout" });
  });
});
