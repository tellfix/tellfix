import { trimTrailingSlashes } from "./utils";

/**
 * Product analytics for the hosted dashboard: which steps of the way in
 * (sign in, first project, install snippet, checkout) people reach. PostHog,
 * and only when VITE_POSTHOG_KEY is set, so local dev, tests and self-hosted
 * builds send nothing. Events are posted directly to PostHog's `/capture/`
 * HTTP endpoint without bundling the full `posthog-js` SDK.
 *
 * What it may see is kept narrow on purpose: the dashboard shows Customers'
 * reports, so there is no autocapture, no session recording, no surveys or
 * flags, and every URL is cut down to its route (ids become `:id`, no query
 * string, no referrer) before an event leaves. People are identified by their
 * Account id, never their email. The privacy policy (tellfix.app/legal/privacy)
 * says this; keep the two in step.
 */

/** The funnel, in order. Event names are the analytics contract: rename one
 *  and its history in PostHog stops lining up. */
type AnalyticsEvent = "project_created" | "install_snippet_copied" | "checkout_started" | "subscription_activated";

interface AnalyticsConfig {
  key: string;
  host: string;
}

/** PostHog's EU cloud, unless VITE_POSTHOG_HOST says otherwise. */
export const DEFAULT_POSTHOG_HOST = "https://eu.i.posthog.com";

export function analyticsConfig(env: {
  VITE_POSTHOG_KEY?: string;
  VITE_POSTHOG_HOST?: string;
}): AnalyticsConfig | null {
  const key = env.VITE_POSTHOG_KEY?.trim();
  if (!key) return null;
  const host = trimTrailingSlashes(env.VITE_POSTHOG_HOST?.trim() ?? "") || DEFAULT_POSTHOG_HOST;
  return { key, host };
}

/** Path segments that name a screen. Anything else is an id (a project, a
 *  report, an invite) and is not sent. */
const ROUTE_WORDS = new Set([
  "login",
  "billing",
  "return",
  "invite",
  "teams",
  "team",
  "projects",
  "issues",
  "features",
  "settings",
]);

/** `/projects/p_123/issues/i_9?x=1` → `/projects/:id/issues/:id`. */
export function redactPath(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] ?? "";
  return path
    .split("/")
    .map((segment) => (segment === "" || ROUTE_WORDS.has(segment) ? segment : ":id"))
    .join("/");
}

/** A URL cut down to origin and redacted route; null when it isn't one. */
export function redactUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return `${url.origin}${redactPath(url.pathname)}`;
  } catch {
    return null;
  }
}

type Props = Record<string, unknown>;

function scrubProps(props: Props | undefined): Props | undefined {
  if (!props) return props;
  const out: Props = {};
  for (const [name, value] of Object.entries(props)) {
    // PostHog adds document.title to pageviews. It can contain report text.
    if (name === "title") continue;
    // The page they came from can carry anything in its query string.
    // $referring_domain (the host alone) stays.
    if (name.includes("referrer")) continue;
    // Holds the first URL and referrer, unredacted.
    if (name === "$initial_person_info") continue;
    if (name.endsWith("current_url")) {
      if (typeof value === "string") {
        const url = redactUrl(value);
        if (url) out[name] = url;
      }
      continue;
    }
    if (name.endsWith("pathname")) {
      if (typeof value === "string") out[name] = redactPath(value);
      continue;
    }
    out[name] = value;
  }
  return out;
}

type Captured = { properties: Props; $set?: Props; $set_once?: Props };

/** PostHog's `before_send`: every event's URLs redacted, referrers dropped. */
export function scrubEvent<T extends Captured>(event: T | null): T | null {
  if (!event) return event;
  const scrubbed: T = { ...event, properties: scrubProps(event.properties) ?? {} };
  const set = scrubProps(event.$set);
  const setOnce = scrubProps(event.$set_once);
  if (set) scrubbed.$set = set;
  if (setOnce) scrubbed.$set_once = setOnce;
  return scrubbed;
}

const STORAGE_KEY = "tellfix:analytics";

interface StoredIdentity {
  anonId: string;
  userId: string | null;
}

function newUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveIdentity(identity: StoredIdentity): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Private browsing or disabled storage: fall back to in-memory identity.
  }
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function loadIdentity(apiKey: string): StoredIdentity {
  const stored = parseJsonObject(readStorage(STORAGE_KEY));
  if (stored && typeof stored.anonId === "string" && stored.anonId) {
    return {
      anonId: stored.anonId,
      userId: typeof stored.userId === "string" && stored.userId ? stored.userId : null,
    };
  }

  // One-time seed from legacy posthog-js persistence so existing visitors keep their distinct_id.
  const legacy = parseJsonObject(readStorage(`ph_${apiKey}_posthog`));
  if (legacy && typeof legacy.distinct_id === "string" && legacy.distinct_id) {
    const seeded: StoredIdentity =
      legacy.$user_state === "identified"
        ? {
            anonId: typeof legacy.$device_id === "string" && legacy.$device_id ? legacy.$device_id : newUuid(),
            userId: legacy.distinct_id,
          }
        : { anonId: legacy.distinct_id, userId: null };
    saveIdentity(seeded);
    return seeded;
  }

  const fresh: StoredIdentity = { anonId: newUuid(), userId: null };
  saveIdentity(fresh);
  return fresh;
}

