import { createDeflate, deflateSync } from "node:zlib";
import { decode, encode } from "fast-png";
import { describe, expect, it, vi } from "vitest";

import { CROP_LIMITS, createCropPool, cropRegion } from "./crop.ts";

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

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  // The crop does not check CRCs, and neither does fast-png by default.
  return out;
}

function ihdr(width: number, height: number, depth: number, colorType: number, interlace = 0): Uint8Array {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data.set([depth, colorType, 0, 0, interlace], 8);
  return chunk("IHDR", data);
}

function file(...chunks: Uint8Array[]): Uint8Array {
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ...chunks,
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const SAMPLES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Pack one row of samples at `depth` bits and filter it with `filter`. */
function filteredRow(samples: number[], depth: number, bpp: number, prev: Uint8Array, filter: number) {
  const raw = new Uint8Array(Math.ceil((samples.length * depth) / 8));
  samples.forEach((v, i) => {
    if (depth === 16) {
      raw[2 * i] = v >> 8;
      raw[2 * i + 1] = v & 0xff;
    } else if (depth === 8) raw[i] = v;
    else raw[(i * depth) >> 3]! |= v << (8 - depth - ((i * depth) & 7));
  });
  const out = new Uint8Array(1 + raw.length);
  out[0] = filter;
  for (let i = 0; i < raw.length; i++) {
    const a = i >= bpp ? raw[i - bpp]! : 0;
    const b = prev[i] ?? 0;
    const c = i >= bpp ? (prev[i - bpp] ?? 0) : 0;
    const p = a + b - c;
    const pred = [
      0,
      a,
      b,
      (a + b) >> 1,
      Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
        ? a
        : Math.abs(p - b) <= Math.abs(p - c)
          ? b
          : c,
    ][filter]!;
    out[1 + i] = (raw[i]! - pred) & 0xff;
  }
  return { out, raw };
}

const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

/** A PNG of `pixels[y][x]` (each a list of samples), every row filtered with
 *  `filter`, interlaced or not, built by hand so every filter and layout the
 *  crop must read is covered. */
function handmade(opts: {
  pixels: number[][][];
  depth: number;
  colorType: number;
  filter: number;
  interlace?: boolean;
  extra?: Uint8Array[];
}): Uint8Array {
  const { pixels, depth, colorType, filter, interlace = false, extra = [] } = opts;
  const H = pixels.length;
  const W = pixels[0]!.length;
  const bpp = Math.max(1, (SAMPLES[colorType]! * depth) >> 3);
  const rows: Uint8Array[] = [];
  for (const [xs, ys, dx, dy] of interlace ? PASSES : [[0, 0, 1, 1]]) {
    let prev = new Uint8Array(0);
    for (let y = ys!; y < H; y += dy!) {
      const samples: number[] = [];
      for (let x = xs!; x < W; x += dx!) samples.push(...pixels[y]![x]!);
      if (samples.length === 0) break;
      const { out, raw } = filteredRow(samples, depth, bpp, prev, filter);
      rows.push(out);
      prev = raw;
    }
  }
  const idat = deflateSync(Buffer.concat(rows));
  return file(ihdr(W, H, depth, colorType, interlace ? 1 : 0), ...extra, chunk("IDAT", new Uint8Array(idat)));
}

/** A `w` x `h` image of pseudo-random samples below `max`. */
function noise(w: number, h: number, channels: number, max: number, seed = 7): number[][][] {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) % max;
  return Array.from({ length: h }, () => Array.from({ length: w }, () => Array.from({ length: channels }, next)));
}

/** What the crop should hold: the region's pixels, row by row. */
function expected(pixels: number[][][], left: number, top: number, w: number, h: number, map = (p: number[]) => p) {
  const out: number[] = [];
  for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) out.push(...map(pixels[y]![x]!));
  return out;
}

