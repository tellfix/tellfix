import { useCallback, useState } from "react";
import type {
  DestinationInputs,
  JiraIssueConfig,
  JiraIssueType,
  JiraIssueTypeInfo,
  JiraProject,
  JiraRef,
} from "@tellfix/shared";

import { api } from "../lib/api";
import {
  defaultJiraBugType,
  defaultJiraFeatureType,
  JIRA_INSTALL_NOTICE,
  jiraFieldValues,
  jiraInstallResult,
  jiraLabelsHaveSpaces,
  missingJiraFields,
  parseJiraLabels,
  syncsComments,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter, SendToggle } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { JiraMark } from "./ProviderMark";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

/** The project's default priority: no priority is sent. */
const DEFAULT_PRIORITY = "";

/** Settings → Destinations → Jira: approve our app on an Atlassian site, then
 *  pick the project and issue types reports are filed as. */
export function JiraDestination({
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
      provider="jira"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={jiraInstallResult}
      start={api.startJiraInstall}
      resolveNotice={(notice) => JIRA_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.jira?.available)}
      unavailableText="Jira isn't set up on this deployment."
      emptyIcon={<JiraMark className="size-4 shrink-0" />}
      emptyText="Jira: file every report as an issue."
      buttonIcon={<JiraMark className="size-4" />}
      connectLabel="Connect Jira"
      headerIcon={<JiraMark className="size-4 shrink-0" />}
      selectLabel="Jira site"
      addLabel="Add site"
      showStatusBadge
      reauthMessage={(label) =>
        `Jira no longer accepts Tellfix on ${label}: access was revoked, or it went unused for 90 days. Reports aren't being filed. Connect Jira again; the settings you picked stay as they are.`
      }
      reauthLabel="Reconnect Jira"
      renderSettings={(props) => <IssueSettings {...props} />}
    />
  );
}

/** What someone has picked for one kind of report. Unset fields follow the defaults. */
interface KindDraft {
  type?: JiraRef;
  labels: string;
  priority: string;
  fields: Record<string, string>;
}

function draftOf(saved: JiraIssueConfig | undefined, labels: string[]): KindDraft {
  return {
    type: saved?.issueType,
    labels: (saved?.labels ?? labels).join(", "),
    priority: saved?.priority?.id ?? DEFAULT_PRIORITY,
    fields: Object.fromEntries((saved?.fields ?? []).map((f) => [f.id, f.value])),
  };
}

function IssueSettings(props: OAuthSettingsRenderProps<"jira">) {
  const { connectionId: conn, destination, pending, onChanged } = props;
  const busy = pending !== null;
  const saved = destination?.config;
  const [project, setProject] = useState<JiraProject | null>(saved?.project ?? null);
  const [bug, setBug] = useState(() => draftOf(saved?.bug, ["tellfix", "feedback"]));
  const [feature, setFeature] = useState(() => draftOf(saved?.feature, ["tellfix", "feature-request"]));
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const [syncComments, setSyncComments] = useState(syncsComments(saved));
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const draftKey = JSON.stringify([project, bug, feature, syncStatus, syncComments]);

  // Each picker loads from the one before: project, then its types, then each type's fields.
  const jiraProject = project?.id ?? "";
  const projects = usePick(useCallback(() => api.jiraProjects(conn), [conn]));
  const types = usePick(
    useCallback(() => api.jiraIssueTypes(conn, jiraProject), [conn, jiraProject]),
    !!jiraProject,
  );
  const bugType = bug.type ?? (types.data ? defaultJiraBugType(types.data) : undefined);
  const featureType = feature.type ?? (types.data ? defaultJiraFeatureType(types.data) : undefined);
  const bugTypeId = bugType?.id ?? "";
  const featureTypeId = featureType?.id ?? "";
  const bugInfo = usePick(
    useCallback(() => api.jiraIssueType(conn, jiraProject, bugTypeId), [conn, jiraProject, bugTypeId]),
    !!(jiraProject && bugTypeId),
  );
  const featureInfo = usePick(
    useCallback(() => api.jiraIssueType(conn, jiraProject, featureTypeId), [conn, jiraProject, featureTypeId]),
    !!(jiraProject && featureTypeId),
  );

  // Jira turned the token down while loading: the card has more to say about that.
  usePickRejection([projects, types, bugInfo, featureInfo], onChanged);

  const loadError = projects.error ?? types.error ?? bugInfo.error ?? featureInfo.error;
  const complete = (info: JiraIssueTypeInfo | null, draft: KindDraft) =>
    !!info && info.unsupported.length === 0 && missingJiraFields(info.required, draft.fields).length === 0;
  const ready = !!(
    project &&
    bugType &&
    featureType &&
    complete(bugInfo.data, bug) &&
    complete(featureInfo.data, feature)
  );
  const { save: saveDestination, footerProps } = useDestinationSettings({
    ...props,
    provider: "jira",
    ready,
    draftKey,
    enabled,
    loadError,
    leading: (
      <div className="flex flex-col gap-2">
        <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Sync status both ways: done in Jira resolves the report
        </Checkbox>
        <div>
          <Checkbox checked={syncComments} onChange={setSyncComments} disabled={busy}>
            Sync comments both ways
          </Checkbox>
          <p className="mt-0.5 pl-6 text-xs text-muted">
            Public replies sync to Jira and Jira comments appear here; internal comments, edits, and deletions stay on
            the side where they were made.
          </p>
        </div>
      </div>
    ),
    createLabel: project ? `Send reports to ${project.key}` : "Choose a project",
    testLinkText: (externalId) => externalId,
  });

  function save() {
    if (!project || !bugType || !featureType || !bugInfo.data || !featureInfo.data) return;
    const config: DestinationInputs["jira"] = {
      project,
      bug: kindInput(bug, bugType, bugInfo.data),
      feature: kindInput(feature, featureType, featureInfo.data),
      syncStatus,
      syncComments,
    };
    saveDestination(config);
  }

  if (projects.error) return <StatusBanner className="text-xs">{projects.error}</StatusBanner>;
  if (!projects.data) return <Loading />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <label className="block text-xs text-muted sm:w-1/2">
        Project
        <Select
          aria-label="Jira project"
          value={project?.id ?? ""}
          disabled={busy}
          className={selectClass}
          placeholder="Choose a project…"
          options={(project && !projects.data.some((p) => p.id === project.id)
            ? [...projects.data, project]
            : projects.data
          ).map((p) => ({ value: p.id, label: `${p.name} (${p.key})` }))}
          onValueChange={(id) => {
            setProject(projects.data?.find((p) => p.id === id) ?? null);
            setBug((d) => ({ ...d, type: undefined, priority: DEFAULT_PRIORITY, fields: {} }));
            setFeature((d) => ({ ...d, type: undefined, priority: DEFAULT_PRIORITY, fields: {} }));
          }}
        />
      </label>

      <div className="grid gap-x-6 sm:grid-cols-2">
        <KindFields
          heading="Bugs"
          draft={bug}
          onChange={setBug}
          type={bugType}
          types={types.data}
          info={bugInfo.data}
          busy={busy}
        />
        <KindFields
          heading="Feature requests"
          draft={feature}
          onChange={setFeature}
          type={featureType}
          types={types.data}
          info={featureInfo.data}
          busy={busy}
        />
      </div>

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}

