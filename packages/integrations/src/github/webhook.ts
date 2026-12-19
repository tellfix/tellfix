import { verifyHmacSha256Hex } from "../hmac.ts";

/** Checks `X-Hub-Signature-256` against the raw body. Never throws. */
export async function verifyGithubSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  return verifyHmacSha256Hex(secret, rawBody, signatureHeader.slice("sha256=".length));
}
