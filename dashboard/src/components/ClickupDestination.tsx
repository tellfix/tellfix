import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  CLICKUP_INSTALL_NOTICE,
  clickupDoneStatus,
  clickupInstallResult,
  clickupListLabel,
  disconnectConfirmationText,
  isClickupDone,
  parseLabels,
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
import { ClickupMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type ClickupDestinationRecord = Extract<ProjectDestination, { provider: "clickup" }>;

/** Tags in the space offered as a click, past which the rest are typed. */
const TAG_SUGGESTIONS = 12;

/** New tasks start in the list's first status. */
const LIST_DEFAULT = "";

/** Settings → Destinations → ClickUp: approve our app for a Workspace, then
 *  pick the list reports become tasks in. Saved means every new report is sent. */
export function ClickupDestination({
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
    provider: "clickup",
    projectId,
    teamId,
    result: clickupInstallResult,
    start: api.startClickupInstall,
  });
  const said = notice && CLICKUP_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.clickup?.available ? (
        <p className="text-sm text-muted">ClickUp isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <ClickupMark className="size-4 shrink-0" /> ClickUp: file every report as a task in a list.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <ClickupMark className="size-4" /> {connecting ? "Connecting…" : "Connect ClickUp"}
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
  destination: ClickupDestinationRecord | null;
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
        icon={<ClickupMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="ClickUp account"
        status={
          <DestinationStatusBadge
            errorLabel={rejected ? "Needs reconnecting" : null}
            active={Boolean(saved)}
            enabled={saved?.enabled}
          />
        }
        addLabel="Add Workspace"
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
            provider: "clickup",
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
              ClickUp no longer accepts Tellfix for {connection.label}: its access was revoked. Reports aren't being
              sent. Connect ClickUp again; the list you picked stays as it is.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <ClickupMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect ClickUp"}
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
  destination: ClickupDestinationRecord | null;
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
  const [spaceId, setSpaceId] = useState(saved?.space.id ?? "");
  const [listId, setListId] = useState(saved?.list.id ?? "");
  const [status, setStatus] = useState(saved?.status ?? LIST_DEFAULT);
  const [doneStatus, setDoneStatus] = useState(saved?.doneStatus ?? "");
  const [tags, setTags] = useState((saved?.tags ?? ["tellfix"]).join(", "));
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([workspaceId, spaceId, listId, status, doneStatus, tags, syncStatus]);

  const workspaces = usePick(useCallback(() => api.clickupWorkspaces(conn), [conn]));
  // Only one Workspace, or one space: nothing to choose.
  const workspace = workspaceId || (workspaces.data?.length === 1 ? (workspaces.data[0]?.id ?? "") : "");
  const spaces = usePick(
    useCallback(() => api.clickupSpaces(conn, workspace), [conn, workspace]),
    !!workspace,
  );
  const space = spaceId || (spaces.data?.length === 1 ? (spaces.data[0]?.id ?? "") : "");
  const lists = usePick(
    useCallback(() => api.clickupLists(conn, space), [conn, space]),
    !!space,
  );
  const knownTags = usePick(
    useCallback(() => api.clickupTags(conn, space), [conn, space]),
    !!space,
  );
  const list = usePick(
    useCallback(() => api.clickupList(conn, listId), [conn, listId]),
    !!listId,
  );

  // ClickUp turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [workspaces, spaces, lists, list].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const statuses = list.data?.id === listId ? list.data.statuses : [];
  const startOptions = statuses.filter((s) => !isClickupDone(s));
  // The list's first status is the default's option, not one of its own, so
  // a saved status that has since become first shows as the default.
  const otherStarts = startOptions.filter((s) => s !== statuses[0]);
  const doneOptions = statuses.filter(isClickupDone);
  const done = doneOptions.find((s) => s.name === doneStatus) ?? clickupDoneStatus(statuses);
  const picked = parseLabels(tags);
  const ready = !!(workspace && space && listId && done && list.data?.id === listId);
  const loadError = workspaces.error ?? spaces.error ?? lists.error ?? list.error;
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;

  function save() {
    if (!ready || !done || !list.data) return;
    const config: DestinationInputs["clickup"] = {
      workspaceId: workspace,
      spaceId: space,
      ...(list.data.folder && { folderId: list.data.folder.id }),
      listId,
      // A start status the list no longer has is dropped rather than sent.
      ...(status !== LIST_DEFAULT && startOptions.some((s) => s.name === status) && { status }),
      doneStatus: done.name,
      tags: picked,
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "clickup", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  function toggleTag(name: string) {
    setTags((current) => {
      const all = parseLabels(current);
      return (all.includes(name) ? all.filter((t) => t !== name) : [...all, name]).join(", ");
    });
  }

  if (workspaces.error) return <p className="text-xs text-error">{workspaces.error}</p>;
  if (!workspaces.data) return <Loading />;
  if (workspaces.data.length === 0) {
    return <p className="text-sm text-muted">Tellfix may use no Workspace. Connect ClickUp again and select one.</p>;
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
            placeholder="Choose a Workspace…"
            options={workspaces.data.map((w) => ({ value: w.id, label: w.name }))}
            onValueChange={(id) => {
              setWorkspaceId(id);
              setSpaceId("");
              setListId("");
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Space
          <Select
            aria-label="Space"
            value={space}
            disabled={busy || !spaces.data}
            className={selectClass}
            placeholder={workspace ? "Choose a space…" : "Pick a Workspace first"}
            options={(spaces.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
            onValueChange={(id) => {
              setSpaceId(id);
              setListId("");
            }}
          />
        </label>
        <label className="block text-xs text-muted sm:col-span-2">
          List
          <Select
            aria-label="List"
            value={listId}
            disabled={busy || !lists.data}
            className={selectClass}
            placeholder={
              space ? (lists.data?.length === 0 ? "This space has no lists" : "Choose a list…") : "Pick a space first"
            }
            options={(lists.data ?? []).map((l) => ({ value: l.id, label: clickupListLabel(l) }))}
            onValueChange={(id) => {
              setListId(id);
              setStatus(LIST_DEFAULT);
              setDoneStatus("");
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          New tasks start in
          <Select
            aria-label="New tasks start in"
            value={otherStarts.some((s) => s.name === status) ? status : LIST_DEFAULT}
            disabled={busy || statuses.length === 0}
            className={selectClass}
            options={[
              {
                value: LIST_DEFAULT,
                label: statuses[0] ? `${statuses[0].name} (the list's first)` : "The list's first status",
              },
              ...otherStarts.map((s) => ({ value: s.name, label: s.name })),
            ]}
            onValueChange={setStatus}
          />
        </label>
        <label className="block text-xs text-muted">
          Resolved reports move to
          <Select
            aria-label="Resolved reports move to"
            value={done?.name ?? ""}
            disabled={busy || doneOptions.length === 0}
            className={selectClass}
            placeholder={listId ? "This list has no closed status" : "Pick a list first"}
            options={doneOptions.map((s) => ({ value: s.name, label: s.name }))}
            onValueChange={setDoneStatus}
          />
        </label>
      </div>
      <label className="block pt-2 text-xs text-muted">
        Tags
        <Input value={tags} onChange={(e) => setTags(e.target.value)} disabled={busy} className="mt-1" />
      </label>
      {knownTags.data && knownTags.data.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1">
          {knownTags.data.slice(0, TAG_SUGGESTIONS).map((t) => (
            <button
              key={t.name}
              type="button"
              disabled={busy}
              aria-pressed={picked.includes(t.name)}
              onClick={() => toggleTag(t.name)}
              className={`rounded-md border border-default px-2 py-0.5 text-xs ${
                picked.includes(t.name) ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis"
              }`}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Move tasks and reports to done, and back, on both sides
        </Checkbox>
        {syncStatus &&
          (webhookMissing ? (
            <p className="mt-2 text-xs text-error">
              ClickUp didn't let Tellfix add the webhook that tells it when a task's status changes, so that side
              doesn't sync yet. Save again to retry.
            </p>
          ) : (
            <p className="mt-2 text-xs text-muted">
              Saving adds a webhook in ClickUp for this list, so ClickUp tells Tellfix when a task's status changes.
            </p>
          ))}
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
                  const task = await api.testDestination(projectId, "clickup");
                  setSent({ url: task.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to ClickUp"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "clickup" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "clickup");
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
        linkText="see the task in ClickUp"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
