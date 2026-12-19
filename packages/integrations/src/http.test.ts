import { describe, expect, it } from "vitest";

import { DEFAULT_TIMEOUT_MS, jsonRequest, readJson, seg, UPLOAD_TIMEOUT_MS } from "./http.ts";
import { fakeFetch } from "./test/fake-fetch.ts";

describe("http helpers", () => {
  it("exports standard timeout constants and encodes path segments", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(UPLOAD_TIMEOUT_MS).toBe(120_000);
    expect(seg("a/b c?d")).toBe("a%2Fb%20c%3Fd");
  });

  it("readJson parses JSON, returns null on empty body, and falls back to raw text", async () => {
    expect(await readJson(new Response(JSON.stringify({ ok: true })))).toEqual({ ok: true });
    expect(await readJson(new Response(""))).toBeNull();
    expect(await readJson(new Response("invalid token"))).toBe("invalid token");
  });

  it("jsonRequest encodes JSON bodies with content-type and omits it for FormData or no body", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { ok: 1 } },
      { status: 201, body: { uploaded: true } },
      { status: 204 },
    );

    const jsonRes = await jsonRequest({
      method: "POST",
      url: "https://example.test/items",
      headers: { accept: "application/json", authorization: "Bearer tok" },
      body: { name: "bug" },
      fetch,
    });
    expect(jsonRes).toEqual({ status: 200, body: { ok: 1 } });
    expect(fetch.calls[0]).toMatchObject({
      method: "POST",
      url: "https://example.test/items",
      headers: { accept: "application/json", authorization: "Bearer tok", "content-type": "application/json" },
      body: { name: "bug" },
    });

    const form = new FormData();
    form.set("file", "bytes");
    const formRes = await jsonRequest({
      method: "POST",
      url: "https://example.test/upload",
      headers: { accept: "application/json" },
      body: form,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      fetch,
    });
    expect(formRes).toEqual({ status: 201, body: { uploaded: true } });
    expect(fetch.calls[1]?.headers["content-type"]).toBeUndefined();
    expect(fetch.calls[1]?.body).toBe(form);

    const emptyRes = await jsonRequest({
      method: "GET",
      url: "https://example.test/empty",
      headers: { accept: "application/json" },
      fetch,
    });
    expect(emptyRes).toEqual({ status: 204, body: null });
    expect(fetch.calls[2]?.headers["content-type"]).toBeUndefined();
  });

  it("jsonRequest attaches an AbortSignal timeout", async () => {
    let seenSignal: AbortSignal | null | undefined;
    const res = await jsonRequest({
      method: "GET",
      url: "https://example.test/ping",
      fetch: async (_input, init) => {
        seenSignal = init?.signal;
        return new Response("pong", { status: 200 });
      },
    });
    expect(res).toEqual({ status: 200, body: "pong" });
    expect(seenSignal).toBeInstanceOf(AbortSignal);
  });
});
