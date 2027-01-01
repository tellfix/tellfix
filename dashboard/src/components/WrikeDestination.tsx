import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  syncsStatus,
  WRIKE_INSTALL_NOTICE,
  wrikeFeatureFolder,
  wrikeFolderLabel,
  wrikeInstallResult,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { WrikeMark } from "./ProviderMark";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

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
  return (
    <OAuthDestinationCard
      provider="wrike"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={wrikeInstallResult}
      start={api.startWrikeInstall}
      resolveNotice={(notice) => WRIKE_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.wrike?.available)}
      unavailableText="Wrike isn't set up on this deployment."
      emptyIcon={<WrikeMark className="size-4 shrink-0" />}
      emptyText="Wrike: file every report as a task in a folder or project."
      buttonIcon={<WrikeMark className="size-4" />}
      connectLabel="Connect Wrike"
      headerIcon={<WrikeMark className="size-4 shrink-0" />}
      selectLabel="Wrike sign-in"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Wrike no longer accepts Tellfix for ${label}: its access was revoked or has lapsed. Reports aren't being sent. Connect Wrike again; the space and folders you picked stay as they are.`
      }
      reauthLabel="Reconnect Wrike"
      renderSettings={(props) => <TaskSettings {...props} />}
    />
  );
}

function TaskSettings(props: OAuthSettingsRenderProps<"wrike">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [spaceId, setSpaceId] = useState(saved?.space.id ?? "");
  const [folderId, setFolderId] = useState(saved?.folder.id ?? "");
  // Null until someone picks: then the saved one, else a folder for feature requests.
  const [featureFolderId, setFeatureFolderId] = useState<string | null>(
    saved ? (saved.featureFolder?.id ?? SAME_FOLDER) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));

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
  usePickRejection([spaces, folders], onChanged);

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
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "wrike",
    ready,
    draftKey,
    loadError,
    createLabel: "Send reports to Wrike",
    testLinkText: "see the task in Wrike",
    testLinkSuffix: ". It's safe to delete.",
  });

  function save() {
    if (!ready) return;
    const config: DestinationInputs["wrike"] = {
      spaceId: space,
      folderId: folder,
      ...(featureFolder !== SAME_FOLDER && featureFolder !== folder && { featureFolderId: featureFolder }),
      syncStatus,
    };
    // Every new report is sent once saved: there's no paused state here.
    saveDestination(config);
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
        <Checkbox
          checked={syncStatus}
          onChange={setSyncStatus}
          disabled={busy}
          description={
            syncStatus && webhookMissing
              ? "Wrike didn't let Tellfix add the webhook that tells it when a task moves to a Completed or Cancelled status, or back, so that side doesn't sync yet. Save again to retry."
              : syncStatus
                ? "Tellfix adds a webhook to each folder, so Wrike tells it when a task moves to a Completed or Cancelled status, or back."
                : "Tasks and reports stay as they are on each side."
          }
          descriptionClassName={syncStatus && webhookMissing ? "mt-2 text-xs text-error" : "mt-2 text-xs text-muted"}
        >
          Mark tasks and reports done, and not done, on both sides
        </Checkbox>
      </div>

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}
