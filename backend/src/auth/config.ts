import { randomInt } from "node:crypto";
import Google from "@auth/core/providers/google";
import type { EmailConfig } from "@auth/core/providers/email";
import type { JWT } from "@auth/core/jwt";
import type { Session } from "@auth/core/types";
import type { Context, MiddlewareHandler } from "hono";
import { env as runtimeEnv } from "hono/adapter";

import type { Deps, ResolvedAuth } from "../deps.ts";
import { magicLinkEmail } from "../email/templates/magic-link.ts";
import { signInCodeEmail } from "../email/templates/sign-in-code.ts";
import { AUTH_ERROR_PATH } from "../routes/auth-error.ts";
import { signInAllowed } from "./allowed.ts";
import { CODE_LIFETIME_MS, withCodeAttemptLimit } from "./code-attempts.ts";
import { activeReviewer, withReviewerCode } from "./reviewer.ts";

/** A 6-digit sign-in code, zero-padded: every one of the million is equally likely. */
export function generateSignInCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

// How long a sign-in link or code stays usable. Short enough that a forwarded
// or leaked mail stops working quickly, long enough to survive a slow inbox.
// The code attempt limit counts over the same span (code-attempts.ts).
const MAGIC_LINK_MAX_AGE_SECONDS = CODE_LIFETIME_MS / 1000;

// Extra fields captured from the Google profile and persisted on `users`.
declare module "@auth/core/types" {
  interface User {
    firstName?: string | null;
    lastName?: string | null;
  }
}
declare module "@auth/core/adapters" {
  interface AdapterUser {
    firstName?: string | null;
    lastName?: string | null;
  }
}

// Magic-link sign-in, declared inline rather than via the Nodemailer provider:
// that one hard-imports `nodemailer` and throws without an SMTP `server`, and
// we already have an Emailer abstraction (console in dev/test, Resend in prod)
// plus a Resend-verified domain. Auth.js treats any `type: "email"` provider
// generically, so this needs no extra dependency.
//
// Requires the store's Auth.js adapter to keep verification tokens.
//
// `emailMode` (AUTH_EMAIL_MODE) picks what the email carries. With "code" or
// "both" the verification token is a 6-digit code instead of Auth.js's
// 64-character one; the dashboard sends it to the same callback a link opens,
// so Auth.js checks both the same way. withCodeAttemptLimit caps guessing.
function magicLink(deps: Deps, auth: ResolvedAuth): EmailConfig {
  const sendsCode = auth.emailMode !== "link";
  const { replyTo } = deps.options;
  return {
    id: "magic-link",
    type: "email",
    name: "Email",
    maxAge: MAGIC_LINK_MAX_AGE_SECONDS,
    options: {},
    ...(sendsCode && { generateVerificationToken: generateSignInCode }),
    async sendVerificationRequest({ identifier, url, token }) {
      // The reviewer's code is fixed and already known (auth/reviewer.ts).
      if (identifier === activeReviewer(auth.reviewer)?.email) return;
      const minutes = MAGIC_LINK_MAX_AGE_SECONDS / 60;
      const { subject, html, text } = !sendsCode
        ? magicLinkEmail(url, minutes)
        : signInCodeEmail(token, auth.emailMode === "both" ? url : null, minutes);
      // Throwing here surfaces to the caller as a failed sign-in, which is what
      // we want: silently swallowing it would leave the user waiting for a mail
      // that is never coming.
      await deps.emailer.send({
        to: identifier,
        subject,
        html,
        text,
        ...(replyTo ? { replyTo } : {}),
      });
    },
  };
}

/**
 * Resolves the canonical origin for Auth.js: `AUTH_URL` when explicitly set in
 * the runtime environment, otherwise `deps.options.publicUrl`.
 */
export function canonicalAuthOrigin(publicUrl: string, authUrl?: string): string {
  return new URL(authUrl?.trim() || publicUrl).origin;
}

function readAuthUrl(c?: Context): string | undefined {
  if (!c) return undefined;
  const value = runtimeEnv<{ AUTH_URL?: string }>(c).AUTH_URL?.trim();
  return value || undefined;
}

/**
 * Pins incoming `/api/auth/*` requests to the canonical origin resolved from
 * `AUTH_URL` or `publicUrl`, stripping forwarded host/proto headers so
 * `@hono/auth-js` cannot derive magic-link URLs or redirects from spoofed headers.
 */
export function pinAuthOrigin(publicUrl: string): MiddlewareHandler {
  return async (c, next) => {
    const canonical = new URL(canonicalAuthOrigin(publicUrl, readAuthUrl(c)));
    const url = new URL(c.req.raw.url);
    url.protocol = canonical.protocol;
    url.hostname = canonical.hostname;
    url.port = canonical.port;
    const pinned = new Request(url.href, c.req.raw);
    pinned.headers.delete("x-forwarded-host");
    pinned.headers.delete("x-forwarded-proto");
    pinned.headers.set("host", canonical.host);
    c.req.raw = pinned;
    await next();
  };
}

/**
 * The Auth.js config for an app, as initAuthConfig() wants it: built per
 * request. Auth.js reads AUTH_URL from the runtime's environment itself and
 * takes its base path from it; without one, it is mounted at /api/auth.
 */
