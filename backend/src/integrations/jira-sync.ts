import { getJiraIssueState, JiraApiError, parseJiraIssueUrl, transitionJiraIssue } from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { closeReasonForResolution, jiraAccess, openJira, type JiraSettings } from "./jira.ts";
import {
  isDone,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
  type TrackerSide,
} from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Jira, on the rules in status-sync.ts. Jira's
// workflows are each site's own, so Tellfix goes by a status's category:
// done is done, to do and in progress are not. Done with a resolution of
// Duplicate, Won't Do or Cannot Reproduce closes the report with that reason;
// any other done resolves it. Resolving, closing or reopening a report moves
// its Jira issue with the first transition its workflow offers to the other
// side. Deliveries name a Jira issue by its link (`<site>/browse/WEB-12`).

/** A Jira issue's status and resolution as a side. */
export function jiraSide(issue: { category: string; resolution?: string }): TrackerSide {
  if (issue.category !== "done") return { done: false };
  const closeReason = closeReasonForResolution(issue.resolution);
  return closeReason ? { done: true, patch: { status: "closed", closeReason } } : { done: true };
}

/** A refused grant: marks the connection, for the credentials that were
 *  refused only, so a reconnect since isn't undone. */
async function rejected(
  deps: Deps,
  conn: ConnectionRecord,
  credentials: ConnectionRecord["credentials"],
): Promise<void> {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new sign-in:`, err);
  }
}

/** How to call Jira about the issue a delivery filed, its token got first,
 *  or null (logged) to leave it alone: no link it can read, a connection
 *  that needs connecting again, a token that won't open or that Atlassian
 *  refuses to refresh. */
async function callFor(deps: Deps, target: SyncTarget, { externalUrl }: SentItem) {
  const settings = deps.integrations.jira;
  const store = deps.store.integrations;
  const { destination, connection } = target;
  if (!settings || !store || destination.provider !== "jira" || connection.status === "needs_reauth") return null;
  if (externalUrl === null) return null;
  const ref = parseJiraIssueUrl(externalUrl);
  if (!ref) return null;
  try {
    const access = await jiraAccess(settings, store, connection);
    return {
      call: {
        cloudId: connection.externalId,
        key: ref.key,
        token: access.token,
        ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
      },
      credentials: access.credentials,
      url: externalUrl,
    };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof JiraApiError && err.status === 401) {
      await rejected(deps, connection, connection.credentials);
      return null;
    }
    throw err;
  }
}

export const jiraSync: StatusSync = {
  provider: "jira",
  available: (deps) => deps.integrations.configured("jira"),
  async setter(deps, target, item) {
    const found = await callFor(deps, target, item);
    if (!found) return null;
    const { call, credentials, url } = found;
    return async (status: IssueStatus) => {
      // Already on that side (moved there in Jira, or by an earlier push): no transition.
      const now = await getJiraIssueState(call);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      if ((now.issue.category === "done") === isDone(status)) return { ok: true };
      const moved = await transitionJiraIssue({ ...call, to: isDone(status) ? "done" : "open" });
      if (!moved.ok) {
        if (moved.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: moved.error };
      }
      if (!moved.moved) {
        // Not something trying again would change: the account can't
        // transition issues, or the workflow has no way there from here.
        console.warn(
          `[integrations] no Jira transition takes ${url} to ${isDone(status) ? "done" : "to do"}; left as it is`,
        );
      }
      return { ok: true };
    };
  },
  async read(deps, target, item) {
    const found = await callFor(deps, target, item);
    if (!found) return null;
    const now = await getJiraIssueState(found.call);
    if (now.ok) return jiraSide(now.issue);
    // Sending the event again won't bring back a grant or a deleted issue.
    if (now.status === 401) {
      await rejected(deps, target.connection, found.credentials);
      return null;
    }
    if (now.status === 404 || now.status === 403) return null;
    throw new JiraApiError(now.status ?? 502, null, `could not read ${found.url}: ${now.error}`);
  },
};

/** What a webhook delivery says about the issue: its key, and where it
 *  came from (`issue.self`). */
export interface JiraIssueEvent {
  key: string;
  /** The issue's REST address: on the site (`https://acme.atlassian.net/rest/...`)
   *  or through the API gateway (`https://api.atlassian.com/ex/jira/<cloudId>/rest/...`). */
  self: string;
}

/** Resolves the candidate browse URLs and connection matcher for a Jira webhook issue. */
export async function jiraEventTarget(
  deps: Deps,
  event: JiraIssueEvent,
): Promise<{
  externalUrls: string[];
  from: (conn: ConnectionRecord, destination: { provider: string; config: unknown }) => boolean;
} | null> {
  const settings = deps.integrations.jira;
  if (!settings) return null;
  let self: URL;
  try {
    self = new URL(event.self);
  } catch {
    return null;
  }
  const raw = /\/ex\/jira\/([^/]+)\//.exec(self.pathname)?.[1];
  let cloudId: string | undefined;
  try {
    cloudId = raw === undefined ? undefined : decodeURIComponent(raw);
  } catch {
    return null;
  }
  // Where the issue was filed: its site's address, read from the connection
  // when the event names the site by its cloud id.
  const sites = cloudId ? await sitesOf(deps, settings, cloudId) : [self.origin];
  if (sites.length === 0) return null;
  return {
    externalUrls: sites.map((site) => `${site}/browse/${event.key}`),
    // The event has to come from the site the issue was filed on.
    from: (conn, destination) =>
      cloudId !== undefined
        ? conn.externalId === cloudId
        : destination.provider === "jira" &&
          typeof destination.config === "object" &&
          destination.config !== null &&
          "siteUrl" in destination.config &&
          destination.config.siteUrl === self.origin,
  };
}

/**
 * A Jira issue Tellfix filed changed status: move the report to the side the
 * issue is on now, when its destination still syncs and the event came from
 * the site it was filed on (`pullStatus`). Returns the report's status
 * before and the report after when it moved, for the other trackers and its
 * `issue.status_changed` webhooks; null when nothing changed. Throws when
 * the store or Jira fails, so the route answers 500 and Jira sends it again.
 */
export async function pullStatusFromJira(deps: Deps, event: JiraIssueEvent): Promise<IssueStatusMove | null> {
  const target = await jiraEventTarget(deps, event);
  if (!target) return null;
  return pullStatus(deps, jiraSync, target);
}

/** The addresses of the site with this cloud id, as its connections know it. */
async function sitesOf(deps: Deps, settings: JiraSettings, cloudId: string): Promise<string[]> {
  const conns = (await deps.store.integrations?.listConnectionsByProvider("jira")) ?? [];
  const sites = new Set<string>();
  for (const conn of conns) {
    if (conn.externalId !== cloudId) continue;
    try {
      sites.add((await openJira(settings, conn)).siteUrl);
    } catch {
      // One Team's unreadable token doesn't stop another's sync.
    }
  }
  return [...sites];
}
