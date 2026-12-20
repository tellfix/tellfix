import {
  createGithubIssueComment,
  createJiraIssueComment,
  createLinearIssueComment,
  JiraApiError,
  parseGithubIssueUrl,
  parseJiraIssueUrl,
} from "@tellfix/integrations";
import type { CommentSyncProvider, IntegrationProvider } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type {
  ConnectionRecord,
  DeliveryRecord,
  DestinationRecord,
  IssueCommentRecord,
  IssueRecord,
} from "../store/types.ts";
import { jiraAccess } from "./jira.ts";
import { jiraEventTarget, type JiraIssueEvent } from "./jira-sync.ts";
import { linearAccessToken } from "./linear.ts";
import type { SentItem, SyncTarget } from "./status-sync.ts";
import { PROVIDER_NAME, reportUnreadableToken } from "./tokens.ts";

// Two-way comment sync for GitHub, Linear, and Jira, modeled on status-sync.ts
// and syncs.ts. Destinations opt in via `syncComments: true` (absent means off).
// Outbound comments record their `(provider, externalCommentId)` in
// `issue_comment_links` so inbound webhooks for Tellfix-originated comments
// or replayed deliveries never create duplicate rows or echo loops.

export interface CommentSync {
  provider: CommentSyncProvider;
  available(deps: Deps): boolean;
  post(
    deps: Deps,
    target: SyncTarget,
    item: SentItem,
    comment: { body: string; authorName: string },
  ): Promise<{ ok: true; externalCommentId: string } | { ok: false; error: string }>;
}

/** The destination a delivery went through, when it belongs to `provider` and
 *  has `syncComments: true` (opt-in; absent means off). */
export function syncingComments(
  provider: IntegrationProvider,
  targets: SyncTarget[],
  destinationId: string,
): SyncTarget | undefined {
  const target = targets.find((t) => t.destination.id === destinationId);
  if (target?.destination.provider !== provider) return undefined;
  const config = target.destination.config;
  if (!("syncComments" in config) || config.syncComments !== true) return undefined;
  return target;
}

function formatMarkdownComment(authorName: string, body: string): string {
  return `**${authorName}** (via Tellfix):\n\n${body}`;
}

export const githubCommentSync: CommentSync = {
  provider: "github",
  available: (deps) => deps.integrations.configured("github"),
  async post(deps, target, { externalUrl }, { body, authorName }) {
    const ref = externalUrl ? parseGithubIssueUrl(externalUrl) : null;
    if (!ref) return { ok: false, error: "missing or invalid GitHub issue URL" };
    const installationId = target.connection.externalId;
    const result = await createGithubIssueComment(
      { ...ref, token: () => deps.integrations.githubApp().installationToken(installationId) },
      formatMarkdownComment(authorName, body),
    );
    return result.ok ? { ok: true, externalCommentId: result.id } : { ok: false, error: result.error };
  },
};

