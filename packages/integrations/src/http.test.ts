import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_TIMEOUT_MS, jsonRequest, readJson, seg, UPLOAD_TIMEOUT_MS } from "./http.ts";
import { fakeFetch } from "./test/fake-fetch.ts";

describe("http helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it("jsonRequest sends URLSearchParams as a urlencoded form", async () => {
    const fetch = fakeFetch({ status: 200, body: { ok: 1 } });
    await jsonRequest({
      method: "POST",
      url: "https://example.test/form",
      body: new URLSearchParams({ title: "A & B" }),
      fetch,
    });
    expect(fetch.calls[0]?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(fetch.calls[0]?.body).toBe("title=A+%26+B");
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

  it("jsonRequest sends raw bytes as they are, with their content-type", async () => {
    const fetch = fakeFetch({ status: 201, body: { ok: true } }, { status: 200 });
    const bytes = new Uint8Array([1, 2, 3]);
    await jsonRequest({ method: "POST", url: "https://example.test/up", body: bytes, contentType: "image/png", fetch });
    expect(fetch.calls[0]?.headers["content-type"]).toBe("image/png");
    expect(fetch.calls[0]?.body).toBe(bytes);
    await jsonRequest({ method: "POST", url: "https://example.test/up", body: bytes, fetch });
    expect(fetch.calls[1]?.headers["content-type"]).toBe("application/octet-stream");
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

  it("jsonRequest times out after the caller's timeoutMs, else the default", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetch = fakeFetch({ status: 200 }, { status: 200 });
    await jsonRequest({
      method: "POST",
      url: "https://example.test/upload",
      body: {},
      timeoutMs: UPLOAD_TIMEOUT_MS,
      fetch,
    });
    await jsonRequest({ method: "GET", url: "https://example.test/ping", fetch });
    expect(timeout.mock.calls).toEqual([[UPLOAD_TIMEOUT_MS], [DEFAULT_TIMEOUT_MS]]);
  });

  it("jsonRequest lets a caller's header win over the JSON content-type", async () => {
    const fetch = fakeFetch({ status: 200 });
    await jsonRequest({
      method: "POST",
      url: "https://example.test/items",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: { name: "bug" },
      fetch,
    });
    expect(fetch.calls[0]?.headers["content-type"]).toBe("application/json; charset=utf-8");
  });
});
