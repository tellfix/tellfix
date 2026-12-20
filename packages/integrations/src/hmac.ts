import { fromBase64, fromHex, utf8 } from "./encoding.ts";

/** An HMAC of `payload` keyed with `secret` checked against `mac`, in
 *  constant time (WebCrypto's verify). False for an empty secret. */
async function verifyHmac(
  hash: "SHA-1" | "SHA-256",
  secret: string,
  payload: string,
  mac: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (!secret) return false;
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, mac, utf8(payload));
}

/**
 * Verifies a 64-character hex-encoded HMAC-SHA256 signature over `payload`
 * using `secret`. Returns `false` for empty secrets or malformed hex without
 * trimming whitespace. Never throws.
 */
export async function verifyHmacSha256Hex(secret: string, payload: string, hexSignature: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/i.test(hexSignature)) return false;
  return verifyHmac("SHA-256", secret, payload, fromHex(hexSignature));
}

/**
 * Verifies a base64-encoded HMAC-SHA256 signature (32 bytes) over `payload`
 * using `secret`, as Zendesk signs. Returns `false` for empty secrets or
 * anything that isn't 32 bytes of base64, without trimming whitespace.
 * Never throws.
 */
export async function verifyHmacSha256Base64(
  secret: string,
  payload: string,
  base64Signature: string,
): Promise<boolean> {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(base64Signature)) return false;
  return verifyHmac("SHA-256", secret, payload, fromBase64(base64Signature));
}

/**
 * Verifies a 40-character hex-encoded HMAC-SHA1 signature over `payload`
 * using `secret`, as Intercom signs. Returns `false` for empty secrets or
 * malformed hex without trimming whitespace. Never throws.
 */
export async function verifyHmacSha1Hex(secret: string, payload: string, hexSignature: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/i.test(hexSignature)) return false;
  return verifyHmac("SHA-1", secret, payload, fromHex(hexSignature));
}
