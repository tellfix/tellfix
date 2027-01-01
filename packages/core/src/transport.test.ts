import { afterEach, describe, expect, it, vi } from "vitest";
import { createTellfix } from "./tellfix.ts";
import { RateLimitedError, tellfixTransport, type Report } from "./transport.ts";

const report: Report = {
  region: { x: 0, y: 0, width: 1, height: 1 },
  text: "broken",
  metadata: {
    url: "u",
    title: "t",
    viewport: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  screenshot: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
};

const transport = tellfixTransport({ endpoint: "http://x/ingest", projectKey: "pk_x" });

/** Stub fetch to answer `res` and hand back the body and init it was sent. */
function stubFetch(res: Response) {
  let body: FormData | undefined;
  let sentInit: RequestInit | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      body = init.body as FormData;
      sentInit = init;
      return res;
    }),
  );
  return Object.assign(() => body, { init: () => sentInit });
}

afterEach(() => vi.unstubAllGlobals());

describe("tellfixTransport", () => {
  it("posts the json part with the project key, plus the screenshot, and returns the id", async () => {
    const sent = stubFetch(new Response(JSON.stringify({ id: "abc" }), { status: 201 }));

    const result = await transport.send(report);

    expect(result).toEqual({ id: "abc" });
    const body = sent();
    expect(JSON.parse(String(body?.get("json")))).toEqual({
      projectKey: "pk_x",
      region: report.region,
      text: "broken",
      metadata: report.metadata,
    });
    expect(body?.get("screenshot")).toBeInstanceOf(File);
    expect(body?.get("audio")).toBeNull();
    expect(body?.get("session")).toBeNull();
    expect(body?.getAll("attachments")).toEqual([]);
  });

  it("appends each attachment as a multipart attachments field", async () => {
    const sent = stubFetch(new Response(JSON.stringify({ id: "att" }), { status: 201 }));
    const logFile = new File(["error line\n"], "app.log", { type: "text/plain" });
    const pdfFile = new File(["%PDF-1.7"], "invoice.pdf", { type: "application/pdf" });

    await transport.send({ ...report, attachments: [logFile, pdfFile] });

    const parts = sent()?.getAll("attachments") as File[];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBeInstanceOf(File);
    expect(parts[0]?.name).toBe("app.log");
    expect(parts[1]?.name).toBe("invoice.pdf");
  });

  it("sends a feature request's kind and importance in the json part", async () => {
    const sent = stubFetch(new Response(JSON.stringify({ id: "f" }), { status: 201 }));
    await transport.send({
      text: "dark mode",
      kind: "feature",
      importance: "nice",
      metadata: report.metadata,
    });
    expect(JSON.parse(String(sent()?.get("json")))).toMatchObject({ kind: "feature", importance: "nice" });
    expect(sent()?.get("screenshot")).toBeNull();
  });

  it("names the session part by its encoding and includes audio only when provided", async () => {
    const sent = stubFetch(new Response(JSON.stringify({ id: "a" }), { status: 201 }));

    await transport.send({
      ...report,
      session: new Blob([new Uint8Array([1])], { type: "application/gzip" }),
      audio: new Blob([new Uint8Array([9])], { type: "audio/webm" }),
    });

    const body = sent();
    expect((body?.get("session") as File | null)?.name).toBe("session.json.gz");
    expect((body?.get("audio") as File | null)?.name).toBe("voice.webm");
  });

  it("derives the audio filename from normalized MIME type and skips 0-byte clips", async () => {
    const mp4Sent = stubFetch(new Response(JSON.stringify({ id: "m1" }), { status: 201 }));
    await transport.send({
      ...report,
      audio: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mp4;codecs=mp4a.40.2" }),
    });
    expect((mp4Sent()?.get("audio") as File | null)?.name).toBe("voice.m4a");

    const oggSent = stubFetch(new Response(JSON.stringify({ id: "o1" }), { status: 201 }));
    await transport.send({
      ...report,
      audio: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/ogg;codecs=opus" }),
    });
    expect((oggSent()?.get("audio") as File | null)?.name).toBe("voice.ogg");

    const emptySent = stubFetch(new Response(JSON.stringify({ id: "e1" }), { status: 201 }));
    await transport.send({
      ...report,
      audio: new Blob([], { type: "audio/mp4" }),
    });
    expect(emptySent()?.get("audio")).toBeNull();
  });

  it("sends no cookies and no context or headers unless asked", async () => {
    const sent = stubFetch(new Response(JSON.stringify({ id: "a" }), { status: 201 }));
    await transport.send(report);
    expect(sent.init()?.credentials).toBe("same-origin");
    const sentHeaders = [...new Headers(sent.init()?.headers).keys()];
    expect(sentHeaders).toEqual(["idempotency-key"]);
    expect(sent()?.get("context")).toBeNull();
  });

  it("adds headers and a context part for a host's own backend, read at send time", async () => {
    let token = "t1";
    let clinic = "c1";
    const own = tellfixTransport({
      endpoint: "/api/feedback",
      projectKey: "pk_own",
      headers: () => ({ Authorization: `Bearer ${token}` }),
      context: () => ({ clinicId: clinic }),
      credentials: "include",
    });
    const sent = stubFetch(new Response(JSON.stringify({ id: "a" }), { status: 201 }));

    token = "t2";
    clinic = "c2";
    await own.send(report);

    const sentHeaders = new Headers(sent.init()?.headers);
    expect(sentHeaders.get("authorization")).toBe("Bearer t2");
    expect(sentHeaders.get("idempotency-key")).toBeTruthy();
    expect(sent.init()?.credentials).toBe("include");
    expect(JSON.parse(String(sent()?.get("context")))).toEqual({ clinicId: "c2" });
  });

  it("throws the server error message on a non-2xx JSON response", async () => {
    stubFetch(new Response(JSON.stringify({ error: "Unknown project key" }), { status: 401 }));
    await expect(transport.send(report)).rejects.toThrow("Unknown project key");
  });

  it("throws a status-coded message when the error body isn't JSON", async () => {
    stubFetch(new Response("nope", { status: 413 }));
    await expect(transport.send(report)).rejects.toThrow("413");
  });

  it("turns a 429 into a RateLimitedError that says when to try again", async () => {
    stubFetch(
      new Response(JSON.stringify({ error: "Too many reports. Try again later.", retryAfter: 290 }), {
        status: 429,
        headers: { "Retry-After": "290" },
      }),
    );
    const err = await transport.send(report).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterSeconds).toBe(290);
    expect((err as Error).message).toBe("Too many reports were sent just now. Try again in 5 minutes.");
  });

  it("reads retryAfter from the body when the header isn't exposed", async () => {
    stubFetch(new Response(JSON.stringify({ retryAfter: 30 }), { status: 429 }));
    await expect(transport.send(report)).rejects.toThrow("Try again in a minute.");
  });

  it("still explains a 429 that says nothing of when", async () => {
    stubFetch(new Response("slow down", { status: 429, headers: { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" } }));
    const err = await transport.send(report).catch((e: unknown) => e);
    expect((err as RateLimitedError).retryAfterSeconds).toBeNull();
    expect((err as Error).message).toBe("Too many reports were sent just now. Try again in a few minutes.");
  });

  it("rejects a 2xx without an id", async () => {
    stubFetch(new Response("{}", { status: 201 }));
    await expect(transport.send(report)).rejects.toThrow("Malformed response");
  });

  it("retries HTTP 5xx responses up to 2 times with exponential backoff and succeeds on retry", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
        .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: "recovered" }), { status: 201 }));
      vi.stubGlobal("fetch", fetchMock);

      const pending = transport.send(report);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(299);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(599);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      await expect(pending).resolves.toEqual({ id: "recovered" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops retrying after 2 retries on persistent HTTP 5xx responses", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(async () => new Response("server error", { status: 500 }));
      vi.stubGlobal("fetch", fetchMock);

      const pending = transport.send(report).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1000);

      const err = await pending;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain("500");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries network errors up to 2 times with exponential backoff", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: "after-net" }), { status: 201 }));
      vi.stubGlobal("fetch", fetchMock);

      const { signal } = new AbortController();
      const pending = transport.send(report, signal);
      await vi.advanceTimersByTimeAsync(300);

      await expect(pending).resolves.toEqual({ id: "after-net" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      for (const [, init] of fetchMock.mock.calls) expect((init as RequestInit).signal).toBe(signal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips the first request if the signal is already aborted", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();
    await expect(transport.send(report, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels a draft during network backoff and lets the next report use the same draft", async () => {
    vi.useFakeTimers();
    const onSubmitted = vi.fn();
    const tellfix = createTellfix({ transport, onSubmitted, trail: false });
    try {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(Response.json({ id: "next" }));
      vi.stubGlobal("fetch", fetchMock);
      const draft = tellfix.draft();
      const pending = draft.submit({ text: "discard" }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      draft.cancel();
      // Cancellation settles the submit without waiting for the retry timer.
      expect(await pending).toMatchObject({ name: "AbortError" });
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(onSubmitted).not.toHaveBeenCalled();

      await expect(draft.submit({ text: "keep" })).resolves.toEqual({ id: "next" });
      expect(onSubmitted).toHaveBeenCalledTimes(1);
    } finally {
      tellfix.destroy();
      vi.useRealTimers();
    }
  });

  it("stops retrying after 2 retries on persistent network errors", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(async () => {
        throw new TypeError("Network down");
      });
      vi.stubGlobal("fetch", fetchMock);

      const pending = transport.send(report).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1000);

      const err = await pending;
      expect(err).toBeInstanceOf(TypeError);
      expect((err as Error).message).toBe("Network down");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails fast without retrying on HTTP 429 and other 4xx responses", async () => {
    const rateLimitedFetch = vi.fn(async () => new Response(JSON.stringify({ retryAfter: 60 }), { status: 429 }));
    vi.stubGlobal("fetch", rateLimitedFetch);
    await expect(transport.send(report)).rejects.toBeInstanceOf(RateLimitedError);
    expect(rateLimitedFetch).toHaveBeenCalledTimes(1);

    const clientErrorFetch = vi.fn(async () => new Response(JSON.stringify({ error: "Bad request" }), { status: 400 }));
    vi.stubGlobal("fetch", clientErrorFetch);
    await expect(transport.send(report)).rejects.toThrow("Bad request");
    expect(clientErrorFetch).toHaveBeenCalledTimes(1);
  });
  it("sends one Idempotency-Key with every attempt of an upload, and a new one per upload", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: "once" }), { status: 201 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: "next" }), { status: 201 }));
      vi.stubGlobal("fetch", fetchMock);

      const pending = transport.send(report);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toEqual({ id: "once" });
      await transport.send(report);

      const keys = fetchMock.mock.calls.map(([, init]) =>
        new Headers((init as RequestInit).headers).get("idempotency-key"),
      );
      expect(keys[0]).toMatch(/^[!-~]{1,255}$/);
      expect(keys.slice(0, 3)).toEqual([keys[0], keys[0], keys[0]]);
      expect(keys[3]).not.toBe(keys[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't retry a 5xx that won't change, nor an error that isn't the network's", async () => {
    const notImplemented = vi.fn(async () => new Response("nope", { status: 501 }));
    vi.stubGlobal("fetch", notImplemented);
    await expect(transport.send(report)).rejects.toThrow("501");
    expect(notImplemented).toHaveBeenCalledTimes(1);

    const aborted = vi.fn(async () => {
      throw new DOMException("The user aborted a request.", "AbortError");
    });
    vi.stubGlobal("fetch", aborted);
    await expect(transport.send(report)).rejects.toThrow("aborted");
    expect(aborted).toHaveBeenCalledTimes(1);
  });

  it("waits out a short Retry-After on a 503, and shows the error for a long one", async () => {
    vi.useFakeTimers();
    try {
      const short = vi
        .fn()
        .mockResolvedValueOnce(new Response("busy", { status: 503, headers: { "Retry-After": "2" } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: "later" }), { status: 201 }));
      vi.stubGlobal("fetch", short);
      const pending = transport.send(report);
      await vi.advanceTimersByTimeAsync(1999);
      expect(short).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ id: "later" });

      const long = vi.fn(async () => new Response("maintenance", { status: 503, headers: { "Retry-After": "30" } }));
      vi.stubGlobal("fetch", long);
      await expect(transport.send(report)).rejects.toThrow("503");
      expect(long).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("parses widgetLocale and widgetCopy from /access responses and ignores invalid values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              show: true,
              review: "none",
              widgetLocale: "es",
              widgetCopy: {
                panelTitle: "Ayuda",
                screenshotLabel: "Captura",
                submitLabel: "Mandar",
                confirmationMessage: "¡Listo!",
                unknownKey: "ignored",
              },
            }),
            { status: 200 },
          ),
      ),
    );
    const t1 = tellfixTransport({ endpoint: "http://x/ingest", projectKey: "pk_1" });
    const access = await t1.access?.();
    expect(access).toMatchObject({
      show: true,
      review: "none",
      widgetLocale: "es",
      widgetCopy: {
        panelTitle: "Ayuda",
        screenshotLabel: "Captura",
        submitLabel: "Mandar",
        confirmationMessage: "¡Listo!",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              show: true,
              review: "none",
              widgetLocale: "xx",
              widgetCopy: { panelTitle: "   ", submitLabel: 123 },
            }),
            { status: 200 },
          ),
      ),
    );
    const t2 = tellfixTransport({ endpoint: "http://x/ingest", projectKey: "pk_2" });
    const fallbackAccess = await t2.access?.();
    expect(fallbackAccess?.widgetLocale).toBeUndefined();
    expect(fallbackAccess?.widgetCopy).toBeUndefined();
  });
});
