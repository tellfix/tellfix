import type { FetchLike } from "../destination.ts";
import { DEFAULT_TIMEOUT_MS } from "../http.ts";
import { JIRA_API_URL, JIRA_AUTH_URL, JiraApiError, bodyOf, isRecord, records, str } from "./client.ts";

/**
 * What a destination needs and no more: read projects and issue types for the
 * pickers, create issues with their attachments, links and transitions, keep
 * a webhook for status changes, and a refresh token so all of it outlasts the
 * hour an access token lives.
 */
export const JIRA_SCOPES = ["read:jira-work", "write:jira-work", "manage:jira-webhook", "offline_access"] as const;

export interface JiraAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Atlassian sends the browser back with `?code`: the app's callback URL. */
  redirectUri: string;
  scopes?: readonly string[];
  /** Atlassian's sign-in host (https://auth.atlassian.com) unless set. */
  authUrl?: string;
  /** Atlassian's API host (https://api.atlassian.com) unless set. */
  apiUrl?: string;
  fetch?: FetchLike;
}

/** An access token, and the refresh token that makes the next one. Atlassian
 *  rotates refresh tokens: each refresh returns a new one and retires the
 *  old one, so the new pair has to be kept straight away. */
export interface JiraTokens {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt?: number;
}

/** A Jira site the grant reaches. */
export interface JiraSite {
  /** The cloud id every API call names. */
  id: string;
  name: string;
  /** `https://acme.atlassian.net`. */
  url: string;
  scopes: string[];
}

/** Connecting a Jira Cloud site with OAuth 2.0 (3LO). These throw `JiraApiError`. */
export interface JiraApp {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. */
  authorizeUrl(params: { state: string }): string;
  exchangeCode(code: string): Promise<JiraTokens>;
  /** A new pair for the refresh token. One Atlassian won't take (expired,
   *  revoked, already used) is a 401. */
  refresh(refreshToken: string): Promise<JiraTokens>;
  /** The sites the grant reaches, with the Jira scopes it has on each. */
  accessibleResources(accessToken: string): Promise<JiraSite[]>;
}

export function jiraApp(options: JiraAppOptions): JiraApp {
  const authUrl = options.authUrl ?? JIRA_AUTH_URL;
  const doFetch = options.fetch ?? fetch;

  async function token(body: Record<string, string>): Promise<JiraTokens> {
    const res = await doFetch(`${authUrl}/oauth/token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: options.clientId, client_secret: options.clientSecret, ...body }),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    const json = await bodyOf(res);
    if (res.status !== 200) {
      // A grant Atlassian won't honour any more is the Customer's to renew,
      // whatever status it comes with (403 for a refresh token).
      const dead = isRecord(json) && (json.error === "invalid_grant" || json.error === "unauthorized_client");
      throw new JiraApiError(dead ? 401 : res.status, json);
    }
    const accessToken = isRecord(json) ? str(json.access_token) : undefined;
    if (!isRecord(json) || !accessToken) throw new JiraApiError(502, json, "Atlassian returned no access token");
    const refreshToken = str(json.refresh_token);
    return {
      accessToken,
      ...(refreshToken && { refreshToken }),
      ...(typeof json.expires_in === "number" && { expiresAt: Date.now() + json.expires_in * 1000 }),
    };
  }

  return {
    authorizeUrl({ state }) {
      const url = new URL(`${authUrl}/authorize`);
      url.search = new URLSearchParams({
        audience: "api.atlassian.com",
        client_id: options.clientId,
        scope: (options.scopes ?? JIRA_SCOPES).join(" "),
        redirect_uri: options.redirectUri,
        state,
        response_type: "code",
        prompt: "consent",
      }).toString();
      return url.toString();
    },
    exchangeCode(code) {
      return token({ grant_type: "authorization_code", code, redirect_uri: options.redirectUri });
    },
    refresh(refreshToken) {
      return token({ grant_type: "refresh_token", refresh_token: refreshToken });
    },
    async accessibleResources(accessToken) {
      const res = await doFetch(`${options.apiUrl ?? JIRA_API_URL}/oauth/token/accessible-resources`, {
        headers: { accept: "application/json", authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      const json = await bodyOf(res);
      if (res.status !== 200) throw new JiraApiError(res.status, json);
      return records(json).flatMap((r): JiraSite[] => {
        const id = str(r.id);
        const url = str(r.url);
        if (!id || !url) return [];
        const scopes = Array.isArray(r.scopes) ? r.scopes.filter((s): s is string => typeof s === "string") : [];
        return [{ id, name: str(r.name) ?? url, url: url.replace(/\/+$/, ""), scopes }];
      });
    },
  };
}
