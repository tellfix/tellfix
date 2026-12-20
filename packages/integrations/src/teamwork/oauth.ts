import { errorMessage, type FetchLike } from "../destination.ts";
import { jsonRequest } from "../http.ts";
import { isRecord } from "../json.ts";
import { OAuth2Error } from "../oauth2.ts";
import { TeamworkApiError, idOf, str, teamworkApiBase, teamworkRequest } from "./client.ts";

// Teamwork's App Login Flow
// (https://apidocs.teamwork.com/guides/teamwork/app-login-flow), for an app
// made in the Teamwork Developer Portal. People sign in at
// www.teamwork.com/launchpad/login (choosing their site there, wherever it
// is hosted), which sends the browser back with `?code` (valid 15 minutes)
// and our `state`. The code is exchanged at
// www.teamwork.com/launchpad/v1/token.json, a JSON body of the code, the
// client id and secret and the redirect URI (no grant type, no scopes, no
// PKCE). The answer is a bearer token Teamwork calls permanent (no expiry,
// no refresh token), and the `installation`: its id, name, company and
// `apiEndPoint`, the site every API call goes to. A token Teamwork no longer
// takes (revoked, or the app removed) is answered 401; only signing in again
// brings it back.

export const TEAMWORK_LOGIN_URL = "https://www.teamwork.com";

export interface TeamworkAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Teamwork sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  /** Teamwork unless set, e.g. to the local fake, which serves the sign-in,
   *  the token endpoint and the API (as the installation's site) from one address. */
  baseUrl?: string;
  fetch?: FetchLike;
}

/** What the sign-in hands back: the token, and the site it is for. */
export interface TeamworkGrant {
  accessToken: string;
  /** The installation's origin, checked: `teamworkApiBase`. */
  apiBase: string;
  installation: { id: string; name: string };
}

export interface TeamworkApp {
  authorizeUrl(params: { state: string }): string;
  /** Throws `OAuth2Error`, or `Error` for a site that can't be used. */
  exchangeCode(code: string): Promise<TeamworkGrant>;
}

/** Signing in to Teamwork as our Developer Portal app. */
export function teamworkApp(options: TeamworkAppOptions): TeamworkApp {
  const login = options.baseUrl ?? TEAMWORK_LOGIN_URL;
  return {
    authorizeUrl({ state }) {
      const url = new URL(`${login}/launchpad/login`);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        state,
      }).toString();
      return url.toString();
    },
    async exchangeCode(code) {
      let res;
      try {
        // The client secret goes in the body, never in a URL.
        res = await jsonRequest({
          method: "POST",
          url: `${login}/launchpad/v1/token.json`,
          headers: { accept: "application/json" },
          body: {
            code,
            client_id: options.clientId,
            client_secret: options.clientSecret,
            redirect_uri: options.redirectUri,
          },
          ...(options.fetch && { fetch: options.fetch }),
        });
      } catch (err) {
        throw new OAuth2Error(0, "network", `Teamwork sign-in could not be reached: ${errorMessage(err)}`);
      }
      const body = res.body;
      const b = isRecord(body) ? body : {};
      const token = str(b.access_token);
      const installation = isRecord(b.installation) ? b.installation : undefined;
      if (res.status < 200 || res.status >= 300 || !token) {
        const own =
          Array.isArray(b.errors) && typeof b.errors[0] === "string" ? b.errors[0] : (str(b.message) ?? str(b.status));
        throw new OAuth2Error(
          res.status,
          str(b.status) ?? "",
          own || `Teamwork sign-in answered HTTP ${res.status}`,
          false,
        );
      }
      const endpoint = str(installation?.apiEndPoint);
      const id = idOf(installation?.id);
      if (!installation || !endpoint || !id)
        throw new OAuth2Error(res.status, "no_installation", "Teamwork's sign-in named no site", false);
      const company = isRecord(installation.company) ? str(installation.company.name) : undefined;
      return {
        accessToken: token,
        apiBase: teamworkApiBase(endpoint, options.baseUrl),
        installation: { id, name: company || str(installation.name) || new URL(endpoint).hostname },
      };
    },
  };
}

/** Who a token is. */
export interface TeamworkIdentity {
  userId: string;
  name: string;
}

/** The token's user (`GET /projects/api/v3/me.json`). Throws
 *  `TeamworkApiError`; a 401 is a token Teamwork no longer takes. */
export async function teamworkIdentity(opts: {
  token: string;
  apiBase: string;
  fetch?: FetchLike;
}): Promise<TeamworkIdentity> {
  const res = await teamworkRequest({
    token: opts.token,
    apiBase: opts.apiBase,
    ...(opts.fetch && { fetch: opts.fetch }),
    method: "GET",
    path: "/projects/api/v3/me.json",
  });
  if (res.status !== 200) throw new TeamworkApiError(res.status, res.body);
  const person = isRecord(res.body) && isRecord(res.body.person) ? res.body.person : undefined;
  const userId = idOf(person?.id);
  if (!person || !userId) throw new TeamworkApiError(502, "Teamwork returned an unexpected person body");
  const name = [str(person.firstName), str(person.lastName)].filter(Boolean).join(" ").trim();
  return { userId, name: name || str(person.email) || userId };
}
