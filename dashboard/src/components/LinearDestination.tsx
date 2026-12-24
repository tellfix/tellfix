import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { LinearDestinationConfig, LinearTeam, LinearTeamSummary, ProjectDestination } from "@tellfix/shared";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import {
  labelNamed,
  pickableLabels,
  labelSummary,
  LINEAR_INSTALL_NOTICE,
  linearInstallResult,
  linearOptions,
  stopSendingConfirmationText,
  syncsComments,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter, SendToggle } from "./DestinationControls";
import { OAuthDestinationCard } from "./OAuthDestinationCard";
import { LinearMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { InlineRetryError } from "./ui/inline-retry-error";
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
  return (
    <OAuthDestinationCard
      provider="linear"
      projectId={projectId}
      teamId={teamId}
      teamName={teamName}
      result={linearInstallResult}
      start={api.startLinearInstall}
      resolveNotice={(notice) => LINEAR_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.linear?.available)}
      unavailableText="Linear isn't set up on this deployment."
      emptyIcon={<LinearMark className="size-4 shrink-0" />}
      emptyText="Linear: file every report as an issue."
      buttonIcon={<LinearMark className="size-4" />}
      connectLabel="Connect Linear"
      headerIcon={<LinearMark className="size-4 shrink-0" />}
      selectLabel="Linear workspace"
      addLabel="Add workspace"
      showStatusBadge
      renderReauth={({ connection, busy, connecting, onConnect }) => (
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
      )}
      renderSettings={({
        connectionId,
        destination,
        pending,
        setPending,
        confirmingStop,
        onRequestStop,
        onCancelStop,
        onChanged,
      }) => (
        <TeamSettings
          key={connectionId}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          connectionId={connectionId}
          destination={destination}
          pending={pending}
          setPending={setPending}
          confirmingStop={confirmingStop}
          onRequestStop={onRequestStop}
          onCancelStop={onCancelStop}
          onChanged={onChanged}
        />
      )}
    />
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
  const [teamsError, setTeamsError] = useState<string | null>(null);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamsAttempt, setTeamsAttempt] = useState(0);
  const [teamAttempt, setTeamAttempt] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const loadError = teamsError ?? teamError;
  const [project, setProject] = useState(saved?.project?.id ?? NONE);
  const [bug, setBug] = useState<KindDraft>(draftOf(saved?.bug));
  const [feature, setFeature] = useState<KindDraft>(draftOf(saved?.feature));
  const [syncStatus, setSyncStatus] = useState(saved?.syncStatus !== false);
  const [syncComments, setSyncComments] = useState(syncsComments(saved));
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "filed" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([teamId, project, bug, feature, syncStatus, syncComments]);

  // Linear turned the token down just now: the card has more to say about
  // that than these pickers do.
  const onRejected = useEffectEvent(onChanged);
  const failed = useEffectEvent((e: Error, setErr: (message: string) => void) => {
    if (isAuthRedirect(e)) return;
    setErr(e.message);
    if (e instanceof ApiError && e.body.code === "needs_reauth") onRejected();
  });

  useEffect(() => {
    let cancelled = false;
    api
      .listLinearTeams(connectionId)
      .then((list) => {
        if (cancelled) return;
        setTeams(list);
        setTeamsError(null);
        if (list.length === 1) setTeamId((current) => current || (list[0]?.id ?? ""));
      })
      .catch((e: Error) => {
        if (!cancelled) failed(e, setTeamsError);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, teamsAttempt]);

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
        setTeamError(null);
        fresh(loaded);
      })
      .catch((e: Error) => {
        if (!cancelled) failed(e, setTeamError);
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, teamId, teamAttempt]);

  function retryLoad() {
    containerRef.current?.focus();
    if (teamsError) {
      setTeamsError(null);
      setTeamsAttempt((n) => n + 1);
    }
    if (teamError) {
      setTeamError(null);
      setTeamAttempt((n) => n + 1);
    }
  }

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
          syncComments,
        },
        enabled,
      });
      onChanged();
    });
  }

  const teamOptions = teams ? linearOptions(teams, [saved?.team]) : [];
  const sameTeam = saved?.team.id === teamId;

  return (
    <div ref={containerRef} tabIndex={-1} className="focus-ring-none">
      {loadError ? (
        <InlineRetryError message={loadError} onRetry={retryLoad} />
      ) : !teams ? (
        <Loading />
      ) : teams.length === 0 ? (
        <p className="text-sm text-muted">Tellfix can't see any teams in this workspace.</p>
      ) : (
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

          <DestinationSettingsFooter
            flush
            leading={
              <div className="space-y-2">
                <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
                <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
                  Complete and reopen issues on both sides
                </Checkbox>
                <div>
                  <Checkbox checked={syncComments} onChange={setSyncComments} disabled={busy}>
                    Sync comments both ways
                  </Checkbox>
                  <p className="mt-0.5 pl-6 text-xs text-muted">
                    Public replies sync to Linear and Linear comments appear here; internal comments, edits, and
                    deletions stay on the side where they were made. Existing Linear connections must reconnect to grant
                    comment permission.
                  </p>
                </div>
              </div>
            }
            saved={Boolean(destination)}
            ready={Boolean(team)}
            busy={busy}
            pending={pending}
            createLabel={team ? `File reports in ${team.name}` : "Choose a team"}
            onTest={() =>
              void run("test", async () => {
                const issue = await api.testDestination(projectId, "linear");
                setSent({ url: issue.url, draft: draftKey });
              })
            }
            confirmingStop={confirmingStop}
            stopMessage={stopSendingConfirmationText({ projectName, teamName, provider: "linear" })}
            onRequestStop={onRequestStop}
            onConfirmStop={() =>
              void run("stop", async () => {
                await api.deleteDestination(projectId, "linear");
                onCancelStop();
                onChanged();
              })
            }
            onCancelStop={onCancelStop}
            error={error}
            sent={sent}
            draftKey={draftKey}
            testLinkPrefix="Test report filed:"
            testLinkText="see it in Linear"
            testLinkSuffix=". It's safe to delete."
          />
        </form>
      )}
    </div>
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
            className="mt-1 flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-interactive px-3 text-left text-sm text-emphasis focus-ring open-ring enabled:hover:bg-interactive-hover data-[state=open]:bg-interactive-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span
              className="truncate"
              title={labels.length === 0 ? "This team has no labels" : labelSummary(labels, draft.labelIds)}
            >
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
