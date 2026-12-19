import { mimeForKey } from "../storage/mime.ts";
import {
  type ByteRange,
  RangeNotSatisfiableError,
  resolveByteRange,
  type Storage,
  type StorageStream,
} from "../storage/types.ts";

export type ParsedRange =
  | { kind: "none" }
  | { kind: "range"; range: ByteRange }
  | { kind: "invalid" };

/**
 * Parses a single-range HTTP `Range` header (`bytes=start-end`, `bytes=start-`,
 * or `bytes=-suffix`). Multi-range requests and non-`bytes` units return
 * `{ kind: "none" }` so callers serve the full `200 OK` stream. Malformed
 * `bytes=` ranges return `{ kind: "invalid" }` so callers answer `416`.
 */
export function parseRangeHeader(header: string | null | undefined): ParsedRange {
  if (!header) return { kind: "none" };
  const trimmed = header.trim();
  if (!trimmed) return { kind: "none" };

  const eq = trimmed.indexOf("=");
  if (eq === -1) return { kind: "invalid" };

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
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "invalid" };
    return { kind: "range", range: { suffix } };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0) return { kind: "invalid" };

  if (!endStr) return { kind: "range", range: { start } };

  const end = Number(endStr);
  if (!Number.isSafeInteger(end) || end < start) return { kind: "invalid" };
  return { kind: "range", range: { start, end } };
}

export interface FileResponseOptions {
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
    if (storage.readStream) {
      stream =
        parsed.kind === "invalid"
          ? await storage.readStream(key, { suffix: 0 })
          : await storage.readStream(key, parsed.kind === "range" ? parsed.range : undefined);
    } else if (storage.read) {
      stream = readFallbackStream(await storage.read(key), parsed);
    } else {
      return notFoundResponse();
    }
  } catch (err) {
    if (err instanceof RangeNotSatisfiableError) {
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${err.size}`,
          "Accept-Ranges": "bytes",
        },
      });
    }
    return notFoundResponse();
  }

  const baseHeaders: Record<string, string> = {
    "Content-Type": mimeForKey(key),
    "Accept-Ranges": "bytes",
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

function readFallbackStream(bytes: Uint8Array, parsed: ParsedRange): StorageStream {
  const size = bytes.byteLength;
  if (parsed.kind === "invalid") throw new RangeNotSatisfiableError(size);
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
