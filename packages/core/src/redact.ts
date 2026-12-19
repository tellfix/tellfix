// Page addresses go into every report, the tracker issue made from it, and the
// coding agent's context. Sign-in links, password resets and OAuth redirects
// put live secrets in that address, so their values are taken out in the
// browser, before anything is sent. The parameter names stay, so a report
// still says a token was there.

/** What replaces a secret parameter's value. */
const REDACTED = "redacted";

/** Names that are secret on their own (compared lowercased, without `-`, `_` and `.`). */
const EXACT = new Set([
  "key",
  "code",
  "oobcode",
  "sig",
  "auth",
  "authorization",
  "otp",
  "pin",
  "ticket",
  "email",
  "jwt",
  // A review link's token (`?tellfix_review=`), when the widget didn't take it
  // off the address itself (review links turned off, or after `#`).
  "tellfixreview",
]);
/** Parts that make a name secret wherever they appear in it. */
const PARTS = ["token", "secret", "passw", "apikey", "accesskey", "privatekey", "signature", "credential", "session"];

/** A review link's token, whatever parameter carries it: a working link to
 *  report as someone. */
const REVIEW_TOKEN = /^tfr_[A-Za-z0-9_-]{16,}$/;
const REVIEW_TOKEN_GLOBAL = /\btfr_[A-Za-z0-9_-]{16,}\b/g;

/** Header names that are always sensitive (compared lowercased, without `-`, `_` and `.`). */
const HEADER_EXACT = new Set([
  "authorization",
  "proxyauthorization",
  "cookie",
  "setcookie",
  "xapikey",
  "xauthtoken",
  "xcsrftoken",
  "xxsrftoken",
  "auth",
  "jwt",
  "tellfixreview",
]);

/** Body field names (JSON keys, form fields, XML tags, `name: value` and
 *  `name=value` pairs in other text) that are secret on their own. Unlike
 *  addresses, `code`, `key` and `email` stay: in a body they are mostly error
 *  codes and record keys, the evidence a report is for. */
const JSON_EXACT = new Set([
  "auth",
  "authorization",
  "cookie",
  "jwt",
  "otp",
  "totp",
  "pin",
  "pass",
  "pwd",
  "passcode",
  "otpcode",
  "mfacode",
  "smscode",
  "verificationcode",
  "ssn",
  "creditcard",
  "cardnumber",
  "ccnumber",
  "ccnum",
  "cardno",
  "cvv",
  "cvv2",
  "cvc",
  "securitycode",
  "tellfixreview",
]);

/** An HTTP header name (lowercased), and not one a document store reserves
 *  (`$` or `_` first). */
const HEADER_NAME = /^[a-z0-9!#%&'*+.^`|~-][a-z0-9!#$%&'*+.^_`|~-]*$/;
/** The most of a body read before redacting it: JSON up to here is parsed
 *  and redacted field by field; past it the text is cut first. */
export const BODY_SCAN_MAX = 65_536;
const MAX_JSON_DEPTH = 20;
const MAX_HEADERS = 50;
const MAX_HEADER_NAME = 100;
const MAX_HEADER_VALUE = 1_000;

function cutSafe(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** Whether a parameter's value is secret whatever its name. */
function isSecretValue(value: string): boolean {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // a malformed escape: match on the value as written
  }
  return REVIEW_TOKEN.test(decoded);
}

/** Whether a query or fragment parameter's value should be removed. */
export function isSecretParam(name: string): boolean {
  let key = name;
  try {
    key = decodeURIComponent(name);
  } catch {
    // a malformed escape: match on the name as written
  }
  key = key.toLowerCase().replace(/[-_.]/g, "");
  return EXACT.has(key) || PARTS.some((part) => key.includes(part));
}

/** Whether an HTTP header's value should be replaced with `"redacted"`. */
export function isSecretHeader(name: string, extra?: readonly (string | RegExp)[]): boolean {
  const lower = name.toLowerCase();
  const normalized = lower.replace(/[-_.]/g, "");
  if (HEADER_EXACT.has(normalized) || PARTS.some((part) => normalized.includes(part))) return true;
  if (!extra) return false;
  for (const rule of extra) {
    if (typeof rule === "string") {
      if (lower === rule.toLowerCase()) return true;
    } else {
      rule.lastIndex = 0;
      if (rule.test(name)) return true;
    }
  }
  return false;
}

/** Redact sensitive HTTP header values and cap counts/lengths. */
export function redactHeaders(
  headers: Record<string, string>,
  extra?: readonly (string | RegExp)[],
): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rawName, rawValue] of Object.entries(headers)) {
    if (count >= MAX_HEADERS) break;
    const trimmed = rawName.trim();
    const name = cutSafe(trimmed.toLowerCase(), MAX_HEADER_NAME);
    if (!HEADER_NAME.test(name)) continue;
    // a custom pattern is matched against the name as the page wrote it
    out[name] =
      isSecretHeader(trimmed, extra) || isSecretValue(rawValue)
        ? REDACTED
        : cutSafe(rawValue, MAX_HEADER_VALUE);
    count += 1;
  }
  return out;
}

function isSecretJsonKey(name: string): boolean {
  const normalized = name.toLowerCase().replace(/[-_.]/g, "");
  return JSON_EXACT.has(normalized) || PARTS.some((part) => normalized.includes(part));
}

/** A form field: secret by the address rules or the body rules. */
function isSecretFormKey(name: string): boolean {
  if (isSecretParam(name)) return true;
  try {
    return isSecretJsonKey(decodeURIComponent(name.replace(/\+/g, " ")));
  } catch {
    return isSecretJsonKey(name);
  }
}

