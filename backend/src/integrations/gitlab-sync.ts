import {
  getGitlabIssueState,
  GitlabApiError,
  gitlabIssueKey,
  parseGitlabIssueKey,
  setGitlabIssueState,
  type GitlabIssueCallOptions,
  type GitlabIssueState,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, IssueRecord } from "../store/types.ts";
import { gitlabAccess } from "./gitlab.ts";
import { isDone, pullStatus, pushStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with GitLab, on the rules in status-sync.ts. GitLab
// issues are only open or closed: resolving or closing a report closes its
// GitLab issue, and reopening it reopens it; closing a GitLab issue resolves
// its report, and reopening it reopens a done report. GitLab has no close
// reasons. Events come from a webhook on each project (gitlab.ts).
// Deliveries name a GitLab issue by its key (`<host>:<project id>:<iid>`),
// not its link, so a renamed project keeps syncing.

/** Where a report's status asks its GitLab issue to be. */
export function gitlabStateFor(status: IssueStatus): GitlabIssueState {
  return isDone(status) ? "closed" : "opened";
}

/** How to call GitLab about the issue a delivery filed, or null to leave it
 *  alone: no key it can read, or a connection that needs reconnecting.
 *  Throws when the token won't open or refresh. */
async function callFor(
  deps: Deps,
  target: SyncTarget,
  { externalId }: SentItem,
): Promise<GitlabIssueCallOptions | null> {
  const settings = deps.integrations.gitlab;
  const store = deps.store.integrations;
  const { destination, connection } = target;
  if (!settings || !store || destination.provider !== "gitlab" || connection.status === "needs_reauth") return null;
  const ref = externalId === null ? null : parseGitlabIssueKey(externalId);
  if (!ref) return null;
  const access = await gitlabAccess(settings, store, connection);
  return {
    project: ref.project,
    iid: ref.iid,
    token: access.token,
    baseUrl: access.baseUrl,
    ...(access.fetch && { fetch: access.fetch }),
  };
}

export const gitlabSync: StatusSync = {
  provider: "gitlab",
  available: (deps) => deps.integrations.configured("gitlab"),
  async setter(deps, target, item) {
    let call: GitlabIssueCallOptions | null;
    try {
      call = await callFor(deps, target, item);
    } catch (err) {
      // Logged, and this one left alone: the others still move.
      if (err instanceof UnreadableCredentialsError) reportUnreadableToken(target.connection, err);
      else console.error(`[integrations] could not open GitLab connection ${target.connection.id}:`, errorText(err));
      return null;
    }
    if (!call) return null;
    return async (status) => {
      try {
        const want = gitlabStateFor(status);
        if ((await getGitlabIssueState(call)) !== want) await setGitlabIssueState({ ...call, state: want });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorText(err) };
      }
    };
  },
  async read(deps, target, item) {
    // A token that won't open throws, so GitLab sends the event again once
    // the key is put back.
    try {
      const call = await callFor(deps, target, item);
      if (!call) return null;
      return { done: (await getGitlabIssueState(call)) === "closed" };
    } catch (err) {
      // Sending the event again won't bring back a token or a deleted issue.
      if (err instanceof GitlabApiError && (err.status === 401 || err.status === 404)) return null;
      throw err;
    }
  },
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** After a triage change: close or reopen each GitLab issue `issue` was
 *  filed as (`pushStatus`). Never throws. */
export function pushStatusToGitlab(deps: Deps, before: IssueStatus, issue: IssueRecord): Promise<void> {
  return pushStatus(deps, gitlabSync, before, issue);
}

/**
 * A GitLab issue Tellfix filed was closed or reopened: move its report to the
 * side the issue is on now, when its destination still syncs and the event
 * came through the connection it was filed with (`pullStatus`). Returns the
 * report's status before and the report after when it moved, for the other
 * trackers and its `issue.status_changed` webhooks; null when nothing
 * changed. Throws when the store or GitLab fails, so the route answers 500
 * and GitLab sends it again.
 */
export async function pullStatusFromGitlab(
  deps: Deps,
  event: { connection: ConnectionRecord; projectId: number; iid: number },
): Promise<IssueStatusMove | null> {
  // The connection's id says which server it is on: `<host>:<user id>`.
  const host = /^(.+):\d+$/.exec(event.connection.externalId)?.[1];
  if (!host) return null;
  return pullStatus(deps, gitlabSync, {
    externalId: gitlabIssueKey(`https://${host}`, event.projectId, event.iid),
    from: (conn) => conn.id === event.connection.id,
  });
}
