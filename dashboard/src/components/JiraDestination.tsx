import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import type {
  DestinationInputs,
  IntegrationConnection,
  JiraIssueConfig,
  JiraIssueType,
  JiraIssueTypeInfo,
  JiraProject,
  JiraRef,
  ProjectDestination,
} from "@tellfix/shared";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import {
  defaultJiraBugType,
  defaultJiraFeatureType,
  disconnectConfirmationText,
  JIRA_INSTALL_NOTICE,
  jiraFieldValues,
  jiraInstallResult,
  jiraLabelsHaveSpaces,
  missingJiraFields,
  parseJiraLabels,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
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
import { JiraMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type JiraDestinationRecord = Extract<ProjectDestination, { provider: "jira" }>;

/** The project's default priority: no priority is sent. */
const DEFAULT_PRIORITY = "";

/**
 * The value `load` resolves to, fetched again whenever `load` changes (so wrap
 * it in useCallback or useMemo); null while loading or when `load` is null.
 */
function useLoaded<T>(load: (() => Promise<T>) | null): { data: T | null; error: string | null; rejected: boolean } {
  const [result, setResult] = useState<{
    load: () => Promise<T>;
    data: T | null;
    error: string | null;
    rejected: boolean;
  } | null>(null);
  useEffect(() => {
    if (!load) return;
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setResult({ load, data, error: null, rejected: false });
      },
      (e: Error) => {
        if (cancelled || isAuthRedirect(e)) return;
        const rejected = e instanceof ApiError && e.body.code === "needs_reauth";
        setResult({ load, data: null, error: e.message, rejected });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load]);
  return result && result.load === load ? result : { data: null, error: null, rejected: false };
}

/** Settings → Destinations → Jira: approve our app on an Atlassian site, then
 *  pick the project and issue types reports are filed as. */
export function JiraDestination({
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
    provider: "jira",
    projectId,
    teamId,
    result: jiraInstallResult,
    start: api.startJiraInstall,
  });
  const said = notice && JIRA_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.jira?.available ? (
        <p className="text-sm text-muted">Jira isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <JiraMark className="size-4 shrink-0" /> Jira: file every report as an issue.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <JiraMark className="size-4" /> {connecting ? "Connecting…" : "Connect Jira"}
          </Button>
        </div>
      ) : (
        <SiteForm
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

function SiteForm({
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
  destination: JiraDestinationRecord | null;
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
        icon={<JiraMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Jira site"
        status={
          <DestinationStatusBadge
            errorLabel={rejected ? "Needs reconnecting" : null}
            active={Boolean(saved)}
            enabled={saved?.enabled}
          />
        }
        addLabel="Add site"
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
            provider: "jira",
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
              Jira no longer accepts Tellfix on {connection.label}: access was revoked, or it went unused for 90 days.
              Reports aren't being filed. Connect Jira again; the settings you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <JiraMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Jira"}
              </Button>
            </div>
          </div>
        ) : (
          <IssueSettings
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

/** What someone has picked for one kind of report. Unset fields follow the defaults. */
interface KindDraft {
  type?: JiraRef;
  labels: string;
  priority: string;
  fields: Record<string, string>;
}

function draftOf(saved: JiraIssueConfig | undefined, labels: string[]): KindDraft {
  return {
    type: saved?.issueType,
    labels: (saved?.labels ?? labels).join(", "),
    priority: saved?.priority?.id ?? DEFAULT_PRIORITY,
    fields: Object.fromEntries((saved?.fields ?? []).map((f) => [f.id, f.value])),
  };
}

function IssueSettings({
  projectId,
  projectName,
  teamName,
  connectionId: conn,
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
  destination: JiraDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [project, setProject] = useState<JiraProject | null>(saved?.project ?? null);
  const [bug, setBug] = useState(() => draftOf(saved?.bug, ["tellfix", "feedback"]));
  const [feature, setFeature] = useState(() => draftOf(saved?.feature, ["tellfix", "feature-request"]));
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ externalId: string; url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([project, bug, feature, syncStatus]);

  // Each picker loads from the one before: project, then its types, then each type's fields.
  const jiraProject = project?.id;
  const projects = useLoaded(useCallback(() => api.jiraProjects(conn), [conn]));
  const types = useLoaded(
    useMemo(() => (jiraProject ? () => api.jiraIssueTypes(conn, jiraProject) : null), [conn, jiraProject]),
  );
  const bugType = bug.type ?? (types.data ? defaultJiraBugType(types.data) : undefined);
  const featureType = feature.type ?? (types.data ? defaultJiraFeatureType(types.data) : undefined);
  const bugTypeId = bugType?.id;
  const featureTypeId = featureType?.id;
  const bugInfo = useLoaded(
    useMemo(
      () => (jiraProject && bugTypeId ? () => api.jiraIssueType(conn, jiraProject, bugTypeId) : null),
      [conn, jiraProject, bugTypeId],
    ),
  );
  const featureInfo = useLoaded(
    useMemo(
      () => (jiraProject && featureTypeId ? () => api.jiraIssueType(conn, jiraProject, featureTypeId) : null),
      [conn, jiraProject, featureTypeId],
    ),
  );

  // Jira turned the token down while loading: the card has more to say about that.
  const rejected = projects.rejected || types.rejected || bugInfo.rejected || featureInfo.rejected;
  const onRejected = useEffectEvent(onChanged);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const loadError = projects.error ?? types.error ?? bugInfo.error ?? featureInfo.error;
  const complete = (info: JiraIssueTypeInfo | null, draft: KindDraft) =>
    !!info && info.unsupported.length === 0 && missingJiraFields(info.required, draft.fields).length === 0;
  const ready = !!(
    project &&
    bugType &&
    featureType &&
    complete(bugInfo.data, bug) &&
    complete(featureInfo.data, feature)
  );

  function save() {
    if (!project || !bugType || !featureType || !bugInfo.data || !featureInfo.data) return;
    const config: DestinationInputs["jira"] = {
      project,
      bug: kindInput(bug, bugType, bugInfo.data),
      feature: kindInput(feature, featureType, featureInfo.data),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      await api.saveDestination(projectId, "jira", { connectionId: conn, config, enabled });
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
      <label className="block text-xs text-muted sm:w-1/2">
        Project
        <Select
          aria-label="Jira project"
          value={project?.id ?? ""}
          disabled={busy}
          className={selectClass}
          placeholder="Choose a project…"
          options={(project && !projects.data.some((p) => p.id === project.id)
            ? [...projects.data, project]
            : projects.data
          ).map((p) => ({ value: p.id, label: `${p.name} (${p.key})` }))}
          onValueChange={(id) => {
            setProject(projects.data?.find((p) => p.id === id) ?? null);
            setBug((d) => ({ ...d, type: undefined, priority: DEFAULT_PRIORITY, fields: {} }));
            setFeature((d) => ({ ...d, type: undefined, priority: DEFAULT_PRIORITY, fields: {} }));
          }}
        />
      </label>

      <div className="grid gap-x-6 sm:grid-cols-2">
        <KindFields
          heading="Bugs"
          draft={bug}
          onChange={setBug}
          type={bugType}
          types={types.data}
          info={bugInfo.data}
          busy={busy}
        />
        <KindFields
          heading="Feature requests"
          draft={feature}
          onChange={setFeature}
          type={featureType}
          types={types.data}
          info={featureInfo.data}
          busy={busy}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
        <div className="flex flex-col gap-2">
          <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
          <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
            Sync status both ways: done in Jira resolves the report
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
                    const issue = await api.testDestination(projectId, "jira");
                    setSent({ ...issue, draft: draftKey });
                  })
                }
              />
            </>
          )}
          <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
            {pending === "save"
              ? "Saving…"
              : destination
                ? "Save"
                : project
                  ? `Send reports to ${project.key}`
                  : "Choose a project"}
          </Button>
        </div>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "jira" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "jira");
                onCancelStop();
                onChanged();
              })
            }
            onCancel={onCancelStop}
          />
        </div>
      )}
      {(error ?? loadError) && <p className="text-xs text-error">{error ?? loadError}</p>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report created:"
        linkText={sent ? sent.externalId : ""}
        suffix=". It's safe to close."
      />
    </form>
  );
}