/** Whether `digits` passes the Luhn check every payment card number does. */
function luhn(digits: string): boolean {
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

/** 13 to 19 digits, maybe grouped by spaces or dashes, starting where card
 *  numbers do (2 to 6). */
const CARD_CANDIDATE = /(?<![\d-])[2-6]\d(?:[ -]?\d){11,17}(?![\d-])/g;

/** `text` with anything that looks like a payment card number replaced. */
function redactCards(text: string): string {
  return text.replace(CARD_CANDIDATE, (match) => {
    const digits = match.replace(/[ -]/g, "");
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? REDACTED : match;
  });
}

function redactString(value: string): string {
  return isSecretValue(value) ? REDACTED : redactCards(value);
}

function redactJsonValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  // deeper than anything an app sends on purpose: drop it rather than pass it on unread
  if (depth >= MAX_JSON_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    // defined, not assigned: a `__proto__` key stays a field
    Object.defineProperty(out, k, {
      value: isSecretJsonKey(k) ? REDACTED : redactJsonValue(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** A name and its value in text that isn't JSON we could read (cut JSON,
 *  GraphQL, logs, XML attributes): `"name": "v"`, `"name": 1`, `name: "v"`,
 *  `name=v`, `name: Bearer v`. It starts only where a name does and names
 *  are bounded, so the scan stays linear: it runs on the host page. */
const TEXT_PAIR =
  /(?<![\w$.-])("?)([A-Za-z_$][\w$.-]{0,63})\1(\s*[:=]\s*)((?:[Bb]earer|[Bb]asic|[Dd]igest|[Tt]oken)\s+[^\s"',;&)}\]<>]+|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s"',;&)}\]<>]+)/g;
/** `<password>v</password>`, with a namespace or attributes. Each part stops
 *  at the next `<`, so a page's long text costs one pass, never a loop. */
const XML_PAIR = /<([A-Za-z_][\w.-]{0,63}:)?([A-Za-z_][\w.-]{0,63})(\s[^<>]*)?>([^<]*)<\/\1?\2\s*>/g;

function redactText(text: string): string {
  const tags = text.replace(XML_PAIR, (match, ns: string | undefined, tag: string, attrs: string | undefined) =>
    isSecretJsonKey(tag) ? `<${ns ?? ""}${tag}${attrs ?? ""}>${REDACTED}</${ns ?? ""}${tag}>` : match,
  );
  const pairs = tags.replace(TEXT_PAIR, (match, quote: string, name: string, sep: string, value: string) => {
    if (!isSecretJsonKey(name)) return match;
    const q = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : "";
    return `${quote}${name}${quote}${sep}${q}${REDACTED}${q}`;
  });
  return redactCards(pairs);
}

function mime(contentType: string | undefined): string {
  return contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** `a=1&b=2`, as a page posts a form with no type of its own. */
const FORM_LIKE = /^[^=&\s{}[\]<>"]+=[^&\s]*(?:&[^=&\s{}[\]<>"]+=[^&\s]*)*$/;

/**
 * A text body with its secrets replaced by `"redacted"`, then cut to
 * `maxChars` without splitting surrogate pairs. JSON has its secret-named
 * fields replaced; a form its secret-named fields; any other text (cut JSON,
 * XML, GraphQL) its secret-named `name: value` pairs and tags. Anything that
 * looks like a card number goes too, wherever it is. A body longer than
 * `BODY_SCAN_MAX` is cut to that first, so a huge one costs no more to scan.
 */
export function redactBody(body: string, maxChars?: number, contentType?: string): string {
  const scanned = cutSafe(body, BODY_SCAN_MAX);
  const type = mime(contentType);
  const trimmed = scanned.trim();
  let out: string | undefined;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(scanned);
      if (parsed && typeof parsed === "object") out = JSON.stringify(redactJsonValue(parsed));
    } catch {
      // not JSON we can read (or cut short): redacted as text below
    }
  }
  if (out === undefined) {
    const form =
      type === "application/x-www-form-urlencoded" ||
      ((type === "" || type === "text/plain") && FORM_LIKE.test(trimmed));
    out = form ? redactCards(redactParams(scanned, isSecretFormKey)) : redactText(scanned);
  }
  out = out.replace(REVIEW_TOKEN_GLOBAL, REDACTED);
  return maxChars !== undefined ? cutSafe(out, maxChars) : out;
}

/** `a=1&token=x` with the secret values replaced. Each pair is rewritten as
 *  written, so the others keep their order and encoding. */
function redactParams(params: string, secretName: (name: string) => boolean = isSecretParam): string {
  return params
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq < 0) return pair;
      if (!secretName(pair.slice(0, eq)) && !isSecretValue(pair.slice(eq + 1))) return pair;
      return `${pair.slice(0, eq + 1)}${REDACTED}`;
    })
    .join("&");
}

/**
 * `url` with the values of secret-looking parameters replaced by `redacted`,
 * in the query string and in the fragment (where OAuth puts `access_token`,
 * as `#a=b` or, with hash routing, `#/path?a=b`). Everything else is left as
 * written. A string that is not a URL comes back unchanged.
 */
export function redactUrl(url: string): string {
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? null : url.slice(hashAt + 1);

  const queryAt = beforeHash.indexOf("?");
  let out =
    queryAt < 0
      ? beforeHash
      : `${beforeHash.slice(0, queryAt + 1)}${redactParams(beforeHash.slice(queryAt + 1))}`;

  if (hash !== null) {
    const hashQueryAt = hash.indexOf("?");
    if (hashQueryAt >= 0) {
      out += `#${hash.slice(0, hashQueryAt + 1)}${redactParams(hash.slice(hashQueryAt + 1))}`;
    } else if (hash.includes("=")) {
      out += `#${redactParams(hash)}`;
    } else {
      out += `#${hash}`;
    }
  }
  return out;
}
