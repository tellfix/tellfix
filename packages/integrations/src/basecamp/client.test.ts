import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import {
  BASECAMP_USER_AGENT,
  BasecampApiError,
  basecampErrorMessage,
  basecampList,
  basecampRequest,
  nextPage,
} from "./client.ts";

const opts = { token: "bc-token", accountId: "999" };

describe("basecampRequest", () => {
  it("calls the account's API with the token, JSON, and a User-Agent naming Tellfix with a contact URL", async () => {
    const fetch = fakeFetch({ status: 201, body: { id: 1 } });
    const res = await basecampRequest({
      ...opts,
      fetch,
      method: "POST",
      path: "/todolists/3/todos.json",
      body: { content: "Hi" },
    });
    expect(res.status).toBe(201);
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://3.basecampapi.com/999/todolists/3/todos.json");
    expect(call.headers.authorization).toBe("Bearer bc-token");
    expect(call.headers["user-agent"]).toBe(BASECAMP_USER_AGENT);
    expect(BASECAMP_USER_AGENT).toMatch(/^Tellfix \(https:\/\/\S+\)$/);
    expect(call.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(call.body).toEqual({ content: "Hi" });
  });

  it("sends bytes as they are, with their type and length", async () => {
    const fetch = fakeFetch({ status: 201, body: { attachable_sgid: "s" } });
    await basecampRequest({
      ...opts,
      fetch,
      method: "POST",
      path: "/attachments.json?name=a.png",
      body: new Uint8Array([1, 2, 3]),
      contentType: "image/png",
    });
    expect(fetch.calls[0]!.headers["content-type"]).toBe("image/png");
    expect(fetch.calls[0]!.headers["content-length"]).toBe("3");
    expect(fetch.calls[0]!.body).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("names no person in its User-Agent", () => {
    expect(BASECAMP_USER_AGENT).not.toContain("@");
  });

  it("throws a 502 BasecampApiError when Basecamp can't be reached or times out", async () => {
    const fetch = fakeFetch(new DOMException("The operation timed out.", "TimeoutError"));
    const err = await basecampRequest({ ...opts, fetch, method: "GET", path: "/projects.json" }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BasecampApiError);
    expect((err as BasecampApiError).status).toBe(502);
    expect((err as BasecampApiError).message).toContain("Basecamp could not be reached");
  });

  it("waits out a 429's short Retry-After and tries again, twice at most", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const busy = { status: 429, body: {}, headers: { "retry-after": "2" } };
    const fetch = fakeFetch(busy, { status: 200, body: [] });
    expect((await basecampRequest({ ...opts, fetch, sleep, method: "GET", path: "/projects.json" })).status).toBe(200);
    expect(waits).toEqual([2000]);

    const always = fakeFetch(busy, busy, busy);
    expect(
      (await basecampRequest({ ...opts, fetch: always, sleep, method: "GET", path: "/projects.json" })).status,
    ).toBe(429);
    expect(always.calls).toHaveLength(3);
  });

  it("doesn't wait out a long Retry-After", async () => {
    const fetch = fakeFetch({ status: 429, body: {}, headers: { "retry-after": "120" } });
    const res = await basecampRequest({ ...opts, fetch, sleep: async () => {}, method: "GET", path: "/projects.json" });
    expect(res.status).toBe(429);
    expect(fetch.calls).toHaveLength(1);
    expect(basecampErrorMessage(429, null)).toContain("rate limiting");
  });

  it("never sends the token to another host", async () => {
    const fetch = fakeFetch();
    await expect(
      basecampRequest({ ...opts, fetch, method: "GET", path: "https://evil.example/999/projects.json" }),
    ).rejects.toThrow(/Refusing/);
    await expect(
      basecampRequest({ ...opts, fetch, method: "GET", path: "https://3.basecampapi.com/1000/projects.json" }),
    ).rejects.toThrow(/Refusing/);
    expect(fetch.calls).toEqual([]);
  });
});

describe("basecampList", () => {
  it("follows the Link header's next page", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: [{ id: 1 }],
        headers: { link: '<https://3.basecampapi.com/999/projects.json?page=2>; rel="next"' },
      },
      { status: 200, body: [{ id: 2 }] },
    );
    expect(await basecampList("/projects.json", { ...opts, fetch })).toEqual([{ id: 1 }, { id: 2 }]);
    expect(fetch.calls[1]!.url).toBe("https://3.basecampapi.com/999/projects.json?page=2");
  });

  it("reads a Link header", () => {
    expect(nextPage(null)).toBeNull();
    expect(nextPage('<https://a/b?page=1>; rel="prev", <https://a/b?page=3>; rel="next"')).toBe("https://a/b?page=3");
  });
});
