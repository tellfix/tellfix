import { describe, expect, it } from "vitest";
import { DEFAULT_INGEST_LIMITS, parseIngest, type IngestLimits } from "./ingest.ts";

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

  it("rejects oversized PNG dimensions with 413 while allowing valid PNGs and non-PNG images", async () => {
    const makePngHeader = (width: number, height: number, bitDepth = 8, colorType = 6) => {
      const bytes = new Uint8Array(33);
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      const view = new DataView(bytes.buffer);
      view.setUint32(8, 13, false);
      view.setUint32(12, 0x49484452, false);
      view.setUint32(16, width, false);
      view.setUint32(20, height, false);
      view.setUint8(24, bitDepth);
      view.setUint8(25, colorType);
      return bytes;
    };

    const okPng = new File([makePngHeader(3840, 2160)], "hidpi.png", { type: "image/png" });
    expect((await parse(upload(payload, { screenshot: okPng }))).ok).toBe(true);

    // 8000x8000 PNG bomb is rejected even when compressed size is tiny.
    const bombPng = new File([makePngHeader(8000, 8000)], "bomb.png", { type: "image/png" });
    expect(await parse(upload(payload, { screenshot: bombPng }))).toMatchObject({
      status: 413,
      body: { error: "screenshot dimensions too large" },
    });

    // Spoofed MIME type carrying a PNG bomb is also caught via signature inspection.
    const spoofed = new File([makePngHeader(8000, 8000)], "bomb.jpg", { type: "image/jpeg" });
    expect(await parse(upload(payload, { screenshot: spoofed }))).toMatchObject({
      status: 413,
      body: { error: "screenshot dimensions too large" },
    });

    // 16-bit RGBA 4000x4000 is under 25M pixels but 128 MB decoded (> 100 MiB cap).
    const rgba16 = new File([makePngHeader(4000, 4000, 16, 6)], "deep.png", { type: "image/png" });
    expect(await parse(upload(payload, { screenshot: rgba16 }))).toMatchObject({
      status: 413,
      body: { error: "screenshot dimensions too large" },
    });

    // Truncated PNG with valid 8-byte signature fails with 400.
    const truncated = new File([makePngHeader(100, 100).subarray(0, 16)], "bad.png", { type: "image/png" });
    expect(await parse(upload(payload, { screenshot: truncated }))).toMatchObject({
      status: 400,
      body: { error: "Invalid PNG screenshot" },
    });

    // Non-PNG image/* uploads (JPEG, WebP) pass without triggering PNG header checks.
    const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16])], "s.jpg", { type: "image/jpeg" });
    expect((await parse(upload(payload, { screenshot: jpeg }))).ok).toBe(true);
    const webp = new File([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])], "s.webp", { type: "image/webp" });
    expect((await parse(upload(payload, { screenshot: webp }))).ok).toBe(true);

    // Custom IngestLimits are enforced.
    const tight: IngestLimits = { ...DEFAULT_INGEST_LIMITS, screenshotMaxWidth: 1000 };
    expect(await parse(upload(payload, { screenshot: okPng }), tight)).toMatchObject({
      status: 413,
      body: { error: "screenshot dimensions too large" },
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
