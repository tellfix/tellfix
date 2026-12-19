import type { Region } from "@tellfix/shared";
import { encode } from "fast-png";
import { Unzlib } from "fflate";

/** How much work one crop may do. The crop runs on Cloudflare Workers, where
 *  an isolate has 128 MB, so the whole image is never decoded: rows are
 *  inflated and unfiltered one at a time, two rows are kept, and only the
 *  cropped pixels are stored. */
export interface CropLimits {
  /** Most inflated image bytes worked through (CPU, not memory). A 12032x6768
   *  RGBA shot (a 6K display at 2x) is 326 MB, all of it read for a region
   *  at the bottom. */
  maxScanBytes: number;
  /** Most bytes in one stored row. 1 MiB is 262,144 RGBA pixels across. */
  maxRowBytes: number;
  /** Most bytes in the cropped pixels; encoding needs about three times this.
   *  16 MiB is 2560x1600 RGBA, a 1280x800 CSS-pixel region at 2x. */
  maxCropBytes: number;
}

export const CROP_LIMITS: CropLimits = {
  maxScanBytes: 512 * 1024 * 1024,
  maxRowBytes: 1024 * 1024,
  maxCropBytes: 16 * 1024 * 1024,
};

/** Inflate input fed at a time. Deflate expands at most about 1032:1, so one
 *  push makes at most about 4 MB, whatever the file claims. */
const INFLATE_SLICE = 4096;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Samples per pixel as stored, by colour type. */
const STORED_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const VALID_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

/** Adam7 passes as [x start, y start, x step, y step]. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
const NOT_INTERLACED = [[0, 0, 1, 1]] as const;

interface Png {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  interlaced: boolean;
  palette: Uint8Array | null;
  transparency: Uint8Array | null;
  data: Uint8Array[];
}

/** Read a PNG's chunks without inflating anything. Throws on anything a
 *  decoder could be fooled by: a missing or second IHDR, a chunk that runs
 *  past the end, an IHDR no PNG may have. */
function readChunks(bytes: Uint8Array): Png {
  if (bytes.length < SIGNATURE.length || SIGNATURE.some((b, i) => bytes[i] !== b)) {
    throw new Error("not a PNG");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let png: Png | null = null;
  let pos = SIGNATURE.length;
  while (pos + 8 <= bytes.length) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const start = pos + 8;
    const end = start + length;
    if (end + 4 > bytes.length) throw new Error(`PNG chunk ${type} runs past the end of the file`);
    const chunk = bytes.subarray(start, end);
    pos = end + 4;

    if (type === "IHDR") {
      if (png) throw new Error("PNG has more than one IHDR");
      png = readHeader(chunk);
      continue;
    }
    if (!png) throw new Error("PNG does not start with IHDR");
    if (type === "IEND") break;
    if (type === "PLTE") png.palette = chunk;
    else if (type === "tRNS") png.transparency = chunk;
    else if (type === "IDAT") png.data.push(chunk);
  }
  if (!png) throw new Error("PNG has no IHDR");
  if (png.data.length === 0) throw new Error("PNG has no image data");
  if (png.colorType === 3 && (!png.palette || png.palette.length === 0 || png.palette.length % 3 !== 0)) {
    throw new Error("palette PNG has no valid PLTE");
  }
  return png;
}

function readHeader(chunk: Uint8Array): Png {
  if (chunk.length !== 13) throw new Error("PNG IHDR is not 13 bytes");
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  const width = view.getUint32(0);
  const height = view.getUint32(4);
  const [depth = 0, colorType = 0, compression, filter, interlace = 0] = chunk.subarray(8);
  if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) {
    throw new Error(`PNG is ${width}x${height}`);
  }
  if (!VALID_DEPTHS[colorType]?.includes(depth)) {
    throw new Error(`PNG colour type ${colorType} at depth ${depth}`);
  }
  if (compression !== 0 || filter !== 0 || interlace > 1) throw new Error("PNG IHDR has unknown methods");
  return { width, height, depth, colorType, interlaced: interlace === 1, palette: null, transparency: null, data: [] };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undo one row's filter in place. `row[0]` is the filter type. */
function unfilter(row: Uint8Array, prev: Uint8Array, bpp: number): void {
  const n = row.length;
  const filter = row[0];
  if (filter === 0) return;
  if (filter === undefined || filter > 4) throw new Error(`PNG row has unknown filter ${filter}`);
  for (let i = 1; i < n; i++) {
    const left = i > bpp ? (row[i - bpp] ?? 0) : 0;
    const up = prev[i] ?? 0;
    let predicted = left;
    if (filter === 2) predicted = up;
    else if (filter === 3) predicted = (left + up) >> 1;
    else if (filter === 4) predicted = paeth(left, up, i > bpp ? (prev[i - bpp] ?? 0) : 0);
    row[i] = ((row[i] ?? 0) + predicted) & 0xff;
  }
}

/** Crop the highlighted region out of a screenshot into its own PNG. The region is
 *  in CSS pixels, scaled by the shot's width over the viewport width.
 *  Best-effort: returns null for a degenerate/out-of-bounds region, and throws on
 *  a malformed PNG or one too large to crop within `limits`, for the caller to
 *  log and store the report without the crop. The widget sends PNG, so this
 *  only reads PNG; it is plain JavaScript, so it runs on Workers as well as Node. */
