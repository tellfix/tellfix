import type { SentryEventSummary, SentryFrame } from "@tellfix/shared";

import { errorMessage, type FetchLike } from "../destination.ts";
import { base64url, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";

// Tellfix as a Sentry public integration (Sentry's "integration platform"):
// installed per Sentry organization, it reads the event a report points at
// and links the Sentry issue back to the report. Every call to Sentry is
// here, so the rest of Tellfix can be tested against a fake of this.

export const SENTRY_URL = "https://sentry.io";

/** What the integration asks Sentry for: read events and the projects they
 *  are in, and write the link back to the report on the Sentry issue. */
export const SENTRY_SCOPES = ["event:read", "event:write", "org:read", "project:read"] as const;

/** How many of the app's own frames a summary keeps. */
const FRAMES_MAX = 5;
const TEXT_MAX = 500;

export class SentryApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "SentryApiError";
    this.status = status;
  }
}

export interface SentryAppOptions {
  clientId: string;
  clientSecret: string;
  /** Default `https://sentry.io`. Organization-scoped calls go to the
   *  organization's own address (`https://acme.sentry.io`), which Sentry
   *  routes to its region (US or EU). */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => Date;
}

/** A token for one installation. Sentry's last 8 hours. */
export interface SentryGrant {
  token: string;
  refreshToken: string;
  expiresAt: Date;
}

/** One Sentry organization's install of the app, after the code exchange. */
export interface SentryInstallation extends SentryGrant {
  installationId: string;
  orgSlug: string;
}

/** What Sentry says an event id belongs to. */
export interface SentryEventRef {
  orgSlug: string;
  projectSlug: string;
  /** The Sentry issue (group) the event belongs to. */
  groupId: string;
}

/** The link back to a Tellfix report Sentry shows on its issue. */
export interface SentryExternalIssue {
  /** The Sentry issue (group) to show it on. */
  groupId: string;
  /** The report in Tellfix. */
  webUrl: string;
  /** `Tellfix <project>`, shown before the identifier. */
  project: string;
  /** The report's id, shown after the project. */
  identifier: string;
}

export interface SentryApp {
  /** Turns the `code` Sentry sent with the install redirect into a token. */
  exchangeCode(installationId: string, code: string): Promise<SentryGrant>;
  /** A new token for the installation, from the refresh token. */
  refresh(installationId: string, refreshToken: string): Promise<SentryGrant>;
  /** A new token for the installation, from a JWT the client secret signs,
   *  which needs no refresh token kept. */
  refreshWithJwt(installationId: string): Promise<SentryGrant>;
  /** Tells Sentry the install finished on Tellfix's side ("Verify Install"). */
  verifyInstallation(installationId: string, token: string): Promise<void>;
  /** Which project and issue an event id is in. Null when Sentry has no
   *  such event (sampled out, dropped, or already deleted). */
  resolveEvent(orgSlug: string, eventId: string, token: string): Promise<SentryEventRef | null>;
  /** The event, cut to what a report shows. Null when it is gone. */
  eventSummary(ref: SentryEventRef, eventId: string, token: string): Promise<SentryEventSummary | null>;
  /** Shows the report on the Sentry issue, as "Tellfix <project>#<id>". */
  linkExternalIssue(installationId: string, issue: SentryExternalIssue, token: string): Promise<void>;
}

export function sentryApp(options: SentryAppOptions): SentryApp {
  const base = (options.baseUrl ?? SENTRY_URL).replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  /** `https://acme.sentry.io`, or the base itself when it isn't sentry.io
   *  (a fake in tests). */
  const orgBase = (org: string) => {
    const url = new URL(base);
    return url.hostname === "sentry.io" ? `${url.protocol}//${org}.sentry.io` : base;
  };

  async function call(url: string, init: { method?: string; token?: string; body?: unknown } = {}) {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: init.method ?? "GET",
        headers: {
          accept: "application/json",
          ...(init.body !== undefined && { "content-type": "application/json" }),
          ...(init.token && { authorization: `Bearer ${init.token}` }),
        },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      });
    } catch (err) {
      throw new SentryApiError(0, `Sentry couldn't be reached: ${errorMessage(err)}`);
    }
    const text = await res.text();
    let body: unknown;
    try {
      body = text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      body = text;
    }
    if (!res.ok) {
      const detail = isRecord(body) && typeof body.detail === "string" ? body.detail : text.slice(0, 200);
      throw new SentryApiError(res.status, `Sentry answered ${res.status}${detail ? `: ${detail}` : ""}`);
    }
    return body;
  }

  async function authorize(installationId: string, grant: Record<string, string>, bearer?: string) {
    const body = await call(
      `${base}/api/0/sentry-app-installations/${encodeURIComponent(installationId)}/authorizations/`,
      {
        method: "POST",
        token: bearer,
        body: { ...grant, client_id: options.clientId, client_secret: options.clientSecret },
      },
    );
    if (!isRecord(body) || typeof body.token !== "string" || typeof body.refreshToken !== "string") {
      throw new SentryApiError(502, "Sentry returned no token");
    }
    const expires = typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null;
    return {
      token: body.token,
      refreshToken: body.refreshToken,
      // Sentry's tokens last 8 hours; assume so when it doesn't say.
      expiresAt: expires && !Number.isNaN(expires.getTime()) ? expires : new Date(now().getTime() + 8 * 3600_000),
    };
  }

  return {
    exchangeCode(installationId, code) {
      return authorize(installationId, { grant_type: "authorization_code", code });
    },

    refresh(installationId, refreshToken) {
      return authorize(installationId, { grant_type: "refresh_token", refresh_token: refreshToken });
    },

    async refreshWithJwt(installationId) {
      const jwt = await signJwt(options.clientSecret, {
        iss: options.clientId,
        sub: options.clientId,
        iat: Math.floor(now().getTime() / 1000),
        exp: Math.floor(now().getTime() / 1000) + 60,
        jti: crypto.randomUUID(),
      });
      return authorize(installationId, { grant_type: "urn:sentry:params:oauth:grant-type:jwt-bearer" }, jwt);
    },

    async verifyInstallation(installationId, token) {
      await call(`${base}/api/0/sentry-app-installations/${encodeURIComponent(installationId)}/`, {
        method: "PUT",
        token,
        body: { status: "installed" },
      });
    },

    async resolveEvent(orgSlug, eventId, token) {
      let body: unknown;
      try {
        body = await call(
          `${orgBase(orgSlug)}/api/0/organizations/${encodeURIComponent(orgSlug)}/eventids/${encodeURIComponent(eventId)}/`,
          { token },
        );
      } catch (err) {
        if (err instanceof SentryApiError && err.status === 404) return null;
        throw err;
      }
      if (!isRecord(body)) return null;
      const projectSlug = str(body.projectSlug);
      const groupId = str(body.groupId);
      if (!projectSlug || !groupId) return null;
      return { orgSlug: str(body.organizationSlug) ?? orgSlug, projectSlug, groupId };
    },

    async eventSummary(ref, eventId, token) {
      let body: unknown;
      try {
        body = await call(
          `${orgBase(ref.orgSlug)}/api/0/projects/${encodeURIComponent(ref.orgSlug)}/${encodeURIComponent(ref.projectSlug)}/events/${encodeURIComponent(eventId)}/`,
          { token },
        );
      } catch (err) {
        if (err instanceof SentryApiError && err.status === 404) return null;
        throw err;
      }
      return isRecord(body) ? summarize(body, ref, orgBase(ref.orgSlug)) : null;
    },

    async linkExternalIssue(installationId, issue, token) {
      await call(`${base}/api/0/sentry-app-installations/${encodeURIComponent(installationId)}/external-issues/`, {
        method: "POST",
        token,
        body: {
          issueId: Number(issue.groupId),
          webUrl: issue.webUrl,
          project: issue.project,
          identifier: issue.identifier,
        },
      });
    },
  };
}