export const linearCommentSync: CommentSync = {
  provider: "linear",
  available: (deps) => deps.integrations.configured("linear"),
  async post(deps, target, { externalId }, { body, authorName }) {
    const settings = deps.integrations.linear;
    const store = deps.store.integrations;
    if (!settings || !store || !externalId) return { ok: false, error: "missing Linear issue id" };
    if (target.destination.provider !== "linear" || target.connection.status === "needs_reauth") {
      return { ok: false, error: "Linear connection needs reauth" };
    }
    try {
      const created = await createLinearIssueComment({
        issueId: externalId,
        body: formatMarkdownComment(authorName, body),
        token: () => linearAccessToken(settings, store, target.connection),
        apiUrl: settings.apiUrl,
      });
      return { ok: true, externalCommentId: created.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
};

export const jiraCommentSync: CommentSync = {
  provider: "jira",
  available: (deps) => deps.integrations.configured("jira"),
  async post(deps, target, { externalUrl }, { body, authorName }) {
    const settings = deps.integrations.jira;
    const store = deps.store.integrations;
    const { destination, connection } = target;
    if (!settings || !store || destination.provider !== "jira" || connection.status === "needs_reauth") {
      return { ok: false, error: "Jira connection unavailable" };
    }
    const ref = externalUrl ? parseJiraIssueUrl(externalUrl) : null;
    if (!ref) return { ok: false, error: "missing or invalid Jira issue URL" };
    try {
      const access = await jiraAccess(settings, store, connection);
      const result = await createJiraIssueComment({
        cloudId: connection.externalId,
        key: ref.key,
        token: access.token,
        body,
        authorName,
        ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
      });
      if (!result.ok) {
        if (result.status === 401) {
          await store.setConnectionStatus(connection.id, "needs_reauth", { credentials: access.credentials });
        }
        return { ok: false, error: result.error };
      }
      return { ok: true, externalCommentId: result.id };
    } catch (err) {
      if (err instanceof UnreadableCredentialsError) {
        reportUnreadableToken(connection, err);
        return { ok: false, error: "unreadable Jira credentials" };
      }
      if (err instanceof JiraApiError && err.status === 401) {
        await store.setConnectionStatus(connection.id, "needs_reauth", { credentials: connection.credentials });
        return { ok: false, error: err.message };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
};

/** Every tracker with two-way comment sync. */
const COMMENT_SYNCS: readonly CommentSync[] = [githubCommentSync, linearCommentSync, jiraCommentSync];

/**
 * Dispatches a newly created Tellfix comment to every sent delivery of `sync.provider`
 * whose destination has `syncComments: true`, and records each created external comment ID
 * for deduplication. Never throws: failures are logged.
 */
export async function pushComment(
  deps: Deps,
  sync: CommentSync,
  issue: IssueRecord,
  comment: IssueCommentRecord,
  authorName: string,
): Promise<void> {
  const integrations = deps.store.integrations;
  const collab = deps.store.collaboration;
  if (!integrations || !collab || !sync.available(deps)) return;
  try {
    const sent = (await integrations.listDeliveries(issue.id)).filter(
      (d): d is DeliveryRecord & { destinationId: string } =>
        d.provider === sync.provider && d.status === "sent" && d.destinationId !== null,
    );
    if (sent.length === 0) return;
    const targets = await integrations.deliveryTargets(issue.projectId, { includePaused: true });
    for (const delivery of sent) {
      const target = syncingComments(sync.provider, targets, delivery.destinationId);
      if (!target) continue;
      const result = await sync.post(deps, target, delivery, { body: comment.body, authorName });
      if (!result.ok) {
        const where = delivery.externalUrl ?? delivery.externalId ?? delivery.id;
        console.error(`[integrations] could not sync comment ${comment.id} to ${where}: ${result.error}`);
        continue;
      }
      await collab.recordExternalCommentLink({
        commentId: comment.id,
        provider: sync.provider,
        destinationId: delivery.destinationId,
        externalCommentId: result.externalCommentId,
      });
    }
  } catch (err) {
    console.error(`[integrations] could not sync comment ${comment.id} to ${PROVIDER_NAME[sync.provider]}:`, err);
  }
}

/**
 * Dispatches a newly created Tellfix comment to every comment-syncing tracker the
 * issue was delivered to. Modeled on `pushStatusEverywhere` in `syncs.ts`. Never throws.
 */
export function pushCommentEverywhere(
  deps: Deps,
  issue: IssueRecord,
  comment: IssueCommentRecord,
  authorName: string,
  except?: IntegrationProvider,
): Promise<unknown> {
  return Promise.all(
    COMMENT_SYNCS.filter((s) => s.provider !== except).map((s) => pushComment(deps, s, issue, comment, authorName)),
  );
}

/**
 * Ingests an inbound tracker comment as a root comment on the linked Tellfix report,
 * when the destination has `syncComments: true`, the event came from the matching
 * connection, and `(provider, externalCommentId)` has not already been recorded.
 * Returns the created comment, or null when skipped or deduplicated.
 */
export async function pullComment(
  deps: Deps,
  provider: CommentSyncProvider,
  event: ({ externalId: string; destinationId?: string } | { externalUrls: readonly string[] }) & {
    externalCommentId: string;
    body: string;
    authorName: string;
    from: (conn: ConnectionRecord, destination: DestinationRecord) => boolean;
  },
): Promise<IssueCommentRecord | null> {
  const { store } = deps;
  if (!store.integrations || !store.collaboration) return null;
  const body = event.body.trim();
  if (!body) return null;

  if (await store.collaboration.hasExternalComment(provider, event.externalCommentId)) {
    return null;
  }

  let delivery: DeliveryRecord | null = null;
  if ("externalId" in event) {
    delivery = await store.integrations.findSentDeliveryByExternalId(provider, event.externalId, event.destinationId);
  } else {
    for (const externalUrl of new Set(event.externalUrls)) {
      delivery = await store.integrations.findSentDelivery(provider, externalUrl);
      if (delivery) break;
    }
  }
  const destinationId = delivery?.destinationId;
  if (!delivery || !destinationId) return null;

  const issue = await store.issues.get(delivery.issueId);
  if (!issue) return null;

  const targets = await store.integrations.deliveryTargets(issue.projectId, { includePaused: true });
  const target = syncingComments(provider, targets, destinationId);
  if (!target || !event.from(target.connection, target.destination)) return null;

  return store.collaboration.createSyncedComment({
    issueId: issue.id,
    body,
    provider,
    destinationId,
    externalCommentId: event.externalCommentId,
    externalAuthorName: event.authorName.trim() || PROVIDER_NAME[provider],
  });
}

export function pullCommentFromGithub(
  deps: Deps,
  event: {
    installationId: string;
    issueUrl: string;
    externalCommentId: string;
    body: string;
    authorName: string;
  },
): Promise<IssueCommentRecord | null> {
  return pullComment(deps, "github", {
    externalUrls: [event.issueUrl],
    externalCommentId: event.externalCommentId,
    body: event.body,
    authorName: event.authorName,
    from: (conn) => conn.externalId === event.installationId,
  });
}

export function pullCommentFromLinear(
  deps: Deps,
  event: {
    organizationId: string;
    issueId: string;
    externalCommentId: string;
    body: string;
    authorName: string;
  },
): Promise<IssueCommentRecord | null> {
  return pullComment(deps, "linear", {
    externalId: event.issueId,
    externalCommentId: event.externalCommentId,
    body: event.body,
    authorName: event.authorName,
    from: (conn) => conn.externalId === event.organizationId,
  });
}

export async function pullCommentFromJira(
  deps: Deps,
  event: {
    issue: JiraIssueEvent;
    externalCommentId: string;
    body: string;
    authorName: string;
  },
): Promise<IssueCommentRecord | null> {
  const target = await jiraEventTarget(deps, event.issue);
  if (!target) return null;
  return pullComment(deps, "jira", {
    ...target,
    externalCommentId: event.externalCommentId,
    body: event.body,
    authorName: event.authorName,
  });
}
