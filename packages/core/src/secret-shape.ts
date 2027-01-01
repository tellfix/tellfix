// What a secret looks like when nothing next to it says so: a key in a format
// a vendor made recognisable, a payment card, or a long random string in an
// address. redact.ts decides where each of these counts.

/** Formats that are only ever a credential. Publishable keys (Stripe `pk_`,
 *  Mapbox `pk.`) are not here: pages carry them on purpose. This runs on the
 *  customer's page, on text anyone may have written there, so a part that can
 *  fail after a long run, or looks ahead over one, has a bound. */
const FORMATS = [
  // JWT and JWE
  String.raw`eyJ[\w-]{6,1000}\.[\w-]*\.[\w-]+(?:\.[\w-]+)*`,
  // a Tellfix review link's token: a working link to report as someone
  String.raw`tfr_[\w-]{16,}`,
  // Stripe, and its webhook secret
  String.raw`(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}`,
  String.raw`whsec_[A-Za-z0-9+/]{16,}`,
  // GitHub, GitLab, npm
  String.raw`gh[opsur]_[A-Za-z0-9]{20,}`,
  String.raw`github_pat_\w{20,}`,
  String.raw`glpat-[\w-]{20,}`,
  String.raw`npm_[A-Za-z0-9]{30,}`,
  // AWS access key ids, Google API keys
  String.raw`A[KS]IA[A-Z0-9]{16}(?![A-Za-z0-9])`,
  String.raw`AIza[\w-]{35}`,
  // OpenAI, Anthropic and others that write theirs the same way
  String.raw`sk-(?=[\w-]{0,40}\d)(?=[\w-]{0,40}[A-Z])[\w-]{20,}`,
  // Slack, SendGrid, Shopify, Hugging Face, DigitalOcean
  String.raw`xox[abeoprs]-[\w-]{10,}`,
  String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`,
  String.raw`shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}`,
  String.raw`hf_[A-Za-z0-9]{30,}`,
  String.raw`do[opr]_v1_[a-f0-9]{40,}`,
  // a PEM private key, cut short or not
  String.raw`-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[^-]*(?:-----END [A-Z ]{0,30}PRIVATE KEY-----)?`,
].join("|");
const SECRET_FORMAT = new RegExp(`(?<![A-Za-z0-9])(?:${FORMATS})`);
const SECRET_FORMATS = new RegExp(SECRET_FORMAT.source, "g");

/** Whether `text` holds a credential in a known format. */
export const hasSecretFormat = (text: string): boolean => text.length >= 16 && SECRET_FORMAT.test(text);

/** `text` with every credential in a known format replaced. */
export const replaceSecretFormats = (text: string, by: string): string =>
  text.length >= 16 ? text.replace(SECRET_FORMATS, by) : text;

/** Whether `digits` passes the Luhn check every payment card number does. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** A card network's own prefix at that network's own length: Visa,
 *  Mastercard, Amex, Diners, JCB, Discover, UnionPay. */
const CARD =
  /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3(?:0[0-5]|[68]\d)\d{11}|35\d{14}|6(?:011|5\d\d|4[4-9]\d)\d{12}|62\d{14,17})$/;
const CARD_IN_TEXT = /(?<![\d.-])[2-6]\d(?:[ -]?\d){11,17}(?![\d-])/g;

/** Page text with its card numbers replaced. One digit string in ten passes
 *  the Luhn check, so a number on the page also has to have a network's
 *  prefix and length: an order number is evidence, and stays. */
export const replaceCards = (text: string, by: string): string =>
  text.length >= 13
    ? text.replace(CARD_IN_TEXT, (match) => {
        const digits = match.replace(/[ -]/g, "");
        return CARD.test(digits) && luhn(digits) ? by : match;
      })
    : text;

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A part of a slug, a name or an id a person can read: `reset`, `Reset`,
 *  `v2`, `2026`, `1080p`. */
const WORD = /^(?:(?:[A-Z]?[a-z]*|[A-Z]*)\d*|\d+[A-Za-z]{0,3})$/;
/** What `looksRandom` counts: a word, an acronym or a number. */
const PIECE = /[A-Z]?[a-z]+|[A-Z]+|\d+/g;
/** How long a random string in one letter case has to be: hex of 128 bits.
 *  Shorter ones are mostly record ids (Mongo's 24, a ULID's 26, a cuid's 25). */
const ONE_CASE_MIN = 32;

const lengthOf = (parts: string[]) => parts.reduce((sum, part) => sum + part.length, 0);

/**
 * Whether `value` is a long random string, as tokens are and the ids and
 * slugs in most addresses aren't: at least `mixedMin` characters with both
 * letter cases, or 32 in one, that change between letters, cases and digits
 * far more often than words do. UUIDs never count, on their own or in a
 * longer value: in an address they are nearly always a record's id.
 */
export function looksRandom(value: string, mixedMin: number): boolean {
  if (value.length < mixedMin || !/^[\w\-.~+/=:|]+$/.test(value)) return false;
  const parts = value.replace(UUID, "").split(/[^A-Za-z0-9]+/);
  const odd = parts.filter((part) => !WORD.test(part));
  if (odd.length === 0) return false;
  // `long-article-title-9f8e7d6c5b4a` is judged on its last part; a token
  // that happens to have a `-` in it is judged whole.
  const core = (lengthOf(odd) >= 0.7 * lengthOf(parts) ? parts : odd).join("-");
  const mixed = /[a-z]/.test(core) && /[A-Z]/.test(core);
  if (core.length < (mixed ? mixedMin : ONE_CASE_MIN)) return false;
  return (core.match(PIECE)?.length ?? 0) * (mixed ? 2.8 : 5) >= core.length;
}

/**
 * Whether `value` could be a code someone was sent, where one is expected
 * (after `/invite/`, say): a UUID, 8 characters or more that mix letters and
 * digits, or 4 or more in capitals (`X7K2P9`). Words, slugs and plain
 * numbers never are: `/invites/42/edit` names a record and a page.
 */
export function looksLikeCode(value: string): boolean {
  if (value.length < 4) return false;
  if (value.replace(UUID, "") !== value) return true;
  const parts = value.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (/^[A-Z0-9-]+$/.test(value)) return parts.some((part) => /\d/.test(part) && /[A-Z]/.test(part));
  return (value.length >= 8 && parts.some((part) => /\d/.test(part) && !WORD.test(part))) || looksRandom(value, 16);
}

/** A code from a list of them: groups of one length (`4f7a1-b2c9d`,
 *  `1234-5678`), or one run of 8 or more that mixes letters and digits, or 8
 *  digits that aren't a date. */
function isRecoveryCode(word: string): boolean {
  const groups = word.split("-");
  const size = groups[0]?.length ?? 0;
  if (groups.length > 1) {
    if (size < 3 || groups.some((group) => group.length !== size)) return false;
    return /\d/.test(word) || (groups.length > 2 && word === word.toUpperCase());
  }
  if (/^\d+$/.test(word)) return size === 8 && !/^(?:19|20)/.test(word);
  return size >= 8 && /\d/.test(word) && !WORD.test(word);
}
/** `1234 5678`, and a setup key in fours: `jbsw y3dp ehpk 3pxp`. */
const SPACED = /(?<![\w-])(?:\d{4}(?: \d{4})+|[A-Za-z2-7]{4}(?: [A-Za-z2-7]{4}){3,})(?![\w-])/g;

/** `text` with its recovery codes replaced. Only for text known to be about
 *  them (`RECOVERY_WORDS`): an order number can look exactly the same. */
export const replaceRecoveryCodes = (text: string, by: string): string =>
  text
    .replace(SPACED, (match) => (/\d/.test(match) ? by : match))
    .replace(/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g, (word) => (isRecoveryCode(word) ? by : word));

/** Words that say the codes beside them open an account. */
export const RECOVERY_WORDS =
  /\b(?:recovery|back-?up|scratch|emergency|one-time|single-use)\s+(?:(?:access|login|security|use|2fa|mfa)\s+)*(?:codes?|keys?)\b|\b(?:set-?up|secret)\s+keys?\b/i;
