import { useCallback, useMemo, useState } from "react";
import type {
  AzureDevopsDestinationConfig,
  AzureDevopsIterationConfig,
  AzureDevopsTeamSettings,
  AzureDevopsWebhookSetup,
  AzureDevopsWorkItemConfig,
  AzureDevopsWorkItemType,
  AzureDevopsWorkItemTypeInfo,
  DestinationInputs,
  IntegrationConnection,
  ProjectDestination,
} from "@tellfix/shared";

import { ApiError, api, isAuthRedirect } from "../lib/api";
import { useLoaded } from "../lib/use-loaded";
import {
  bugVisibilityWarning,
  defaultBugType,
  defaultFeatureType,
  iterationInput,
  parseLabels,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { CopyButton } from "./CopyButton";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationHeading,
  DestinationSettingsFooter,
  SendToggle,
} from "./DestinationControls";
import { AzureDevopsMark } from "./ProviderMark";
import { TokenDestinationCard } from "./TokenDestinationCard";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

type AzureDevopsDestinationRecord = Extract<ProjectDestination, { provider: "azure-devops" }>;

/** Settings → Destinations → Azure DevOps: connect with a token, then pick
 *  where bugs and feature requests land. Saved means every new report is sent. */
export function AzureDevopsDestination({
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
    <TokenDestinationCard
      provider="azure-devops"
      icon={<AzureDevopsMark className="size-4 shrink-0" />}
      name="Azure DevOps"
      projectId={projectId}
      teamId={teamId}
      teamName={teamName}
      isAvailable={(state) => state.azureDevops.available}
      unavailableMessage="Azure DevOps isn't set up on this deployment."
      reauthMessage={(label) =>
        `Azure DevOps rejected the token for ${label}: it expired or was revoked. Reports aren't being sent. Paste a new one; the settings below stay as they are.`
      }
      renderTokenForm={({ connection, onConnected, onBusyChange }) => (
        <TokenForm
          teamId={teamId}
          organization={connection?.label}
          onConnected={onConnected}
          onBusyChange={onBusyChange}
        />
      )}
      renderSettings={(props) => (
        <WorkItemSettings projectId={projectId} projectName={projectName} teamName={teamName} {...props} />
      )}
    />
  );
}

