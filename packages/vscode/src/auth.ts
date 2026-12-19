import type { DeviceAuthorization } from "@tellfix/shared";
import {
  DeviceFlowError,
  revokeToken,
  startDeviceLogin,
  waitForDeviceToken,
  type DeviceFlowDeps,
} from "@tellfix/cli/src/device-flow.ts";

import { createApi, type Api, type Me } from "./api.ts";

// Signing in: the device flow `tellfix login` runs (packages/cli/src/
// device-flow.ts), with the token kept in the editor's SecretStorage, one per
// server. The extension keeps its own token rather than reading the CLI's
// credentials file, and signing out revokes it on the server too.

/** VS Code's `SecretStorage`, as much of it as this uses. */
export interface Secrets {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

/** A failed sign-in in a sentence, for a notification. */
export function signInFailure(server: string, error: unknown): string {
  if (!(error instanceof DeviceFlowError)) return error instanceof Error ? error.message : String(error);
  switch (error.reason) {
    case "unsupported":
      return `${server} is not a Tellfix server, or is one too old for signing in from an editor.`;
    case "rate_limited":
      return "Too many sign-ins were started from here. Wait a minute and try again.";
    case "denied":
      return "The sign-in was denied in the browser.";
    case "cancelled":
      return "The sign-in was cancelled.";
    case "expired":
      return "The code ran out before it was approved. Sign in again.";
    case "unreachable":
      return error.message;
    case "refused":
      return `${server} refused the sign-in: ${error.message}`;
  }
}

export const secretKey = (server: string) => `tellfix.token:${server}`;

/** A server's address as typed, down to its origin, as the CLI keeps it. */
export function serverOrigin(input: string): string {
  const typed = input.trim();
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${input} is not a web address`);
  return url.origin;
}

export class Auth {
  private readonly listeners = new Set<() => void>();

  private readonly secrets: Secrets;
  private readonly deps: DeviceFlowDeps;
  /** The server from the settings, read each time so a change takes effect. */
  private readonly server: () => string;

  constructor(secrets: Secrets, deps: DeviceFlowDeps, server: () => string) {
    this.secrets = secrets;
    this.deps = deps;
    this.server = server;
  }

  get url(): string {
    return serverOrigin(this.server());
  }

  token(): Promise<string | undefined> {
    return Promise.resolve(this.secrets.get(secretKey(this.url)));
  }

  /** The API as the signed-in person, or null when nobody is. */
  async api(): Promise<Api | null> {
    const token = await this.token();
    return token ? createApi({ url: this.url, token, fetch: this.deps.fetch, userAgent: this.deps.userAgent }) : null;
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => void this.listeners.delete(listener) };
  }

  /** Runs the device flow. `show` puts the code in front of the person; the
   *  token is kept only once the server has said whose it is. */
  async signIn(clientName: string, show: (login: DeviceAuthorization) => void, cancelled: () => boolean): Promise<Me> {
    const url = this.url;
    const started = await startDeviceLogin(this.deps, url, clientName);
    show(started);
    const token = await waitForDeviceToken(this.deps, url, started, cancelled);
    const me = await createApi({ url, token, fetch: this.deps.fetch, userAgent: this.deps.userAgent }).me();
    const previous = await this.token();
    await this.secrets.store(secretKey(url), token);
    this.changed();
    // a sign-in over another ends the one it replaces, so no token is left working unseen
    if (previous && previous !== token) await revokeToken(this.deps, url, previous);
    return me;
  }

  /** Forgets the token here and ends it on the server. Null when nobody was
   *  signed in; `revoked` false when the server could not be told. */
  async signOut(): Promise<{ revoked: boolean } | null> {
    const url = this.url;
    const token = await this.token();
    if (!token) return null;
    await this.secrets.delete(secretKey(url));
    this.changed();
    return { revoked: await revokeToken(this.deps, url, token) };
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
