import type { PostHog, PostHogConfig } from "posthog-js";

import { trimTrailingSlashes } from "./utils";

/**
 * Product analytics for the hosted dashboard: which steps of the way in
 * (sign in, first project, install snippet, checkout) people reach. PostHog,
 * and only when VITE_POSTHOG_KEY is set, so local dev, tests and self-hosted
 * builds send nothing. The script is a separate chunk, fetched only then.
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

/** Everything off but the events we send ourselves. */
export function posthogOptions(host: string): Partial<PostHogConfig> {
  return {
    api_host: host,
    // Only people who signed in get a profile; before that, events are anonymous.
    person_profiles: "identified_only",
    persistence: "localStorage",
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    rageclick: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_exceptions: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
    mask_all_text: true,
    save_referrer: false,
    before_send: (event) => scrubEvent(event),
  };
}

let client: Promise<PostHog | null> = Promise.resolve(null);

/** Starts PostHog when it is configured. Call once, before rendering. */
export function initAnalytics(config: AnalyticsConfig | null = analyticsConfig(import.meta.env)): void {
  if (!config) return;
  client = import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(config.key, posthogOptions(config.host));
      return posthog;
    })
    // Analytics never gets in the way: blocked by an extension, it's just off.
    .catch(() => null);
}

/** `leaving`: the page is about to navigate away (to checkout), so send now
 *  by beacon rather than wait for the next batch. */
export function track(
  event: AnalyticsEvent,
  properties?: Record<string, string | number | boolean>,
  { leaving = false }: { leaving?: boolean } = {},
): void {
  void client.then((posthog) =>
    posthog?.capture(event, properties, leaving ? { send_instantly: true, transport: "sendBeacon" } : undefined),
  );
}

/** A screen view, by route only (see `redactPath`). */
export function trackPageview(): void {
  void client.then((posthog) => posthog?.capture("$pageview"));
}

/** Ties this browser's events to the signed-in Account. */
export function identify(accountId: string): void {
  void client.then((posthog) => {
    if (posthog && posthog.get_distinct_id() !== accountId) posthog.identify(accountId);
  });
}

/** On sign-out: the next person on this browser starts anonymous. */
export async function resetAnalytics(): Promise<void> {
  const posthog = await client;
  posthog?.reset();
}

/** The Account id in an `/api/me` answer (Auth.js's token subject). */
export function accountIdFrom(me: unknown): string | null {
  if (typeof me !== "object" || me === null || !("token" in me)) return null;
  const token = me.token;
  if (typeof token !== "object" || token === null || !("sub" in token)) return null;
  return typeof token.sub === "string" && token.sub ? token.sub : null;
}

/** For tests: swap in a fake client. */
export function setAnalyticsClientForTest(
  fake: Pick<PostHog, "capture" | "identify" | "reset" | "get_distinct_id"> | null,
): void {
  client = Promise.resolve(fake as PostHog | null);
}