/** An event as Sentry's API returns it, cut to a summary: what threw, where,
 *  in which release and environment, and the app's own innermost frames. */
export function summarize(event: Record<string, unknown>, ref: SentryEventRef, orgUrl: string): SentryEventSummary {
  const tags = Array.isArray(event.tags) ? event.tags.filter(isRecord) : [];
  const tag = (key: string) => str(tags.find((t) => t.key === key)?.value);
  const release = isRecord(event.release) ? str(event.release.version) : str(event.release);
  const groupId = str(event.groupID) ?? ref.groupId;
  const summary: SentryEventSummary = {
    title: cut(str(event.title) ?? "Sentry event"),
    frames: inAppFrames(event),
    project: ref.projectSlug,
  };
  const culprit = str(event.culprit);
  if (culprit) summary.culprit = cut(culprit);
  const level = tag("level") ?? str(event.level);
  if (level) summary.level = cut(level);
  if (release) summary.release = cut(release);
  const environment = tag("environment");
  if (environment) summary.environment = cut(environment);
  if (groupId && /^\d+$/.test(groupId)) {
    summary.issueId = groupId;
    summary.issueUrl = `${orgUrl}/issues/${groupId}/`;
  }
  return summary;
}

/** The frames of the exception that was thrown, the app's own only (Sentry's
 *  `inApp`), innermost first. Sentry lists exceptions and frames oldest
 *  first, so the thrown one is the last and its innermost frame the last. */
function inAppFrames(event: Record<string, unknown>): SentryFrame[] {
  const entries = Array.isArray(event.entries) ? event.entries.filter(isRecord) : [];
  const exception = entries.find((e) => e.type === "exception");
  const values =
    isRecord(exception?.data) && Array.isArray(exception.data.values) ? exception.data.values.filter(isRecord) : [];
  for (const value of [...values].reverse()) {
    const frames =
      isRecord(value.stacktrace) && Array.isArray(value.stacktrace.frames)
        ? value.stacktrace.frames.filter(isRecord)
        : [];
    const own = frames.filter((f) => f.inApp === true);
    if (own.length === 0) continue;
    return own
      .reverse()
      .slice(0, FRAMES_MAX)
      .map((f) => {
        const frame: SentryFrame = { file: cut(str(f.filename) ?? str(f.absPath) ?? str(f.module) ?? "?") };
        const fn = str(f.function);
        if (fn) frame.function = cut(fn);
        if (typeof f.lineNo === "number") frame.line = f.lineNo;
        if (typeof f.colNo === "number") frame.column = f.colNo;
        return frame;
      });
  }
  return [];
}

/** Checks the `Sentry-Hook-Signature` header of a webhook from Sentry: the
 *  HMAC-SHA256 of the raw body under the client secret, in hex. */
export async function verifySentrySignature(
  clientSecret: string,
  rawBody: string,
  signature: string | null | undefined,
): Promise<boolean> {
  if (!signature) return false;
  const key = await crypto.subtle.importKey("raw", utf8(clientSecret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(rawBody)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(expected, signature.trim().toLowerCase());
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** An HS256 JWT. */
export async function signJwt(secret: string, claims: Record<string, unknown>): Promise<string> {
  const part = (value: unknown) => base64url(JSON.stringify(value));
  const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}`;
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(unsigned)));
  return `${unsigned}.${base64url(mac)}`;
}

function str(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v;
  if (typeof v === "number") return String(v);
  return undefined;
}

function cut(s: string): string {
  return s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX - 1)}…` : s;
}
