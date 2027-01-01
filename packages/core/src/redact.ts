import {
  hasSecretFormat,
  looksLikeCode,
  looksRandom,
  luhn,
  replaceCards,
  replaceSecretFormats,
} from "./secret-shape.ts";

// Page addresses go into every report, the tracker issue made from it, and the
// coding agent's context. Sign-in links, password resets and OAuth redirects
// put live secrets in that address, so their values are taken out in the
// browser, before anything is sent. The parameter names stay, so a report
// still says a token was there.

/** What replaces a secret parameter's value. */
export const REDACTED = "redacted";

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

function decode(text: string): string {
  if (!text.includes("%")) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    // a malformed escape: match on the text as written
    return text;
  }
}

/** Whether a value is secret whatever its name, wherever it is: a credential
 *  in a format nothing else has. */
const isSecretValue = (value: string): boolean => hasSecretFormat(decode(value));

/** `encodeURIComponent`, which throws on half an emoji: one badly written link
 *  on the page must not cost the whole recording. */
const encode = (text: string): string => encodeURIComponent(text.replace(/[\uD800-\uDFFF]/gu, "\uFFFD"));

const plainName = (name: string): string => name.toLowerCase().replace(/[-_.]/g, "");

/** Whether a name says outright that its value is secret (`csrf-token`,
 *  `data-api-key`), wherever it is. */
export function isSecretName(name: string): boolean {
  const key = plainName(name);
  return PARTS.some((part) => key.includes(part));
}

/** Whether a query or fragment parameter's value should be removed. */
export function isSecretParam(name: string): boolean {
  const key = decode(name);
  return EXACT.has(plainName(key)) || isSecretName(key);
}

/** Whether an HTTP header's value should be replaced with `"redacted"`. */
export function isSecretHeader(name: string, extra?: readonly (string | RegExp)[]): boolean {
  const lower = name.toLowerCase();
  if (HEADER_EXACT.has(plainName(name)) || isSecretName(name)) return true;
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
        : cutSafe(redactInText(rawValue), MAX_HEADER_VALUE);
    count += 1;
  }
  return out;
}

function isSecretJsonKey(name: string): boolean {
  return JSON_EXACT.has(plainName(name)) || isSecretName(name);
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

const redactString = (value: string): string => redactCards(redactInText(value));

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
  return redactCards(redactInText(pairs));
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
    out = form ? redactCards(redactForm(scanned)) : redactText(scanned);
  }
  out = replaceSecretFormats(out, REDACTED);
  return maxChars !== undefined ? cutSafe(out, maxChars) : out;
}

/** Each `name=value` of `params` through `judge`, rewritten as written, so the
 *  others keep their order and encoding. A pair with no `=` is all value. */
function eachParam(params: string, judge: (name: string, value: string) => string): string {
  return params
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      return eq < 0 ? judge("", pair) : pair.slice(0, eq + 1) + judge(pair.slice(0, eq), pair.slice(eq + 1));
    })
    .join("&");
}

const redactForm = (body: string): string =>
  eachParam(body, (name, value) => (isSecretFormKey(name) || isSecretValue(value) ? REDACTED : value));

/** Path parts and parameter names after which comes a code someone was sent.
 *  There a short code or a UUID is a secret, not a record's id. */
const CODE_FOLLOWS = new Set([
  "invite",
  "invites",
  "invitation",
  "invitations",
  "join",
  "accept",
  "reset",
  "recover",
  "recovery",
  "verify",
  "verification",
  "confirm",
  "confirmation",
  "activate",
  "activation",
  "magic",
  "passwordless",
  "unsubscribe",
  "token",
  "otp",
  "share",
  "shared",
]);

/** The start of any of them: a quick no for nearly every name. */
const MAY_FOLLOW = /invit|join|accept|reset|recover|verif|confirm|activat|magic|passwordless|unsub|token|otp|share/i;

