import { fromHex, utf8 } from "./encoding.ts";

/**
 * Verifies a 64-character hex-encoded HMAC-SHA256 signature over `payload`
 * using `secret`. Returns `false` for empty secrets or malformed hex without
 * trimming whitespace. Never throws.
 */
export async function verifyHmacSha256Hex(secret: string, payload: string, hexSignature: string): Promise<boolean> {
  if (!secret || !/^[0-9a-f]{64}$/i.test(hexSignature)) return false;
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, fromHex(hexSignature), utf8(payload));
}
