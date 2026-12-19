import type { AppEventLog, CrashContext, FeedbackPayload } from "@tellfix/shared";
import type { z } from "zod";
import { appEventLogSchema, crashSchema, withoutTypedText } from "./app-events.ts";
import { feedbackSchema } from "./schema.ts";

/** Upload caps in bytes, one per part. */
export interface IngestLimits {
  screenshotBytes: number;
  videoBytes: number;
  sessionBytes: number;
  audioBytes: number;
  /** A native app's steps (`events`). */
  eventsBytes: number;
  /** A native app's crash context (`crash`). */
  crashBytes: number;
  /** The structured `json` part. Optional so a full set of limits written
   *  before it existed still type-checks; absent means 2MB. */
  jsonBytes?: number;
  /** Optional ceiling on the entire multipart request body; when omitted,
   *  derived from the sum of part limits plus modest framing overhead. */
  totalBytes?: number;
}

/** The `json` part's cap when `IngestLimits.jsonBytes` is absent. The web
 *  widget's largest is a few hundred KB (50 console lines of 2,000
 *  characters, 50 requests, 20 errors, 10,000 characters of text, escaped and
 *  UTF-8 encoded), plus at most 512 KB of opt-in request payloads (the
 *  widget's `PAYLOAD_BUDGET_BYTES`); this leaves room above that. */
const DEFAULT_JSON_BYTES = 2 * 1024 * 1024;

/** Screenshot 5MB, video 50MB, session 15MB, audio 10MB, events and crash
 *  1MB each, structured `json` part 2MB. */
export const DEFAULT_INGEST_LIMITS: IngestLimits = {
  screenshotBytes: 5 * 1024 * 1024,
  videoBytes: 50 * 1024 * 1024,
  sessionBytes: 15 * 1024 * 1024,
  audioBytes: 10 * 1024 * 1024,
  eventsBytes: 1024 * 1024,
  crashBytes: 1024 * 1024,
  jsonBytes: DEFAULT_JSON_BYTES,
};

/** Modest multipart framing overhead (boundaries, part headers, and small
 *  host-defined parts such as `context`). */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

const utf8 = new TextEncoder();

/** Maximum total multipart request body size in bytes for `limits`:
 *  `limits.totalBytes` when set, otherwise the sum of all part limits plus
 *  modest multipart framing overhead. */
export function maxIngestBodyBytes(limits: IngestLimits): number {
  if (limits.totalBytes !== undefined) return limits.totalBytes;
  return (
    limits.screenshotBytes +
    limits.videoBytes +
    limits.sessionBytes +
    limits.audioBytes +
    limits.eventsBytes +
    limits.crashBytes +
    (limits.jsonBytes ?? DEFAULT_JSON_BYTES) +
    MULTIPART_OVERHEAD_BYTES
  );
}

/** The file parts of an upload. A bug report needs at least one of a
 *  capture (screenshot, session recording, video, or an app's crash),
 *  non-blank text, or audio; steps are optional. A feature request needs no
 *  capture, only text or audio. */
export interface IngestFiles {
  screenshot?: File;
  video?: File;
  /** A gzipped rrweb event log (application/gzip or application/json). */
  session?: File;
  audio?: File;
  /** A native app's steps: an `AppEventLog`, application/json. */
  events?: File;
  /** A native app's last crash: a `CrashContext`, application/json. */
  crash?: File;
}

/** What to send back when an upload is rejected. */
export interface IngestRejection {
  ok: false;
  status: 400 | 413;
  body: { error: string; issues?: z.core.$ZodIssue[] };
}

/** The raster image MIME types accepted for screenshots. SVG is excluded
 *  because it can carry executable script. */
export type RasterImageMime = "image/png" | "image/jpeg" | "image/webp";

/** Detect a supported raster image format from its leading magic bytes, or
 *  return null for anything else (including SVG, HTML, or truncated files). */
