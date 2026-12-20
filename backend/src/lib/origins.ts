const EXACT_ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i;
const WILDCARD_SUBDOMAIN_RE = /^(https?):\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::(\d+))?$/i;
const LOCALHOST_WILDCARD_RE = /^(https?):\/\/(localhost|127\.0\.0\.1):\*$/i;

/** The hosts a localhost wildcard stands for: the loopback names a browser
 *  puts in an Origin header. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Second-level labels that countries sell under (co.uk, com.au, org.br...):
 *  `*.co.uk` is as wide as `*.com`, so a wildcard right above one is refused. */
const PUBLIC_SECOND_LEVELS = new Set([
  "ac",
  "co",
  "com",
  "edu",
  "gob",
  "go",
  "gov",
  "ltd",
  "mil",
  "ne",
  "net",
  "nic",
  "or",
  "org",
  "plc",
]);

function normalizePort(protocol: string, port: string): string {
  if ((protocol === "http:" && port === "80") || (protocol === "https:" && port === "443")) {
    return "";
  }
  return port;
}

/** Whether a wildcard's suffix is narrower than a public suffix: two labels
 *  or more, not an IP address, not a country's `co.uk`-style second level. */
function isSafeWildcardSuffix(suffix: string): boolean {
  const labels = suffix.toLowerCase().split(".");
  const tld = labels.at(-1) ?? "";
  if (labels.length < 2 || /^\d+$/.test(tld)) return false;
  if (labels.length === 2 && tld.length === 2 && PUBLIC_SECOND_LEVELS.has(labels[0] ?? "")) return false;
  return true;
}

/**
 * Validates an entry in a project's `allowedOrigins` list.
 *
 * Accepts:
 * - exact origins (`https://app.example.com`, `http://localhost:3000`)
 * - leftmost subdomain wildcards (`https://*.example.com`, `https://*.staging.example.com`)
 * - localhost port wildcards (`http://localhost:*`, `http://127.0.0.1:*`)
 *
 * Rejects wildcard public suffixes (`https://*.com`, `https://*.co.uk`), bare
 * wildcards (`https://*`), non-leftmost wildcards, paths, and other schemes.
 */
export function isValidAllowedOrigin(value: string): boolean {
  if (LOCALHOST_WILDCARD_RE.test(value)) return true;
  const wildcard = value.match(WILDCARD_SUBDOMAIN_RE);
  if (wildcard) return isSafeWildcardSuffix(wildcard[2] ?? "");
  if (!EXACT_ORIGIN_RE.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Checks whether an incoming request `Origin` header matches any entry in
 * `allowedOrigins` (exact origins, leftmost subdomain wildcards, or localhost
 * port wildcards). Only an origin as a browser serializes it can match: no
 * path, user info or default port.
 */
export function isOriginAllowed(origin: string, allowedOrigins: readonly string[]): boolean {
  if (allowedOrigins.length === 0) return false;
  const normalizedOrigin = origin.toLowerCase();

  let parsed: URL;
  try {
    parsed = new URL(normalizedOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.origin !== normalizedOrigin) return false;

  for (const pattern of allowedOrigins) {
    const normalizedPattern = pattern.toLowerCase();
    if (normalizedPattern === normalizedOrigin) return true;

    const localhostMatch = normalizedPattern.match(LOCALHOST_WILDCARD_RE);
    if (localhostMatch) {
      if (parsed.protocol === `${localhostMatch[1]}:` && LOOPBACK_HOSTS.has(parsed.hostname)) return true;
      continue;
    }

    const wildcardMatch = normalizedPattern.match(WILDCARD_SUBDOMAIN_RE);
    if (wildcardMatch) {
      const [, scheme, suffix, rawPort] = wildcardMatch;
      if (!scheme || !suffix || !isSafeWildcardSuffix(suffix)) continue;
      const patternProtocol = `${scheme}:`;
      const patternPort = normalizePort(patternProtocol, rawPort ?? "");
      if (
        parsed.protocol === patternProtocol &&
        parsed.port === patternPort &&
        parsed.hostname.length > suffix.length + 1 &&
        parsed.hostname.endsWith(`.${suffix}`)
      ) {
        return true;
      }
    }
  }

  return false;
}
