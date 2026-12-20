import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  ASANA_INSTALL_NOTICE,
  asanaFeatureSection,
  asanaInstallResult,
  disconnectConfirmationText,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useInstallCard } from "../lib/use-install-card";
import { usePick } from "../lib/use-pick";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  InlineConfirm,
  OAuthConnectionHeader,
  SendTest,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { AsanaMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type AsanaDestinationRecord = Extract<ProjectDestination, { provider: "asana" }>;

/** No section picked: bugs go to the project's first, feature requests where bugs go. */
const NO_SECTION = "";

/** Settings → Destinations → Asana: approve our app on Asana's screen, then
 *  pick the project reports become tasks in, and optionally a section for
 *  bugs and one for feature requests. Saved means every new report is sent. */
export function AsanaDestination({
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
    provider: "asana",
    projectId,
    teamId,
    result: asanaInstallResult,
    start: api.startAsanaInstall,
  });
  const said = notice && ASANA_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.asana?.available ? (
        <p className="text-sm text-muted">Asana isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <AsanaMark className="size-4 shrink-0" /> Asana: file every report as a task in a project.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <AsanaMark className="size-4" /> {connecting ? "Connecting…" : "Connect Asana"}
          </Button>
        </div>
      ) : (
        <ConnectionForm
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

function ConnectionForm({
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
  destination: AsanaDestinationRecord | null;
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
        icon={<AsanaMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Asana account"
        status={
          <DestinationStatusBadge
            errorLabel={rejected ? "Needs reconnecting" : null}
            active={Boolean(saved)}
            enabled={saved?.enabled}
          />
        }
        addLabel="Add account"
        showAdd={false}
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
            provider: "asana",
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
              Asana no longer accepts Tellfix for {connection.label}: its access was revoked or has lapsed. Reports
              aren't being sent. Connect Asana again; the project and sections you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <AsanaMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Asana"}
              </Button>
            </div>
          </div>
        ) : (
          <TaskSettings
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

function TaskSettings({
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
  destination: AsanaDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [workspaceId, setWorkspaceId] = useState(saved?.workspace.id ?? "");
  const [asanaProjectId, setAsanaProjectId] = useState(saved?.project.id ?? "");
  const [sectionId, setSectionId] = useState(saved?.section?.id ?? NO_SECTION);
  // Null until someone picks: then the saved one, else a section for feature requests.
  const [featureSectionId, setFeatureSectionId] = useState<string | null>(
    saved ? (saved.featureSection?.id ?? NO_SECTION) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const workspaces = usePick(useCallback(() => api.asanaWorkspaces(conn), [conn]));
  // Only one workspace: nothing to choose.
  const workspace = workspaceId || (workspaces.data?.length === 1 ? (workspaces.data[0]?.id ?? "") : "");
  const projects = usePick(
    useCallback(() => api.asanaProjects(conn, workspace), [conn, workspace]),
    !!workspace,
  );
  const project = projects.data?.some((p) => p.id === asanaProjectId) ? asanaProjectId : "";
  const sections = usePick(
    useCallback(() => api.asanaSections(conn, project), [conn, project]),
    !!project,
  );

  // Asana turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [workspaces, projects, sections].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const options = sections.data ?? [];
  const section = options.some((s) => s.id === sectionId) ? sectionId : NO_SECTION;
  const featureSection =
    featureSectionId === null
      ? (asanaFeatureSection(options)?.id ?? NO_SECTION)
      : options.some((s) => s.id === featureSectionId)
        ? featureSectionId
        : NO_SECTION;
  // Until the project's sections load, the saved ones can't be told apart
  // from none: saving then would drop them.
  const ready = !!(workspace && project && sections.data);
  const draftKey = JSON.stringify([workspace, project, section, featureSection, syncStatus]);
  const loadError = workspaces.error ?? projects.error ?? sections.error;
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["asana"] = {
      workspaceId: workspace,
      projectId: project,
      ...(section !== NO_SECTION && { sectionId: section }),
      ...(featureSection !== NO_SECTION && { featureSectionId: featureSection }),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "asana", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (workspaces.error) return <p className="text-xs text-error">{workspaces.error}</p>;
  if (!workspaces.data) return <Loading />;
  if (workspaces.data.length === 0) {
    return (
      <p className="text-sm text-muted">This Asana account is in no workspace. Join one in Asana, then come back.</p>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Workspace
          <Select
            aria-label="Workspace"
            value={workspace}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a workspace…"
            options={workspaces.data.map((w) => ({ value: w.id, label: w.name }))}
            onValueChange={(id) => {
              setWorkspaceId(id);
              setAsanaProjectId("");
              setSectionId(NO_SECTION);
              setFeatureSectionId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Project
          <Select
            aria-label="Project"
            value={project}
            disabled={busy || !projects.data}
            className={selectClass}
            placeholder={
              workspace
                ? projects.data?.length === 0
                  ? "This workspace has no projects"
                  : "Choose a project…"
                : "Pick a workspace first"
            }
            options={(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))}
            onValueChange={(id) => {
              setAsanaProjectId(id);
              setSectionId(NO_SECTION);
              setFeatureSectionId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Bugs go to
          <Select
            aria-label="Bugs go to"
            value={section}
            disabled={busy || !sections.data}
            className={selectClass}
            options={[
              { value: NO_SECTION, label: "The project's first section" },
              ...options.map((s) => ({ value: s.id, label: s.name })),
            ]}
            onValueChange={setSectionId}
          />
        </label>
        <label className="block text-xs text-muted">
          Feature requests go to
          <Select
            aria-label="Feature requests go to"
            value={featureSection}
            disabled={busy || !sections.data}
            className={selectClass}
            options={[
              { value: NO_SECTION, label: "Where bugs go" },
              ...options.map((s) => ({ value: s.id, label: s.name })),
            ]}
            onValueChange={setFeatureSectionId}
          />
        </label>
      </div>

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Mark tasks and reports done, and not done, on both sides
        </Checkbox>
        {syncStatus && webhookMissing ? (
          <p className="mt-2 text-xs text-error">
            Asana didn't let Tellfix add the webhook that tells it when a task is marked complete or incomplete, so that
            side doesn't sync yet. Save again to retry.
          </p>
        ) : (
          <p className="mt-2 text-xs text-muted">
            {syncStatus
              ? "Tellfix adds a webhook to the project, so Asana tells it when a task is marked complete or incomplete."
              : "Tasks and reports stay as they are on each side."}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-3">
        {destination && (
          <>
            <StopSending disabled={busy} onStop={onRequestStop} />
            <SendTest
              disabled={busy}
              pending={pending === "test"}
              onTest={() =>
                void run("test", async () => {
                  setSent(null);
                  const task = await api.testDestination(projectId, "asana");
                  setSent({ url: task.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Asana"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "asana" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "asana");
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
        linkText="see the task in Asana"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
