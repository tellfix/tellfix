import { describe, expect, it } from "vitest";
import { DEFAULT_INGEST_LIMITS, maxIngestBodyBytes, parseIngest, type IngestLimits } from "./ingest.ts";

const payload = {
  projectKey: "pk_test",
  region: { x: 1, y: 2, width: 3, height: 4 },
  text: "broken",
  metadata: {
    url: "http://host/app",
    title: "App",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["e1"],
  },
};

const png = (bytes = 4) => new File([new Uint8Array(bytes)], "s.png", { type: "image/png" });

/** A widget upload: the json part (`null` to leave it out) plus whatever
 *  files the test adds. */
function upload(json: unknown = payload, files: Record<string, File> = { screenshot: png() }) {
  const fd = new FormData();
  if (json !== null) fd.append("json", typeof json === "string" ? json : JSON.stringify(json));
  for (const [name, f] of Object.entries(files)) fd.append(name, f);
  return new Request("http://x/ingest", { method: "POST", body: fd });
}

const parse = (req: Request, limits: IngestLimits = DEFAULT_INGEST_LIMITS) => parseIngest(req, limits);

describe("parseIngest", () => {
  it("returns the typed payload and files for a screenshot report", async () => {
    const audio = new File([new Uint8Array([9])], "a.webm", { type: "audio/webm" });
    const result = await parse(upload(payload, { screenshot: png(), audio }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.projectKey).toBe("pk_test");
    expect(result.payload.region).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(result.payload.metadata.consoleErrors).toEqual(["e1"]);
    expect(result.files.screenshot?.type).toBe("image/png");
    expect(result.files.audio?.name).toBe("a.webm");
    expect(result.files.session).toBeUndefined();
    expect(result.files.video).toBeUndefined();
  });

  it("hands back the form so a host can read parts the format does not define", async () => {
    const req = upload(payload, { screenshot: png() });
    // a host transport's own `context` part rides along untouched
    const fd = new FormData();
    fd.append("json", JSON.stringify(payload));
    fd.append("screenshot", png());
    fd.append("context", JSON.stringify({ clinicId: "c1" }));
    const result = await parse(new Request(req.url, { method: "POST", body: fd }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(JSON.parse(String(result.form.get("context")))).toEqual({ clinicId: "c1" });
  });

  it("reads a report from a native app with its app, device and sdk", async () => {
    const metadata = {
      ...payload.metadata,
      url: "",
      title: "CheckoutViewController",
      platform: "ios",
      app: { id: "com.acme.app", version: "2.3.0", build: "45" },
      device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1", network: "cellular" },
      sdk: { name: "tellfix-ios", version: "0.1.0" },
    };
    const audio = new File([new Uint8Array([9])], "note.m4a", { type: "audio/mp4" });
    const result = await parse(upload({ ...payload, metadata }, { screenshot: png(), audio }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.metadata).toEqual(metadata);
    expect(result.files.audio?.type).toBe("audio/mp4");
  });

  it("accepts a session recording with no screenshot", async () => {
    const session = new File([new Uint8Array([1, 2])], "session.json.gz", { type: "application/gzip" });
    const result = await parse(upload({ ...payload, region: undefined }, { session }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.files.session?.name).toBe("session.json.gz");
    expect(result.payload.region).toBeUndefined();
  });

  it("rejects a body that is not multipart", async () => {
    const req = new Request("http://x/ingest", { method: "POST", body: "{}" });
    expect(await parse(req)).toEqual({
      ok: false,
      status: 400,
      body: { error: "Expected multipart form data" },
    });
  });

  it("rejects a missing or malformed json part", async () => {
    expect(await parse(upload(null))).toMatchObject({ status: 400, body: { error: "Missing json part" } });
    expect(await parse(upload("{not json"))).toMatchObject({ status: 400, body: { error: "Invalid json" } });
  });

  it("rejects a payload that fails the schema, with zod's issues", async () => {
    const result = await parse(upload({ ...payload, projectKey: "nope" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.body.error).toBe("Invalid payload");
    expect(result.body.issues?.[0]?.path).toEqual(["projectKey"]);
  });

  it("rejects wrong file types", async () => {
    const txt = new File(["x"], "s.txt", { type: "text/plain" });
    expect(await parse(upload(payload, { screenshot: txt }))).toMatchObject({
      status: 400,
      body: { error: "screenshot must be an image" },
    });
    expect(await parse(upload(payload, { screenshot: png(), audio: txt }))).toMatchObject({
      status: 400,
      body: { error: "audio must be an audio file" },
    });
    expect(await parse(upload(payload, { video: txt }))).toMatchObject({
      status: 400,
      body: { error: "video must be a video file" },
    });
  });

  it("rejects files over the limit with 413", async () => {
    const small: IngestLimits = { ...DEFAULT_INGEST_LIMITS, screenshotBytes: 3 };
    expect(await parse(upload(payload, { screenshot: png(4) }), small)).toMatchObject({
      status: 413,
      body: { error: "screenshot too large" },
    });
    // at the limit is fine
    expect((await parse(upload(payload, { screenshot: png(3) }), small)).ok).toBe(true);
  });

  it("rejects a json part over jsonBytes with 413 before JSON.parse", async () => {
    const small: IngestLimits = { ...DEFAULT_INGEST_LIMITS, jsonBytes: 64 };
    // Malformed JSON that exceeds jsonBytes must fail with 413, not 400 "Invalid json".
    expect(await parse(upload("{not-json-" + "x".repeat(100)), small)).toEqual({
      ok: false,
      status: 413,
      body: { error: "json too large" },
    });

    // Multi-byte UTF-8 characters are counted in bytes, not UTF-16 code units.
    const serialized = JSON.stringify({ ...payload, text: "é".repeat(20) });
    const byteLength = new TextEncoder().encode(serialized).byteLength;
    expect(byteLength).toBeGreaterThan(serialized.length);
    expect(await parse(upload(serialized), { ...DEFAULT_INGEST_LIMITS, jsonBytes: byteLength - 1 })).toMatchObject({
      status: 413,
      body: { error: "json too large" },
    });
    expect((await parse(upload(serialized), { ...DEFAULT_INGEST_LIMITS, jsonBytes: byteLength })).ok).toBe(true);
  });

  it("fast-rejects a request whose Content-Length exceeds totalBytes", async () => {
    const maxBody = maxIngestBodyBytes(DEFAULT_INGEST_LIMITS);
    const req = new Request("http://x/ingest", {
      method: "POST",
      headers: { "content-length": String(maxBody + 1) },
      body: "not even multipart",
    });
    expect(await parse(req)).toEqual({
      ok: false,
      status: 413,
      body: { error: "Body too large" },
    });

    const explicitTotal = new Request("http://x/ingest", {
      method: "POST",
      headers: { "content-length": "101" },
      body: "not even multipart",
    });
    expect(await parse(explicitTotal, { ...DEFAULT_INGEST_LIMITS, totalBytes: 100 })).toEqual({
      ok: false,
      status: 413,
      body: { error: "Body too large" },
    });
  });

  it("accepts a feature request with only text, and keeps its kind and importance", async () => {
    const feature = { ...payload, region: undefined, kind: "feature", importance: "important" };
    const result = await parse(upload(feature, {}));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.kind).toBe("feature");
    expect(result.payload.importance).toBe("important");
    expect(result.files.screenshot).toBeUndefined();
  });

  it("accepts a feature request told only by voice", async () => {
    const audio = new File([new Uint8Array([9])], "a.webm", { type: "audio/webm" });
    const result = await parse(upload({ ...payload, text: undefined, kind: "feature" }, { audio }));
    expect(result.ok).toBe(true);
  });

  it("rejects a feature request with no words, even with a screenshot", async () => {
    expect(
      await parse(upload({ ...payload, text: "  ", kind: "feature" }, { screenshot: png() })),
    ).toMatchObject({ status: 400, body: { error: "Missing text or audio" } });
  });

  it("accepts a text-only bug report with no capture", async () => {
    const result = await parse(upload(payload, {}));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.text).toBe("broken");
    expect(result.files.screenshot).toBeUndefined();

    const explicitBug = await parse(upload({ ...payload, kind: "bug" }, {}));
    expect(explicitBug.ok).toBe(true);
  });

  it("accepts an audio-only bug report with no capture or text", async () => {
    const audio = new File([new Uint8Array([9])], "a.webm", { type: "audio/webm" });
    const result = await parse(upload({ ...payload, text: undefined, kind: "bug" }, { audio }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.files.audio?.name).toBe("a.webm");
    expect(result.files.screenshot).toBeUndefined();
  });

  it("rejects an upload with nothing to store", async () => {
    expect(await parse(upload({ ...payload, text: undefined }, {}))).toMatchObject({
      status: 400,
      body: { error: "Missing screenshot, video, session, text or audio" },
    });
    // the bug rule applies when kind is left out, as older clients do, and whitespace-only text does not count
    expect(await parse(upload({ ...payload, text: "   " }, {}))).toMatchObject({
      status: 400,
      body: { error: "Missing screenshot, video, session, text or audio" },
    });
    expect(await parse(upload({ ...payload, kind: "bug", text: "   " }, {}))).toMatchObject({
      status: 400,
      body: { error: "Missing screenshot, video, session, text or audio" },
    });
  });
});
