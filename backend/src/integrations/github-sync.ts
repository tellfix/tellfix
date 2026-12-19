import {
  getGithubIssueState,
  parseGithubIssueUrl,
  setGithubIssueState,
  type GithubIssueNow,
  type GithubIssueState,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { IssueRecord } from "../store/types.ts";
import { pullStatus, pushStatus, type StatusSync, type TrackerSide } from "./status-sync.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with GitHub, on the rules in status-sync.ts. GitHub
// knows only open and closed: resolving or closing an issue in Tellfix
// closes its GitHub issue, and reopening it reopens it; closing or reopening
// the GitHub issue does the same in Tellfix.

/** What a Tellfix status asks of the GitHub issue. */
function githubStateFor(status: IssueStatus): GithubIssueState {
  if (status === "resolved") return { state: "closed", reason: "completed" };
  if (status === "closed") return { state: "closed", reason: "not_planned" };
  return { state: "open" };
}

/** The GitHub issue as a side: closed as not planned or a duplicate closes
 *  the report with that reason; closed any other way resolves it. */
function githubSide(github: GithubIssueNow): TrackerSide {
  if (github.state === "open") return { done: false };
  switch (github.reason) {
    case "not_planned":
      return { done: true, patch: { status: "closed", closeReason: "wont_fix" } };
    case "duplicate":
      return { done: true, patch: { status: "closed", closeReason: "duplicate" } };
    default:
      return { done: true };
  }
}

/** A GitHub App install mints its own tokens, so a failure here is logged
 *  rather than put to the Team (as in dispatch.ts). */
export const githubSync: StatusSync = {
  provider: "github",
  available: (deps) => deps.integrations.configured("github"),
  async setter(deps, target, { externalUrl }) {
    const ref = externalUrl ? parseGithubIssueUrl(externalUrl) : null;
    if (!ref) return null;
    const installationId = target.connection.externalId;
    const token = () => deps.integrations.githubApp().installationToken(installationId);
    // The slow part (a new token) first, so the status is read as late as it can be.
    await token();
    return async (status) => {
      const result = await setGithubIssueState({ ...ref, token }, githubStateFor(status));
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    };
  },
  async read(deps, target, { externalUrl }) {
    const ref = externalUrl ? parseGithubIssueUrl(externalUrl) : null;
    if (!ref) return null;
    const installationId = target.connection.externalId;
    const now = await getGithubIssueState({
      ...ref,
      token: () => deps.integrations.githubApp().installationToken(installationId),
    });
    if (!now.ok) throw new Error(`could not read ${externalUrl}: ${now.error}`);
    return githubSide(now.issue);
  },
};

/** After a triage change: open or close each GitHub issue `issue` was sent
 *  as (`pushStatus`). Never throws. */
export function pushStatusToGithub(deps: Deps, before: IssueStatus, issue: IssueRecord): Promise<void> {
  return pushStatus(deps, githubSync, before, issue);
}

/**
 * A GitHub issue Tellfix filed was closed or reopened: move the report to
 * the side the issue is on now, when its destination still syncs and the
 * event came through the installation it was filed with (`pullStatus`).
 * Returns the report's status before and the report after when it moved,
 * for the other trackers and its `issue.status_changed` webhooks; null when
 * nothing changed. Throws when the store or GitHub fails, so the route
 * answers 500.
 */
export function pullStatusFromGithub(
  deps: Deps,
  event: { installationId: string; issueUrl: string },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, githubSync, {
    externalUrls: [event.issueUrl],
    from: (conn) => conn.externalId === event.installationId,
  });
}
