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
  disconnectConfirmationText,
  iterationInput,
  parseLabels,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useDestinationData } from "../lib/use-destination-data";
import { CopyButton } from "./CopyButton";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  DisconnectButton,
  InlineConfirm,
  SendTest,
  SendToggle,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { AzureDevopsMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";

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
  const { data, error, reload } = useDestinationData(teamId, projectId);
  const [changingToken, setChangingToken] = useState(false);
  // One action for the whole card: a disconnect and a save or test below must
  // not run at once.
  const { busy, pending, setPending, error: disconnectError, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);

  const destination =
    data?.destinations.find((d): d is AzureDevopsDestinationRecord => d.provider === "azure-devops") ?? null;
  const connections = data?.state.connections.filter((c) => c.provider === "azure-devops") ?? [];
  const connection = connections.find((c) => c.id === destination?.connectionId) ?? connections[0];

  const onConnected = () => {
    setChangingToken(false);
    reload();
  };

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AzureDevopsMark className="size-4 shrink-0" />
          <span className="text-sm text-emphasis">Azure DevOps</span>
          <DestinationStatusBadge
            errorLabel={connection?.status === "needs_reauth" ? "Needs a new token" : null}
            active={Boolean(destination)}
            enabled={destination?.enabled ?? true}
          />
        </div>
        {connection && (
          <div className="flex items-center gap-1">
            <span className="mr-1 text-xs text-muted">{connection.label} · token</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirmAction(null);
                setChangingToken((v) => !v);
              }}
            >
              {changingToken ? "Cancel" : "Change token"}
            </Button>
            <DisconnectButton
              disabled={busy}
              armed={confirmAction === "disconnect"}
              onDisconnect={() => {
                setChangingToken(false);
                setConfirmAction("disconnect");
              }}
            />
          </div>
        )}
      </div>

      {confirmAction === "disconnect" && connection && (
        <div className="mt-3">
          <InlineConfirm
            message={disconnectConfirmationText({
              label: connection.label,
              teamName,
              provider: "azure-devops",
              usedByProjects: connection.usedByProjects,
            })}
            confirmLabel="Disconnect from team"
            busyLabel="Disconnecting…"
            busy={pending === "disconnect"}
            onConfirm={() =>
              void run("disconnect", async () => {
                await api.deleteConnection(connection.id);
                setConfirmAction(null);
                setChangingToken(false);
                reload();
              })
            }
            onCancel={() => setConfirmAction(null)}
          />
        </div>
      )}

      {disconnectError && <p className="mt-2 text-xs text-error">{disconnectError}</p>}

      <div
        className={`mt-3 ${confirmAction === "disconnect" ? "pointer-events-none select-none opacity-40" : ""}`}
        aria-hidden={confirmAction === "disconnect" || undefined}
      >
        {error ? (
          <p className="text-xs text-error">{error}</p>
        ) : !data ? (
          <Loading />
        ) : !data.state.azureDevops.available ? (
          <p className="text-sm text-muted">Azure DevOps isn't set up on this deployment.</p>
        ) : !connection || changingToken ? (
          <TokenForm teamId={teamId} organization={connection?.label} onConnected={onConnected} />
        ) : connection.status === "needs_reauth" ? (
          <>
            <p className="text-sm text-error">
              Azure DevOps rejected the token for {connection.label}: it expired or was revoked. Reports aren't being
              sent. Paste a new one; the settings below stay as they are.
            </p>
            <TokenForm teamId={teamId} organization={connection.label} onConnected={onConnected} />
          </>
        ) : (
          <WorkItemSettings
            key={`${connection.id}:${destination?.id ?? "new"}`}
            projectId={projectId}
            projectName={projectName}
            teamName={teamName}
            connection={connection}
            destination={destination}
            pending={pending}
            setPending={setPending}
            confirmingStop={confirmAction === "stop"}
            onRequestStop={() => setConfirmAction("stop")}
            onCancelStop={() => setConfirmAction(null)}
            onChanged={reload}
          />
        )}
      </div>
    </div>
  );
}