/** Whether `name` (`reset-password`, `verifyEmail`, `invite`) says a code
 *  follows. A longer slug that has such a word in it is about it. */
function codeFollows(name: string): boolean {
  if (name.length > 40 || !MAY_FOLLOW.test(name)) return false;
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .split(/[^a-z]+/);
  return words.length <= 3 && words.some((word) => CODE_FOLLOWS.has(word));
}

/** Files a page is drawn with. Their names carry build hashes, not secrets. */
const ASSET_FILE =
  /\.(?:m?js|css|map|wasm|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|ogg|wav)(?::\d+)*$/i;

/** Parameters an image's or stylesheet's address needs to load: a signature,
 *  which opens that one file, and the site's own key with a map or image
 *  service. A visitor's own token or session is not one of them. */
const SIGNATURE = /^(?:xamz|xgoog)|^sig(?:nature)?$/;
const SITE_KEY = /^(?:api)?key$/;
/** Storage that signs one file's address with a parameter called `token`. */
const SIGNED_FILE =
  /^https:\/\/(?:firebasestorage\.googleapis\.com|[\w.-]+\.firebasestorage\.app)\/|\/storage\/v1\/(?:object|render\/image)\/sign\//;

/** How deep an address inside an address (`?next=https%3A%2F%2F...`) is read. */
const MAX_NESTED = 3;

