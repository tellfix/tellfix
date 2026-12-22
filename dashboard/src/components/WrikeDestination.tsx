import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  disconnectConfirmationText,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
  WRIKE_INSTALL_NOTICE,
  wrikeFeatureFolder,
  wrikeFolderLabel,
  wrikeInstallResult,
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
import { WrikeMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type WrikeDestinationRecord = Extract<ProjectDestination, { provider: "wrike" }>;

/** No folder picked for feature requests: they go where bugs go. */
const SAME_FOLDER = "";

/** Settings → Destinations → Wrike: approve our app on Wrike's sign-in
 *  (choosing the account there), then pick the space, the folder or project
 *  bugs become tasks in, and optionally another for feature requests. Saved
 *  means every new report is sent. */
export function WrikeDestination({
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
    provider: "wrike",
    projectId,
    teamId,
    result: wrikeInstallResult,
    start: api.startWrikeInstall,
  });
  const said = notice && WRIKE_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && (
        <StatusBanner variant={said.error ? "error" : "status"} className="mb-3 text-xs">
          {said.text}
        </StatusBanner>
      )}
      {error ? (
        <StatusBanner className="text-xs">{error}</StatusBanner>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.wrike?.available ? (
        <p className="text-sm text-muted">Wrike isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <WrikeMark className="size-4 shrink-0" /> Wrike: file every report as a task in a folder or project.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <WrikeMark className="size-4" /> {connecting ? "Connecting…" : "Connect Wrike"}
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
      {connectError && <StatusBanner className="mt-3 text-xs">{connectError}</StatusBanner>}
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
  destination: WrikeDestinationRecord | null;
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
        icon={<WrikeMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Wrike sign-in"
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
            provider: "wrike",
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
            <StatusBanner className="text-sm">
              Wrike no longer accepts Tellfix for {connection.label}: its access was revoked or has lapsed. Reports
              aren't being sent. Connect Wrike again; the space and folders you picked stay as they are.
            </StatusBanner>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <WrikeMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Wrike"}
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
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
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
  destination: WrikeDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [spaceId, setSpaceId] = useState(saved?.space.id ?? "");
  const [folderId, setFolderId] = useState(saved?.folder.id ?? "");
  // Null until someone picks: then the saved one, else a folder for feature requests.
  const [featureFolderId, setFeatureFolderId] = useState<string | null>(
    saved ? (saved.featureFolder?.id ?? SAME_FOLDER) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const spaces = usePick(useCallback(() => api.wrikeSpaces(conn), [conn]));
  // The space picked, while the sign-in still reaches it; only one space:
  // nothing to choose.
  const space = spaces.data?.some((s) => s.id === spaceId)
    ? spaceId
    : spaces.data?.length === 1
      ? (spaces.data[0]?.id ?? "")
      : "";
  const folders = usePick(
    useCallback(() => api.wrikeFolders(conn, space), [conn, space]),
    !!space,
  );

  // Wrike turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [spaces, folders].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const options = folders.data ?? [];
  const folder = options.some((f) => f.id === folderId) ? folderId : "";
  const featureFolder =
    featureFolderId === null
      ? (wrikeFeatureFolder(options.filter((f) => f.id !== folder))?.id ?? SAME_FOLDER)
      : options.some((f) => f.id === featureFolderId)
        ? featureFolderId
        : SAME_FOLDER;
  const ready = !!(space && folder);
  const draftKey = JSON.stringify([space, folder, featureFolder, syncStatus]);
  const loadError = spaces.error ?? folders.error;
  // Saved to sync, but Wrike wouldn't add the webhooks that say when a task changes.
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["wrike"] = {
      spaceId: space,
      folderId: folder,
      ...(featureFolder !== SAME_FOLDER && featureFolder !== folder && { featureFolderId: featureFolder }),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "wrike", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (spaces.error) return <StatusBanner className="text-xs">{spaces.error}</StatusBanner>;
  if (!spaces.data) return <Loading />;
  if (spaces.data.length === 0)
    return <p className="text-sm text-muted">This Wrike user can't reach any space. Join one in Wrike first.</p>;

  const folderOptions = options.map((f) => ({ value: f.id, label: wrikeFolderLabel(f) }));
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
          Space
          <Select
            aria-label="Space"
            value={space}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a space…"
            options={spaces.data.map((s) => ({ value: s.id, label: s.name }))}
            onValueChange={(id) => {
              setSpaceId(id);
              setFolderId("");
              setFeatureFolderId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Bugs go to
          <Select
            aria-label="Bugs go to"
            value={folder}
            disabled={busy || !folders.data}
            className={selectClass}
            placeholder={
              space
                ? folders.data?.length === 0
                  ? "Add a folder or project in Wrike first"
                  : "Choose a folder or project…"
                : "Pick a space first"
            }
            options={folderOptions}
            onValueChange={setFolderId}
          />
        </label>
        <label className="block text-xs text-muted">
          Feature requests go to
          <Select
            aria-label="Feature requests go to"
            value={featureFolder}
            disabled={busy || !folders.data}
            className={selectClass}
            options={[{ value: SAME_FOLDER, label: "Where bugs go" }, ...folderOptions]}
            onValueChange={setFeatureFolderId}
          />
        </label>
      </div>

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Mark tasks and reports done, and not done, on both sides
        </Checkbox>
        {syncStatus && webhookMissing ? (
          <StatusBanner className="mt-2 text-xs">
            Wrike didn't let Tellfix add the webhook that tells it when a task moves to a Completed or Cancelled status,
            or back, so that side doesn't sync yet. Save again to retry.
          </StatusBanner>
        ) : (
          <p className="mt-2 text-xs text-muted">
            {syncStatus
              ? "Tellfix adds a webhook to each folder, so Wrike tells it when a task moves to a Completed or Cancelled status, or back."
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
                  const task = await api.testDestination(projectId, "wrike");
                  setSent({ url: task.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Wrike"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "wrike" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "wrike");
                onCancelStop();
                onChanged();
              })
            }
            onCancel={onCancelStop}
          />
        </div>
      )}
      {(error ?? loadError) && <StatusBanner className="text-xs">{error ?? loadError}</StatusBanner>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report created:"
        linkText="see the task in Wrike"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
