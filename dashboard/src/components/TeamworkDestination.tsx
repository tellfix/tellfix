import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  syncsStatus,
  TEAMWORK_INSTALL_NOTICE,
  teamworkFeatureTasklist,
  teamworkInstallResult,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { TeamworkMark } from "./ProviderMark";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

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
  return (
    <OAuthDestinationCard
      provider="teamwork"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={teamworkInstallResult}
      start={api.startTeamworkInstall}
      resolveNotice={(notice) => TEAMWORK_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.teamwork?.available)}
      unavailableText="Teamwork isn't set up on this deployment."
      emptyIcon={<TeamworkMark className="size-4 shrink-0" />}
      emptyText="Teamwork: file every report as a task in a task list."
      buttonIcon={<TeamworkMark className="size-4" />}
      connectLabel="Connect Teamwork"
      headerIcon={<TeamworkMark className="size-4 shrink-0" />}
      selectLabel="Teamwork sign-in"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Teamwork no longer accepts Tellfix for ${label}: its access was revoked or has lapsed. Reports aren't being sent. Connect Teamwork again; the project and task lists you picked stay as they are.`
      }
      reauthLabel="Reconnect Teamwork"
      renderSettings={(props) => <TaskSettings {...props} />}
    />
  );
}

function TaskSettings(props: OAuthSettingsRenderProps<"teamwork">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [twProjectId, setTwProjectId] = useState(saved?.project.id ?? "");
  const [tasklistId, setTasklistId] = useState(saved?.tasklist.id ?? "");
  // Null until someone picks: then the saved one, else a list for feature requests.
  const [featureTasklistId, setFeatureTasklistId] = useState<string | null>(
    saved ? (saved.featureTasklist?.id ?? SAME_LIST) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));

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
  usePickRejection([projects, tasklists], onChanged);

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
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "teamwork",
    ready,
    draftKey,
    loadError,
    createLabel: "Send reports to Teamwork",
    testLinkText: "see the task in Teamwork",
    testLinkSuffix: ". It's safe to delete.",
  });

  function save() {
    if (!ready) return;
    const config: DestinationInputs["teamwork"] = {
      projectId: project,
      tasklistId: tasklist,
      ...(featureTasklist !== SAME_LIST && featureTasklist !== tasklist && { featureTasklistId: featureTasklist }),
      syncStatus,
    };
    // Every new report is sent once saved: there's no paused state here.
    saveDestination(config);
  }

  if (projects.error) return <StatusBanner className="text-xs">{projects.error}</StatusBanner>;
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
        <Checkbox
          checked={syncStatus}
          onChange={setSyncStatus}
          disabled={busy}
          description={
            syncStatus && webhookMissing
              ? "Teamwork didn't let Tellfix add the webhooks that tell it when a task is completed or reopened, so that side doesn't sync yet (Teamwork webhooks need a paid plan). Save again to retry."
              : syncStatus
                ? "Tellfix adds webhooks to the project, so Teamwork tells it when a task is completed or reopened. Teamwork webhooks need a paid plan."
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
