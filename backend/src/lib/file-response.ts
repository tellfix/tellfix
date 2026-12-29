import { contentDispositionForKey, mimeForKey } from "../storage/mime.ts";
import {
  type ByteRange,
  RangeNotSatisfiableError,
  resolveByteRange,
  type Storage,
  type StorageStream,
} from "../storage/types.ts";

type ParsedRange = { kind: "none" } | { kind: "range"; range: ByteRange } | { kind: "invalid" };

/**
 * Parses a single-range HTTP `Range` header (`bytes=start-end`, `bytes=start-`,
 * or `bytes=-suffix`). Multi-range requests and non-`bytes` units return
 * `{ kind: "none" }` so callers serve the full `200 OK` stream. Malformed
 * `bytes=` ranges return `{ kind: "invalid" }` so callers answer `416`; a
 * header with no unit at all is ignored.
 */
export function parseRangeHeader(header: string | null | undefined): ParsedRange {
  if (!header) return { kind: "none" };
  const trimmed = header.trim();
  if (!trimmed) return { kind: "none" };

  // No unit at all: not a byte range this server understands, so it is
  // ignored like any unknown unit (RFC 9110 lets a server ignore Range).
  const eq = trimmed.indexOf("=");
  if (eq === -1) return { kind: "none" };

  const unit = trimmed.slice(0, eq).trim().toLowerCase();
  if (unit !== "bytes") return { kind: "none" };

  const spec = trimmed.slice(eq + 1).trim();
  if (spec.includes(",")) return { kind: "none" };

  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { kind: "invalid" };

  const startStr = match[1] ?? "";
  const endStr = match[2] ?? "";
  if (!startStr && !endStr) return { kind: "invalid" };

  if (!startStr) {
    const suffix = Number(endStr);
    if (suffix <= 0) return { kind: "invalid" };
    // A suffix longer than any object is the whole object.
    if (!Number.isSafeInteger(suffix)) return { kind: "range", range: { start: 0 } };
    return { kind: "range", range: { suffix } };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0) return { kind: "invalid" };

  if (!endStr) return { kind: "range", range: { start } };

  const end = Number(endStr);
  // Some clients send a huge sentinel end: it is clamped to EOF like any end
  // past the object (RFC 9110 14.1.2), so it reads as open-ended.
  if (!Number.isSafeInteger(end)) return { kind: "range", range: { start } };
  if (end < start) return { kind: "invalid" };
  return { kind: "range", range: { start, end } };
}

interface FileResponseOptions {
  rangeHeader?: string | null;
  headers?: Record<string, string>;
}

/**
 * Streams a stored object from `storage` with HTTP Range support (`200`, `206`,
 * `416`, `404`). Prefers `storage.readStream` and falls back to `storage.read`
 * for custom drivers that do not implement streaming.
 */
export async function fileResponse(
  storage: Storage,
  key: string,
  options: FileResponseOptions = {},
): Promise<Response> {
  const parsed = parseRangeHeader(options.rangeHeader);

  let stream: StorageStream;
  try {
    if (parsed.kind === "invalid") {
      // A malformed bytes= range: answer 416 with the object's size, which
      // needs the object to exist. Ask for it whole and drop the body.
      if (storage.readStream) {
        const whole = await storage.readStream(key);
        await whole.body.cancel().catch(() => undefined);
        return rangeNotSatisfiable(whole.size);
      }
      if (storage.read) return rangeNotSatisfiable((await storage.read(key)).byteLength);
      return notFoundResponse();
    }
    if (storage.readStream) {
      stream = await storage.readStream(key, parsed.kind === "range" ? parsed.range : undefined);
    } else if (storage.read) {
      stream = readFallbackStream(await storage.read(key), parsed);
    } else {
      return notFoundResponse();
    }
  } catch (err) {
    if (err instanceof RangeNotSatisfiableError) return rangeNotSatisfiable(err.size);
    return notFoundResponse();
  }

  const disposition = contentDispositionForKey(key);
  const baseHeaders: Record<string, string> = {
    "Content-Type": mimeForKey(key),
    "Accept-Ranges": "bytes",
    // Stored bytes are user uploads: never let a browser sniff them into HTML.
    "X-Content-Type-Options": "nosniff",
    ...(disposition && { "Content-Disposition": disposition }),
    ...options.headers,
  };

  if (stream.range) {
    const { start, end } = stream.range;
    return new Response(stream.body, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${stream.size}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }

  return new Response(stream.body, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(stream.size),
    },
  });
}

// Not cached (unlike the routes' success headers): a 416 is about the request,
// not the file.
function rangeNotSatisfiable(size: number): Response {
  return new Response(null, {
    status: 416,
    headers: {
      "Content-Range": `bytes */${size}`,
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function readFallbackStream(bytes: Uint8Array, parsed: ParsedRange): StorageStream {
  const size = bytes.byteLength;
  if (parsed.kind === "range") {
    const resolved = resolveByteRange(size, parsed.range);
    if (!resolved) throw new RangeNotSatisfiableError(size);
    return {
      body: streamFromBytes(bytes.subarray(resolved.start, resolved.end + 1)),
      size,
      range: resolved,
    };
  }
  return { body: streamFromBytes(bytes), size };
}

function streamFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
}

function notFoundResponse(): Response {
  return new Response(JSON.stringify({ error: "Not found" }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });
}

/** Stream through Tellfix even for URL-only drivers. A guest share can
 * expire and a report can age out before a storage URL expires. */
export async function protectedFile(
  storage: Storage,
  key: string,
  rangeHeader?: string,
  extraHeaders: Record<string, string> = { "Cache-Control": "private, no-store" },
): Promise<Response> {
  if (storage.readStream || storage.read) {
    return fileResponse(storage, key, { rangeHeader, headers: extraHeaders });
  }
  let upstream: Response;
  try {
    upstream = await fetch(await storage.presignGet(key), {
      headers: rangeHeader ? { range: rangeHeader } : {},
    });
  } catch {
    return notFoundResponse();
  }
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    if (upstream.status === 416) return new Response(null, { status: 416, headers: { "Accept-Ranges": "bytes" } });
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json", ...extraHeaders },
    });
  }
  const disposition = contentDispositionForKey(key);
  const headers = new Headers({
    ...extraHeaders,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    ...(disposition && { "Content-Disposition": disposition }),
  });
  if (!headers.has("Content-Type")) headers.set("Content-Type", mimeForKey(key));
  for (const name of ["content-length", "content-range"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
