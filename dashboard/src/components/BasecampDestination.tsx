import { useCallback, useState } from "react";
import type { DestinationInputs } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  BASECAMP_INSTALL_NOTICE,
  basecampFeatureTodolist,
  basecampInstallResult,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { usePick, usePickRejection } from "../lib/use-pick";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { BasecampMark } from "./ProviderMark";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

/** No list picked for feature requests: they go where bugs go. */
const SAME_LIST = "";

/** Settings → Destinations → Basecamp: approve our app on 37signals'
 *  Launchpad, then pick the account and project reports become to-dos in,
 *  the to-do list bugs go to, and optionally another for feature requests.
 *  Saved means every new report is sent. */
export function BasecampDestination({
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
      provider="basecamp"
      projectId={projectId}
      projectName={projectName}
      teamId={teamId}
      teamName={teamName}
      result={basecampInstallResult}
      start={api.startBasecampInstall}
      resolveNotice={(notice) => BASECAMP_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.basecamp?.available)}
      unavailableText="Basecamp isn't set up on this deployment."
      emptyIcon={<BasecampMark className="size-4 shrink-0" />}
      emptyText="Basecamp: file every report as a to-do in a project."
      buttonIcon={<BasecampMark className="size-4" />}
      connectLabel="Connect Basecamp"
      headerIcon={<BasecampMark className="size-4 shrink-0" />}
      selectLabel="Basecamp sign-in"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      reauthMessage={(label) =>
        `Basecamp no longer accepts Tellfix for ${label}: its access was revoked or has lapsed. Reports aren't being sent. Connect Basecamp again; the project and to-do lists you picked stay as they are.`
      }
      reauthLabel="Reconnect Basecamp"
      renderSettings={(props) => <TodoSettings {...props} />}
    />
  );
}

