import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import { ASANA_INSTALL_NOTICE, asanaFeatureSection, asanaInstallResult, syncsStatus } from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { AsanaMark } from "./ProviderMark";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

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
  return (
    <OAuthDestinationCard
      provider="asana"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={asanaInstallResult}
      start={api.startAsanaInstall}
      resolveNotice={(notice) => ASANA_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.asana?.available)}
      unavailableText="Asana isn't set up on this deployment."
      emptyIcon={<AsanaMark className="size-4 shrink-0" />}
      emptyText="Asana: file every report as a task in a project."
      buttonIcon={<AsanaMark className="size-4" />}
      connectLabel="Connect Asana"
      headerIcon={<AsanaMark className="size-4 shrink-0" />}
      selectLabel="Asana account"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Asana no longer accepts Tellfix for ${label}: its access was revoked or has lapsed. Reports aren't being sent. Connect Asana again; the project and sections you picked stay as they are.`
      }
      reauthLabel="Reconnect Asana"
      renderSettings={(props) => <TaskSettings {...props} />}
    />
  );
}

function TaskSettings(props: OAuthSettingsRenderProps<"asana">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [workspaceId, setWorkspaceId] = useState(saved?.workspace.id ?? "");
  const [asanaProjectId, setAsanaProjectId] = useState(saved?.project.id ?? "");
  const [sectionId, setSectionId] = useState(saved?.section?.id ?? NO_SECTION);
  // Null until someone picks: then the saved one, else a section for feature requests.
  const [featureSectionId, setFeatureSectionId] = useState<string | null>(
    saved ? (saved.featureSection?.id ?? NO_SECTION) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));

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
  usePickRejection([workspaces, projects, sections], onChanged);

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
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "asana",
    ready,
    draftKey,
    loadError,
    createLabel: "Send reports to Asana",
    testLinkText: "see the task in Asana",
    testLinkSuffix: ". It's safe to delete.",
  });

  function save() {
    if (!ready) return;
    const config: DestinationInputs["asana"] = {
      workspaceId: workspace,
      projectId: project,
      ...(section !== NO_SECTION && { sectionId: section }),
      ...(featureSection !== NO_SECTION && { featureSectionId: featureSection }),
      syncStatus,
    };
    // Every new report is sent once saved: there's no paused state here.
    saveDestination(config);
  }

  if (workspaces.error) return <StatusBanner className="text-xs">{workspaces.error}</StatusBanner>;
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
        <Checkbox
          checked={syncStatus}
          onChange={setSyncStatus}
          disabled={busy}
          description={
            syncStatus && webhookMissing
              ? "Asana didn't let Tellfix add the webhook that tells it when a task is marked complete or incomplete, so that side doesn't sync yet. Save again to retry."
              : syncStatus
                ? "Tellfix adds a webhook to the project, so Asana tells it when a task is marked complete or incomplete."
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
