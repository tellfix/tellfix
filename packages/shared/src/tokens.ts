// API tokens: what the CLI, CI or an agent sends as `Authorization: Bearer`
// in place of the dashboard's session. A token can do everything its owner
// can, in every Team they belong to, except what makes more tokens: approving
// a CLI login and managing tokens need the dashboard's own session.

/** How a token came to be: `cli` by `tellfix login` on some machine,
 *  `personal` made by hand in the dashboard (for CI and sandboxes). */
export type ApiTokenKind = "cli" | "personal";

/** An API token as its owner sees it listed. The token itself is shown once,
 *  when it is made, and never again. */
export interface ApiToken {
  id: string;
  kind: ApiTokenKind;
  /** The machine a CLI login came from, or the name its owner gave it. */
  name: string;
  createdAt: string;
  /** Absent until the token is first used. Kept to the hour, not the request. */
  lastUsedAt?: string;
  /** Absent on a token that never expires. A CLI login's moves forward as it is used. */
  expiresAt?: string;
}

/** POST /api/tokens: the new token, with the secret this once. */
export interface CreatedApiToken extends ApiToken {
  token: string;
}

export type DeviceGrantStatus = "pending" | "approved" | "denied";

/** A CLI login waiting for its owner's answer, as the dashboard's approval
 *  page shows it: GET /api/cli/grants/:code. */
export interface DeviceGrant {
  userCode: string;
  /** What the CLI called itself, usually the machine's name. Not verified. */
  clientName: string;
  /** Where the request to log in came from. */
  ip?: string;
  status: DeviceGrantStatus;
  createdAt: string;
  expiresAt: string;
}

/** POST /api/oauth/device: the start of a CLI login (RFC 8628 section 3.2). */
export interface DeviceAuthorization {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  /** Seconds until both codes stop working. */
  expires_in: number;
  /** The fewest seconds to leave between polls. */
  interval: number;
}

/** POST /api/oauth/token, once the login is approved. */
export interface DeviceToken {
  access_token: string;
  token_type: "Bearer";
  /** Seconds until the token expires if it is never used again. */
  expires_in?: number;
}

/** POST /api/oauth/token, any other time (RFC 8628 section 3.5). The first two
 *  mean "keep polling"; the rest end the login. */
export type DeviceTokenError =
  | "authorization_pending"
  | "slow_down"
  | "access_denied"
  | "expired_token"
  | "invalid_grant"
  | "invalid_request"
  | "unsupported_grant_type";

/** GET /api/connect: an MCP client asking for access, as the dashboard's
 *  approval page shows it. */
export interface McpConnectRequest {
  /** What the client registered as its name. Not verified. */
  clientName: string;
  /** Where approving sends the person back to: a site's host, or an app's
   *  own scheme (`cursor`, `vscode`). */
  redirectTarget: string;
  expiresAt: string;
}

/** POST /api/connect: where to send the person's browser next, with the
 *  answer for the client in its query. */
export interface McpConnectAnswer {
  redirectTo: string;
}

/** How this request proved who it is, on GET /api/me. */
export type AuthVia = "session" | "token";
