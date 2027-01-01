import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  MONDAY_INSTALL_NOTICE,
  mondayFeatureGroup,
  mondayInstallResult,
  mondaySuggestedStatus,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { MondayMark } from "./ProviderMark";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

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
  return (
    <OAuthDestinationCard
      provider="monday"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={mondayInstallResult}
      start={api.startMondayInstall}
      resolveNotice={(notice) => MONDAY_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.monday?.available)}
      unavailableText="Monday.com isn't set up on this deployment."
      emptyIcon={<MondayMark className="size-4 shrink-0" />}
      emptyText="Monday.com: file every report as an item on a board."
      buttonIcon={<MondayMark className="size-4" />}
      connectLabel="Connect Monday.com"
      headerIcon={<MondayMark className="size-4 shrink-0" />}
      selectLabel="Monday.com account"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Monday.com no longer accepts Tellfix for ${label}: its access was revoked or has lapsed. Reports aren't being sent. Connect Monday.com again; the board and what you picked on it stay as they are.`
      }
      reauthLabel="Reconnect Monday.com"
      renderSettings={(props) => <ItemSettings {...props} />}
    />
  );
}

function ItemSettings(props: OAuthSettingsRenderProps<"monday">) {
  const { connectionId: conn, destination, onChanged } = props;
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
  usePickRejection([boards, detail], onChanged);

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
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "monday",
    ready,
    draftKey,
    loadError,
    createLabel: "Send reports to Monday.com",
    testLinkText: "see the item in Monday.com",
    testLinkSuffix: ". It's safe to delete.",
  });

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
    // Every new report is sent once saved: there's no paused state here.
    saveDestination(config);
  }

  if (boards.error) return <StatusBanner className="text-xs">{boards.error}</StatusBanner>;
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
          <Checkbox
            checked={syncStatus}
            onChange={setSyncStatus}
            disabled={busy}
            description={
              syncStatus && webhookMissing
                ? "Monday.com didn't let Tellfix add the webhook that tells it when an item's status changes, so that side doesn't sync yet. Save again to retry."
                : syncStatus
                  ? "Tellfix adds a webhook to the board, so Monday.com tells it when an item's status changes."
                  : "Items and reports stay as they are on each side."
            }
            descriptionClassName={syncStatus && webhookMissing ? "mt-2 text-xs text-error" : "mt-2 text-xs text-muted"}
          >
            Mark items and reports done, and not done, on both sides
          </Checkbox>
        </div>
      )}

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}
