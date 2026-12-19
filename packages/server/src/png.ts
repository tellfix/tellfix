/** Bytes needed to read the 8-byte PNG signature plus the 25-byte IHDR chunk
 *  (4-byte length, 4-byte type, 13-byte payload, 4-byte CRC). */
export const PNG_HEADER_BYTES = 33;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const IHDR_TYPE = 0x49484452; // "IHDR"
const IHDR_LENGTH = 13;
const MAX_PNG_DIM = 0x7fffffff;

/** Dimension and decoded-memory caps enforced before decoding a PNG. */
export interface PngBounds {
  maxWidth: number;
  maxHeight: number;
  maxPixels: number;
  maxDecodedBytes: number;
}

/** 7680 px per side (8K), 25M total pixels, and 100 MiB uncompressed RGBA. */
export const DEFAULT_PNG_BOUNDS: PngBounds = {
  maxWidth: 7680,
  maxHeight: 7680,
  maxPixels: 25_000_000,
  maxDecodedBytes: 100 * 1024 * 1024,
};

/** Parsed PNG IHDR metadata and worst-case decoded size. */
export interface PngIhdr {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  /** Worst-case decoded channels (palette expands to up to 4 channels for RGBA). */
  channels: number;
  /** Worst-case bytes per decoded channel (2 for 16-bit, 1 otherwise). */
  bytesPerChannel: number;
  pixels: number;
  decodedBytes: number;
}

/** Whether `bytes` starts with the 8-byte PNG file signature. */
export function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/** Worst-case decoded channel count for a valid (colorType, bitDepth) pair,
 *  or null when the combination violates the PNG specification. */
function decodedChannels(colorType: number, bitDepth: number): number | null {
  switch (colorType) {
    case 0: // Grayscale
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16 ? 1 : null;
    case 2: // Truecolour (RGB)
      return bitDepth === 8 || bitDepth === 16 ? 3 : null;
    case 3: // Indexed-colour (palette; expands to RGB or RGBA with tRNS)
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 ? 4 : null;
    case 4: // Grayscale with alpha
      return bitDepth === 8 || bitDepth === 16 ? 2 : null;
    case 6: // Truecolour with alpha (RGBA)
      return bitDepth === 8 || bitDepth === 16 ? 4 : null;
    default:
      return null;
  }
}

/** Parse a PNG's 8-byte signature and leading IHDR chunk without decoding pixel
 *  data. Returns null if the signature or IHDR chunk is missing or malformed. */
export function parsePngIhdr(bytes: Uint8Array): PngIhdr | null {
  if (!hasPngSignature(bytes) || bytes.byteLength < PNG_HEADER_BYTES) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8, false) !== IHDR_LENGTH) return null;
  if (view.getUint32(12, false) !== IHDR_TYPE) return null;

  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0 || width > MAX_PNG_DIM || height > MAX_PNG_DIM) return null;

  const bitDepth = view.getUint8(24);
  const colorType = view.getUint8(25);
  const compressionMethod = view.getUint8(26);
  const filterMethod = view.getUint8(27);
  const interlaceMethod = view.getUint8(28);
  if (compressionMethod !== 0 || filterMethod !== 0 || (interlaceMethod !== 0 && interlaceMethod !== 1)) {
    return null;
  }

  const channels = decodedChannels(colorType, bitDepth);
  if (channels === null) return null;

  const bytesPerChannel = bitDepth === 16 ? 2 : 1;
  const pixels = width * height;
  const decodedBytes = pixels * channels * bytesPerChannel;
  return { width, height, bitDepth, colorType, channels, bytesPerChannel, pixels, decodedBytes };
}

/** Whether a parsed PNG IHDR fits within all configured dimension, pixel, and
 *  decoded-byte bounds. */
export function isPngWithinBounds(ihdr: PngIhdr, bounds: PngBounds = DEFAULT_PNG_BOUNDS): boolean {
  return (
    ihdr.width <= bounds.maxWidth &&
    ihdr.height <= bounds.maxHeight &&
    ihdr.pixels <= bounds.maxPixels &&
    ihdr.decodedBytes <= bounds.maxDecodedBytes
  );
}
