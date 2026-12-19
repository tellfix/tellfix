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

/** JSON key names that are secret on their own (without catching common
 *  non-secret API fields like `code` or `key`). */
const JSON_EXACT = new Set([
  "auth",
  "authorization",
  "cookie",
  "jwt",
  "otp",
  "pin",
  "pwd",
  "ssn",
  "creditcard",
  "cardnumber",
  "cvv",
  "cvc",
  "tellfixreview",
]);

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
    const name = cutSafe(rawName.toLowerCase().trim(), MAX_HEADER_NAME);
    if (!name) continue;
    out[name] =
      isSecretHeader(name, extra) || isSecretValue(rawValue)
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

function redactJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 20) return value;
  if (typeof value === "string") return isSecretValue(value) ? REDACTED : value;
  if (Array.isArray(value)) return value.map((item) => redactJsonValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSecretJsonKey(k) ? REDACTED : redactJsonValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Redact secret-named JSON keys (or form-urlencoded params) in a text body
 *  and truncate cleanly to `maxChars` without splitting surrogate pairs. */
export function redactBody(body: string, maxChars?: number, contentType?: string): string {
  let out = body;
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === "object") {
        out = JSON.stringify(redactJsonValue(parsed));
      }
    } catch {
      // Not valid JSON; fall through to text handling.
    }
  } else if (contentType?.toLowerCase().includes("application/x-www-form-urlencoded")) {
    out = redactParams(body);
  }
  out = out.replace(REVIEW_TOKEN_GLOBAL, REDACTED);
  return maxChars !== undefined ? cutSafe(out, maxChars) : out;
}

/** `a=1&token=x` with the secret values replaced. Each pair is rewritten as
 *  written, so the others keep their order and encoding. */
function redactParams(params: string): string {
  return params
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq < 0) return pair;
      if (!isSecretParam(pair.slice(0, eq)) && !isSecretValue(pair.slice(eq + 1))) return pair;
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
