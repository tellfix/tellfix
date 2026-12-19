import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { TeamworkApiError, idOf, retryWait, teamworkApiBase, teamworkErrorMessage, teamworkJson, teamworkRequest } from "./client.ts";

const apiBase = "https://acme.teamwork.com";

describe("teamworkApiBase", () => {
  it("takes the installation's origin over HTTPS: Teamwork's own hosts, EU, and custom domains", () => {
    expect(teamworkApiBase("https://acme.teamwork.com/")).toBe("https://acme.teamwork.com");
    expect(teamworkApiBase("https://acme.eu.teamwork.com/")).toBe("https://acme.eu.teamwork.com");
    expect(teamworkApiBase("https://projects.acme.example")).toBe("https://projects.acme.example");
  });
  it("refuses anything a token shouldn't go to", () => {
    for (const bad of [
      "http://acme.teamwork.com/",
      "https://127.0.0.1/",
      "https://[::1]/",
      "https://localhost/",
      "https://intranet/",
      "https://api.internal/",
      "https://user:pw@acme.teamwork.com/",
      "https://acme.teamwork.com/x/",
      "https://acme.teamwork.com/?a=1",
      "not a url",
    ]) {
      expect(() => teamworkApiBase(bad), bad).toThrow();
    }
  });
  it("with a local fake, takes only the fake's own origin", () => {
    expect(teamworkApiBase("http://localhost:8807/", "http://localhost:8807")).toBe("http://localhost:8807");
    expect(() => teamworkApiBase("https://acme.teamwork.com/", "http://localhost:8807")).toThrow();
  });
});

describe("teamworkRequest", () => {
  it("sends the bearer token and JSON, to the site", async () => {
    const fetch = fakeFetch({ status: 201, body: { task: { id: 7 } } });
    const body = await teamworkJson({ method: "POST", path: "/projects/api/v3/tasklists/3/tasks.json", token: "tok", apiBase, json: { task: { name: "A" } }, fetch });
    expect(body).toEqual({ task: { id: 7 } });
    const call = fetch.calls[0]!;
    expect(call.url).toBe(`${apiBase}/projects/api/v3/tasklists/3/tasks.json`);
    expect(call.headers.authorization).toBe("Bearer tok");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.body).toEqual({ task: { name: "A" } });
  });
  it("waits out a 429 when the wait is short, then gives up", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    const limited = { status: 429, body: { MESSAGE: "You have exceeded your rate limit" } };
    const fetch = fakeFetch({ ...limited, headers: { "retry-after": "3" } }, limited, limited);
    const res = await teamworkRequest({ method: "GET", path: "/projects/api/v3/projects.json", token: "t", apiBase, fetch, sleep });
    expect(res.status).toBe(429);
    expect(waits).toEqual([3000, 2000]);
    expect(fetch.calls).toHaveLength(3);
  });
  it("reads X-Rate-Limit-Reset as epoch seconds or as seconds left, and won't wait long", () => {
    const now = 1_800_000_000_000;
    expect(retryWait(new Headers({ "x-rate-limit-reset": String(now / 1000 + 4) }), now)).toBe(4);
    expect(retryWait(new Headers({ "x-rate-limit-reset": "5" }), now)).toBe(5);
    expect(retryWait(new Headers({ "x-ratelimit-reset": "45" }), now)).toBeNull();
    expect(retryWait(new Headers({ "retry-after": "60" }), now)).toBeNull();
    expect(retryWait(new Headers(), now)).toBe(2);
  });
  it("throws Teamwork's own message, v3 and v1 alike", async () => {
    const fetch = fakeFetch({ status: 400, body: { errors: [{ title: "Bad", detail: "name is required" }] } });
    const err = (await teamworkJson({ method: "GET", path: "/x.json", token: "t", apiBase, fetch }).catch((e: unknown) => e)) as TeamworkApiError;
    expect(err).toBeInstanceOf(TeamworkApiError);
    expect(err.message).toBe("name is required");
    expect(teamworkErrorMessage(401, { MESSAGE: "Invalid token" })).toBe("Teamwork rejected the token (Invalid token)");
    expect(teamworkErrorMessage(404, null)).toBe("Not found in Teamwork");
  });
  it("refuses a path that doesn't start at the site", async () => {
    await expect(teamworkRequest({ method: "GET", path: "@evil.example/x", token: "t", apiBase, fetch: fakeFetch() })).rejects.toThrow();
  });
  it("takes ids as numbers or digit strings only", () => {
    expect(idOf(12)).toBe("12");
    expect(idOf("12")).toBe("12");
    expect(idOf("1/2")).toBeUndefined();
    expect(idOf(0)).toBeUndefined();
    expect(idOf(1.5)).toBeUndefined();
  });
});