export function createAuthConfig(deps: Deps, auth: ResolvedAuth) {
  return (c?: Context) => {
    const authUrl = readAuthUrl(c);
    const apiOrigin = canonicalAuthOrigin(deps.options.publicUrl, authUrl);
    const trustHost =
      c && (c.req.path === "/api/auth" || c.req.path.startsWith("/api/auth/"))
        ? new URL(c.req.raw.url).origin === apiOrigin
        : true;
    return authConfig(deps, auth, c && !authUrl ? "/api/auth" : undefined, apiOrigin, trustHost);
  };
}

function authConfig(
  deps: Deps,
  auth: ResolvedAuth,
  basePath: string | undefined,
  apiOrigin: string,
  trustHost: boolean,
) {
  const { dashboardOrigin } = deps.options;
  const allowedDashboardOrigin = new URL(dashboardOrigin).origin;
  return {
    secret: deps.options.secret,
    ...(basePath && { basePath }),
    trustHost,
    adapter: withReviewerCode(
      withCodeAttemptLimit(auth.store.adapter(), auth.store, auth.emailMode),
      auth.reviewer,
      deps.options.secret,
    ),

    // Auth.js otherwise renders its own unbranded pages on the API origin, so a
    // failed sign-in dropped the user on app.tellfix.app/api/auth/error with a
    // bare error code and no way back. Every page leads to the dashboard's
    // /login, which reads ?error= and explains itself.
    // signIn and verifyRequest are used as given, so they are the dashboard URL.
    // error is not: when a sign-in step throws, Auth.js prefixes it with the
    // API's origin, so it is a path on the API that forwards to the dashboard
    // (routes/auth-error.ts).
    // Note none of these may carry a query string: Auth.js appends the incoming
    // request's own `?...` verbatim (lib/pages/index.js), so `/login?check=1`
    // would come out as `/login?check=1?provider=...` and parse as nonsense.
    // verifyRequest arrives with `?provider=<id>&type=email`, which is what the
    // login page keys its "check your inbox" state off.
    pages: {
      signIn: `${dashboardOrigin}/login`,
      error: AUTH_ERROR_PATH,
      verifyRequest: `${dashboardOrigin}/login`,
    },

    // Google only where it has a client: without one, its button would start a
    // sign-in that cannot finish. Email unless it is turned off.
    providers: [
      ...(auth.google ? [google(auth.google)] : []),
      ...(auth.emailMode !== "off" ? [magicLink(deps, auth)] : []),
    ],

    callbacks: {
      // allowedEmailDomains (AUTH_ALLOWED_EMAIL_DOMAINS) and Google email
      // verification. For email sign-in this runs before the email is sent, so
      // a refused address gets no mail. A refusal lands on the login page as
      // ?error=AccessDenied.
      async signIn({
        user,
        account,
        profile,
      }: {
        user: { email?: string | null };
        account?: { provider?: string } | null;
        profile?: { email_verified?: unknown } | null;
      }) {
        if (account?.provider === "google" && profile?.email_verified !== true) {
          return false;
        }
        return signInAllowed(auth.store, deps.store.teams, user.email, auth.allowedEmailDomains);
      },

      // Auth.js's default drops any callbackUrl whose origin differs from the
      // API's, falling back to the API root. In production the dashboard and
      // the API share app.tellfix.app so it never showed; locally (5173 vs
      // 8787) it dumps every sign-in and sign-out on the bare API, and it would
      // break the moment the API moves to its own subdomain. Allow the
      // dashboard explicitly, and keep the default's caution for anything else.
      redirect({ url }: { url: string; baseUrl: string }) {
        if (url.startsWith("/") && !url.startsWith("//")) return `${apiOrigin}${url}`;
        try {
          const target = new URL(url);
          if (target.origin === apiOrigin) return url;
          if (target.origin === allowedDashboardOrigin) return url;
        } catch {
          // Not a parseable URL - fall through to the safe default.
        }
        return dashboardOrigin;
      },

      // With JWT sessions Auth.js answers /api/auth/session with only the name,
      // email and picture. The dashboard needs the id to tell whose comment is
      // whose, and so who may edit it.
      session({ session, token }: { session: Session; token: JWT }) {
        if (session.user && token.sub) session.user.id = token.sub;
        return session;
      },
    },

    session: { strategy: "jwt" as const },
  };
}

function google(client: { clientId: string; clientSecret: string }) {
  return Google({
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    authorization: {
      params: {
        // Without this Google silently reuses whichever account is already
        // signed in there, so signing out of Tellfix and back in returns
        // you to the SAME account with no chooser - which reads as "log out
        // is broken". Forces the account picker every time.
        prompt: "select_account",
      },
    },
    // Lets someone who already has a `users` row (created by a magic-link
    // sign-in, a seed, or an import) sign in with Google on the same
    // address. Without it Auth.js refuses with OAuthAccountNotLinked and
    // dumps them on the error page with no way to recover.
    //
    // "dangerous" is about providers that do not verify addresses; Google
    // returns `email_verified`, and both `profile()` below (withholding
    // unverified emails as `null`) and `callbacks.signIn` (rejecting unverified
    // Google sign-ins) strictly require `email_verified === true`.
    allowDangerousEmailAccountLinking: true,
    profile(profile) {
      return {
        id: profile.sub,
        name: profile.name,
        firstName: profile.given_name ?? null,
        lastName: profile.family_name ?? null,
        email: profile.email_verified === true ? profile.email : null,
        image: profile.picture,
      };
    },
  });
}
