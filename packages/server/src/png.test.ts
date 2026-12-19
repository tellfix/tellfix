import { describe, expect, it } from "vitest";
import {
  DEFAULT_PNG_BOUNDS,
  PNG_HEADER_BYTES,
  hasPngSignature,
  isPngWithinBounds,
  parsePngIhdr,
} from "./png.ts";

/** Build a minimal 33-byte PNG signature + IHDR chunk for testing header parsing. */
function makeIhdr(opts: {
  width: number;
  height: number;
  bitDepth?: number;
  colorType?: number;
  compression?: number;
  filter?: number;
  interlace?: number;
  chunkLength?: number;
  chunkType?: number;
}): Uint8Array {
  const bytes = new Uint8Array(PNG_HEADER_BYTES);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, opts.chunkLength ?? 13, false);
  view.setUint32(12, opts.chunkType ?? 0x49484452, false);
  view.setUint32(16, opts.width, false);
  view.setUint32(20, opts.height, false);
  view.setUint8(24, opts.bitDepth ?? 8);
  view.setUint8(25, opts.colorType ?? 6);
  view.setUint8(26, opts.compression ?? 0);
  view.setUint8(27, opts.filter ?? 0);
  view.setUint8(28, opts.interlace ?? 0);
  return bytes;
}

describe("parsePngIhdr", () => {
  it("parses valid RGBA, RGB, grayscale, palette, and 16-bit headers", () => {
    const rgba = parsePngIhdr(makeIhdr({ width: 3840, height: 2160, bitDepth: 8, colorType: 6 }));
    expect(rgba).toEqual({
      width: 3840,
      height: 2160,
      bitDepth: 8,
      colorType: 6,
      channels: 4,
      bytesPerChannel: 1,
      pixels: 3840 * 2160,
      decodedBytes: 3840 * 2160 * 4,
    });
    expect(isPngWithinBounds(rgba!)).toBe(true);

    // Palette expands to up to 4 channels (RGBA with tRNS).
    const palette = parsePngIhdr(makeIhdr({ width: 100, height: 200, bitDepth: 8, colorType: 3 }));
    expect(palette?.channels).toBe(4);
    expect(palette?.bytesPerChannel).toBe(1);
    expect(palette?.decodedBytes).toBe(100 * 200 * 4);

    // 16-bit RGBA uses 8 bytes per pixel (4 channels * 2 bytes).
    const rgba16 = parsePngIhdr(makeIhdr({ width: 4000, height: 4000, bitDepth: 16, colorType: 6 }));
    expect(rgba16?.bytesPerChannel).toBe(2);
    expect(rgba16?.decodedBytes).toBe(4000 * 4000 * 4 * 2);
    // 16M pixels is under the 25M pixel cap, but 128 MB exceeds the 100 MiB decoded cap.
    expect(isPngWithinBounds(rgba16!)).toBe(false);
  });

  it("handles subarrays with a non-zero byteOffset", () => {
    const ihdr = makeIhdr({ width: 640, height: 480 });
    const padded = new Uint8Array(ihdr.length + 10);
    padded.set(ihdr, 7);
    const slice = padded.subarray(7, 7 + ihdr.length);
    expect(parsePngIhdr(slice)?.width).toBe(640);
    expect(parsePngIhdr(slice)?.height).toBe(480);
  });

  it("rejects missing signature, truncated input, and malformed IHDR fields", () => {
    expect(hasPngSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
    expect(parsePngIhdr(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10 }).subarray(0, 28))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 0, height: 10 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 0 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 0x80000000, height: 10 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, chunkLength: 12 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, chunkType: 0x49444154 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, colorType: 5 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, colorType: 3, bitDepth: 16 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, compression: 1 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, filter: 1 }))).toBeNull();
    expect(parsePngIhdr(makeIhdr({ width: 10, height: 10, interlace: 2 }))).toBeNull();
  });

  it("enforces width, height, pixel, and decoded-byte limits", () => {
    const wide = parsePngIhdr(makeIhdr({ width: DEFAULT_PNG_BOUNDS.maxWidth + 1, height: 10 }))!;
    expect(isPngWithinBounds(wide)).toBe(false);

    const tall = parsePngIhdr(makeIhdr({ width: 10, height: DEFAULT_PNG_BOUNDS.maxHeight + 1 }))!;
    expect(isPngWithinBounds(tall)).toBe(false);

    const manyPixels = parsePngIhdr(makeIhdr({ width: 5001, height: 5000, colorType: 0, bitDepth: 8 }))!;
    expect(isPngWithinBounds(manyPixels)).toBe(false);

    const bomb = parsePngIhdr(makeIhdr({ width: 8000, height: 8000, colorType: 6, bitDepth: 8 }))!;
    expect(isPngWithinBounds(bomb)).toBe(false);
  });
});
