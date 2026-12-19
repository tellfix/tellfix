import type { Api } from "./api.ts";

// Signing in: the CLI's device login (RFC 8628), with the extension as the
// device. The background asks for a code, opens the dashboard's approval
// page in a new tab, and polls until the person answers there. Approving
// makes an API token named after the browser, which the dashboard lists under
// API tokens, where it can be revoked.

/** A login waiting for its answer, as kept between polls. */
export interface PendingLogin {
  deviceCode: string;
  userCode: string;
  /** The approval page, with the code filled in. */
  verificationUrl: string;
  /** Seconds to leave between polls; slow_down adds 5. */
  interval: number;
  /** Epoch ms after which the code is no good. */
  expiresAt: number;
}

export type LoginOutcome =
  | { kind: "token"; token: string }
  | { kind: "denied" }
  | { kind: "expired" }
  /** Ended from this side: signed out, or a new login replaced it. */
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

export interface PollDeps {
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Asked before every poll: false ends the wait. */
  stillWanted(): Promise<boolean>;
  /** Told after each poll, with the interval now in force, so the login can
   *  be kept and picked up again if the background is stopped. */
  onPolled?(login: PendingLogin): Promise<void>;
}

/** Ask for a new login. */
export async function startLogin(api: Api, clientName: string, now: number): Promise<PendingLogin> {
  const grant = await api.startLogin(clientName);
  return {
    deviceCode: grant.device_code,
    userCode: grant.user_code,
    verificationUrl: grant.verification_uri_complete,
    interval: grant.interval,
    expiresAt: now + grant.expires_in * 1000,
  };
}

/**
 * Poll until the login is answered, it runs out, or it is no longer wanted.
 * A network failure is not an answer: the next poll tries again, until the
 * code expires.
 */
export async function waitForApproval(api: Api, start: PendingLogin, deps: PollDeps): Promise<LoginOutcome> {
  const login = { ...start };
  for (;;) {
    await deps.sleep(login.interval * 1000);
    if (!(await deps.stillWanted())) return { kind: "cancelled" };
    if (deps.now() >= login.expiresAt) return { kind: "expired" };

    let polled;
    try {
      polled = await api.pollLogin(login.deviceCode);
    } catch {
      await deps.onPolled?.({ ...login });
      continue;
    }
    if (polled.ok) return { kind: "token", token: polled.token };
    switch (polled.error) {
      case "authorization_pending":
        break;
      case "slow_down":
        login.interval += 5;
        break;
      case "access_denied":
        return { kind: "denied" };
      case "expired_token":
        return { kind: "expired" };
      default:
        return { kind: "failed", message: `Tellfix refused the sign-in (${polled.error})` };
    }
    await deps.onPolled?.({ ...login });
  }
}