function redactAddress(url: string, asset: boolean, depth: number): string {
  // A picture written into its address, or a handle to one: no secret to
  // find, and it can be megabytes long.
  if (/^(?:data|blob):/i.test(url)) return url;
  // Most of a page's links: short path parts, and nothing after them.
  if (!/[?#;@%]|[^/]{16}/.test(url) && !MAY_FOLLOW.test(url)) return url;

  const hashAt = url.indexOf("#");
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = beforeHash.indexOf("?");
  const beforeQuery = queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt);
  const signed = asset && SIGNED_FILE.test(beforeQuery);
  /** A code is expected from here on: `/invite/` was in the path. */
  let expected = false;

  const judge = (name: string, value: string): string => {
    if (!value) return isSecretParam(name) ? REDACTED : value;
    const decoded = decode(value);
    const key = plainName(decode(name));
    if (asset && (SIGNATURE.test(key) || (signed && key === "token"))) return value;
    // a key made for the browser (Google's) is there to be seen; a server's isn't
    if (asset && SITE_KEY.test(key) && (decoded.startsWith("AIza") || !hasSecretFormat(decoded))) return value;
    // a bare `?token` is a flag, not a token
    if ((name && isSecretParam(name)) || hasSecretFormat(decoded)) return REDACTED;
    if (depth < MAX_NESTED && /^\/|^[a-z][\w+.-]*:\/\//i.test(decoded)) {
      const inner = redactAddress(decoded, asset, depth + 1);
      return inner === decoded ? value : encode(inner);
    }
    // `?t=`, `?k=`: a name that says nothing, as reset links have. `id` does.
    const vague = name.length <= 2 && key !== "id";
    if ((codeFollows(name) || (expected && vague)) && looksLikeCode(decoded)) return REDACTED;
    return !asset && looksRandom(decoded, vague ? 12 : 20) ? REDACTED : value;
  };

  const redactPath = (path: string): string => {
    const file = asset || ASSET_FILE.test(path);
    return path
      .split("/")
      .map((part, i, parts) => {
        if (part.length < 3) return part;
        let out = part;
        // `/page;jsessionid=1A2B`
        const semi = part.indexOf(";");
        if (semi >= 0) {
          out =
            part.slice(0, semi) +
            part.slice(semi).replace(/([^;=]+)=([^;]*)/g, (_, n: string, v: string) => `${n}=${judge(n, v)}`);
        }
        const own = decode(semi < 0 ? part : part.slice(0, semi));
        const rest = semi < 0 ? "" : out.slice(semi);
        if (hasSecretFormat(own)) return REDACTED + rest;
        // the file itself keeps its name, or the picture would not load
        if (!(file && i === parts.length - 1)) {
          const extension = /\.[a-z]{2,5}$/i.exec(own)?.[0] ?? "";
          const stem = extension ? own.slice(0, -extension.length) : own;
          if ((expected && looksLikeCode(stem)) || (!file && looksRandom(stem, 22))) return REDACTED + extension + rest;
        }
        // a shared folder's pictures have to load
        if (codeFollows(own) && !(asset && /^shared?$/i.test(own))) expected = true;
        return out;
      })
      .join("/");
  };

  // The host is never a secret, but `user:password@` before it is.
  const authority = /^(?:[a-z][\w+.-]*:)?\/\/[^/]*/i.exec(beforeQuery)?.[0] ?? "";
  let out = authority.replace(/\/\/[^@]*@/, `//${REDACTED}@`) + redactPath(beforeQuery.slice(authority.length));
  if (queryAt >= 0) out += `?${eachParam(beforeHash.slice(queryAt + 1), judge)}`;
  if (hashAt >= 0) {
    const hash = url.slice(hashAt + 1);
    const hashQueryAt = hash.indexOf("?");
    if (hashQueryAt >= 0) {
      out += `#${redactPath(hash.slice(0, hashQueryAt))}?${eachParam(hash.slice(hashQueryAt + 1), judge)}`;
    } else if (hash.includes("=")) out += `#${eachParam(hash, judge)}`;
    else out += `#${redactPath(hash)}`;
  }
  return out;
}

/**
 * `url` with its secrets replaced by `redacted`, in the path, the query string
 * and the fragment (where OAuth puts `access_token`, as `#a=b` or, with hash
 * routing, `#/path?a=b`):
 *
 * - the value of a parameter with a secret name (`token`, `api_key`, `code`);
 * - under any name and in the path, a JWT or a well-known API key, and any
 *   long random string;
 * - after a word like `invite`, `reset` or `verify`, a short code or a UUID;
 * - the user and password before the host.
 *
 * Record ids stay, since a developer needs them to find the record: numbers,
 * UUIDs, slugs, and ids shorter than a token. So do the names of a page's
 * files. Everything else is left as written, and a string that is not a URL
 * comes back unchanged.
 */
export function redactUrl(url: string): string {
  return redactAddress(url, false, 0);
}

/**
 * `redactUrl` for the address of an image, stylesheet or other file a replay
 * has to load again. Random strings stay, since they are build hashes, image
 * ids and signatures; so do the parameters a signed address or a map service
 * needs. A visitor's token, a JWT or an invite code still goes.
 */
export function redactAssetUrl(url: string): string {
  return redactAddress(url, true, 0);
}

/** An address written out in text, with or without `https://`. */
const URL_IN_TEXT =
  /(?:https?:\/\/|(?<![\w@.-])(?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,24}(?::\d{1,5})?\/)[^\s"'<>`()[\]{}]+/gi;

/**
 * Text from the page or its console with what can only be a secret replaced:
 * credentials in a well-known format (JWTs, API keys), payment card numbers,
 * and the secrets in any address it spells out (`redactUrl`). Names, emails,
 * order numbers and every other word stay.
 */
export function redactSecrets(text: string): string {
  return replaceCards(redactInText(text), REDACTED);
}

function redactInText(text: string): string {
  if (text.length < 12) return text;
  // a header's or a field's whole value can be a path: `Location: /reset?t=...`
  if (/^\/\S+$/.test(text)) return redactUrl(text);
  const out = replaceSecretFormats(text, REDACTED);
  if (!out.includes("/")) return out;
  return out.replace(URL_IN_TEXT, (match) => {
    const end = /[.,;:!?]+$/.exec(match)?.[0] ?? "";
    return redactUrl(end ? match.slice(0, -end.length) : match) + end;
  });
}