export async function cropRegion(
  image: Uint8Array,
  region: Region,
  viewportWidth: number,
  limits: CropLimits = CROP_LIMITS,
): Promise<Uint8Array | null> {
  const png = readChunks(image);
  const { width: W, height: H, depth, colorType } = png;
  const scale = viewportWidth > 0 ? W / viewportWidth : 1;

  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
  const left = clamp(Math.round(region.x * scale), 0, W - 1);
  const top = clamp(Math.round(region.y * scale), 0, H - 1);
  const width = clamp(Math.round(region.width * scale), 1, W - left);
  const height = clamp(Math.round(region.height * scale), 1, H - top);
  if (width < 2 || height < 2) return null;

  const stored = STORED_CHANNELS[colorType] ?? 1;
  const bitsPerPixel = stored * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const rowBytes = (w: number) => Math.ceil((w * bitsPerPixel) / 8);

  // A palette image crops as plain RGB(A): its indexes mean nothing without
  // it. Greyscale under 8 bits widens to 8.
  const palette = colorType === 3 ? png.palette : null;
  const alpha = palette ? png.transparency : null;
  if (palette && alpha && alpha.length > palette.length / 3) throw new Error("PNG tRNS is longer than its palette");
  const channels = palette ? (alpha ? 4 : 3) : stored;
  const outDepth = depth === 16 ? 16 : 8;
  const cropBytes = width * height * channels * (outDepth / 8);
  if (cropBytes > limits.maxCropBytes) throw new Error(`crop of ${width}x${height} is too large`);
  if (rowBytes(W) > limits.maxRowBytes) throw new Error(`PNG is too wide to crop (${W} px)`);

  // Each pass, and how many of its rows are read. Without interlacing the
  // rows below the region never are.
  const passes = (png.interlaced ? ADAM7 : NOT_INTERLACED)
    .map(([xs, ys, dx, dy]) => {
      const w = Math.max(0, Math.ceil((W - xs) / dx));
      const h = Math.max(0, Math.ceil((H - ys) / dy));
      return { xs, ys, dx, dy, w, rows: png.interlaced ? h : top + height };
    })
    .filter((p) => p.w > 0 && p.rows > 0);
  const scanBytes = passes.reduce((sum, p) => sum + p.rows * (1 + rowBytes(p.w)), 0);
  if (scanBytes > limits.maxScanBytes) throw new Error(`PNG is too large to crop (${W}x${H})`);

  const out = outDepth === 16 ? new Uint16Array(width * height * channels) : new Uint8Array(width * height * channels);
  const scaleGrey = colorType === 0 && depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  const mask = (1 << depth) - 1;

  const sample = (row: Uint8Array, i: number): number => {
    if (depth === 8) return row[1 + i] ?? 0;
    if (depth === 16) return ((row[1 + 2 * i] ?? 0) << 8) | (row[2 + 2 * i] ?? 0);
    const bit = i * depth;
    return ((row[1 + (bit >> 3)] ?? 0) >> (8 - depth - (bit & 7))) & mask;
  };

  const keepRow = (row: Uint8Array, y: number, pass: (typeof passes)[number]) => {
    if (y < top || y >= top + height) return;
    const first = Math.max(0, Math.ceil((left - pass.xs) / pass.dx));
    for (let c = first; ; c++) {
      const x = pass.xs + c * pass.dx;
      if (x >= left + width || c >= pass.w) break;
      const at = ((y - top) * width + (x - left)) * channels;
      if (palette) {
        const index = sample(row, c);
        if (index * 3 + 2 >= palette.length) throw new Error("PNG palette index out of range");
        out.set(palette.subarray(index * 3, index * 3 + 3), at);
        if (alpha) out[at + 3] = alpha[index] ?? 255;
      } else {
        for (let k = 0; k < stored; k++) out[at + k] = sample(row, c * stored + k) * scaleGrey;
      }
    }
  };

  // Inflate a slice at a time, assembling rows as the bytes come, and stop
  // once the region's last row is in. Bytes past what the header promised
  // are never inflated, so a small IHDR over a huge IDAT costs nothing.
  let passIndex = 0;
  let pass = passes[0];
  let r = 0;
  let filled = 0;
  let row = new Uint8Array(pass ? 1 + rowBytes(pass.w) : 0);
  let prev = new Uint8Array(row.length);
  const take = (chunk: Uint8Array) => {
    let i = 0;
    while (pass && i < chunk.length) {
      const n = Math.min(row.length - filled, chunk.length - i);
      row.set(chunk.subarray(i, i + n), filled);
      filled += n;
      i += n;
      if (filled < row.length) return;
      unfilter(row, prev, bpp);
      keepRow(row, pass.ys + r * pass.dy, pass);
      [row, prev] = [prev, row];
      filled = 0;
      if (++r < pass.rows) continue;
      pass = passes[++passIndex];
      r = 0;
      row = new Uint8Array(pass ? 1 + rowBytes(pass.w) : 0);
      prev = new Uint8Array(row.length);
    }
  };
  const done = () => pass === undefined;
  const inflater = new Unzlib(take);
  for (const part of png.data) {
    for (let i = 0; i < part.length; i += INFLATE_SLICE) {
      inflater.push(part.subarray(i, i + INFLATE_SLICE), false);
      if (done()) break;
    }
    if (done()) break;
  }
  // The last few bytes of a stream are only inflated once it is ended.
  if (!done()) inflater.push(new Uint8Array(0), true);
  if (!done()) throw new Error("PNG image data ends early");

  return encode({ width, height, data: out, channels, depth: outDepth });
}