function TokenForm({
  teamId,
  organization: knownOrganization,
  onConnected,
}: {
  teamId: string;
  /** Set when reconnecting: the token is for this organization. */
  organization?: string;
  onConnected: () => void;
}) {
  const [organization, setOrganization] = useState(
    knownOrganization ? `https://dev.azure.com/${knownOrganization}` : "",
  );
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.connectAzureDevops(teamId, organization, token);
      onConnected();
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void connect(e)} className="space-y-3">
      <p className="text-sm text-muted">
        Paste your organization's URL and a personal access token with{" "}
        <span className="text-default">Work Items (Read &amp; write)</span> and{" "}
        <span className="text-default">Project and Team (Read)</span>. Work items are created as the token's owner, so
        a service account's token keeps working when people leave. The token is stored encrypted and never shown
        again.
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
      {error && <p className="text-xs text-error">{error}</p>}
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

  // Only fetch the manual Service Hook setup when saved with sync on and no auto-registered hook.
  const needsManualHook = Boolean(destination && syncsStatus(saved) && !saved?.hook?.id);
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
  const teams = useLoaded(useMemo(() => (adoProject ? () => api.adoTeams(conn, adoProject) : null), [conn, adoProject]));
  const types = useLoaded(useMemo(() => (adoProject ? () => api.adoTypes(conn, adoProject) : null), [conn, adoProject]));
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
    useMemo(() => (adoProject && bugType ? () => api.adoType(conn, adoProject, bugType) : null), [conn, adoProject, bugType]),
  );
  const featureInfo = useLoaded(
    useMemo(
      () => (adoProject && featureType ? () => api.adoType(conn, adoProject, featureType) : null),
      [conn, adoProject, featureType],
    ),
  );

  const loadError = projects.error ?? teams.error ?? types.error ?? settings.error ?? bugInfo.error ?? featureInfo.error;
  // "Fixed" isn't saved until it has an iteration: it never quietly becomes the backlog.
  const bugIterationInput = board ? iterationInput(bugIteration, bug.fixedPath, board.backlogIteration) : null;
  const featureIterationInput = board ? iterationInput(featureIteration, feature.fixedPath, board.backlogIteration) : null;
  const ready = !!(project && team && bugInfo.data && featureInfo.data && area && bugIterationInput && featureIterationInput);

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

  if (projects.error) return <p className="text-xs text-error">{projects.error}</p>;
  if (!projects.data) return <Loading />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <Heading>Where items go</Heading>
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
            options={[...new Set([area, ...(board?.areaPaths ?? [])])].filter(Boolean).map((a) => ({ value: a, label: a }))}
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

      {board && (
        <Warning text={bugVisibilityWarning(bugType, board.bugsBehavior, bugIteration)} />
      )}

      <div className="flex flex-wrap items-start justify-between gap-4 pt-3">
        <div className="min-w-0 flex-1 space-y-2">
          <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
          <div>
            <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
              Close and reopen work items on both sides
            </Checkbox>
            {syncStatus && (
              <WebhookNote
                registered={!needsManualHook || Boolean(webhook.data?.registered)}
                setup={webhook.data}
                error={webhook.error}
              />
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {destination && (
            <>
              <StopSending disabled={busy} onStop={onRequestStop} />
              <SendTest
                disabled={busy}
                pending={pending === "test"}
                onTest={() =>
                  void run("test", async () => {
                    setSent(null);
                    const item = await api.testDestination(projectId, "azure-devops");
                    setSent({ ...item, draft: draftKey });
                  })
                }
              />
            </>
          )}
          <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
            {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Azure DevOps"}
          </Button>
        </div>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({
              projectName: tellfixProjectName,
              teamName,
              provider: "azure-devops",
            })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "azure-devops");
                onCancelStop();
                onChanged();
              })
            }
            onCancel={onCancelStop}
          />
        </div>
      )}
      {(error ?? loadError) && <p className="text-xs text-error">{error ?? loadError}</p>}
      <TestReportLink sent={sent} draftKey={draftKey} prefix="Test report created:" linkText={sent ? `work item ${sent.externalId}` : ""} suffix=". It's safe to close." />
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
      <Heading>{heading}</Heading>
      <label className="block text-xs text-muted">
        Work item type
        <Select
          aria-label={`${heading}: work item type`}
          value={type}
          disabled={busy || !types}
          className={`${DESTINATION_SELECT_CLASS} mt-1`}
          placeholder="Pick a project first"
          options={types ? types.map((t) => ({ value: t.name, label: t.name })) : type ? [{ value: type, label: type }] : []}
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
              className={`flex-1 px-2 py-1.5 ${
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

function WebhookNote({
  registered,
  setup,
  error,
}: {
  registered: boolean;
  setup: AzureDevopsWebhookSetup | null;
  error: string | null;
}) {
  if (error) return <p className="mt-1.5 text-xs text-error">{error}</p>;
  if (registered || !setup) {
    return <p className="mt-1 text-xs text-muted">Syncs automatically with Azure DevOps Service Hooks.</p>;
  }
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-default bg-surface p-2.5 text-xs text-muted">
      <p>
        Your token couldn't register a Service Hook, so Azure DevOps won't notify Tellfix yet when a work item changes
        state. Outbound sync is still active. Add a <span className="text-default">Web Hooks</span> subscription for{" "}
        <span className="text-default">Work item updated</span> (filtered on <span className="text-default">State</span>)
        in <span className="text-default">Project Settings → Service hooks</span> with this URL and HTTP header:
      </p>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">Webhook URL</span>
        <span className="min-w-0 flex-1 truncate font-mono text-default">{setup.url}</span>
        <CopyButton text={setup.url} />
      </div>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">HTTP header</span>
        <span className="min-w-0 flex-1 truncate font-mono text-default">X-Tellfix-Secret: {setup.secret}</span>
        <CopyButton text={`X-Tellfix-Secret: ${setup.secret}`} />
      </div>
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <div className="pt-3 pb-1 text-xs font-bold text-default">
      {children}
    </div>
  );
}

function Warning({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className="mt-3 text-sm text-default">{text}</p>;
}
