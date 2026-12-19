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
