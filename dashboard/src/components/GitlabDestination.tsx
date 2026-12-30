import { useEffect, useState } from "react";
import type { GitlabProject, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import {
  disconnectConfirmationText,
  GITLAB_INSTALL_NOTICE,
  gitlabCanSync,
  gitlabInstallResult,
  gitlabProjectLabel,
  parseLabels,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationDismiss } from "../lib/use-destination-dismiss";
import { useInstallCard } from "../lib/use-install-card";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationSettingsFooter,
  InlineConfirm,
  SendToggle,
} from "./DestinationControls";
import { GitlabMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = DESTINATION_SELECT_CLASS;

type GitlabDestinationRecord = Extract<ProjectDestination, { provider: "gitlab" }>;

/** How long typing in the project search waits before asking GitLab. */
const SEARCH_DELAY_MS = 300;

/**
 * Settings → Destinations → GitLab: sign in to gitlab.com, or connect a GitLab
 * server of the Team's own with an access token, then pick the project issues
 * are filed in. Saved means every new report is filed.
 */
export function GitlabDestination({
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
  const onDismiss = useDestinationDismiss();
  const { notice, loaded, error, connecting, connectError, connect, changed, retry } = useInstallCard({
    provider: "gitlab",
    projectId,
    teamId,
    result: gitlabInstallResult,
    start: api.startGitlabInstall,
  });
  const [addingServer, setAddingServer] = useState(false);
  // A token being checked connects even if its card is gone: no Cancel meanwhile.
  const [checkingToken, setCheckingToken] = useState(false);
  // What the last save had to say (sync left off), kept across the reload it causes.
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const gitlab = loaded?.state.gitlab;
  const oauth = gitlab?.oauth ?? false;
  const host = gitlab ? new URL(gitlab.url).host : "gitlab.com";

  const reloaded = () => {
    setAddingServer(false);
    changed();
  };

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {notice && (
        <StatusBanner variant={GITLAB_INSTALL_NOTICE[notice].error ? "error" : "status"} className="mb-3 text-xs">
          {GITLAB_INSTALL_NOTICE[notice].text}
        </StatusBanner>
      )}
      {error ? (
        <LoadError variant="inline" compact message={error} onRetry={retry} />
      ) : !loaded ? (
        <Loading />
      ) : !gitlab?.available ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">GitLab isn't set up on this deployment.</p>
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card onClick={onDismiss}>
              Cancel
            </Button>
          )}
        </div>
      ) : loaded.connections.length === 0 ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-sm text-default">
              <GitlabMark className="size-4 shrink-0" /> GitLab: open an issue for every report.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {onDismiss && !addingServer && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-dismiss-card
                  disabled={connecting || checkingToken}
                  onClick={onDismiss}
                >
                  Cancel
                </Button>
              )}
              {oauth && (
                <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
                  <GitlabMark className="size-4" /> {connecting ? "Connecting…" : `Connect ${host}`}
                </Button>
              )}
              <Button
                type="button"
                variant={oauth ? "ghost" : "outline"}
                size="sm"
                disabled={checkingToken}
                onClick={() => {
                  if (addingServer && onDismiss) {
                    onDismiss();
                  } else {
                    setAddingServer((v) => !v);
                  }
                }}
              >
                {addingServer ? "Cancel" : oauth ? "Use your own GitLab server" : "Connect GitLab"}
              </Button>
            </div>
          </div>
          {addingServer && <TokenForm teamId={teamId} onConnected={reloaded} onBusyChange={setCheckingToken} />}
        </div>
      ) : (
        <DestinationForm
          key={loaded.destination?.id ?? "new"}
          projectId={projectId}
          projectName={projectName}
          teamId={teamId}
          teamName={teamName}
          connections={loaded.connections}
          destination={loaded.destination}
          oauth={oauth}
          host={host}
          connecting={connecting}
          onConnect={connect}
          addingServer={addingServer}
          setAddingServer={setAddingServer}
          saveNotice={saveNotice}
          setSaveNotice={setSaveNotice}
          onChanged={reloaded}
        />
      )}
      {connectError && <StatusBanner className="mt-3 text-xs">{connectError}</StatusBanner>}
    </div>
  );
}