function pageProperties(): Props {
  const props: Props = {};
  if (typeof window !== "undefined") {
    if (window.location.href) props.$current_url = window.location.href;
    if (window.location.pathname) props.$pathname = window.location.pathname;
    if (window.location.host) props.$host = window.location.host;
  }
  if (typeof document !== "undefined" && document.referrer) {
    try {
      const host = new URL(document.referrer).host;
      if (host) props.$referring_domain = host;
    } catch {
      // Ignore malformed referrer URLs.
    }
  }
  return props;
}

function sendPayload(url: string, payload: Record<string, unknown>, leaving: boolean): void {
  const body = JSON.stringify(payload);
  // Use text/plain Blob on sendBeacon (and keepalive fallback) to avoid CORS preflight during navigation.
  if (leaving && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    try {
      if (navigator.sendBeacon(url, new Blob([body], { type: "text/plain" }))) return;
    } catch {
      // Fall through to keepalive fetch below.
    }
  }
  if (typeof fetch !== "function") return;
  try {
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": leaving ? "text/plain" : "application/json" },
      body,
      ...(leaving ? { keepalive: true } : {}),
    }).catch(() => {
      // Analytics never gets in the way: swallow network errors silently.
    });
  } catch {
    // Analytics never gets in the way: swallow synchronous fetch errors silently.
  }
}

interface AnalyticsClient {
  capture: (eventName: string, properties?: Props, leaving?: boolean) => void;
  identify: (accountId: string) => void;
  reset: () => void;
}

function createClient(config: AnalyticsConfig): AnalyticsClient {
  const captureUrl = `${config.host}/capture/`;
  let identity = loadIdentity(config.key);

  function send(eventName: string, distinctId: string, properties: Props, leaving: boolean): void {
    const scrubbed = scrubEvent({ event: eventName, properties });
    if (!scrubbed) return;
    sendPayload(
      captureUrl,
      {
        api_key: config.key,
        event: scrubbed.event,
        distinct_id: distinctId,
        properties: scrubbed.properties,
        timestamp: new Date().toISOString(),
      },
      leaving,
    );
  }

  return {
    capture(eventName, properties, leaving = false) {
      const isAnonymous = identity.userId === null;
      const distinctId = identity.userId ?? identity.anonId;
      send(
        eventName,
        distinctId,
        {
          ...pageProperties(),
          ...properties,
          // Only people who signed in get a profile; before that, events are anonymous.
          ...(isAnonymous ? { $process_person_profile: false } : {}),
        },
        leaving,
      );
    },
    identify(accountId) {
      if (!accountId || identity.userId === accountId) return;
      const previousAnonId = identity.userId === null ? identity.anonId : null;
      identity = { anonId: identity.anonId, userId: accountId };
      saveIdentity(identity);
      send(
        "$identify",
        accountId,
        {
          ...pageProperties(),
          ...(previousAnonId ? { $anon_distinct_id: previousAnonId } : {}),
        },
        false,
      );
    },
    reset() {
      identity = { anonId: newUuid(), userId: null };
      saveIdentity(identity);
    },
  };
}

let client: AnalyticsClient | null = null;

/** Starts PostHog when it is configured. Call once, before rendering. */
export function initAnalytics(config: AnalyticsConfig | null = analyticsConfig(import.meta.env)): void {
  client = config ? createClient(config) : null;
}

/** `leaving`: the page is about to navigate away (to checkout), so send now
 *  by beacon rather than wait for the next batch. */
export function track(
  event: AnalyticsEvent,
  properties?: Record<string, string | number | boolean>,
  { leaving = false }: { leaving?: boolean } = {},
): void {
  client?.capture(event, properties, leaving);
}

/** A screen view, by route only (see `redactPath`). */
export function trackPageview(): void {
  client?.capture("$pageview");
}

/** Ties this browser's events to the signed-in Account. */
export function identify(accountId: string): void {
  client?.identify(accountId);
}

/** On sign-out: the next person on this browser starts anonymous. */
export async function resetAnalytics(): Promise<void> {
  client?.reset();
}

/** The Account id in an `/api/me` answer (Auth.js's token subject). */
export function accountIdFrom(me: unknown): string | null {
  if (typeof me !== "object" || me === null || !("token" in me)) return null;
  const token = me.token;
  if (typeof token !== "object" || token === null || !("sub" in token)) return null;
  return typeof token.sub === "string" && token.sub ? token.sub : null;
}

/** For tests: swap in a fake client. */
export function setAnalyticsClientForTest(fake: AnalyticsClient | null): void {
  client = fake;
}
