// Making and recognising API tokens and the two codes of a CLI login.
// WebCrypto only, so it runs on every runtime the backend does.

/** Every API token starts with this, so a leaked one is recognisable to a
 *  secret scanner and to whoever finds it in a log. */
export const TOKEN_PREFIX = "tfx_";

// RFC 8628 section 6.1: twenty consonants. No vowels, so no words; no digits
// or look-alikes, so nothing to misread; case does not matter.
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const USER_CODE_LENGTH = 8;

/** `bytes` random bytes, base64url without padding. */
export function randomBase64Url(bytes: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** A new API token: the prefix and 256 random bits. */
export function newToken(): string {
  return `${TOKEN_PREFIX}${randomBase64Url(32)}`;
}

/** A new device code: what the CLI polls with. 256 random bits. */
export function newDeviceCode(): string {
  return randomBase64Url(32);
}

/** A new user code: eight letters, each equally likely. */
export function newUserCode(): string {
  let code = "";
  while (code.length < USER_CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(USER_CODE_LENGTH * 2))) {
      // 240 is the largest multiple of 20 a byte can hold: bytes past it would
      // make the first letters likelier than the rest.
      const letter = byte < 240 ? USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length] : undefined;
      if (letter !== undefined && code.length < USER_CODE_LENGTH) code += letter;
    }
  }
  return code;
}

/** A user code as people read it: `WDJB-MJHT`. */
export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** A user code as it is stored, from however it was typed (`wdjb mjht`,
 *  `WDJB-MJHT`); null when it cannot be one. */
export function parseUserCode(input: string): string | null {
  const code = input.toUpperCase().replaceAll(/[^A-Z]/g, "");
  if (code.length !== USER_CODE_LENGTH) return null;
  return [...code].every((letter) => USER_CODE_ALPHABET.includes(letter)) ? code : null;
}

/** The SHA-256 of a token or device code, in hex: what a store keeps. Both
 *  are 256 random bits, so a plain hash is enough; there is no password to
 *  stretch. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The token of an `Authorization: Bearer <token>` header; null for no
 *  header or another scheme (a proxy's Basic auth, say), which is not ours
 *  to judge. A Bearer header with nothing after it is the empty string. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer(?:\s+(.*))?$/i.exec(header?.trim() ?? "");
  return match ? (match[1] ?? "").trim() : null;
}