/** One kind's draft as the backend takes it. */
function kindInput(draft: KindDraft, type: JiraRef, info: JiraIssueTypeInfo): DestinationInputs["jira"]["bug"] {
  const priority = info.priorities?.find((p) => p.id === draft.priority);
  return {
    issueType: { id: type.id, name: type.name },
    labels: info.labels ? parseJiraLabels(draft.labels) : [],
    ...(priority && { priority }),
    fields: jiraFieldValues(info.required, draft.fields),
  };
}

function KindFields({
  heading,
  draft,
  onChange,
  type,
  types,
  info,
  busy,
}: {
  heading: string;
  draft: KindDraft;
  onChange: (update: (d: KindDraft) => KindDraft) => void;
  type: JiraRef | undefined;
  types: JiraIssueType[] | null;
  info: JiraIssueTypeInfo | null;
  busy: boolean;
}) {
  const set = (patch: Partial<KindDraft>) => onChange((d) => ({ ...d, ...patch }));
  const typeOptions = (types ?? (type ? [type] : [])).map((t) => ({ value: t.id, label: t.name }));
  return (
    <div className="space-y-2">
      <Heading>{heading}</Heading>
      <label className="block text-xs text-muted">
        Issue type
        <Select
          aria-label={`${heading}: issue type`}
          value={type?.id ?? ""}
          disabled={busy || !types}
          className={selectClass}
          placeholder="Pick a project first"
          options={typeOptions}
          onValueChange={(id) => {
            const picked = types?.find((t) => t.id === id);
            if (picked) set({ type: picked, priority: DEFAULT_PRIORITY, fields: {} });
          }}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        {info?.labels !== false && (
          <label className="block text-xs text-muted">
            Labels
            <Input
              value={draft.labels}
              onChange={(e) => set({ labels: e.target.value })}
              disabled={busy}
              className="mt-1"
            />
          </label>
        )}
        {info?.priorities && info.priorities.length > 0 && (
          <label className="block text-xs text-muted">
            Priority
            <Select
              aria-label={`${heading}: priority`}
              value={draft.priority}
              disabled={busy}
              className={selectClass}
              options={[
                { value: DEFAULT_PRIORITY, label: "Project default" },
                ...info.priorities.map((p) => ({ value: p.id, label: p.name })),
              ]}
              onValueChange={(priority) => set({ priority })}
            />
          </label>
        )}
      </div>
      {jiraLabelsHaveSpaces(draft.labels) && (
        <p className="text-xs text-muted">Jira labels can't have spaces: they're saved with dashes instead.</p>
      )}
      {info?.required.map((f) => (
        <label key={f.id} className="block text-xs text-muted">
          {f.name} <span className="text-muted">(required by {type?.name})</span>
          {f.kind === "option" || f.kind === "options" ? (
            <Select
              aria-label={f.name}
              value={draft.fields[f.id] ?? ""}
              disabled={busy}
              className={selectClass}
              placeholder="Choose…"
              options={f.allowedValues.map((v) => ({ value: v.id, label: v.name }))}
              onValueChange={(v) => set({ fields: { ...draft.fields, [f.id]: v } })}
            />
          ) : (
            <Input
              inputMode={f.kind === "number" ? "decimal" : undefined}
              value={draft.fields[f.id] ?? ""}
              onChange={(e) => set({ fields: { ...draft.fields, [f.id]: e.target.value } })}
              disabled={busy}
              className="mt-1"
            />
          )}
        </label>
      ))}
      {info && info.unsupported.length > 0 && (
        <p className="text-sm text-error">
          {type?.name} needs {info.unsupported.map((f) => f.name).join(", ")}, which Tellfix can't fill. Pick another
          type, or give {info.unsupported.length === 1 ? "that field" : "those fields"} a default in Jira.
        </p>
      )}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <div className="pt-3 pb-1 text-xs font-bold text-default">{children}</div>;
}