function TokenForm({
  teamId,
  organization: knownOrganization,
  onConnected,
  onBusyChange,
}: {
  teamId: string;
  /** Set when reconnecting: the token is for this organization. */
  organization?: string;
  onConnected: () => void;
  /** Told while a token is being checked, so the card can hold its Cancel. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const [organization, setOrganization] = useState(
    knownOrganization ? `https://dev.azure.com/${knownOrganization}` : "",
  );
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await api.connectAzureDevops(teamId, organization, token);
      onConnected();
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return (
    <form onSubmit={(e) => void connect(e)} className="space-y-3">
      <p className="text-sm text-muted">
        Paste your organization's URL and a personal access token with{" "}
        <span className="text-default">Work Items (Read &amp; write)</span> and{" "}
        <span className="text-default">Project and Team (Read)</span>. Work items are created as the token's owner, so a
        service account's token keeps working when people leave. The token is stored encrypted and never shown again.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Organization
          <Input
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            placeholder="https://dev.azure.com/acme"
            disabled={busy || !!knownOrganization}
            className="mt-1"
          />
        </label>
        <label className="block text-xs text-muted">
          Personal access token
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={busy}
            className="mt-1"
          />
        </label>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button type="submit" variant="outline" size="sm" disabled={busy || !organization.trim() || !token.trim()}>
          {busy ? "Checking…" : knownOrganization ? "Reconnect" : "Connect"}
        </Button>
      </div>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </form>
  );
}

/** What someone has picked for one kind of report. Unset fields follow the defaults. */
interface KindDraft {
  type?: string;
  iteration?: AzureDevopsIterationConfig["kind"];
  fixedPath: string;
  tags: string;
  priority: number;
  fields: Record<string, string>;
}

function draftOf(saved: AzureDevopsWorkItemConfig | undefined, tags: string[]): KindDraft {
  return {
    type: saved?.type,
    iteration: saved?.iteration.kind,
    fixedPath: saved?.iteration.kind === "fixed" ? saved.iteration.path : "",
    tags: (saved?.tags ?? tags).join(", "),
    priority: saved?.priority ?? 2,
    fields: Object.fromEntries((saved?.fields ?? []).map((f) => [f.referenceName, f.value])),
  };
}

function WorkItemSettings({
  projectId,
  projectName: tellfixProjectName,
  teamName,
  connection,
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
  connection: IntegrationConnection;
  destination: AzureDevopsDestinationRecord | null;
  /** The card's: shared with its Change token and Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved: AzureDevopsDestinationConfig | undefined = destination?.config;
  const conn = connection.id;
  const [project, setProject] = useState(saved?.project ?? null);
  const [team, setTeam] = useState(saved?.team ?? null);
  const [areaPath, setAreaPath] = useState(saved?.areaPath);
  const [assignedTo, setAssignedTo] = useState(saved?.assignedTo ?? "");
  const [bug, setBug] = useState(() => draftOf(saved?.bug, ["tellfix", "feedback"]));
  const [feature, setFeature] = useState(() => draftOf(saved?.feature, ["tellfix", "feature-request"]));
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const [syncStatus, setSyncStatus] = useState(() => syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ externalId: string; url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([project, team, areaPath, assignedTo, bug, feature, enabled, syncStatus]);

  // The saved destination's Service Hook: one Tellfix added, one to add by
  // hand (a secret but no id), or none yet (saved with sync off, or before
  // sync, which saving again adds). Only the by-hand one fetches its setup.
  const syncedHook: "added" | "manual" | "none" =
    !destination || !syncsStatus(saved) || !saved?.hook ? "none" : saved.hook.id ? "added" : "manual";
  const needsManualHook = syncedHook === "manual";
  const webhook = useLoaded(
    useMemo(
      () =>
        needsManualHook
          ? () =>
              api.adoWebhook(projectId).catch((err) => {
                if (err instanceof ApiError && err.status === 404) return null;
                throw err;
              })
          : null,
      [needsManualHook, projectId],
    ),
  );

  // Each picker loads from the one before: project, then its teams and types.
  const adoProject = project?.id;
  const projectName = project?.name;
  const adoTeam = team?.id;
  const projects = useLoaded(useCallback(() => api.adoProjects(conn), [conn]));
  const teams = useLoaded(
    useMemo(() => (adoProject ? () => api.adoTeams(conn, adoProject) : null), [conn, adoProject]),
  );
  const types = useLoaded(
    useMemo(() => (adoProject ? () => api.adoTypes(conn, adoProject) : null), [conn, adoProject]),
  );
  const settings = useLoaded(
    useMemo(
      () =>
        adoProject && projectName && adoTeam
          ? () => api.adoTeam(conn, { id: adoProject, name: projectName }, adoTeam)
          : null,
      [conn, adoProject, projectName, adoTeam],
    ),
  );

  const board = settings.data;
  const area = areaPath ?? board?.defaultAreaPath ?? "";
  const bugType = bug.type ?? (types.data ? defaultBugType(types.data) : "");
  const featureType = feature.type ?? (types.data ? defaultFeatureType(types.data) : "");
  // Bugs follow the sprint where the team only shows them on its taskboard.
  const bugIteration = bug.iteration ?? (board?.bugsBehavior === "asTasks" ? "current" : "backlog");
  const featureIteration = feature.iteration ?? "backlog";

  const bugInfo = useLoaded(
    useMemo(
      () => (adoProject && bugType ? () => api.adoType(conn, adoProject, bugType) : null),
      [conn, adoProject, bugType],
    ),
  );
  const featureInfo = useLoaded(
    useMemo(
      () => (adoProject && featureType ? () => api.adoType(conn, adoProject, featureType) : null),
      [conn, adoProject, featureType],
    ),
  );

  const loadError =
    projects.error ?? teams.error ?? types.error ?? settings.error ?? bugInfo.error ?? featureInfo.error;
  // "Fixed" isn't saved until it has an iteration: it never quietly becomes the backlog.
  const bugIterationInput = board ? iterationInput(bugIteration, bug.fixedPath, board.backlogIteration) : null;
  const featureIterationInput = board
    ? iterationInput(featureIteration, feature.fixedPath, board.backlogIteration)
    : null;
  const ready = !!(
    project &&
    team &&
    bugInfo.data &&
    featureInfo.data &&
    area &&
    bugIterationInput &&
    featureIterationInput
  );

  function save() {
    if (!project || !team || !bugInfo.data || !featureInfo.data || !bugIterationInput || !featureIterationInput) return;
    const config: DestinationInputs["azure-devops"] = {
      project,
      team,
      areaPath: area,
      ...(assignedTo.trim() && { assignedTo: assignedTo.trim() }),
      bug: kindInput(bug, bugType, bugIterationInput, bugInfo.data),
      feature: kindInput(feature, featureType, featureIterationInput, featureInfo.data),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      await api.saveDestination(projectId, "azure-devops", { connectionId: conn, config, enabled });
      onChanged();
    });
  }

  if (projects.error) return <StatusBanner className="text-xs">{projects.error}</StatusBanner>;
  if (!projects.data) return <Loading />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <DestinationHeading>Where items go</DestinationHeading>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-xs text-muted">
          Project
          <Select
            aria-label="Project"
            value={project?.id ?? ""}
            disabled={busy}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder="Choose a project…"
            options={projects.data.map((p) => ({ value: p.id, label: p.name }))}
            onValueChange={(id) => {
              setProject(projects.data?.find((p) => p.id === id) ?? null);
              setTeam(null);
              setAreaPath(undefined);
              setBug((d) => ({ ...d, type: undefined, fixedPath: "" }));
              setFeature((d) => ({ ...d, type: undefined, fixedPath: "" }));
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Team
          <Select
            aria-label="Team"
            value={team?.id ?? ""}
            disabled={busy || !teams.data}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder={project ? "Choose a team…" : "Pick a project first"}
            options={(teams.data ?? (team ? [team] : [])).map((t) => ({ value: t.id, label: t.name }))}
            onValueChange={(id) => {
              setTeam(teams.data?.find((t) => t.id === id) ?? null);
              setAreaPath(undefined);
              // a fixed iteration is one of the old team's
              setBug((d) => ({ ...d, fixedPath: "" }));
              setFeature((d) => ({ ...d, fixedPath: "" }));
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Area
          <Select
            aria-label="Area"
            value={area}
            disabled={busy || !board}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder="Pick a team first"
            options={[...new Set([area, ...(board?.areaPaths ?? [])])]
              .filter(Boolean)
              .map((a) => ({ value: a, label: a }))}
            onValueChange={setAreaPath}
          />
        </label>
      </div>
      <label className="block pt-2 text-xs text-muted sm:w-1/2">
        Assigned to <span className="text-muted">(optional)</span>
        <Input
          value={assignedTo}
          onChange={(e) => setAssignedTo(e.target.value)}
          placeholder="someone@company.com"
          disabled={busy}
          className="mt-1"
        />
      </label>

      <div className="grid gap-x-6 sm:grid-cols-2">
        <KindFields
          heading="Bugs"
          draft={bug}
          onChange={setBug}
          type={bugType}
          iteration={bugIteration}
          types={types.data}
          info={bugInfo.data}
          board={board}
          busy={busy}
        />
        <KindFields
          heading="Feature requests"
          draft={feature}
          onChange={setFeature}
          type={featureType}
          iteration={featureIteration}
          types={types.data}
          info={featureInfo.data}
          board={board}
          busy={busy}
          priorityHint="replaced by their importance: blocking 1, important 2, nice to have 3"
        />
      </div>

      {board && <Warning text={bugVisibilityWarning(bugType, board.bugsBehavior, bugIteration)} />}

      <div className="space-y-2 pt-3">
        <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
        <div>
          <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
            Close and reopen work items on both sides
          </Checkbox>
          {syncStatus && (
            <WebhookNote
              hook={syncedHook}
              setup={webhook.data}
              loading={needsManualHook && !webhook.data && !webhook.error}
              error={webhook.error}
            />
          )}
        </div>
      </div>

      <DestinationSettingsFooter
        saved={Boolean(destination)}
        ready={ready}
        busy={busy}
        pending={pending}
        createLabel="Send reports to Azure DevOps"
        onTest={() =>
          void run("test", async () => {
            setSent(null);
            const item = await api.testDestination(projectId, "azure-devops");
            setSent({ ...item, draft: draftKey });
          })
        }
        confirmingStop={confirmingStop}
        stopMessage={stopSendingConfirmationText({
          projectName: tellfixProjectName,
          teamName,
          provider: "azure-devops",
        })}
        onRequestStop={onRequestStop}
        onConfirmStop={() =>
          void run("stop", async () => {
            setSent(null);
            await api.deleteDestination(projectId, "azure-devops");
            onCancelStop();
            onChanged();
          })
        }
        onCancelStop={onCancelStop}
        error={error ?? loadError}
        sent={sent}
        draftKey={draftKey}
        testLinkText={sent ? `work item ${sent.externalId}` : ""}
      />
    </form>
  );
}

/** One kind's draft as the backend takes it. */
function kindInput(
  draft: KindDraft,
  type: string,
  iteration: AzureDevopsIterationConfig,
  info: AzureDevopsWorkItemTypeInfo,
): DestinationInputs["azure-devops"]["bug"] {
  return {
    type,
    iteration,
    tags: parseLabels(draft.tags),
    ...(info.hasPriority && { priority: draft.priority }),
    fields: info.required.flatMap((f) => {
      const value = draft.fields[f.referenceName]?.trim();
      return value ? [{ referenceName: f.referenceName, value }] : [];
    }),
  };
}

const ITERATIONS: Array<[AzureDevopsIterationConfig["kind"], string]> = [
  ["backlog", "Team backlog"],
  ["current", "Current sprint"],
  ["fixed", "Fixed"],
];

function KindFields({
  heading,
  draft,
  onChange,
  type,
  iteration,
  types,
  info,
  board,
  busy,
  priorityHint,
}: {
  heading: string;
  draft: KindDraft;
  onChange: (update: (d: KindDraft) => KindDraft) => void;
  type: string;
  iteration: AzureDevopsIterationConfig["kind"];
  types: AzureDevopsWorkItemType[] | null;
  info: AzureDevopsWorkItemTypeInfo | null;
  board: AzureDevopsTeamSettings | null;
  busy: boolean;
  priorityHint?: string;
}) {
  const set = (patch: Partial<KindDraft>) => onChange((d) => ({ ...d, ...patch }));
  const current = board?.iterations.find((i) => i.timeFrame === "current");
  return (
    <div className="space-y-2">
      <DestinationHeading>{heading}</DestinationHeading>
      <label className="block text-xs text-muted">
        Work item type
        <Select
          aria-label={`${heading}: work item type`}
          value={type}
          disabled={busy || !types}
          className={`${DESTINATION_SELECT_CLASS} mt-1`}
          placeholder="Pick a project first"
          options={
            types ? types.map((t) => ({ value: t.name, label: t.name })) : type ? [{ value: type, label: type }] : []
          }
          onValueChange={(t) => set({ type: t, fields: {} })}
        />
      </label>
      <div className="text-xs text-muted">
        Iteration
        <div className="mt-1 flex flex-wrap overflow-hidden rounded-lg border border-interactive">
          {ITERATIONS.map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              disabled={busy}
              aria-pressed={iteration === kind}
              onClick={() => set({ iteration: kind })}
              className={`flex-1 px-2 py-1.5 focus-ring focus-ring-inset ${
                iteration === kind ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis"
              }`}
            >
              {kind === "current" && current ? `${label} (${current.name})` : label}
            </button>
          ))}
        </div>
      </div>
      {iteration === "fixed" && (
        <Select
          aria-label={`${heading} iteration`}
          value={draft.fixedPath}
          disabled={busy || !board}
          className={`${DESTINATION_SELECT_CLASS} mt-1`}
          placeholder="Choose an iteration…"
          options={(board?.iterations ?? []).map((i) => ({ value: i.path, label: i.name }))}
          onValueChange={(path) => set({ fixedPath: path })}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-xs text-muted">
          Tags
          <Input value={draft.tags} onChange={(e) => set({ tags: e.target.value })} disabled={busy} className="mt-1" />
        </label>
        {info?.hasPriority && (
          <label className="block text-xs text-muted">
            {priorityHint ? `Priority (${priorityHint})` : "Priority"}
            <Select
              aria-label={`${heading}: priority`}
              value={String(draft.priority)}
              disabled={busy}
              className={`${DESTINATION_SELECT_CLASS} mt-1`}
              options={["1", "2", "3", "4"].map((p) => ({ value: p, label: p }))}
              onValueChange={(p) => set({ priority: Number(p) })}
            />
          </label>
        )}
      </div>
      {info?.required.map((f) => (
        <label key={f.referenceName} className="block text-xs text-muted">
          {f.name} <span className="text-muted">(required by {type})</span>
          {f.allowedValues.length > 0 ? (
            <Select
              aria-label={f.name}
              value={draft.fields[f.referenceName] ?? ""}
              disabled={busy}
              className={`${DESTINATION_SELECT_CLASS} mt-1`}
              placeholder="Choose…"
              options={f.allowedValues.map((v) => ({ value: v, label: v }))}
              onValueChange={(v) => set({ fields: { ...draft.fields, [f.referenceName]: v } })}
            />
          ) : (
            <Input
              value={draft.fields[f.referenceName] ?? ""}
              onChange={(e) => set({ fields: { ...draft.fields, [f.referenceName]: e.target.value } })}
              disabled={busy}
              className="mt-1"
            />
          )}
        </label>
      ))}
    </div>
  );
}

/** How Azure DevOps tells Tellfix a work item changed state: the Service
 *  Hook Tellfix added, the one an admin adds by hand, or none until saved. */
function WebhookNote({
  hook,
  setup,
  loading,
  error,
}: {
  /** What the saved destination has: "added" by Tellfix, "manual" to add by
   *  hand, or "none" (not saved with sync on, or saved before sync). */
  hook: "added" | "manual" | "none";
  setup: AzureDevopsWebhookSetup | null;
  loading: boolean;
  error: string | null;
}) {
  if (hook === "none") {
    return (
      <p className="mt-2 text-xs text-muted">
        Saving adds a Service Hook in Azure DevOps, so a work item's state change comes back to Tellfix.
      </p>
    );
  }
  if (hook === "added") {
    return (
      <p className="mt-2 text-xs text-muted">
        Azure DevOps tells Tellfix when a work item changes state: the Service Hook was added with your token.
      </p>
    );
  }
  if (error) return <StatusBanner className="mt-2 text-xs">{error}</StatusBanner>;
  if (loading || !setup) return null;
  return (
    <div className="mt-2 space-y-2 text-xs text-muted">
      <p>
        Your token couldn't add a Service Hook, so Azure DevOps doesn't tell Tellfix yet when a work item changes state.
        Tellfix still moves work items when reports change. A project admin adds a{" "}
        <span className="text-default">Web Hooks</span> subscription for{" "}
        <span className="text-default">Work item updated</span> (filtered on <span className="text-default">State</span>
        ) in <span className="text-default">Project Settings → Service hooks</span>, with this URL and HTTP header.
      </p>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">Webhook URL</span>
        <span className="min-w-0 flex-1 truncate text-default" title={setup.url}>
          {setup.url}
        </span>
        <CopyButton text={setup.url} />
      </div>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">HTTP header</span>
        <span className="min-w-0 flex-1 truncate text-default" title={`X-Tellfix-Secret: ${setup.secret}`}>
          X-Tellfix-Secret: {setup.secret}
        </span>
        <CopyButton text={`X-Tellfix-Secret: ${setup.secret}`} />
      </div>
    </div>
  );
}

function Warning({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className="mt-3 text-sm text-default">{text}</p>;
}
