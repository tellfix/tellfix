import { useEffect, useEffectEvent, useState } from "react";
import { ChevronDown } from "lucide-react";
import type {
  IntegrationConnection,
  LinearDestinationConfig,
  LinearTeam,
  LinearTeamSummary,
  ProjectDestination,
} from "@tellfix/shared";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import {
  disconnectConfirmationText,
  labelNamed,
  pickableLabels,
  labelSummary,
  LINEAR_INSTALL_NOTICE,
  linearInstallResult,
  linearOptions,
  pickConnectionId,
  stopSendingConfirmationText,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useInstallCard } from "../lib/use-install-card";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  InlineConfirm,
  OAuthConnectionHeader,
  SendTest,
  SendToggle,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { LinearMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type LinearDestinationRecord = Extract<ProjectDestination, { provider: "linear" }>;

/** The team's default state, or no project. */
const NONE = "";

/** Settings → Destinations → Linear: approve our app for a workspace, then
 *  pick the team (and optionally project, labels and starting state) issues
 *  are filed in. Saved means every new report is filed. */
export function LinearDestination({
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
    provider: "linear",
    projectId,
    teamId,
    result: linearInstallResult,
    start: api.startLinearInstall,
  });
  const said = notice && LINEAR_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.linear?.available ? (
        <p className="text-sm text-muted">Linear isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <LinearMark className="size-4 shrink-0" /> Linear: file every report as an issue.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <LinearMark className="size-4" /> {connecting ? "Connecting…" : "Connect Linear"}
          </Button>
        </div>
      ) : (
        <WorkspaceForm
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

function WorkspaceForm({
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
  destination: LinearDestinationRecord | null;
  connecting: boolean;
  onConnect: () => void;
  onChanged: () => void;
}) {
  const [chosen, setConnectionId] = useState(destination?.connectionId ?? connections[0]?.id ?? "");
  // after a disconnect the picked id can be gone from the list
  const connectionId = pickConnectionId(chosen, connections, destination?.connectionId);
  const connection = connections.find((c) => c.id === connectionId);
  // One action for the whole card: a disconnect and a save or test below must
  // not run at once.
  const { busy, pending, setPending, error, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);

  const rejected = connection?.status === "needs_reauth";
  const saved = destination?.connectionId === connectionId ? destination : null;

  return (
    <div className="space-y-3">
      <OAuthConnectionHeader
        icon={<LinearMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Linear workspace"
        status={
          <DestinationStatusBadge
            errorLabel={rejected ? "Needs reconnecting" : null}
            active={Boolean(saved)}
            enabled={saved?.enabled}
          />
        }
        addLabel="Add workspace"
        showAdd={!rejected}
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
            provider: "linear",
            usedByProjects: connection.usedByProjects,
          })}
          confirmLabel="Disconnect from team"
          busyLabel="Disconnecting…"
          busy={pending === "disconnect"}
          onConfirm={() =>
            void run("disconnect", async () => {
              await api.deleteConnection(connectionId);
              setConfirmAction(null);
              onChanged();
            })
          }
          onCancel={() => setConfirmAction(null)}
        />
      )}

      <div
        className={confirmAction === "disconnect" ? "pointer-events-none select-none opacity-40" : undefined}
        aria-hidden={confirmAction === "disconnect" || undefined}
      >
        {rejected ? (
          <div className="space-y-3">
            <p className="text-sm text-error">
              Linear no longer accepts Tellfix in {connection.label}: its access was revoked, or has expired. Reports
              aren't being filed. Connect Linear again; the team and labels you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <LinearMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Linear"}
              </Button>
            </div>
          </div>
        ) : (
          <TeamSettings
            key={connectionId}
            projectId={projectId}
            projectName={projectName}
            teamName={teamName}
            connectionId={connectionId}
            destination={saved}
            pending={pending}
            setPending={setPending}
            confirmingStop={confirmAction === "stop"}
            onRequestStop={() => setConfirmAction("stop")}
            onCancelStop={() => setConfirmAction(null)}
            onChanged={onChanged}
          />
        )}
      </div>
      {error && <p className="text-xs text-error">{error}</p>}
    </div>
  );
}

