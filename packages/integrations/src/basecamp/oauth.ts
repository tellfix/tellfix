import { errorMessage, type FetchLike } from "../destination.ts";
import { jsonRequest } from "../http.ts";
import { isRecord, records as arrayOf, str } from "../json.ts";
import { oauth2Client, type OAuth2Client } from "../oauth2.ts";
import { BASECAMP_USER_AGENT, BasecampApiError, idOf } from "./client.ts";

// Basecamp signs in through 37signals Launchpad
// (https://github.com/basecamp/bc3-api/blob/master/sections/authentication.md).
// The app is registered at https://launchpad.37signals.com/integrations.
// People approve it at /authorization/new; the token endpoint takes a form
// with the client secret in it, `grant_type=authorization_code` for a code
// and `grant_type=refresh_token` for a refresh (the older `type=web_server`
// and `type=refresh` are still taken, but no longer recommended). There are
// no scopes and no PKCE. Access tokens last two weeks (`expires_in:
// 1209600`); a refresh answers a refresh token too, which is the one kept.
// Launchpad doesn't document its error bodies, so any refusal of a refresh
// that isn't about our app counts as a dead grant: the connection then asks
// to be connected again. Which accounts the person can reach comes from
// /authorization.json; Tellfix uses their Basecamp 4 ones (product "bc3").

export const BASECAMP_LAUNCHPAD_URL = "https://launchpad.37signals.com";
/** Launchpad's tokens last two weeks. */
const TOKEN_LIFETIME_S = 1_209_600;
/** Refusals that are about our app or our request, not the person's grant. */
const OURS = new Set([
  "invalid_client",
  "unauthorized_client",
  "invalid_request",
  "unsupported_grant_type",
  "invalid_scope",
]);

export interface BasecampAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Launchpad sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  /** Launchpad unless set, e.g. to the local fake. */
  launchpadUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Signing in to Basecamp as our Launchpad app. These throw `OAuth2Error`. */
export function basecampApp(options: BasecampAppOptions): OAuth2Client {
  const launchpad = options.launchpadUrl ?? BASECAMP_LAUNCHPAD_URL;
  return oauth2Client({
    name: "Basecamp",
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUri: options.redirectUri,
    authorizeUrl: `${launchpad}/authorization/new`,
    tokenUrl: `${launchpad}/authorization/token`,
    scopes: [],
    pkce: false,
    tokenBody: "form",
    tokenHeaders: { "user-agent": BASECAMP_USER_AGENT },
    defaultExpiresIn: TOKEN_LIFETIME_S,
    // Only a refusal that names a code, and not one about our own app: a
    // wrong client secret, or a 4xx with no body, must not turn every
    // team's connection into "needs reconnecting" at once.
    rejects: ({ status, code }) => status >= 400 && status < 500 && status !== 429 && !!code && !OURS.has(code),
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.now && { now: options.now }),
  });
}

/** One Basecamp account the person can reach. */
export interface BasecampAccount {
  id: string;
  name: string;
}

/** Who signed in, and their Basecamp 4 accounts. */
export interface BasecampAuthorization {
  identity: { id: string; name: string };
  accounts: BasecampAccount[];
}

/**
 * Who a token is, and the Basecamp 4 accounts it reaches, by name, from
 * Launchpad's /authorization.json. Other 37signals products (Basecamp 2,
 * Basecamp Classic, HEY) are left out. Throws `BasecampApiError`; a 401 is a
 * token Launchpad no longer takes.
 */
export async function basecampAuthorization(opts: {
  token: string;
  launchpadUrl?: string;
  fetch?: FetchLike;
}): Promise<BasecampAuthorization> {
  let res;
  try {
    res = await jsonRequest({
      method: "GET",
      url: `${opts.launchpadUrl ?? BASECAMP_LAUNCHPAD_URL}/authorization.json`,
      headers: { accept: "application/json", authorization: `Bearer ${opts.token}`, "user-agent": BASECAMP_USER_AGENT },
      ...(opts.fetch && { fetch: opts.fetch }),
    });
  } catch (err) {
    throw new BasecampApiError(502, `Basecamp sign-in could not be reached: ${errorMessage(err)}`);
  }
  const body = res.body;
  if (res.status < 200 || res.status >= 300) throw new BasecampApiError(res.status, body);
  const identity = isRecord(body) && isRecord(body.identity) ? body.identity : null;
  const id = idOf(identity?.id);
  if (!identity || !id) throw new BasecampApiError(502, "Launchpad returned an unexpected authorization body");
  const name = [str(identity.first_name), str(identity.last_name)].filter(Boolean).join(" ").trim();
  const accounts = arrayOf(isRecord(body) ? body.accounts : undefined)
    .flatMap((a) => {
      const accountId = idOf(a.id);
      return a.product === "bc3" && accountId ? [{ id: accountId, name: str(a.name) || accountId }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { identity: { id, name: name || str(identity.email_address) || id }, accounts };
}