export function detectRasterImageMime(bytes: Uint8Array): RasterImageMime | null {
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export type IngestResult =
  | {
      ok: true;
      payload: FeedbackPayload;
      files: IngestFiles;
      /** The server-verified raster MIME type of `files.screenshot`, when present. */
      screenshotMime?: RasterImageMime;
      /** The `events` part, read and checked: its envelope, and each
       *  event's `at` and `type`. An `input` event keeps only its `field`
       *  (never what was typed); other fields are as sent. Store this, not
       *  the raw `files.events`. */
      events?: AppEventLog;
      /** The `crash` part, read and checked. */
      crash?: CrashContext;
      /** The whole multipart body, for parts the format does not define, such
       *  as the `context` part a host's own transport adds. The request body
       *  can only be read once, so it is handed back here. */
      form: FormData;
    }
  | IngestRejection;

/**
 * Read a widget upload off a web-standard `Request`: the multipart body, the
 * `json` part validated against `FeedbackPayload`, and each file part's type
 * and size. Says nothing about project keys or origins; that is the host's
 * decision once it knows the payload.
 */
export async function parseIngest(request: Request, limits: IngestLimits): Promise<IngestResult> {
  // Fast-reject declared oversized bodies before buffering multipart data.
  // Hosts behind Hono also enforce actual streamed bytes via `bodyLimit` for
  // chunked requests without a `Content-Length` header.
  const maxBodyBytes = maxIngestBodyBytes(limits);
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      return reject(413, "Body too large");
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reject(400, "Expected multipart form data");
  }

  // --- structured json part ---
  const jsonRaw = form.get("json");
  if (typeof jsonRaw !== "string") return reject(400, "Missing json part");
  const jsonLimit = limits.jsonBytes ?? DEFAULT_JSON_BYTES;
  if (exceedsUtf8Bytes(jsonRaw, jsonLimit)) return reject(413, "json too large");
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonRaw);
  } catch {
    return reject(400, "Invalid json");
  }
  const result = feedbackSchema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, status: 400, body: { error: "Invalid payload", issues: result.error.issues } };
  }

  const feedback = result.data;

  // --- capture: a screenshot, a session recording, or a video ---
  const screenshot = file(form, "screenshot");
  let screenshotMime: RasterImageMime | undefined;
  if (screenshot) {
    // The bytes decide the format, not the declared type: a client that says
    // image/jpg, or labels a JPEG image/png, still gets its report through,
    // and an SVG or HTML page calling itself image/png does not.
    if (!screenshot.type.toLowerCase().startsWith("image/")) {
      return reject(400, "screenshot must be a PNG, JPEG, or WebP image");
    }
    if (screenshot.size > limits.screenshotBytes) return reject(413, "screenshot too large");
    const header = new Uint8Array(await screenshot.slice(0, 12).arrayBuffer());
    const detectedMime = detectRasterImageMime(header);
    if (!detectedMime) return reject(400, "screenshot must be a PNG, JPEG, or WebP image");
    screenshotMime = detectedMime;
  }

  const video = file(form, "video");
  if (video) {
    if (!video.type.startsWith("video/")) return reject(400, "video must be a video file");
    if (video.size > limits.videoBytes) return reject(413, "video too large");
  }

  const session = file(form, "session");
  if (session && session.size > limits.sessionBytes) return reject(413, "session too large");

  // --- audio (optional) ---
  // An empty clip (a recorder that handed over nothing) is no clip: the rest
  // of the report still goes through, and one with nothing else is refused
  // below like any report without content.
  const audioPart = file(form, "audio");
  const audio = audioPart && audioPart.size > 0 ? audioPart : undefined;
  if (audio) {
    if (!audio.type.startsWith("audio/")) return reject(400, "audio must be an audio file");
    if (audio.size > limits.audioBytes) return reject(413, "audio too large");
  }

  // --- a native app's steps and crash (optional) ---
  const events = file(form, "events");
  let eventLog: AppEventLog | undefined;
  if (events) {
    if (events.size > limits.eventsBytes) return reject(413, "events too large");
    const read = await readJson(events, appEventLogSchema, "events");
    if (!read.ok) return read;
    // Checked loosely, typed as the format: readers skip what they don't know.
    // Never what was typed into a field, whatever the SDK sent.
    eventLog = withoutTypedText(read.value) as AppEventLog;
  }

  const crashFile = file(form, "crash");
  let crash: CrashContext | undefined;
  if (crashFile) {
    if (crashFile.size > limits.crashBytes) return reject(413, "crash too large");
    const read = await readJson(crashFile, crashSchema, "crash");
    if (!read.ok) return read;
    const { v: _v, ...context } = read.value;
    void _v;
    crash = context;
  }

  // A bug is normally shown with a capture, but if capture fails a note or
  // voice memo still gets through; a crash is its own capture, since the
  // screen it happened on is gone. A feature request is told: it needs words,
  // typed or spoken, and a screenshot is only a bonus.
  if (feedback.kind === "feature") {
    if (!feedback.text?.trim() && !audio) return reject(400, "Missing text or audio");
  } else if (!screenshot && !video && !session && !crash && !feedback.text?.trim() && !audio) {
    return reject(400, "Missing screenshot, video, session, text or audio");
  }

  return {
    ok: true,
    payload: feedback,
    files: { screenshot, video, session, audio, events, crash: crashFile },
    ...(screenshotMime && { screenshotMime }),
    ...(eventLog && { events: eventLog }),
    ...(crash && { crash }),
    form,
  };
}

/** A JSON part, parsed and checked against `schema`. */
async function readJson<T>(
  part: File,
  schema: z.ZodType<T>,
  name: string,
): Promise<{ ok: true; value: T } | IngestRejection> {
  if (!part.type.startsWith("application/json")) return reject(400, `${name} must be application/json`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await part.text());
  } catch {
    return reject(400, `Invalid ${name} json`);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, status: 400, body: { error: `Invalid ${name}`, issues: result.error.issues } };
  }
  return { ok: true, value: result.data };
}

function file(form: FormData, name: string): File | undefined {
  const value = form.get(name);
  return value instanceof File ? value : undefined;
}

function exceedsUtf8Bytes(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return true;
  if (text.length * 3 <= maxBytes) return false;
  return utf8.encode(text).byteLength > maxBytes;
}

function reject(status: 400 | 413, error: string): IngestRejection {
  return { ok: false, status, body: { error } };
}