/** A server's address and an access token, tried before it is kept. */
function TokenForm({
  teamId,
  server: knownServer,
  onConnected,
  onBusyChange,
}: {
  teamId: string;
  /** Set when reconnecting: the server the token was for, to start from. */
  server?: string;
  onConnected: () => void;
  /** Told while a token is being checked, so the card can hold its Cancel. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const [server, setServer] = useState(knownServer ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await api.connectGitlab(teamId, server, token);
      onConnected();
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <p className="text-sm text-muted">
        Paste your GitLab server's address and an access token with the <span className="text-default">api</span> scope.
        Issues are filed, closed and reopened as the token's user: a project or group access token makes that a bot,
        which keeps working when people leave. GitLab 15.0 or later, at a public https address: Tellfix can't reach a
        server only on a private network. The token is stored encrypted and never shown again.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          GitLab server
          <Input
            value={server}
            onChange={(e) => setServer(e.target.value)}
            placeholder="https://gitlab.example.com"
            disabled={busy}
            className="mt-1"
          />
        </label>
        <label className="block text-xs text-muted">
          Access token
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="glpat-…"
            disabled={busy}
            className="mt-1"
          />
        </label>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button type="submit" variant="outline" size="sm" disabled={busy || !server.trim() || !token.trim()}>
          {busy ? "Checking…" : knownServer ? "Reconnect" : "Connect"}
        </Button>
      </div>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </form>
  );
}

/** The server a connection is on, from its label (`@ana on gitlab.acme.com`). */
function serverOf(connection: IntegrationConnection): string | undefined {
  const host = /\son\s(\S+)$/.exec(connection.label)?.[1];
  return host ? `https://${host}` : undefined;
}

function DestinationForm({
  projectId,
  projectName,
  teamId,
  teamName,
  connections,
  destination,
  oauth,
  host,
  connecting,
  onConnect,
  addingServer,
  setAddingServer,
  saveNotice,
  setSaveNotice,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  teamId: string;
  teamName: string;
  connections: IntegrationConnection[];
  destination: GitlabDestinationRecord | null;
  oauth: boolean;
  host: string;
  connecting: boolean;
  onConnect: () => void;
  addingServer: boolean;
  setAddingServer: (fn: (v: boolean) => boolean) => void;
  saveNotice: string | null;
  setSaveNotice: (notice: string | null) => void;
  onChanged: () => void;
}) {
  const [chosen, setConnectionId] = useState(destination?.connectionId ?? connections[0]?.id ?? "");
  // after a disconnect the picked id can be gone from the list
  const connectionId = pickConnectionId(chosen, connections, destination?.connectionId);
  const connection = connections.find((c) => c.id === connectionId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);

  async function run(action: () => Promise<unknown>, reload = true) {
    setBusy(true);
    setError(null);
    try {
      await action();
      if (reload) onChanged();
    } catch (e) {
      if (!isAuthRedirect(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <GitlabMark className="size-4 shrink-0 text-muted" />
        {connections.length > 1 ? (
          <div className="min-w-0 flex-1">
            <Select
              aria-label="GitLab account"
              value={connectionId}
              onValueChange={(id) => {
                setConnectionId(id);
                setConfirmAction(null);
              }}
              disabled={busy}
              className={selectClass}
              options={connections.map((c) => ({ value: c.id, label: c.label }))}
            />
          </div>
        ) : (
          <span className="flex-1 text-sm text-emphasis">{connection?.label}</span>
        )}
        {oauth && (
          <Button type="button" variant="ghost" size="sm" disabled={busy || connecting} onClick={onConnect}>
            Add {host} account
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setAddingServer((v) => !v)}>
          {addingServer ? "Cancel" : "Add a server"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy || !connection || confirmAction === "disconnect"}
          className="text-error hover:text-error"
          onClick={() => setConfirmAction("disconnect")}
        >
          Disconnect
        </Button>
      </div>

      {confirmAction === "disconnect" && connection && (
        <InlineConfirm
          message={disconnectConfirmationText({
            label: connection.label,
            teamName,
            provider: "gitlab",
            usedByProjects: connection.usedByProjects,
          })}
          confirmLabel="Disconnect from team"
          busyLabel="Disconnecting…"
          busy={busy}
          onConfirm={() =>
            void run(async () => {
              await api.deleteConnection(connectionId);
              setConfirmAction(null);
            })
          }
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {addingServer && <TokenForm teamId={teamId} onConnected={onChanged} />}

      {connection?.status === "needs_reauth" ? (
        connection.auth === "pat" ? (
          <>
            <p className="text-sm text-error">
              GitLab rejected the token for {connection.label}: it expired or was revoked. Reports aren't being sent.
              Paste a new token for the same GitLab user and the settings below stay as they are. A token for another
              user, such as a bot, is added as a new account: pick it above and save.
            </p>
            <TokenForm teamId={teamId} server={serverOf(connection)} onConnected={onChanged} />
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-error">
              GitLab no longer accepts Tellfix's sign-in for {connection.label}. Reports aren't being sent.
            </p>
            <Button type="button" variant="outline" size="sm" disabled={connecting || !oauth} onClick={onConnect}>
              Sign in again
            </Button>
          </div>
        )
      ) : (
        connection && (
          <ProjectSettings
            key={connectionId}
            projectId={projectId}
            connectionId={connectionId}
            destination={destination?.connectionId === connectionId ? destination : null}
            projectName={projectName}
            teamName={teamName}
            busy={busy}
            run={run}
            confirmingStop={confirmAction === "stop"}
            onRequestStop={() => setConfirmAction("stop")}
            onCancelStop={() => setConfirmAction(null)}
            saveNotice={saveNotice}
            setSaveNotice={setSaveNotice}
          />
        )
      )}
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </div>
  );
}

function ProjectSettings({
  projectId,
  projectName,
  teamName,
  connectionId,
  destination,
  busy,
  run,
  confirmingStop,
  onRequestStop,
  onCancelStop,
  saveNotice,
  setSaveNotice,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connectionId: string;
  destination: GitlabDestinationRecord | null;
  busy: boolean;
  run: (action: () => Promise<unknown>, reload?: boolean) => Promise<void>;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  saveNotice: string | null;
  setSaveNotice: (notice: string | null) => void;
}) {
  const saved = destination?.config;
  const [search, setSearch] = useState("");
  const [projects, setProjects] = useState<GitlabProject[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [picked, setPicked] = useState(saved ? String(saved.project.id) : "");
  const [labels, setLabels] = useState((saved?.labels ?? ["bug"]).join(", "));
  const [featureLabels, setFeatureLabels] = useState((saved?.featureLabels ?? ["feature"]).join(", "));
  const [confidential, setConfidential] = useState(saved?.confidential ?? false);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(
      () => {
        api
          .listGitlabProjects(connectionId, search)
          .then((list) => {
            if (cancelled) return;
            setProjects(list);
            setListError(null);
            if (list.length === 1 && !search) setPicked((current) => current || String(list[0]?.id ?? ""));
          })
          .catch((e: Error) => {
            if (!cancelled && !isAuthRedirect(e)) setListError(e.message);
          });
      },
      search ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connectionId, search]);

  const listed = projects ?? [];
  // The saved project stays pickable when a search leaves it out.
  const options = listed.map((p) => ({ value: String(p.id), label: gitlabProjectLabel(p) }));
  if (saved && !options.some((o) => o.value === String(saved.project.id))) {
    options.unshift({ value: String(saved.project.id), label: saved.project.pathWithNamespace });
  }
  const project = listed.find((p) => String(p.id) === picked);
  const canSync = project ? gitlabCanSync(project) : true;
  const name =
    project?.pathWithNamespace ?? (saved && String(saved.project.id) === picked ? saved.project.pathWithNamespace : "");

  function save() {
    if (!picked) return;
    setSaveNotice(null);
    void run(async () => {
      const row = await api.saveDestination(projectId, "gitlab", {
        connectionId,
        config: {
          projectId: Number(picked),
          labels: parseLabels(labels),
          featureLabels: parseLabels(featureLabels),
          confidential,
          syncStatus: syncStatus && canSync,
        },
        enabled,
      });
      setSaveNotice(row.notice ?? null);
    });
  }

  // A failed search keeps the form, so the next keystroke can try again.
  if (!projects && !saved && !listError) return <Loading />;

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
          Find a project
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or path"
            disabled={busy}
            className="mt-1"
          />
        </label>
        <label className="block text-xs text-muted">
          Project
          <Select
            aria-label="Project"
            value={picked}
            onValueChange={setPicked}
            disabled={busy || options.length === 0}
            className={`${selectClass} mt-1`}
            placeholder={projects && listed.length === 0 ? "No projects found" : "Choose a project…"}
            options={options}
          />
        </label>
        <label className="block text-xs text-muted">
          Labels
          <Input
            value={labels}
            onChange={(e) => setLabels(e.target.value)}
            placeholder="bug"
            disabled={busy}
            className="mt-1"
          />
        </label>
        <label className="block text-xs text-muted">
          Feature request labels
          <Input
            value={featureLabels}
            onChange={(e) => setFeatureLabels(e.target.value)}
            placeholder="feature"
            disabled={busy}
            className="mt-1"
          />
        </label>
      </div>
      {listError && <StatusBanner className="text-xs">{listError}</StatusBanner>}
      <p className="text-xs text-muted">GitLab makes any label the project doesn't have yet.</p>
      <DestinationSettingsFooter
        flush
        leading={
          <div className="space-y-2">
            <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
            <Checkbox checked={confidential} onChange={setConfidential} disabled={busy}>
              File issues as confidential
            </Checkbox>
            <Checkbox
              checked={syncStatus && canSync}
              onChange={setSyncStatus}
              disabled={busy || !canSync}
              description={!canSync ? "Sync adds a webhook to the project, which only a Maintainer can do." : undefined}
              descriptionClassName="mt-2 text-xs text-muted"
            >
              Close and reopen issues on both sides
            </Checkbox>
          </div>
        }
        saved={Boolean(destination)}
        ready={Boolean(picked)}
        busy={busy}
        createLabel={name ? `File reports in ${name}` : "Choose a project"}
        busyLabel="Working…"
        stopDisabled={confirmingStop}
        onTest={() =>
          void run(async () => {
            setSent((await api.testDestination(projectId, "gitlab")).url);
          }, false)
        }
        confirmingStop={confirmingStop}
        stopMessage={stopSendingConfirmationText({ projectName, teamName, provider: "gitlab" })}
        onRequestStop={onRequestStop}
        onConfirmStop={() =>
          void run(async () => {
            setSaveNotice(null);
            await api.deleteDestination(projectId, "gitlab");
            onCancelStop();
          })
        }
        onCancelStop={onCancelStop}
        error={null}
        notice={saveNotice}
        sent={sent ? { url: sent, draft: "" } : null}
        draftKey=""
        testLinkPrefix="Test report filed:"
        testLinkText="see it in GitLab"
      />
    </form>
  );
}
