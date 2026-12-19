import { createDeflate } from "node:zlib";
import { decode, encode } from "fast-png";
import { describe, expect, it } from "vitest";

import { cropRegion } from "./crop.ts";

/** CRC32 table for constructing valid PNG chunks in tests. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Build a valid solid-zero PNG of arbitrary dimensions without allocating the
 *  full uncompressed frame (e.g. an 8000x8000 bomb compresses to ~249 KB). */
async function solidPng(width: number, height: number, bitDepth = 8, colorType = 6): Promise<Uint8Array> {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;

  const bytesPerPixel = colorType === 6 ? (bitDepth === 16 ? 8 : 4) : colorType === 3 ? 1 : 3;
  const row = new Uint8Array(1 + width * bytesPerPixel);
  const idat = await new Promise<Uint8Array>((resolve, reject) => {
    const deflater = createDeflate({ level: 9 });
    const parts: Buffer[] = [];
    deflater.on("data", (chunk: Buffer) => parts.push(chunk));
    deflater.on("error", reject);
    deflater.on("end", () => resolve(new Uint8Array(Buffer.concat(parts))));
    for (let y = 0; y < height; y++) deflater.write(row);
    deflater.end();
  });

  const chunks = [sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))];
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** An RGBA PNG whose every pixel encodes its own position: R = x, G = y. */
function png(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = x % 256;
      data[i + 1] = y % 256;
      data[i + 3] = 255;
    }
  }
  return encode({ width, height, data, channels: 4, depth: 8 });
}

function size(buf: Uint8Array | null) {
  if (!buf) return null;
  const { width, height } = decode(buf);
  return { width, height };
}

/** The [R, G] of the crop's top-left pixel: where it was in the original. */
function origin(buf: Uint8Array | null) {
  if (!buf) return null;
  const { data } = decode(buf);
  return [data[0], data[1]];
}

const region = { x: 10, y: 20, width: 100, height: 50 };

describe("cropRegion", () => {
  it("crops CSS pixels 1:1 from a 1x shot", async () => {
    const crop = await cropRegion(png(400, 300), region, 400);
    expect(size(crop)).toEqual({ width: 100, height: 50 });
    expect(origin(crop)).toEqual([10, 20]);
  });

  it("scales the region up for a 2x (Retina) shot", async () => {
    const crop = await cropRegion(png(800, 600), region, 400);
    expect(size(crop)).toEqual({ width: 200, height: 100 });
    expect(origin(crop)).toEqual([20, 40]);
  });

  it("clamps a region that runs past the edge", async () => {
    const crop = await cropRegion(png(800, 600), { x: 350, y: 0, width: 200, height: 50 }, 400);
    expect(size(crop)).toEqual({ width: 100, height: 100 });
  });

  it("returns null for a degenerate region", async () => {
    expect(await cropRegion(png(400, 300), { x: 0, y: 0, width: 1, height: 1 }, 400)).toBeNull();
  });

  it("crops a palette PNG into plain RGB", async () => {
    const indexes = new Uint8Array(40 * 30).map((_, i) => (i % 40 < 20 ? 0 : 1));
    const image = encode({
      width: 40,
      height: 30,
      data: indexes,
      channels: 1,
      depth: 8,
      palette: [
        [255, 0, 0],
        [0, 0, 255],
      ],
    });
    const crop = await cropRegion(image, { x: 18, y: 0, width: 4, height: 4 }, 40);
    const out = crop && decode(crop);
    expect(out?.channels).toBe(3);
    // Columns 18-19 are red, 20-21 blue.
    expect(Array.from(out?.data.subarray(0, 12) ?? [])).toEqual([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
  });

  it("crops a normal HiDPI (4K) screenshot", async () => {
    const shot = await solidPng(3840, 2160);
    const crop = await cropRegion(shot, { x: 100, y: 100, width: 120, height: 60 }, 1920);
    expect(size(crop)).toEqual({ width: 240, height: 120 });
  });

  it("returns null for non-PNG and malformed PNG headers without decoding", async () => {
    expect(await cropRegion(new Uint8Array([1, 2, 3]), region, 400)).toBeNull();
    // JPEG header
    expect(await cropRegion(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]), region, 400)).toBeNull();
    // WebP header
    expect(await cropRegion(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0]), region, 400)).toBeNull();
    // Valid PNG signature with truncated IHDR
    expect(
      await cropRegion(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), region, 400),
    ).toBeNull();
  });

  it("returns null for an 8000x8000 solid PNG bomb without decoding", async () => {
    const bomb = await solidPng(8000, 8000);
    expect(bomb.byteLength).toBeLessThan(512 * 1024);

    const beforeRss = process.memoryUsage().rss;
    const crop = await cropRegion(bomb, { x: 0, y: 0, width: 10, height: 10 }, 1000);
    const afterRss = process.memoryUsage().rss;

    expect(crop).toBeNull();
    expect(afterRss - beforeRss).toBeLessThan(32 * 1024 * 1024);
  });

  it("enforces decoded byte caps for 16-bit and palette PNGs", async () => {
    const headerOnly = (width: number, height: number, bitDepth: number, colorType: number) => {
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

    // 4000x4000 16-bit RGBA = 128 MB (> 100 MiB default cap), even though pixels < 25M.
    expect(await cropRegion(headerOnly(4000, 4000, 16, 6), region, 400)).toBeNull();
    // Palette expands to up to 4 bytes/pixel: 100x100 = 40,000 bytes exceeds a 20,000-byte cap.
    expect(
      await cropRegion(headerOnly(100, 100, 8, 3), region, 400, {
        maxWidth: 7680,
        maxHeight: 7680,
        maxPixels: 25_000_000,
        maxDecodedBytes: 20_000,
      }),
    ).toBeNull();
  });
});