function TodoSettings(props: OAuthSettingsRenderProps<"basecamp">) {
  const { connectionId: conn, destination, onChanged } = props;
  const saved = destination?.config;
  const [accountId, setAccountId] = useState(saved?.account.id ?? "");
  const [basecampProjectId, setBasecampProjectId] = useState(saved?.project.id ?? "");
  const [todolistId, setTodolistId] = useState(saved?.todolist.id ?? "");
  // Null until someone picks: then the saved one, else a list for feature requests.
  const [featureTodolistId, setFeatureTodolistId] = useState<string | null>(
    saved ? (saved.featureTodolist?.id ?? SAME_LIST) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));

  const accounts = usePick(useCallback(() => api.basecampAccounts(conn), [conn]));
  // The account picked, while the sign-in still reaches it; only one account:
  // nothing to choose.
  const account = accounts.data?.some((a) => a.id === accountId)
    ? accountId
    : accounts.data?.length === 1
      ? (accounts.data[0]?.id ?? "")
      : "";
  const projects = usePick(
    useCallback(() => api.basecampProjects(conn, account), [conn, account]),
    !!account,
  );
  // The saved project and lists stay pickable even past the pages the lists read.
  const projectList = withSaved(projects.data, saved && saved.account.id === account ? [saved.project] : []);
  const project = projectList?.some((p) => p.id === basecampProjectId) ? basecampProjectId : "";
  const lists = usePick(
    useCallback(() => api.basecampTodolists(conn, account, project), [conn, account, project]),
    !!project,
  );

  // Basecamp turned the token down just now: the card has more to say about
  // that than these lists do.
  usePickRejection([accounts, projects, lists], onChanged);

  const savedLists =
    saved && saved.account.id === account && saved.project.id === project
      ? [saved.todolist, ...(saved.featureTodolist ? [saved.featureTodolist] : [])]
      : [];
  const options = withSaved(lists.data, savedLists) ?? [];
  const todolist = options.some((l) => l.id === todolistId) ? todolistId : "";
  const featureTodolist =
    featureTodolistId === null
      ? (basecampFeatureTodolist(options.filter((l) => l.id !== todolist))?.id ?? SAME_LIST)
      : options.some((l) => l.id === featureTodolistId)
        ? featureTodolistId
        : SAME_LIST;
  const ready = !!(account && project && todolist);
  const draftKey = JSON.stringify([account, project, todolist, featureTodolist, syncStatus]);
  const loadError = accounts.error ?? projects.error ?? lists.error;
  // Saved to sync, but Basecamp wouldn't add the webhook that says when a to-do changes.
  const webhookMissing = !!destination && syncsStatus(saved) && !saved?.webhook;
  const {
    busy,
    save: saveDestination,
    footerProps,
  } = useDestinationSettings({
    ...props,
    provider: "basecamp",
    ready,
    draftKey,
    loadError,
    createLabel: "Send reports to Basecamp",
    testLinkText: "see the to-do in Basecamp",
    testLinkSuffix: ". It's safe to delete.",
  });

  function save() {
    if (!ready) return;
    const config: DestinationInputs["basecamp"] = {
      accountId: account,
      projectId: project,
      todolistId: todolist,
      ...(featureTodolist !== SAME_LIST && featureTodolist !== todolist && { featureTodolistId: featureTodolist }),
      syncStatus,
    };
    // Every new report is sent once saved: there's no paused state here.
    saveDestination(config);
  }

  if (accounts.error) return <StatusBanner className="text-xs">{accounts.error}</StatusBanner>;
  if (!accounts.data) return <Loading />;
  if (accounts.data.length === 0) {
    return (
      <p className="text-sm text-muted">
        This sign-in has no Basecamp 4 account. Basecamp 2 and Classic aren't supported.
      </p>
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
          Account
          <Select
            aria-label="Account"
            value={account}
            disabled={busy}
            className={selectClass}
            placeholder="Choose an account…"
            options={accounts.data.map((a) => ({ value: a.id, label: a.name }))}
            onValueChange={(id) => {
              setAccountId(id);
              setBasecampProjectId("");
              setTodolistId("");
              setFeatureTodolistId(null);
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
              account
                ? projects.data?.length === 0
                  ? "No project here has To-dos"
                  : "Choose a project…"
                : "Pick an account first"
            }
            options={(projectList ?? []).map((p) => ({ value: p.id, label: p.name }))}
            onValueChange={(id) => {
              setBasecampProjectId(id);
              setTodolistId("");
              setFeatureTodolistId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Bugs go to
          <Select
            aria-label="Bugs go to"
            value={todolist}
            disabled={busy || !lists.data}
            className={selectClass}
            placeholder={
              project
                ? lists.data?.length === 0
                  ? "Add a to-do list in Basecamp first"
                  : "Choose a to-do list…"
                : "Pick a project first"
            }
            options={options.map((l) => ({ value: l.id, label: l.name }))}
            onValueChange={setTodolistId}
          />
        </label>
        <label className="block text-xs text-muted">
          Feature requests go to
          <Select
            aria-label="Feature requests go to"
            value={featureTodolist}
            disabled={busy || !lists.data}
            className={selectClass}
            options={[
              { value: SAME_LIST, label: "Where bugs go" },
              ...options.map((l) => ({ value: l.id, label: l.name })),
            ]}
            onValueChange={setFeatureTodolistId}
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
              ? "Basecamp didn't let Tellfix add the webhook that tells it when a to-do is completed or uncompleted, so that side doesn't sync yet. Save again to retry."
              : syncStatus
                ? "Tellfix adds a webhook to the project, so Basecamp tells it when a to-do is completed or uncompleted."
                : "To-dos and reports stay as they are on each side."
          }
          descriptionClassName={syncStatus && webhookMissing ? "mt-2 text-xs text-error" : "mt-2 text-xs text-muted"}
        >
          Mark to-dos and reports done, and not done, on both sides
        </Checkbox>
      </div>

      <DestinationSettingsFooter {...footerProps} />
    </form>
  );
}

/** A loaded list with the saved picks it doesn't hold put first; one still
 *  loading (null) stays so. */
function withSaved<T extends { id: string }>(list: T[] | null, savedPicks: T[]): T[] | null {
  if (!list) return list;
  const missing = savedPicks.filter(
    (p, i) => !list.some((l) => l.id === p.id) && savedPicks.findIndex((q) => q.id === p.id) === i,
  );
  return missing.length > 0 ? [...missing, ...list] : list;
}
