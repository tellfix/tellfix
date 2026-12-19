import { useEffect, useState } from "react";
import type { IntegrationConnection, IntegrationRepo, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import {
  disconnectConfirmationText,
  installResult,
  parseLabels,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useInstallCard } from "../lib/use-install-card";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  InlineConfirm,
  OAuthConnectionHeader,
  SendTest,
  SendToggle,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { GithubMark } from "./GithubMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";

type GithubDestinationRecord = Extract<ProjectDestination, { provider: "github" }>;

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
  const { notice, loaded, error, connecting, connectError, connect, changed } = useInstallCard({
    provider: "github",
    projectId,
    teamId,
    result: installResult,
    start: api.startGithubInstall,
  });

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {notice === "connected" && (
        <p className="mb-3 text-xs text-default">GitHub connected. Pick a repository below.</p>
      )}
      {notice === "error" && (
        <p className="mb-3 text-xs text-error">GitHub didn't connect. Try again.</p>
      )}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.github.available ? (
        <p className="text-sm text-muted">GitHub isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <GithubMark className="size-4 shrink-0" /> GitHub: open an issue for every report.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <GithubMark className="size-4" /> {connecting ? "Connecting…" : "Connect GitHub"}
          </Button>
        </div>
      ) : (
        <DestinationForm
          key={loaded.destination?.id ?? "new"}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          connections={loaded.connections}
          destination={loaded.destination}
          connecting={connecting}
          onConnect={connect}
          onChanged={changed}
        />
      )}
      {connectError && <p className="mt-3 text-xs text-error">{connectError}</p>}
    </div>
  );
}

function DestinationForm({
  projectId,
  projectName,
  teamName,
  connections,
  destination,
  connecting,
  onConnect,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connections: IntegrationConnection[];
  destination: GithubDestinationRecord | null;
  connecting: boolean;
  onConnect: () => void;
  onChanged: () => void;
}) {
  const [chosen, setConnectionId] = useState(destination?.connectionId ?? connections[0]?.id ?? "");
  // after a disconnect the picked id can be gone from the list
  const connectionId = pickConnectionId(chosen, connections, destination?.connectionId);
  const { busy, pending, error, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);
  const connection = connections.find((c) => c.id === connectionId);

  const runAndRefresh = (kind: DestinationAction, action: () => Promise<unknown>) =>
    run(kind, async () => {
      await action();
      setConfirmAction(null);
      if (kind !== "test") onChanged();
    });

  return (
    <div className="space-y-3">
      <OAuthConnectionHeader
        wrap={false}
        icon={<GithubMark className="size-4 shrink-0 text-muted" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="GitHub account"
        addLabel="Add account"
        busy={busy}
        connecting={connecting}
        onConnect={onConnect}
        onDisconnect={() => setConfirmAction("disconnect")}
        disconnectArmed={confirmAction === "disconnect"}
      />

      {confirmAction === "disconnect" && connection && (
        <InlineConfirm
          message={disconnectConfirmationText({
            label: connection.label,
            teamName,
            provider: "github",
            usedByProjects: connection.usedByProjects,
          })}
          confirmLabel="Disconnect from team"
          busyLabel="Disconnecting…"
          busy={pending === "disconnect"}
          onConfirm={() => void runAndRefresh("disconnect", () => api.deleteConnection(connectionId))}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      <div
        className={confirmAction === "disconnect" ? "pointer-events-none select-none opacity-40" : undefined}
        aria-hidden={confirmAction === "disconnect" || undefined}
      >
        <RepoSettings
          key={connectionId}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          connectionId={connectionId}
          destination={destination?.connectionId === connectionId ? destination : null}
          pending={pending}
          confirmingStop={confirmAction === "stop"}
          onRequestStop={() => setConfirmAction("stop")}
          onCancelStop={() => setConfirmAction(null)}
          run={runAndRefresh}
        />
      </div>
      {error && <p className="text-xs text-error">{error}</p>}
    </div>
  );
}

function RepoSettings({
  projectId,
  projectName,
  teamName,
  connectionId,
  destination,
  pending,
  confirmingStop,
  onRequestStop,
  onCancelStop,
  run,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connectionId: string;
  destination: GithubDestinationRecord | null;
  pending: DestinationAction | null;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  run: (kind: DestinationAction, action: () => Promise<unknown>) => Promise<void>;
}) {
  const busy = pending !== null;
  const [repos, setRepos] = useState<IntegrationRepo[] | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [repo, setRepo] = useState(
    destination ? `${destination.config.owner}/${destination.config.repo}` : "",
  );
  const [labels, setLabels] = useState(destination?.config.labels.join(", ") ?? "");
  // Saved before feature requests means none set, and the backend uses enhancement.
  const [featureLabels, setFeatureLabels] = useState(
    (destination?.config.featureLabels ?? ["enhancement"]).join(", "),
  );
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(destination?.config));
  // The test report, with the form as it stood when sent: once any field is
  // edited or the account is switched, the confirmation link clears.
  const [sent, setSent] = useState<{ externalId: string; url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([repo, labels, featureLabels, enabled, syncStatus]);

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

  function save() {
    if (!picked) return;
    setSent(null);
    void run("save", () =>
      api.saveDestination(projectId, "github", {
        connectionId,
        config: {
          owner: picked.owner,
          repo: picked.name,
          labels: parseLabels(labels),
          featureLabels: parseLabels(featureLabels),
          syncStatus,
        },
        enabled,
      }),
    );
  }

  if (repoError) return <p className="text-xs text-error">{repoError}</p>;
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
            options={repos.map((r) => ({ value: r.fullName, label: r.private ? `${r.fullName} (private)` : r.fullName }))}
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-2">
          <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
          <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
            Close and reopen issues on both sides
          </Checkbox>
        </div>
        <div className="flex items-center gap-2">
          {destination && (
            <>
              <StopSending disabled={busy} onStop={onRequestStop} />
              <SendTest
                disabled={busy}
                pending={pending === "test"}
                onTest={() =>
                  void run("test", async () => {
                    setSent(null);
                    const issue = await api.testDestination(projectId, "github");
                    setSent({ ...issue, draft: draftKey });
                  })
                }
              />
            </>
          )}
          <Button type="submit" variant="outline" size="sm" disabled={busy || !picked}>
            {pending === "save"
              ? "Saving…"
              : destination
                ? "Save"
                : picked
                  ? `Send reports to ${picked.name}`
                  : "Choose a repository"}
          </Button>
        </div>
      </div>
      {confirmingStop && destination && (
        <InlineConfirm
          message={stopSendingConfirmationText({ projectName, teamName, provider: "github" })}
          confirmLabel="Stop sending"
          busyLabel="Stopping…"
          busy={pending === "stop"}
          onConfirm={() => {
            setSent(null);
            void run("stop", () => api.deleteDestination(projectId, "github"));
          }}
          onCancel={onCancelStop}
        />
      )}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report created:"
        linkText={sent?.externalId ? `issue #${sent.externalId}` : "see it on GitHub"}
        suffix=". It's safe to close."
      />
    </form>
  );
}
