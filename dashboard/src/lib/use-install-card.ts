import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import type { IntegrationConnection, IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { isAuthRedirect } from "./api";
import { useDestinationData } from "./use-destination-data";
import { usePageRestore } from "./use-page-restore";

/** The tools connected by leaving for their own screen and coming back. */
export type InstallProvider =
  | "github"
  | "slack"
  | "linear"
  | "gitlab"
  | "jira"
  | "clickup"
  | "trello"
  | "asana"
  | "notion"
  | "zendesk"
  | "intercom"
  | "monday"
  | "basecamp"
  | "wrike"
  | "teamwork";

interface InstallCard<P extends InstallProvider, N> {
  /** The install round-trip's outcome, until something is done about it. */
  notice: N | null;
  loaded: {
    state: IntegrationsState;
    /** This tool's only. */
    connections: IntegrationConnection[];
    destination: Extract<ProjectDestination, { provider: P }> | null;
  } | null;
  /** Loading failed: there is no card to show. Kept apart from connectError,
   *  which leaves the card (and the way to try again) in place. */
  error: string | null;
  connecting: boolean;
  connectError: string | null;
  /** Leaves for the tool's own screen. */
  connect: () => void;
  /** Something was saved or removed: load again. */
  changed: () => void;
  /** Initial load failed: clear the error and load again. */
  retry: () => void;
}

/**
 * What a destination card for an installed app (GitHub, Slack, Linear, Jira)
 * holds: the Team's connections and the project's destination for that tool,
 * the way out to the tool to connect, and what it said on the way back
 * (`?<provider>=`).
 */
export function useInstallCard<P extends InstallProvider, N>(opts: {
  provider: P;
  projectId: string;
  teamId: string;
  /** Reads the outcome from the address the backend redirected to. */
  result: (search: URLSearchParams) => N | null;
  /** Returns the url to send the browser to. */
  start: (projectId: string) => Promise<{ url: string }>;
}): InstallCard<P, N> {
  const { provider, projectId, teamId } = opts;
  const [params, setParams] = useSearchParams();
  // Settings keys the card on the project, so the outcome shows only on the
  // project it came back to, and goes once acted on.
  const [notice, setNotice] = useState(() => opts.result(params));
  const { data, error, reload, retry } = useDestinationData(teamId, projectId);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  // Back from the tool into the cached page: it was left mid-connect.
  usePageRestore(() => setConnecting(false));

  useEffect(() => {
    if (!params.has(provider)) return;
    const next = new URLSearchParams(params);
    next.delete(provider);
    setParams(next, { replace: true });
  }, [params, setParams, provider]);

  const loaded: InstallCard<P, N>["loaded"] = data
    ? {
        state: data.state,
        connections: data.state.connections.filter((c) => c.provider === provider),
        destination:
          data.destinations.find((d): d is Extract<ProjectDestination, { provider: P }> => d.provider === provider) ??
          null,
      }
    : null;

  async function connect() {
    if (connecting) return;
    setConnecting(true);
    setConnectError(null);
    setNotice(null);
    try {
      const { url } = await opts.start(projectId);
      // stays busy: the page is leaving
      window.location.assign(url);
    } catch (e) {
      setConnecting(false);
      if (!isAuthRedirect(e)) setConnectError((e as Error).message);
    }
  }

  return {
    notice,
    loaded,
    error,
    connecting,
    connectError,
    connect: () => void connect(),
    changed: () => {
      setNotice(null);
      reload();
    },
    retry,
  };
}
