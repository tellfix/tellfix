import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { SLACK_API, SlackApiError, slackCall, str } from "./client.ts";

const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";

/**
 * What a destination needs and no more: post as the app, post in public
 * channels without being invited to each, and list channels for a picker
 * (private ones only once the app is in them). Nothing that reads messages.
 */
export const SLACK_BOT_SCOPES = ["chat:write", "chat:write.public", "channels:read", "groups:read"] as const;

export interface SlackAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Slack sends the browser back with `?code`. HTTPS, and one of the
   *  app's Redirect URLs. */
  redirectUri: string;
  /** Bot scopes to ask for. Default: `SLACK_BOT_SCOPES`. */
  scopes?: readonly string[];
  authorizeUrl?: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** One workspace's install of the app, as Slack reports it after sign-in. */
export interface SlackInstallation {
  /** The bot token (`xoxb-...`). Keep it secret; it is what posts. */
  accessToken: string;
  scopes: string[];
  botUserId?: string;
  appId?: string;
  /** The workspace. Null for an org-wide (Enterprise Grid) install, which has
   *  an `enterprise` and no single workspace. */
  team: { id: string; name: string } | null;
  enterprise?: { id: string; name: string };
  enterpriseInstall: boolean;
  /** Only when the Slack app has token rotation turned on: the token dies in
   *  this many seconds unless refreshed with `refreshToken`. Without
   *  rotation a bot token doesn't expire. */
  expiresIn?: number;
  refreshToken?: string;
}

/** Installing a Slack app with OAuth v2. `exchangeCode` throws `SlackApiError`. */
export interface SlackApp {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. */
  authorizeUrl(params: { state: string; team?: string }): string;
  exchangeCode(code: string): Promise<SlackInstallation>;
}

export function slackApp(options: SlackAppOptions): SlackApp {
  return {
    authorizeUrl({ state, team }) {
      const url = new URL(options.authorizeUrl ?? SLACK_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        scope: (options.scopes ?? SLACK_BOT_SCOPES).join(","),
        redirect_uri: options.redirectUri,
        state,
        ...(team ? { team } : {}),
      }).toString();
      return url.toString();
    },
    async exchangeCode(code) {
      const body = await slackCall({
        method: "oauth.v2.access",
        // The client's own credentials go as Basic auth, never in the body or a URL.
        authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
        form: { code, redirect_uri: options.redirectUri },
        apiUrl: options.apiUrl ?? SLACK_API,
        fetch: options.fetch,
      });
      const accessToken = str(body.access_token);
      if (!accessToken || str(body.token_type) !== "bot") {
        throw new SlackApiError(502, "no_bot_token", "Slack returned no bot token");
      }
      const botUserId = str(body.bot_user_id);
      const appId = str(body.app_id);
      const enterprise = named(body.enterprise);
      const refreshToken = str(body.refresh_token);
      return {
        accessToken,
        scopes: (str(body.scope) ?? "").split(",").filter(Boolean),
        ...(botUserId && { botUserId }),
        ...(appId && { appId }),
        team: named(body.team) ?? null,
        ...(enterprise && { enterprise }),
        enterpriseInstall: body.is_enterprise_install === true,
        ...(typeof body.expires_in === "number" && { expiresIn: body.expires_in }),
        ...(refreshToken && { refreshToken }),
      };
    },
  };
}

function named(v: unknown): { id: string; name: string } | undefined {
  if (!isRecord(v)) return undefined;
  const id = str(v.id);
  return id ? { id, name: str(v.name) ?? id } : undefined;
}
