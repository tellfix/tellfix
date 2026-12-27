import type { IntegrationProvider } from "@tellfix/shared";

import {
  asSealedCredentials,
  connectionContext,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
  type SealedCredentials,
} from "../store/credentials.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";

// A connection's stored token, for every tool that has one (Azure DevOps'
// personal access tokens, Slack's bot tokens, Linear's and GitLab's tokens): sealed with the deployment's
// INTEGRATIONS_ENCRYPTION_KEY before it reaches a store, opened when it is
// needed, and what to say when it won't open.

export const PROVIDER_NAME: Record<IntegrationProvider, string> = {
  github: "GitHub",
  "azure-devops": "Azure DevOps",
  slack: "Slack",
  linear: "Linear",
  webhook: "Webhook",
  teams: "Microsoft Teams",
  discord: "Discord",
  shortcut: "Shortcut",
  gitlab: "GitLab",
  jira: "Jira",
  clickup: "ClickUp",
  trello: "Trello",
  asana: "Asana",
  zendesk: "Zendesk",
  intercom: "Intercom",
  notion: "Notion",
  monday: "Monday.com",
  basecamp: "Basecamp",
  wrike: "Wrike",
  teamwork: "Teamwork",
};

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;

/** Seals a token for one connection: it won't open on any other. */
export function sealToken(encryptionKey: string, conn: ConnectionIdentity, token: string): Promise<SealedCredentials> {
  return sealCredentials(token, { key: encryptionKey, context: connectionContext(conn) });
}

/** A connection's token. Throws `UnreadableCredentialsError` when it has
 *  none, or none this key opens. */
export function openToken(encryptionKey: string, conn: ConnectionRecord): Promise<string> {
  if (!conn.credentials) throw new UnreadableCredentialsError("the connection has no token");
  return openCredentials(conn.credentials, { key: encryptionKey, context: connectionContext(conn) });
}

/** Ties a sealed webhook secret to its connection and project: it won't open
 *  for any other. */
function secretContext(conn: ConnectionIdentity, projectId: string): string {
  return `webhook:${connectionContext(conn)}:${projectId}`;
}

/** Seals a webhook's signing secret for one connection's destination in one project. */
export function sealWebhookSecret(
  settings: { encryptionKey: string },
  conn: ConnectionIdentity,
  projectId: string,
  secret: string,
): Promise<string> {
  return sealCredentials(secret, { key: settings.encryptionKey, context: secretContext(conn, projectId) });
}

/** A destination webhook's signing secret. Throws `UnreadableCredentialsError`
 *  when there is none, or none this key opens. */
export function openWebhookSecret(
  settings: { encryptionKey: string },
  conn: ConnectionIdentity,
  projectId: string,
  webhook: { secret?: string },
): Promise<string> {
  if (!webhook.secret) throw new UnreadableCredentialsError("the webhook has no secret");
  let sealed: SealedCredentials;
  try {
    sealed = asSealedCredentials(webhook.secret);
  } catch (err) {
    throw new UnreadableCredentialsError("the webhook's secret isn't sealed", { cause: err });
  }
  return openCredentials(sealed, { key: settings.encryptionKey, context: secretContext(conn, projectId) });
}

/**
 * What to say when a stored token can't be opened. Most likely the deployment's
 * INTEGRATIONS_ENCRYPTION_KEY isn't the one the token was sealed with, which
 * restoring the key fixes, so the connection is NOT marked as needing a new
 * token: that would outlive the key being put back.
 */
export function unreadableToken(provider: IntegrationProvider): string {
  const name = PROVIDER_NAME[provider];
  return (
    `Tellfix can't read the stored ${name} token: INTEGRATIONS_ENCRYPTION_KEY is not the key it was saved with. ` +
    `Restore that key, or connect ${name} again in Settings.`
  );
}

/** Logs, loudly, a token that can't be opened: an operator has to act. */
export function reportUnreadableToken(conn: Pick<ConnectionRecord, "id" | "provider">, err: unknown): void {
  console.error(
    `[integrations] CANNOT READ the token of ${PROVIDER_NAME[conn.provider]} connection ${conn.id}. ` +
      "Check INTEGRATIONS_ENCRYPTION_KEY: it must be the key the token was sealed with.",
    err instanceof Error ? err.message : err,
  );
}

/**
 * Marks a connection whose credentials a provider rejected (e.g. a 401),
 * unless it has been given new credentials since `credentials`. Never throws.
 */
export async function markConnectionRejected(
  store: Pick<IntegrationStore, "setConnectionStatus"> | undefined,
  conn: Pick<ConnectionRecord, "id" | "credentials">,
  credentials: SealedCredentials | null = conn.credentials,
): Promise<void> {
  try {
    await store?.setConnectionStatus(conn.id, "needs_reauth", { credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

/** Result of validating and completing a destination's configuration against its provider. */
export type PreparedDestination<TConfig> =
  | { ok: true; config: TConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | {
      ok: false;
      rejected: boolean;
      unreadable?: false;
      status: 422 | 502;
      error: string;
      /** The credentials the provider rejected, to mark only while they are the connection's. */
      credentials?: SealedCredentials | null;
    };

/** Logs an unreadable token and returns the 409 prepared-destination failure. */
export function unreadableDestination(
  conn: Pick<ConnectionRecord, "id" | "provider">,
  err: unknown,
): { ok: false; rejected: false; unreadable: true; status: 409; error: string } {
  reportUnreadableToken(conn, err);
  return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
}
