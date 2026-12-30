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

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0] as const;
const WEBP_MAGIC = [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50] as const;

const png = (bytes = 4) => {
  const data = new Uint8Array(Math.max(bytes, PNG_MAGIC.length));
  data.set(PNG_MAGIC);
  return new File([data], "s.png", { type: "image/png" });
};

const jpeg = () => new File([new Uint8Array(JPEG_MAGIC)], "s.jpg", { type: "image/jpeg" });
const webp = () => new File([new Uint8Array(WEBP_MAGIC)], "s.webp", { type: "image/webp" });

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
      body: { error: "screenshot must be a PNG, JPEG, or WebP image" },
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

  it("accepts valid PNG, JPEG, and WebP screenshots with canonical screenshotMime", async () => {
    for (const [file, expectedMime] of [
      [png(), "image/png"],
      [jpeg(), "image/jpeg"],
      [webp(), "image/webp"],
    ] as const) {
      const result = await parse(upload(payload, { screenshot: file }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.screenshotMime).toBe(expectedMime);
    }
  });

  it("reads a screenshot's format from its bytes, whatever image type it was sent as", async () => {
    const jpegBytes = new Uint8Array(JPEG_MAGIC);
    for (const file of [
      new File([jpegBytes], "s.jpg", { type: "image/jpg" }),
      new File([jpegBytes], "s.jpg", { type: "image/pjpeg" }),
      new File([jpegBytes], "screenshot.png", { type: "image/png" }),
    ]) {
      const result = await parse(upload(payload, { screenshot: file }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.screenshotMime).toBe("image/jpeg");
    }
  });

  it("rejects SVG screenshots, spoofed MIME types, and unsupported image formats", async () => {
    const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg"><text>svg-upload-test</text></svg>';
    const svg = new File([svgPayload], "screenshot.svg", { type: "image/svg+xml" });
    const spoofedPng = new File([svgPayload], "screenshot.png", { type: "image/png" });
    const notAnImage = new File([new Uint8Array(PNG_MAGIC)], "s.png", { type: "application/octet-stream" });
    const gif = new File([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])], "s.gif", { type: "image/gif" });
    const truncatedWebp = new File([new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0])], "s.webp", { type: "image/webp" });

    for (const bad of [svg, spoofedPng, notAnImage, gif, truncatedWebp]) {
      expect(await parse(upload(payload, { screenshot: bad }))).toMatchObject({
        ok: false,
        status: 400,
        body: { error: "screenshot must be a PNG, JPEG, or WebP image" },
      });
    }
  });

  it("drops a 0-byte audio file and keeps the rest of the report", async () => {
    const emptyAudio = new File([], "voice.m4a", { type: "audio/mp4" });
    const kept = await parse(upload(payload, { screenshot: png(), audio: emptyAudio }));
    expect(kept.ok).toBe(true);
    if (kept.ok) expect(kept.files.audio).toBeUndefined();
    // an untyped empty part (sent as application/octet-stream) is dropped too
    const untyped = new File([], "voice.webm", { type: "" });
    expect((await parse(upload(payload, { screenshot: png(), audio: untyped }))).ok).toBe(true);
    // with nothing else to show, it is a report without content
    expect(await parse(upload({ ...payload, text: undefined, kind: "bug" }, { audio: emptyAudio }))).toEqual({
      ok: false,
      status: 400,
      body: { error: "Missing screenshot, video, session, text or audio" },
    });
  });

  it("rejects files over the limit with 413", async () => {
    const small: IngestLimits = { ...DEFAULT_INGEST_LIMITS, screenshotBytes: 4 };
    expect(await parse(upload(payload, { screenshot: png(5) }), small)).toMatchObject({
      status: 413,
      body: { error: "screenshot too large" },
    });
    // at the limit is fine
    expect((await parse(upload(payload, { screenshot: png(4) }), small)).ok).toBe(true);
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

  it("takes the largest json part the web widget sends under the default cap", async () => {
    // The widget's own caps (packages/core): 50 console lines and 20 errors
    // of 2,000 characters, 50 requests with 500-character addresses, 10,000
    // characters of text, 30 fields, all in CJK text: three bytes a
    // character in UTF-8. Over the 512KB first proposed for this cap.
    const line = (i: number) => `${i}:${"漢".repeat(2_000)}`.slice(0, 2_000);
    const at = Date.now();
    const biggest = {
      ...payload,
      text: "漢".repeat(10_000),
      metadata: {
        ...payload.metadata,
        url: `https://shop.test/?${"q".repeat(3_000)}`,
        title: "漢".repeat(500),
        consoleErrors: Array.from({ length: 20 }, (_, i) => line(i)),
        console: Array.from({ length: 50 }, (_, i) => ({ at, level: "error", text: line(i), repeats: 9 })),
        requests: Array.from({ length: 50 }, () => ({
          at,
          method: "POST",
          url: `https://api.shop.test/${"p".repeat(477)}`,
          status: 500,
          ms: 1234,
        })),
        fields: Array.from({ length: 30 }, (_, i) => ({ label: `Field ${i}`, value: "漢".repeat(500) })),
        identity: { id: "u".repeat(255), email: "e@x.test", name: "漢".repeat(200), phone: "+1 555 0100" },
      },
    };
    const bytes = new TextEncoder().encode(JSON.stringify(biggest)).byteLength;
    expect(bytes).toBeGreaterThan(512 * 1024);
    expect(bytes * 2).toBeLessThan(DEFAULT_INGEST_LIMITS.jsonBytes!);
    expect((await parse(upload(biggest))).ok).toBe(true);
  });

  it("reads limits written before jsonBytes existed with the default json cap", async () => {
    const { jsonBytes: _, ...older } = DEFAULT_INGEST_LIMITS;
    void _;
    expect(maxIngestBodyBytes(older)).toBe(maxIngestBodyBytes(DEFAULT_INGEST_LIMITS));
    expect((await parse(upload(payload), older)).ok).toBe(true);
  });

  it("fast-rejects a request whose Content-Length exceeds totalBytes", async () => {
    const maxBody = maxIngestBodyBytes(DEFAULT_INGEST_LIMITS);
    // Attachments share the video's room, so they don't raise what a Worker reads.
    expect(maxBody).toBe(maxIngestBodyBytes({ ...DEFAULT_INGEST_LIMITS, attachmentsTotalBytes: 0 }));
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
    expect(await parse(upload({ ...payload, text: "  ", kind: "feature" }, { screenshot: png() }))).toMatchObject({
      status: 400,
      body: { error: "Missing text or audio" },
    });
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

  describe("attachments", () => {
    const GIF_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
    const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37] as const;

    function uploadWithAttachments(attachments: File[], json: unknown = payload) {
      const fd = new FormData();
      fd.append("json", JSON.stringify(json));
      for (const file of attachments) fd.append("attachments", file);
      return new Request("http://x/ingest", { method: "POST", body: fd });
    }

    it("parses valid raster image, PDF, text, and archive attachments", async () => {
      const files = [
        png(),
        new File([new Uint8Array(GIF_MAGIC)], "anim.gif", { type: "image/gif" }),
        new File([new Uint8Array(PDF_MAGIC)], "spec.pdf", { type: "application/pdf" }),
        new File(['{"log":{}}'], "network.har", { type: "application/json" }),
        new File(["a,b\n1,2\n"], "export.csv", { type: "text/csv" }),
      ];
      const result = await parse(uploadWithAttachments(files));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.attachments).toHaveLength(5);
      expect(result.files.attachments).toHaveLength(5);
      expect(result.attachments?.map((a) => [a.filename, a.ext, a.mime])).toEqual([
        ["s.png", "png", "image/png"],
        ["anim.gif", "gif", "image/gif"],
        ["spec.pdf", "pdf", "application/pdf"],
        ["network.har", "har", "application/json"],
        ["export.csv", "csv", "text/csv"],
      ]);
    });

    it("rejects more than maxAttachments files with 400", async () => {
      const six = Array.from({ length: 6 }, (_, i) => new File(["x"], `f${i}.txt`, { type: "text/plain" }));
      expect(await parse(uploadWithAttachments(six))).toMatchObject({
        ok: false,
        status: 400,
        body: { error: "Too many attachments (maximum 5)" },
      });
    });

    it("rejects an attachment exceeding attachmentBytes with 413", async () => {
      const big = new File([new Uint8Array(1024)], "big.txt", { type: "text/plain" });
      expect(
        await parse(uploadWithAttachments([big]), { ...DEFAULT_INGEST_LIMITS, attachmentBytes: 512 }),
      ).toMatchObject({
        ok: false,
        status: 413,
        body: { error: "Attachment too large" },
      });
    });

    it("rejects attachments exceeding attachmentsTotalBytes with 413", async () => {
      const a = new File([new Uint8Array(600)], "a.txt", { type: "text/plain" });
      const b = new File([new Uint8Array(600)], "b.txt", { type: "text/plain" });
      expect(
        await parse(uploadWithAttachments([a, b]), {
          ...DEFAULT_INGEST_LIMITS,
          attachmentBytes: 1000,
          attachmentsTotalBytes: 1000,
        }),
      ).toMatchObject({
        ok: false,
        status: 413,
        body: { error: "Total attachments size too large" },
      });
    });

    it("blocks active web content (HTML, SVG, JS) and executable extensions or MIME types", async () => {
      const bad = [
        new File(["<script>alert(1)</script>"], "evil.html", { type: "text/html" }),
        new File(["<svg onload=alert(1)/>"], "icon.svg", { type: "image/svg+xml" }),
        new File(["alert(1)"], "app.js", { type: "application/javascript" }),
        new File(["hello"], "disguised.txt", { type: "text/html" }),
        new File(["hello"], "disguised.txt", { type: "image/svg+xml" }),
        new File(["#!/bin/sh"], "run.sh", { type: "application/x-sh" }),
        new File(["bin"], "payload.exe", { type: "application/x-msdownload" }),
      ];
      for (const file of bad) {
        const res = await parse(uploadWithAttachments([file]));
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.status).toBe(400);
      }
    });

    it("rejects mismatched magic bytes for images, PDFs, and disguised executables", async () => {
      const fakePng = new File(["<html>not a png</html>"], "fake.png", { type: "image/png" });
      expect(await parse(uploadWithAttachments([fakePng]))).toMatchObject({
        ok: false,
        status: 400,
        body: { error: "Attachment image does not match its file type" },
      });

      const fakePdf = new File(["not a pdf"], "fake.pdf", { type: "application/pdf" });
      expect(await parse(uploadWithAttachments([fakePdf]))).toMatchObject({
        ok: false,
        status: 400,
        body: { error: "Attachment PDF is invalid" },
      });

      // Windows PE executable ("MZ") disguised with a .txt extension
      const peHeader = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
      const fakeTxtExe = new File([peHeader], "notes.txt", { type: "text/plain" });
      expect(await parse(uploadWithAttachments([fakeTxtExe]))).toMatchObject({
        ok: false,
        status: 400,
        body: { error: "Attachment file type is not allowed" },
      });

      // ELF binary disguised with a .log extension
      const elfHeader = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]);
      const fakeLogElf = new File([elfHeader], "crash.log", { type: "text/plain" });
      expect(await parse(uploadWithAttachments([fakeLogElf]))).toMatchObject({
        ok: false,
        status: 400,
        body: { error: "Attachment file type is not allowed" },
      });
    });

    it("sanitizes path traversal characters in attachment filenames", async () => {
      const traversal = ["..", "..", "etc", "passwd.txt"].join("/");
      const file = new File(["log"], traversal, { type: "text/plain" });
      const result = await parse(uploadWithAttachments([file]));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.attachments?.[0]?.filename).toBe("passwd.txt");
    });
  });
});
