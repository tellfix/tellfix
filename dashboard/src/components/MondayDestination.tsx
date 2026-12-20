import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  disconnectConfirmationText,
  MONDAY_INSTALL_NOTICE,
  mondayFeatureGroup,
  mondayInstallResult,
  mondaySuggestedStatus,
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
import { MondayMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type MondayDestinationRecord = Extract<ProjectDestination, { provider: "monday" }>;

/** No group picked: bugs go to the board's top group, feature requests where bugs go. */
const NO_GROUP = "";
/** No status column picked: items get no status, and nothing syncs. */
const NO_COLUMN = "";
/** No label for new items: their status is left empty. */
const NO_LABEL = "";

/** Settings → Destinations → Monday.com: approve our app on monday's screen,
 *  then pick the board reports become items on, optionally a group for bugs
 *  and one for feature requests, and a status column with the label that
 *  means done. Saved means every new report is sent. */
export function MondayDestination({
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
    provider: "monday",
    projectId,
    teamId,
    result: mondayInstallResult,
    start: api.startMondayInstall,
  });
  const said = notice && MONDAY_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.monday?.available ? (
        <p className="text-sm text-muted">Monday.com isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <MondayMark className="size-4 shrink-0" /> Monday.com: file every report as an item on a board.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <MondayMark className="size-4" /> {connecting ? "Connecting…" : "Connect Monday.com"}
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
  destination: MondayDestinationRecord | null;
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
        icon={<MondayMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Monday.com account"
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
            provider: "monday",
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
              Monday.com no longer accepts Tellfix for {connection.label}: its access was revoked or has lapsed. Reports
              aren't being sent. Connect Monday.com again; the board and what you picked on it stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <MondayMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Monday.com"}
              </Button>
            </div>
          </div>
        ) : (
          <ItemSettings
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

function ItemSettings({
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
  destination: MondayDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [boardId, setBoardId] = useState(saved?.board.id ?? "");
  const [groupId, setGroupId] = useState(saved?.group?.id ?? NO_GROUP);
  // Null until someone picks: then the saved one, else a group for feature requests.
  const [featureGroupId, setFeatureGroupId] = useState<string | null>(
    saved ? (saved.featureGroup?.id ?? NO_GROUP) : null,
  );
  // Null until someone picks: then the saved column, else the board's first status column.
  const [columnId, setColumnId] = useState<string | null>(saved ? (saved.status?.column.id ?? NO_COLUMN) : null);
  // Null until someone picks: then the saved labels, else the suggested ones.
  const [doneId, setDoneId] = useState<string | null>(saved?.status ? String(saved.status.done.id) : null);
  const [openId, setOpenId] = useState<string | null>(
    saved?.status ? (saved.status.open ? String(saved.status.open.id) : NO_LABEL) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const boards = usePick(useCallback(() => api.mondayBoards(conn), [conn]));
  // The saved board stays pickable even past the pages the list reads.
  const boardList =
    boards.data && saved && !boards.data.some((b) => b.id === saved.board.id)
      ? [saved.board, ...boards.data]
      : boards.data;
  const board = boardList?.some((b) => b.id === boardId) ? boardId : "";
  const detail = usePick(
    useCallback(() => api.mondayBoard(conn, board), [conn, board]),
    !!board,
  );

  // monday turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [boards, detail].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const groups = detail.data?.groups ?? [];
  const columns = detail.data?.statusColumns ?? [];
  const group = groups.some((g) => g.id === groupId) ? groupId : NO_GROUP;
  const featureGroup =
    featureGroupId === null
      ? (mondayFeatureGroup(groups)?.id ?? NO_GROUP)
      : groups.some((g) => g.id === featureGroupId)
        ? featureGroupId
        : NO_GROUP;
  const column =
    columnId === null ? (columns[0]?.id ?? NO_COLUMN) : columns.some((c) => c.id === columnId) ? columnId : NO_COLUMN;
  const labels = columns.find((c) => c.id === column)?.labels ?? [];
  const suggested = mondaySuggestedStatus(columns.find((c) => c.id === column));
  const label = (id: string | null) => (id !== null && labels.some((l) => String(l.id) === id) ? id : null);
  // A saved label monday no longer has is left for someone to pick again,
  // not swapped for a suggestion they might save without seeing.
  const done = doneId !== null ? (label(doneId) ?? "") : suggested.doneId === null ? "" : String(suggested.doneId);
  const openPick =
    openId === null ? (suggested.openId === null ? NO_LABEL : String(suggested.openId)) : (label(openId) ?? NO_LABEL);
  // The label for new items can't be the one that means done.
  const open = openPick === done ? NO_LABEL : openPick;
  // Until the board loads, what was saved on it can't be told apart from
  // nothing: saving then would drop it.
  const ready = !!(board && detail.data) && (column === NO_COLUMN || done !== "");
  const draftKey = JSON.stringify([board, group, featureGroup, column, done, open, syncStatus]);
  const loadError = boards.error ?? detail.error;
  // Saved to sync, but monday wouldn't add the webhook that says when an item changes.
  const webhookMissing = !!destination && !!saved?.status && syncsStatus(saved) && !saved.webhook;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["monday"] = {
      boardId: board,
      ...(group !== NO_GROUP && { groupId: group }),
      ...(featureGroup !== NO_GROUP && { featureGroupId: featureGroup }),
      ...(column !== NO_COLUMN && {
        status: {
          columnId: column,
          doneLabelId: Number(done),
          ...(open !== NO_LABEL && { openLabelId: Number(open) }),
        },
      }),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "monday", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (boards.error) return <p className="text-xs text-error">{boards.error}</p>;
  if (!boards.data) return <Loading />;
  if (boards.data.length === 0) {
    return (
      <p className="text-sm text-muted">
        This monday.com account has no boards Tellfix can use. Make one in monday, then come back.
      </p>
    );
  }

  const labelOptions = labels.map((l) => ({ value: String(l.id), label: l.name || "(no name)" }));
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
          Board
          <Select
            aria-label="Board"
            value={board}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a board…"
            options={(boardList ?? boards.data).map((b) => ({ value: b.id, label: b.name }))}
            onValueChange={(id) => {
              setBoardId(id);
              setGroupId(NO_GROUP);
              setFeatureGroupId(null);
              setColumnId(null);
              setDoneId(null);
              setOpenId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Bugs go to
          <Select
            aria-label="Bugs go to"
            value={group}
            disabled={busy || !detail.data}
            className={selectClass}
            options={[
              { value: NO_GROUP, label: "The board's top group" },
              ...groups.map((g) => ({ value: g.id, label: g.name })),
            ]}
            onValueChange={setGroupId}
          />
        </label>
        <label className="block text-xs text-muted">
          Feature requests go to
          <Select
            aria-label="Feature requests go to"
            value={featureGroup}
            disabled={busy || !detail.data}
            className={selectClass}
            options={[
              { value: NO_GROUP, label: "Where bugs go" },
              ...groups.map((g) => ({ value: g.id, label: g.name })),
            ]}
            onValueChange={setFeatureGroupId}
          />
        </label>
        <label className="block text-xs text-muted sm:col-span-2">
          Status column
          <Select
            aria-label="Status column"
            value={column}
            disabled={busy || !detail.data}
            className={selectClass}
            options={[
              { value: NO_COLUMN, label: "None: items get no status" },
              ...columns.map((c) => ({ value: c.id, label: c.name })),
            ]}
            onValueChange={(id) => {
              setColumnId(id);
              setDoneId(null);
              setOpenId(null);
            }}
          />
        </label>
        {column !== NO_COLUMN && (
          <>
            <label className="block text-xs text-muted">
              Done means
              <Select
                aria-label="Done means"
                value={done}
                disabled={busy}
                className={selectClass}
                placeholder="Choose a label…"
                options={labelOptions}
                onValueChange={setDoneId}
              />
            </label>
            <label className="block text-xs text-muted">
              New items start as
              <Select
                aria-label="New items start as"
                value={open}
                disabled={busy}
                className={selectClass}
                options={[{ value: NO_LABEL, label: "No label" }, ...labelOptions.filter((l) => l.value !== done)]}
                onValueChange={setOpenId}
              />
            </label>
          </>
        )}
      </div>

      {column !== NO_COLUMN && (
        <div className="pt-3">
          <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
            Mark items and reports done, and not done, on both sides
          </Checkbox>
          {syncStatus && webhookMissing ? (
            <p className="mt-2 text-xs text-error">
              Monday.com didn't let Tellfix add the webhook that tells it when an item's status changes, so that side
              doesn't sync yet. Save again to retry.
            </p>
          ) : (
            <p className="mt-2 text-xs text-muted">
              {syncStatus
                ? "Tellfix adds a webhook to the board, so Monday.com tells it when an item's status changes."
                : "Items and reports stay as they are on each side."}
            </p>
          )}
        </div>
      )}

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
                  const item = await api.testDestination(projectId, "monday");
                  setSent({ url: item.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Monday.com"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "monday" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "monday");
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
        linkText="see the item in Monday.com"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