/** One kind's draft as the backend takes it. */
function kindInput(draft: KindDraft, type: JiraRef, info: JiraIssueTypeInfo): DestinationInputs["jira"]["bug"] {
  const priority = info.priorities?.find((p) => p.id === draft.priority);
  return {
    issueType: { id: type.id, name: type.name },
    labels: info.labels ? parseJiraLabels(draft.labels) : [],
    ...(priority && { priority }),
    fields: jiraFieldValues(info.required, draft.fields),
  };
}

function KindFields({
  heading,
  draft,
  onChange,
  type,
  types,
  info,
  busy,
}: {
  heading: string;
  draft: KindDraft;
  onChange: (update: (d: KindDraft) => KindDraft) => void;
  type: JiraRef | undefined;
  types: JiraIssueType[] | null;
  info: JiraIssueTypeInfo | null;
  busy: boolean;
}) {
  const set = (patch: Partial<KindDraft>) => onChange((d) => ({ ...d, ...patch }));
  const typeOptions = (types ?? (type ? [type] : [])).map((t) => ({ value: t.id, label: t.name }));
  return (
    <div className="space-y-2">
      <Heading>{heading}</Heading>
      <label className="block text-xs text-muted">
        Issue type
        <Select
          aria-label={`${heading}: issue type`}
          value={type?.id ?? ""}
          disabled={busy || !types}
          className={selectClass}
          placeholder="Pick a project first"
          options={typeOptions}
          onValueChange={(id) => {
            const picked = types?.find((t) => t.id === id);
            if (picked) set({ type: picked, priority: DEFAULT_PRIORITY, fields: {} });
          }}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        {info?.labels !== false && (
          <label className="block text-xs text-muted">
            Labels
            <Input
              value={draft.labels}
              onChange={(e) => set({ labels: e.target.value })}
              disabled={busy}
              className="mt-1"
            />
          </label>
        )}
        {info?.priorities && info.priorities.length > 0 && (
          <label className="block text-xs text-muted">
            Priority
            <Select
              aria-label={`${heading}: priority`}
              value={draft.priority}
              disabled={busy}
              className={selectClass}
              options={[
                { value: DEFAULT_PRIORITY, label: "Project default" },
                ...info.priorities.map((p) => ({ value: p.id, label: p.name })),
              ]}
              onValueChange={(priority) => set({ priority })}
            />
          </label>
        )}
      </div>
      {jiraLabelsHaveSpaces(draft.labels) && (
        <p className="text-xs text-muted">Jira labels can't have spaces: they're saved with dashes instead.</p>
      )}
      {info?.required.map((f) => (
        <label key={f.id} className="block text-xs text-muted">
          {f.name} <span className="text-muted">(required by {type?.name})</span>
          {f.kind === "option" || f.kind === "options" ? (
            <Select
              aria-label={f.name}
              value={draft.fields[f.id] ?? ""}
              disabled={busy}
              className={selectClass}
              placeholder="Choose…"
              options={f.allowedValues.map((v) => ({ value: v.id, label: v.name }))}
              onValueChange={(v) => set({ fields: { ...draft.fields, [f.id]: v } })}
            />
          ) : (
            <Input
              inputMode={f.kind === "number" ? "decimal" : undefined}
              value={draft.fields[f.id] ?? ""}
              onChange={(e) => set({ fields: { ...draft.fields, [f.id]: e.target.value } })}
              disabled={busy}
              className="mt-1"
            />
          )}
        </label>
      ))}
      {info && info.unsupported.length > 0 && (
        <p className="text-sm text-error">
          {type?.name} needs {info.unsupported.map((f) => f.name).join(", ")}, which Tellfix can't fill. Pick another
          type, or give {info.unsupported.length === 1 ? "that field" : "those fields"} a default in Jira.
        </p>
      )}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <div className="pt-3 pb-1 text-xs font-bold text-default">{children}</div>;
}