/** How one kind of report is filed, as the form holds it. */
interface KindDraft {
  labelIds: string[];
  stateId: string;
}

function draftOf(config: LinearDestinationConfig["bug"] | undefined): KindDraft {
  return { labelIds: config?.labels.map((l) => l.id) ?? [], stateId: config?.state?.id ?? NONE };
}

function TeamSettings({
  projectId,
  projectName,
  teamName,
  connectionId,
  destination,
  pending,
  setPending,
  confirmingStop,
  onRequestStop,
  onCancelStop,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  teamName: string;
  connectionId: string;
  destination: LinearDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [teams, setTeams] = useState<LinearTeamSummary[] | null>(null);
  const [teamId, setTeamId] = useState(saved?.team.id ?? "");
  // The team last loaded: only the one picked counts, so a switch shows
  // nothing stale while the next one loads.
  const [loadedTeam, setLoadedTeam] = useState<LinearTeam | null>(null);
  const team = loadedTeam?.id === teamId ? loadedTeam : null;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [project, setProject] = useState(saved?.project?.id ?? NONE);
  const [bug, setBug] = useState<KindDraft>(draftOf(saved?.bug));
  const [feature, setFeature] = useState<KindDraft>(draftOf(saved?.feature));
  const [syncStatus, setSyncStatus] = useState(saved?.syncStatus !== false);
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "filed" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([teamId, project, bug, feature]);

  // Linear turned the token down just now: the card has more to say about
  // that than these pickers do.
  const onRejected = useEffectEvent(onChanged);
  const failed = useEffectEvent((e: Error) => {
    if (isAuthRedirect(e)) return;
    setLoadError(e.message);
    if (e instanceof ApiError && e.body.code === "needs_reauth") onRejected();
  });

  useEffect(() => {
    let cancelled = false;
    api
      .listLinearTeams(connectionId)
      .then((list) => {
        if (cancelled) return;
        setTeams(list);
        if (list.length === 1) setTeamId((current) => current || (list[0]?.id ?? ""));
      })
      .catch((e: Error) => {
        if (!cancelled) failed(e);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  // A first setup on a new team starts from its Bug and Feature labels.
  const fresh = useEffectEvent((loaded: LinearTeam) => {
    if (saved?.team.id === loaded.id) return;
    setProject(NONE);
    setBug({ labelIds: labelNamed(loaded, ["Bug"]), stateId: NONE });
    setFeature({ labelIds: labelNamed(loaded, ["Feature", "Feature request", "Improvement"]), stateId: NONE });
  });

  useEffect(() => {
    if (!teamId) return;
    let cancelled = false;
    api
      .getLinearTeam(connectionId, teamId)
      .then((loaded) => {
        if (cancelled) return;
        setLoadedTeam(loaded);
        setLoadError(null);
        fresh(loaded);
      })
      .catch((e: Error) => {
        if (!cancelled) failed(e);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, teamId]);

  function save() {
    if (!team) return;
    const input = (d: KindDraft) => ({ labelIds: d.labelIds, ...(d.stateId !== NONE && { stateId: d.stateId }) });
    void run("save", async () => {
      await api.saveDestination(projectId, "linear", {
        connectionId,
        config: {
          teamId: team.id,
          ...(project !== NONE && { projectId: project }),
          bug: input(bug),
          feature: input(feature),
          syncStatus,
        },
        enabled,
      });
      onChanged();
    });
  }

  if (loadError) return <p className="text-xs text-error">{loadError}</p>;
  if (!teams) return <Loading />;
  if (teams.length === 0) {
    return <p className="text-sm text-muted">Tellfix can't see any teams in this workspace.</p>;
  }

  const teamOptions = linearOptions(teams, [saved?.team]);
  const sameTeam = saved?.team.id === teamId;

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
          Team
          <Select
            aria-label="Team"
            value={teamId}
            onValueChange={setTeamId}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a team…"
            options={teamOptions}
          />
        </label>
        {team && (
          <label className="block text-xs text-muted">
            Project
            <Select
              aria-label="Project"
              value={project}
              onValueChange={setProject}
              disabled={busy}
              className={selectClass}
              options={[
                { value: NONE, label: "No project" },
                ...linearOptions(team.projects, sameTeam ? [saved?.project] : []),
              ]}
            />
          </label>
        )}
      </div>

      {teamId && !team ? (
        <Loading />
      ) : team ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <KindSettings
            title="Bugs"
            team={team}
            draft={bug}
            onChange={setBug}
            disabled={busy}
            saved={sameTeam ? saved?.bug : undefined}
          />
          <KindSettings
            title="Feature requests"
            team={team}
            draft={feature}
            onChange={setFeature}
            disabled={busy}
            saved={sameTeam ? saved?.feature : undefined}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-2">
          <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
          <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
            Complete and reopen issues on both sides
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
                    const issue = await api.testDestination(projectId, "linear");
                    setSent({ url: issue.url, draft: draftKey });
                  })
                }
              />
            </>
          )}
          <Button type="submit" variant="outline" size="sm" disabled={busy || !team}>
            {pending === "save"
              ? "Saving…"
              : destination
                ? "Save"
                : team
                  ? `File reports in ${team.name}`
                  : "Choose a team"}
          </Button>
        </div>
      </div>
      {confirmingStop && destination && (
        <InlineConfirm
          message={stopSendingConfirmationText({ projectName, teamName, provider: "linear" })}
          confirmLabel="Stop sending"
          busyLabel="Stopping…"
          busy={pending === "stop"}
          onConfirm={() =>
            void run("stop", async () => {
              await api.deleteDestination(projectId, "linear");
              onCancelStop();
              onChanged();
            })
          }
          onCancel={onCancelStop}
        />
      )}
      {error && <p className="text-xs text-error">{error}</p>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report filed:"
        linkText="see it in Linear"
        suffix=". It's safe to delete."
      />
    </form>
  );
}

/** Labels and starting state for one kind of report. */
function KindSettings({
  title,
  team,
  draft,
  onChange,
  disabled,
  saved,
}: {
  title: string;
  team: LinearTeam;
  draft: KindDraft;
  onChange: (draft: KindDraft) => void;
  disabled: boolean;
  /** What is saved for this kind in this team, kept visible if Linear no longer lists it. */
  saved: LinearDestinationConfig["bug"] | undefined;
}) {
  const labels = pickableLabels(team.labels, saved?.labels ?? []);
  const toggle = (id: string, on: boolean) =>
    onChange({
      ...draft,
      labelIds: on ? [...draft.labelIds, id] : draft.labelIds.filter((l) => l !== id),
    });

  return (
    <fieldset className="space-y-2 rounded-lg border border-interactive px-3 py-2.5">
      <legend className="px-1 text-xs text-muted">{title}</legend>
      <label className="block text-xs text-muted">
        Starts in
        <Select
          aria-label={`${title}: starting state`}
          value={draft.stateId}
          onValueChange={(stateId) => onChange({ ...draft, stateId })}
          disabled={disabled}
          className={selectClass}
          options={[
            { value: NONE, label: "Team's default" },
            ...linearOptions(
              team.states.filter((s) => s.type !== "completed" && s.type !== "canceled"),
              [saved?.state],
            ),
          ]}
        />
      </label>
      <div className="text-xs text-muted">
        Labels
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled || labels.length === 0}
            aria-label={`${title}: labels`}
            className="mt-1 flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-interactive px-3 text-left text-sm text-emphasis outline-none focus-visible:ring-[3px] focus-visible:ring-focus disabled:opacity-50 data-[state=open]:ring-[3px] data-[state=open]:ring-focus"
          >
            <span className="truncate">
              {labels.length === 0 ? "This team has no labels" : labelSummary(labels, draft.labelIds)}
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
            {labels.map((l) => (
              <DropdownMenuCheckboxItem
                key={l.id}
                checked={draft.labelIds.includes(l.id)}
                onCheckedChange={(checked) => toggle(l.id, checked === true)}
                // keep the menu open while ticking several labels
                onSelect={(e) => e.preventDefault()}
              >
                {l.name}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </fieldset>
  );
}
