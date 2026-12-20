import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  disconnectConfirmationText,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
  TEAMWORK_INSTALL_NOTICE,
  teamworkFeatureTasklist,
  teamworkInstallResult,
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
import { TeamworkMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type TeamworkDestinationRecord = Extract<ProjectDestination, { provider: "teamwork" }>;

/** No task list picked for feature requests: they go where bugs go. */
const SAME_LIST = "";

/** Settings → Destinations → Teamwork: sign in to Teamwork and approve our
 *  app (choosing the site there), then pick the project, the task list bugs
 *  become tasks in, and optionally another for feature requests. Saved means
 *  every new report is sent. */
export function TeamworkDestination({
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
    provider: "teamwork",
    projectId,
    teamId,
    result: teamworkInstallResult,
    start: api.startTeamworkInstall,
  });
  const said = notice && TEAMWORK_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.teamwork?.available ? (
        <p className="text-sm text-muted">Teamwork isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <TeamworkMark className="size-4 shrink-0" /> Teamwork: file every report as a task in a task list.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <TeamworkMark className="size-4" /> {connecting ? "Connecting…" : "Connect Teamwork"}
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
  destination: TeamworkDestinationRecord | null;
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
        icon={<TeamworkMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Teamwork sign-in"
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
            provider: "teamwork",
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
              Teamwork no longer accepts Tellfix for {connection.label}: its access was revoked or has lapsed. Reports
              aren't being sent. Connect Teamwork again; the project and task lists you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <TeamworkMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Teamwork"}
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
  destination: TeamworkDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [twProjectId, setTwProjectId] = useState(saved?.project.id ?? "");
  const [tasklistId, setTasklistId] = useState(saved?.tasklist.id ?? "");
  // Null until someone picks: then the saved one, else a list for feature requests.
  const [featureTasklistId, setFeatureTasklistId] = useState<string | null>(
    saved ? (saved.featureTasklist?.id ?? SAME_LIST) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const projects = usePick(useCallback(() => api.teamworkProjects(conn), [conn]));
  // The project picked, while the sign-in still reaches it; only one
  // project: nothing to choose.
  const project = projects.data?.some((p) => p.id === twProjectId)
    ? twProjectId
    : projects.data?.length === 1
      ? (projects.data[0]?.id ?? "")
      : "";
  const tasklists = usePick(
    useCallback(() => api.teamworkTasklists(conn, project), [conn, project]),
    !!project,
  );

  // Teamwork turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [projects, tasklists].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const options = tasklists.data ?? [];
  const tasklist = options.some((l) => l.id === tasklistId) ? tasklistId : "";
  const featureTasklist =
    featureTasklistId === null
      ? (teamworkFeatureTasklist(options.filter((l) => l.id !== tasklist))?.id ?? SAME_LIST)
      : options.some((l) => l.id === featureTasklistId)
        ? featureTasklistId
        : SAME_LIST;
  const ready = !!(project && tasklist);
  const draftKey = JSON.stringify([project, tasklist, featureTasklist, syncStatus]);
  const loadError = projects.error ?? tasklists.error;
  // Saved to sync, but Teamwork wouldn't add the webhooks that say when a task changes.
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["teamwork"] = {
      projectId: project,
      tasklistId: tasklist,
      ...(featureTasklist !== SAME_LIST && featureTasklist !== tasklist && { featureTasklistId: featureTasklist }),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "teamwork", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (projects.error) return <p className="text-xs text-error">{projects.error}</p>;
  if (!projects.data) return <Loading />;
  if (projects.data.length === 0)
    return (
      <p className="text-sm text-muted">
        This Teamwork user can't reach any active project. Join one in Teamwork first.
      </p>
    );

  const listOptions = options.map((l) => ({ value: l.id, label: l.name }));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted sm:col-span-2">
          Project
          <Select
            aria-label="Project"
            value={project}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a project…"
            options={projects.data.map((p) => ({ value: p.id, label: p.name }))}
            onValueChange={(id) => {
              setTwProjectId(id);
              setTasklistId("");
              setFeatureTasklistId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Bugs go to
          <Select
            aria-label="Bugs go to"
            value={tasklist}
            disabled={busy || !tasklists.data}
            className={selectClass}
            placeholder={
              project
                ? tasklists.data?.length === 0
                  ? "Add a task list in Teamwork first"
                  : "Choose a task list…"
                : "Pick a project first"
            }
            options={listOptions}
            onValueChange={setTasklistId}
          />
        </label>
        <label className="block text-xs text-muted">
          Feature requests go to
          <Select
            aria-label="Feature requests go to"
            value={featureTasklist}
            disabled={busy || !tasklists.data}
            className={selectClass}
            options={[{ value: SAME_LIST, label: "Where bugs go" }, ...listOptions]}
            onValueChange={setFeatureTasklistId}
          />
        </label>
      </div>

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Mark tasks and reports done, and not done, on both sides
        </Checkbox>
        {syncStatus && webhookMissing ? (
          <p className="mt-2 text-xs text-error">
            Teamwork didn't let Tellfix add the webhooks that tell it when a task is completed or reopened, so that side
            doesn't sync yet (Teamwork webhooks need a paid plan). Save again to retry.
          </p>
        ) : (
          <p className="mt-2 text-xs text-muted">
            {syncStatus
              ? "Tellfix adds webhooks to the project, so Teamwork tells it when a task is completed or reopened. Teamwork webhooks need a paid plan."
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
                  const task = await api.testDestination(projectId, "teamwork");
                  setSent({ url: task.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Teamwork"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "teamwork" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "teamwork");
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
        linkText="see the task in Teamwork"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
