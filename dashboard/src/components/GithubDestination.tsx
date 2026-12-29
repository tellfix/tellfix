import { useEffect, useState } from "react";
import type { IntegrationRepo } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { installResult, parseLabels, syncsComments, syncsStatus } from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter, SendToggle } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { GithubMark } from "./GithubMark";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

export function GithubDestination({
  projectId,
  projectName,
  teamId,
  teamName,
}: {
  projectId: string;
  projectName: string;
  teamId: string;
  teamName: string;
}) {
  return (
    <OAuthDestinationCard
      provider="github"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={installResult}
      start={api.startGithubInstall}
      resolveNotice={(notice) =>
        notice === "connected"
          ? { text: "GitHub connected. Pick a repository below.", error: false }
          : notice === "error"
            ? { text: "GitHub didn't connect. Try again.", error: true }
            : null
      }
      isAvailable={(state) => state.github.available}
      unavailableText="GitHub isn't set up on this deployment."
      emptyIcon={<GithubMark className="size-4 shrink-0" />}
      emptyText="GitHub: open an issue for every report."
      buttonIcon={<GithubMark className="size-4" />}
      connectLabel="Connect GitHub"
      headerIcon={<GithubMark className="size-4 shrink-0 text-muted" />}
      headerWrap={false}
      selectLabel="GitHub account"
      addLabel="Add account"
      renderSettings={(props) => <RepoSettings {...props} />}
    />
  );
}

function RepoSettings(props: OAuthSettingsRenderProps<"github">) {
  const { connectionId, destination, pending, runAndRefresh } = props;
  const busy = pending !== null;
  const [repos, setRepos] = useState<IntegrationRepo[] | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repo, setRepo] = useState(destination ? `${destination.config.owner}/${destination.config.repo}` : "");
  const [labels, setLabels] = useState(destination?.config.labels.join(", ") ?? "");
  // Saved before feature requests means none set, and the backend uses enhancement.
  const [featureLabels, setFeatureLabels] = useState((destination?.config.featureLabels ?? ["enhancement"]).join(", "));
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(destination?.config));
  const [syncComments, setSyncComments] = useState(syncsComments(destination?.config));
  const draftKey = JSON.stringify([repo, labels, featureLabels, enabled, syncStatus, syncComments]);

  useEffect(() => {
    let cancelled = false;
    api
      .listRepos(connectionId)
      .then((list) => {
        if (cancelled) return;
        setRepos(list);
        if (list.length === 1) setRepo((current) => current || (list[0]?.fullName ?? ""));
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setRepoError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  const picked = repos?.find((r) => r.fullName === repo);
  const { save: saveDestination, footerProps } = useDestinationSettings({
    ...props,
    provider: "github",
    run: runAndRefresh,
    ready: Boolean(picked),
    draftKey,
    enabled,
    flush: true,
    leading: (
      <div className="space-y-2">
        <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Close and reopen issues on both sides
        </Checkbox>
        <div>
          <Checkbox checked={syncComments} onChange={setSyncComments} disabled={busy}>
            Sync comments both ways
          </Checkbox>
          <p className="mt-0.5 pl-6 text-xs text-muted">
            Public replies sync to GitHub and GitHub comments appear here; internal comments, edits, and deletions stay
            on the side where they were made.
          </p>
        </div>
      </div>
    ),
    createLabel: picked ? `Send reports to ${picked.name}` : "Choose a repository",
    testLinkText: (externalId) => (externalId ? `issue #${externalId}` : "see it on GitHub"),
  });

  function save() {
    if (!picked) return;
    saveDestination({
      owner: picked.owner,
      repo: picked.name,
      labels: parseLabels(labels),
      featureLabels: parseLabels(featureLabels),
      syncStatus,
      syncComments,
    });
  }

  if (repoError) return <StatusBanner className="text-xs">{repoError}</StatusBanner>;
  if (!repos) return <Loading />;
  if (repos.length === 0) {
    return (
      <p className="text-sm text-muted">
        This installation can't see any repositories. Grant it access on GitHub, then reload.
      </p>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Repository
          <Select
            aria-label="Repository"
            value={repo}
            onValueChange={setRepo}
            disabled={busy}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder="Choose a repository…"
            options={repos.map((r) => ({
              value: r.fullName,
              label: r.private ? `${r.fullName} (private)` : r.fullName,
            }))}
          />
        </label>
        <label className="block text-xs text-muted">
          Labels
          <Input
            value={labels}
            onChange={(e) => setLabels(e.target.value)}
            placeholder="feedback, bug"
            disabled={busy}
            className="mt-1"
          />
        </label>
        <label className="block text-xs text-muted sm:col-start-2">
          Feature request labels
          <Input
            value={featureLabels}
            onChange={(e) => setFeatureLabels(e.target.value)}
            placeholder="enhancement"
            disabled={busy}
            className="mt-1"
          />
        </label>
      </div>
      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}