const region = { x: 10, y: 20, width: 100, height: 50 };
const cut = { x: 5, y: 3, width: 17, height: 11 };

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

  it("throws on bytes that are not a PNG, for the caller to log and skip", async () => {
    await expect(cropRegion(new Uint8Array([1, 2, 3]), region, 400)).rejects.toThrow();
    // The PNG magic alone, then junk.
    await expect(cropRegion(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), region, 400)).rejects.toThrow();
    // A header and no image data.
    await expect(cropRegion(file(ihdr(400, 300, 8, 6)), region, 400)).rejects.toThrow("no image data");
  });

  it.each([false, true].flatMap((interlace) => [0, 1, 2, 3, 4].map((filter) => ({ interlace, filter }))))(
    "reads filter $filter, interlaced $interlace",
    async ({ interlace, filter }) => {
      const pixels = noise(37, 23, 4, 256);
      const crop = await cropRegion(handmade({ pixels, depth: 8, colorType: 6, filter, interlace }), cut, 37);
      const out = decode(crop!);
      expect([out.width, out.height, out.channels]).toEqual([17, 11, 4]);
      expect(Array.from(out.data)).toEqual(expected(pixels, 5, 3, 17, 11));
    },
  );

  it("keeps 16-bit samples", async () => {
    const pixels = noise(30, 20, 3, 65536);
    const crop = await cropRegion(handmade({ pixels, depth: 16, colorType: 2, filter: 4 }), cut, 30);
    const out = decode(crop!);
    expect([out.depth, out.channels]).toEqual([16, 3]);
    expect(Array.from(out.data)).toEqual(expected(pixels, 5, 3, 17, 11));
  });

  it("widens greyscale under 8 bits to 8", async () => {
    const pixels = noise(30, 20, 1, 16);
    const crop = await cropRegion(handmade({ pixels, depth: 4, colorType: 0, filter: 1, interlace: true }), cut, 30);
    const out = decode(crop!);
    expect([out.depth, out.channels]).toEqual([8, 1]);
    expect(Array.from(out.data)).toEqual(expected(pixels, 5, 3, 17, 11, ([v]) => [v! * 17]));
  });

  it("crops a 2-bit palette PNG with transparency into RGBA", async () => {
    const pixels = noise(30, 20, 1, 4);
    const plte = chunk("PLTE", new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9]));
    const trns = chunk("tRNS", new Uint8Array([0, 128]));
    const image = handmade({ pixels, depth: 2, colorType: 3, filter: 2, extra: [plte, trns] });
    const colours = [
      [255, 0, 0, 0],
      [0, 255, 0, 128],
      [0, 0, 255, 255],
      [9, 9, 9, 255],
    ];
    const out = decode((await cropRegion(image, cut, 30))!);
    expect(out.channels).toBe(4);
    expect(Array.from(out.data)).toEqual(expected(pixels, 5, 3, 17, 11, ([i]) => colours[i!]!));
  });

  it("refuses a second IHDR, which a decoder would read as the real size", async () => {
    const pixels = noise(16, 16, 4, 256);
    const image = handmade({ pixels, depth: 8, colorType: 6, filter: 0, extra: [ihdr(8000, 8000, 8, 6)] });
    await expect(cropRegion(image, { x: 0, y: 0, width: 8, height: 8 }, 16)).rejects.toThrow("more than one IHDR");
  });

  it("inflates only what the header promises, however much data follows", async () => {
    // 100x100 RGBA needs 40,100 bytes; the IDAT holds 64 MB of zeros in 64 KB.
    const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(100 * 1024);
    const image = file(ihdr(100, 100, 8, 6), chunk("IDAT", new Uint8Array(bomb)));
    const started = performance.now();
    expect(size(await cropRegion(image, { x: 0, y: 0, width: 50, height: 50 }, 100))).toEqual({
      width: 50,
      height: 50,
    });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("crops a 6K display's screenshot at 2x without decoding the whole of it", async () => {
    // 12032x6768 RGBA is 326 MB decoded; it is read two rows at a time.
    const W = 12032;
    const H = 6768;
    const rows = await new Promise<Buffer>((resolve, reject) => {
      const deflate = createDeflate({ level: 9 });
      const parts: Buffer[] = [];
      deflate.on("data", (part: Buffer) => parts.push(part));
      deflate.on("error", reject);
      deflate.on("end", () => resolve(Buffer.concat(parts)));
      const row = Buffer.alloc(1 + W * 4);
      for (let y = 0; y < H; y++) deflate.write(row);
      deflate.end();
    });
    const image = file(ihdr(W, H, 8, 6), chunk("IDAT", new Uint8Array(rows)));
    // Well under the 5 MB upload cap, so a real upload can be this big.
    expect(image.length).toBeLessThan(1024 * 1024);
    // A region near the bottom, so nearly every row is read.
    const crop = await cropRegion(image, { x: 2900, y: 3300, width: 100, height: 60 }, W / 2);
    expect(size(crop)).toEqual({ width: 200, height: 120 });
  }, 30_000);

  it("throws, for the caller to skip the crop, when a shot is past the limits", async () => {
    const image = png(400, 300);
    const tight = { ...CROP_LIMITS };
    // The region alone is 100x50x4 = 20,000 bytes.
    await expect(cropRegion(image, region, 400, { ...tight, maxCropBytes: 19_999 })).rejects.toThrow("too large");
    // Rows down to the region's bottom: 70 x (1 + 1600) bytes.
    await expect(cropRegion(image, region, 400, { ...tight, maxScanBytes: 70 * 1601 - 1 })).rejects.toThrow(
      "too large",
    );
    expect(size(await cropRegion(image, region, 400, { ...tight, maxScanBytes: 70 * 1601 }))).toEqual({
      width: 100,
      height: 50,
    });
    await expect(cropRegion(image, region, 400, { ...tight, maxRowBytes: 1599 })).rejects.toThrow("too wide");
  });

  it("does not stall concurrent timers while Node worker cropping runs", async () => {
    // 2880x1800 RGBA (2x Retina desktop) takes hundreds of ms synchronously;
    // offloaded to a worker thread, the main-thread event loop stays responsive.
    const W = 2880;
    const H = 1800;
    const raw = new Uint8Array(W * H * 4);
    for (let i = 0; i < raw.length; i += 4) {
      raw[i] = (i >> 2) & 0xff;
      raw[i + 1] = (i >> 10) & 0xff;
      raw[i + 2] = 128;
      raw[i + 3] = 255;
    }
    const image = encode({ width: W, height: H, data: raw, channels: 4, depth: 8 });
    // Warm up the worker thread so spawn time isn't conflated with crop execution.
    await cropRegion(png(32, 32), { x: 0, y: 0, width: 8, height: 8 }, 32);

    let maxLagMs = 0;
    let ticks = 0;
    let expected = performance.now() + 10;
    const timer = setInterval(() => {
      const now = performance.now();
      maxLagMs = Math.max(maxLagMs, now - expected);
      expected = now + 10;
      ticks += 1;
    }, 10);

    try {
      const crop = await cropRegion(image, { x: 100, y: 100, width: 600, height: 400 }, 1440);
      expect(size(crop)).toEqual({ width: 1200, height: 800 });
    } finally {
      clearInterval(timer);
    }

    expect(ticks).toBeGreaterThan(0);
    expect(maxLagMs).toBeLessThan(100);
  }, 15_000);

  it("stops jobs waiting on runtime discovery and rejects later submissions after close", async () => {
    const pool = createCropPool();
    const image = png(16, 16);
    const submit = () => pool.run(image, { x: 0, y: 0, width: 8, height: 8 }, 16);
    const started = submit();
    const closing = pool.close();
    await expect(started).rejects.toThrow("crop worker pool closed");
    await closing;
    await expect(submit()).rejects.toThrow("crop worker pool closed");
  });

  it("defers in-process cropping past the response microtasks on Workers", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    try {
      const fallback = await import("./crop.ts");
      const core = await import("./crop-core.ts");
      const cropSync = vi.spyOn(core, "cropRegionSync");
      const pool = fallback.createCropPool();
      const image = png(16, 16);
      const submit = () => pool.run(image, { x: 0, y: 0, width: 8, height: 8 }, 16);
      for (const count of [0, 1]) {
        const nextTask = new Promise<void>((resolve) => setTimeout(resolve, 0));
        const result = submit();
        await nextTask;
        expect(cropSync).toHaveBeenCalledTimes(count);
        expect(size(await result)).toEqual({ width: 8, height: 8 });
        expect(cropSync).toHaveBeenCalledTimes(count + 1);
      }
      const pending = submit();
      await pool.close();
      await expect(pending).rejects.toThrow("crop worker pool closed");
      expect(cropSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("bounds the worker pool queue depth and rejects excess concurrent crops", async () => {
    const pool = createCropPool({ maxWorkers: 1, maxQueue: 1 });
    const image = png(200, 150);
    try {
      const p1 = pool.run(image, { x: 0, y: 0, width: 50, height: 50 }, 200);
      const p2 = pool.run(image, { x: 10, y: 10, width: 50, height: 50 }, 200);
      const p3 = pool.run(image, { x: 20, y: 20, width: 50, height: 50 }, 200);
      await expect(p3).rejects.toThrow("crop worker queue is full");
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(size(r1)).toEqual({ width: 50, height: 50 });
      expect(size(r2)).toEqual({ width: 50, height: 50 });
    } finally {
      await pool.close();
    }
  });
});
