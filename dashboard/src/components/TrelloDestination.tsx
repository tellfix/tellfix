import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  TRELLO_INSTALL_NOTICE,
  disconnectConfirmationText,
  pickConnectionId,
  stopSendingConfirmationText,
  syncsStatus,
  trelloDoneList,
  trelloInstallResult,
  trelloLabelName,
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
import { TrelloMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type TrelloDestinationRecord = Extract<ProjectDestination, { provider: "trello" }>;

/** No done list: resolved reports leave their card where it is, and nothing syncs. */
const NO_DONE_LIST = "";

/** Settings → Destinations → Trello: approve our app on Atlassian's screen,
 *  then pick the board and list reports become cards in, and the list
 *  resolved ones go to. Saved means every new report is sent. */
export function TrelloDestination({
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
    provider: "trello",
    projectId,
    teamId,
    result: trelloInstallResult,
    start: api.startTrelloInstall,
  });
  const said = notice && TRELLO_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.trello?.available ? (
        <p className="text-sm text-muted">Trello isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <TrelloMark className="size-4 shrink-0" /> Trello: file every report as a card on a board.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <TrelloMark className="size-4" /> {connecting ? "Connecting…" : "Connect Trello"}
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
  destination: TrelloDestinationRecord | null;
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
        icon={<TrelloMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Trello account"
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
            provider: "trello",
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
              Trello no longer accepts Tellfix for {connection.label}: its access was revoked or has lapsed. Reports
              aren't being sent. Connect Trello again; the board and lists you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <TrelloMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Trello"}
              </Button>
            </div>
          </div>
        ) : (
          <CardSettings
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

function CardSettings({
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
  destination: TrelloDestinationRecord | null;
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
  const [listId, setListId] = useState(saved?.list.id ?? "");
  // Null until someone picks: then the saved one, else a list called Done.
  const [doneListId, setDoneListId] = useState<string | null>(saved ? (saved.doneList?.id ?? NO_DONE_LIST) : null);
  const [labelIds, setLabelIds] = useState<string[]>(saved?.labels.map((l) => l.id) ?? []);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const boards = usePick(useCallback(() => api.trelloBoards(conn), [conn]));
  // Only one board: nothing to choose.
  const board = boardId || (boards.data?.length === 1 ? (boards.data[0]?.id ?? "") : "");
  const lists = usePick(
    useCallback(() => api.trelloLists(conn, board), [conn, board]),
    !!board,
  );
  const labels = usePick(
    useCallback(() => api.trelloLabels(conn, board), [conn, board]),
    !!board,
  );

  // Trello turned the token down just now: the card has more to say about
  // that than these lists do.
  const onRejected = useEffectEvent(onChanged);
  const rejected = [boards, lists, labels].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

  const options = lists.data ?? [];
  const start = options.some((l) => l.id === listId) ? listId : "";
  const doneOptions = options.filter((l) => l.id !== start);
  const done =
    doneListId === null
      ? (trelloDoneList(options, start)?.id ?? NO_DONE_LIST)
      : doneOptions.some((l) => l.id === doneListId)
        ? doneListId
        : NO_DONE_LIST;
  const pickedLabels = labelIds.filter((id) => labels.data?.some((l) => l.id === id));
  // Until the board's labels load, the saved ones can't be told apart from
  // none: saving then would drop them.
  const ready = !!(board && start && labels.data);
  const draftKey = JSON.stringify([board, start, done, pickedLabels, syncStatus]);
  const loadError = boards.error ?? lists.error ?? labels.error;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["trello"] = {
      boardId: board,
      listId: start,
      ...(done !== NO_DONE_LIST && { doneListId: done }),
      labelIds: pickedLabels,
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "trello", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  function toggleLabel(id: string) {
    setLabelIds((current) => (current.includes(id) ? current.filter((l) => l !== id) : [...current, id]));
  }

  if (boards.error) return <p className="text-xs text-error">{boards.error}</p>;
  if (!boards.data) return <Loading />;
  if (boards.data.length === 0) {
    return (
      <p className="text-sm text-muted">This Trello account has no open boards. Make one in Trello, then come back.</p>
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
        <label className="block text-xs text-muted sm:col-span-2">
          Board
          <Select
            aria-label="Board"
            value={board}
            disabled={busy}
            className={selectClass}
            placeholder="Choose a board…"
            options={boards.data.map((b) => ({ value: b.id, label: b.name }))}
            onValueChange={(id) => {
              setBoardId(id);
              setListId("");
              setDoneListId(null);
              setLabelIds([]);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          New cards go to
          <Select
            aria-label="New cards go to"
            value={start}
            disabled={busy || !lists.data}
            className={selectClass}
            placeholder={
              board ? (options.length === 0 ? "This board has no lists" : "Choose a list…") : "Pick a board first"
            }
            options={options.map((l) => ({ value: l.id, label: l.name }))}
            onValueChange={setListId}
          />
        </label>
        <label className="block text-xs text-muted">
          Resolved reports move to
          <Select
            aria-label="Resolved reports move to"
            value={done}
            disabled={busy || !start}
            className={selectClass}
            options={[
              { value: NO_DONE_LIST, label: "No list (no status sync)" },
              ...doneOptions.map((l) => ({ value: l.id, label: l.name })),
            ]}
            onValueChange={setDoneListId}
          />
        </label>
      </div>
      {labels.data && labels.data.length > 0 && (
        <div className="pt-2">
          <p className="text-xs text-muted">Labels on every card</p>
          <div className="flex flex-wrap gap-1 pt-1">
            {labels.data.map((l) => (
              <button
                key={l.id}
                type="button"
                disabled={busy}
                aria-pressed={pickedLabels.includes(l.id)}
                onClick={() => toggleLabel(l.id)}
                className={`rounded-md border border-default px-2 py-0.5 text-xs ${
                  pickedLabels.includes(l.id) ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis"
                }`}
              >
                {trelloLabelName(l)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="pt-3">
        <Checkbox
          checked={syncStatus && done !== NO_DONE_LIST}
          onChange={setSyncStatus}
          disabled={busy || done === NO_DONE_LIST}
        >
          Move cards and reports to done, and back, on both sides
        </Checkbox>
        <p className="mt-2 text-xs text-muted">
          {done === NO_DONE_LIST
            ? "Pick the list resolved reports move to, and a card moved there (or archived) resolves its report."
            : syncStatus
              ? "Each new card gets a webhook, so Trello tells Tellfix when it moves list or is archived."
              : "Cards and reports stay where they are on each side."}
        </p>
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
                  const card = await api.testDestination(projectId, "trello");
                  setSent({ url: card.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Trello"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "trello" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "trello");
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
        linkText="see the card in Trello"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
