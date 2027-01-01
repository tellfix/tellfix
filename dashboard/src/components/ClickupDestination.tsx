import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  CLICKUP_INSTALL_NOTICE,
  clickupDoneStatus,
  clickupInstallResult,
  clickupListLabel,
  isClickupDone,
  parseLabels,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { ClickupMark } from "./ProviderMark";
import { Input } from "./ui/input";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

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
  return (
    <OAuthDestinationCard
      provider="clickup"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={clickupInstallResult}
      start={api.startClickupInstall}
      resolveNotice={(notice) => CLICKUP_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.clickup?.available)}
      unavailableText="ClickUp isn't set up on this deployment."
      emptyIcon={<ClickupMark className="size-4 shrink-0" />}
      emptyText="ClickUp: file every report as a task in a list."
      buttonIcon={<ClickupMark className="size-4" />}
      connectLabel="Connect ClickUp"
      headerIcon={<ClickupMark className="size-4 shrink-0" />}
      selectLabel="ClickUp account"
      addLabel="Add Workspace"
      showStatusBadge
      reauthMessage={(label) =>
        `ClickUp no longer accepts Tellfix for ${label}: its access was revoked. Reports aren't being sent. Connect ClickUp again; the list you picked stays as it is.`
      }
      reauthLabel="Reconnect ClickUp"
      renderSettings={(props) => <TaskSettings {...props} />}
    />
  );
}

function TaskSettings(props: OAuthSettingsRenderProps<"clickup">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [workspaceId, setWorkspaceId] = useState(saved?.workspace.id ?? "");
  const [spaceId, setSpaceId] = useState(saved?.space.id ?? "");
  const [listId, setListId] = useState(saved?.list.id ?? "");
  const [status, setStatus] = useState(saved?.status ?? LIST_DEFAULT);
  const [doneStatus, setDoneStatus] = useState(saved?.doneStatus ?? "");
  const [tags, setTags] = useState((saved?.tags ?? ["tellfix"]).join(", "));
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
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
  usePickRejection([workspaces, spaces, lists, list], onChanged);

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
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "clickup",
    ready,
    draftKey,
    loadError,
    createLabel: "Send reports to ClickUp",
    testLinkText: "see the task in ClickUp",
    testLinkSuffix: ". It's safe to delete.",
  });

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
    // Every new report is sent once saved: there's no paused state here.
    saveDestination(config);
  }

  function toggleTag(name: string) {
    setTags((current) => {
      const all = parseLabels(current);
      return (all.includes(name) ? all.filter((t) => t !== name) : [...all, name]).join(", ");
    });
  }

  if (workspaces.error) return <StatusBanner className="text-xs">{workspaces.error}</StatusBanner>;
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
              className={`rounded-md border border-interactive px-2 py-0.5 text-xs focus-ring ${
                picked.includes(t.name) ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis"
              }`}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      <div className="pt-3">
        <Checkbox
          checked={syncStatus}
          onChange={setSyncStatus}
          disabled={busy}
          description={
            syncStatus
              ? webhookMissing
                ? "ClickUp didn't let Tellfix add the webhook that tells it when a task's status changes, so that side doesn't sync yet. Save again to retry."
                : "Saving adds a webhook in ClickUp for this list, so ClickUp tells Tellfix when a task's status changes."
              : undefined
          }
          descriptionClassName={webhookMissing ? "mt-2 text-xs text-error" : "mt-2 text-xs text-muted"}
        >
          Move tasks and reports to done, and back, on both sides
        </Checkbox>
      </div>

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}
