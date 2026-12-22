import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import {
  WrikeApiError,
  formOf,
  idOf,
  isWrikeHost,
  wrikeApiBase,
  wrikeData,
  wrikeErrorMessage,
  wrikeRequest,
} from "./client.ts";

const apiBase = "https://app-eu.wrike.com/api/v4";

describe("Wrike API v4 identifiers", () => {
  it("preserves both old and new identifiers without parsing them", () => {
    for (const value of ["IEAAAAAQKQAB5FKW", "ABcDeFGH_i12", "a-b:c.d=e", "x".repeat(256)]) {
      expect(idOf(value)).toBe(value);
    }
  });

  it("rejects path segments, delimiters and out-of-range values", () => {
    for (const value of [null, 12, "", ".", "..", "a/b", "%2e", "a?x", "a#b", "a b", "x".repeat(257)]) {
      expect(idOf(value)).toBeUndefined();
    }
  });
});

describe("wrikeApiBase", () => {
  it("is the token's host, over HTTPS, for Wrike's data centres only", () => {
    expect(wrikeApiBase("www.wrike.com")).toBe("https://www.wrike.com/api/v4");
    expect(wrikeApiBase("app-eu.wrike.com")).toBe("https://app-eu.wrike.com/api/v4");
    expect(() => wrikeApiBase("evil.example")).toThrow();
    expect(() => wrikeApiBase("wrike.com.evil.example")).toThrow();
    expect(() => wrikeApiBase("www.wrike.com/x")).toThrow();
    expect(isWrikeHost("app-us2.wrike.com")).toBe(true);
    // Only its data centres: no other name under wrike.com, no port, no case games.
    expect(isWrikeHost("login.wrike.com")).toBe(false);
    expect(isWrikeHost("evil.app-eu.wrike.com")).toBe(false);
    expect(isWrikeHost("www.wrike.com:8443")).toBe(false);
    expect(isWrikeHost("WWW.wrike.com")).toBe(false);
    expect(() => wrikeApiBase("www.wrike.com@evil.example")).toThrow();
  });

  it("with a local fake, takes only the fake's own host, over its scheme", () => {
    expect(wrikeApiBase("localhost:8808", "http://localhost:8808")).toBe("http://localhost:8808/api/v4");
    expect(() => wrikeApiBase("www.wrike.com", "http://localhost:8808")).toThrow();
  });
});

describe("wrikeRequest", () => {
  it("sends the bearer token and a form, arrays as JSON", async () => {
    const fetch = fakeFetch({ status: 200, body: { kind: "tasks", data: [{ id: "T1" }] } });
    const data = await wrikeData({
      method: "POST",
      path: "/folders/F1/tasks",
      token: "tok",
      apiBase,
      form: { title: "A & B", ids: ["x"] },
      fetch,
    });
    expect(data).toEqual([{ id: "T1" }]);
    const call = fetch.calls[0]!;
    expect(call.url).toBe(`${apiBase}/folders/F1/tasks`);
    expect(call.headers.authorization).toBe("bearer tok");
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({ title: "A & B", ids: '["x"]' });
  });

  it("turns a fetch that fails or times out into a 502 WrikeApiError", async () => {
    const fetch = fakeFetch(new Error("The operation timed out"));
    const err = (await wrikeRequest({ method: "GET", path: "/spaces", token: "tok", apiBase, fetch }).catch(
      (e: unknown) => e,
    )) as WrikeApiError;
    expect(err).toBeInstanceOf(WrikeApiError);
    expect(err.status).toBe(502);
    expect(err.message).toBe("Wrike could not be reached: The operation timed out");
  });

  it("sends a file as the body with its name in X-File-Name", async () => {
    const fetch = fakeFetch({ status: 200, body: { kind: "attachments", data: [{ id: "A1" }] } });
    await wrikeRequest({
      method: "POST",
      path: "/tasks/T1/attachments",
      token: "tok",
      apiBase,
      file: { bytes: new Uint8Array([1, 2]), name: "shot one.png", contentType: "image/png" },
      fetch,
    });
    const call = fetch.calls[0]!;
    expect(call.headers["x-file-name"]).toBe("shot%20one.png");
    expect(call.headers["content-type"]).toBe("application/octet-stream");
    expect(call.body).toEqual(new Uint8Array([1, 2]));
  });

  it("waits out a 429, with or without Retry-After, then gives up", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const limited = {
      status: 429,
      body: {
        error: "too_many_requests",
        errorDescription: "IP or access token exceeded limit: 400 requests per minute",
      },
    };
    const fetch = fakeFetch({ ...limited, headers: { "retry-after": "3" } }, limited, limited);
    const res = await wrikeRequest({ method: "GET", path: "/spaces", token: "tok", apiBase, fetch, sleep });
    expect(res.status).toBe(429);
    expect(waits).toEqual([3000, 2000]);
    expect(fetch.calls).toHaveLength(3);
    // A long wait isn't waited.
    const long = fakeFetch({ ...limited, headers: { "retry-after": "120" } });
    expect(
      (await wrikeRequest({ method: "GET", path: "/spaces", token: "tok", apiBase, fetch: long, sleep })).status,
    ).toBe(429);
  });

  it("throws Wrike's own message, and its code", async () => {
    const fetch = fakeFetch({
      status: 401,
      body: { error: "not_authorized", errorDescription: "Access token is unknown or invalid" },
    });
    const err = (await wrikeData({ method: "GET", path: "/spaces", token: "tok", apiBase, fetch }).catch(
      (e: unknown) => e,
    )) as WrikeApiError;
    expect(err).toBeInstanceOf(WrikeApiError);
    expect(err.status).toBe(401);
    expect(err.code).toBe("not_authorized");
    expect(err.message).toBe("Wrike rejected the token (Access token is unknown or invalid)");
    expect(wrikeErrorMessage(404, null)).toBe("Not found in Wrike");
  });

  it("refuses a path that doesn't start at the API base", async () => {
    await expect(
      wrikeRequest({ method: "GET", path: "@evil.example/x", token: "tok", apiBase, fetch: fakeFetch() }),
    ).rejects.toThrow();
  });

  it("leaves undefined fields out of a form", () => {
    expect(formOf({ a: "1", b: undefined, c: true }).toString()).toBe("a=1&c=true");
  });
});
