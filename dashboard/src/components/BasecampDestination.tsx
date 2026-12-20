import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  BASECAMP_INSTALL_NOTICE,
  basecampFeatureTodolist,
  basecampInstallResult,
  disconnectConfirmationText,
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
import { BasecampMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type BasecampDestinationRecord = Extract<ProjectDestination, { provider: "basecamp" }>;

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
  const { notice, loaded, error, connecting, connectError, connect, changed } = useInstallCard({
    provider: "basecamp",
    projectId,
    teamId,
    result: basecampInstallResult,
    start: api.startBasecampInstall,
  });
  const said = notice && BASECAMP_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.basecamp?.available ? (
        <p className="text-sm text-muted">Basecamp isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <BasecampMark className="size-4 shrink-0" /> Basecamp: file every report as a to-do in a project.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <BasecampMark className="size-4" /> {connecting ? "Connecting…" : "Connect Basecamp"}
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
  destination: BasecampDestinationRecord | null;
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
        icon={<BasecampMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Basecamp sign-in"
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
            provider: "basecamp",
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
              Basecamp no longer accepts Tellfix for {connection.label}: its access was revoked or has lapsed. Reports
              aren't being sent. Connect Basecamp again; the project and to-do lists you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <BasecampMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Basecamp"}
              </Button>
            </div>
          </div>
        ) : (
          <TodoSettings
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

function TodoSettings({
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
  destination: BasecampDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [accountId, setAccountId] = useState(saved?.account.id ?? "");
  const [basecampProjectId, setBasecampProjectId] = useState(saved?.project.id ?? "");
  const [todolistId, setTodolistId] = useState(saved?.todolist.id ?? "");
  // Null until someone picks: then the saved one, else a list for feature requests.
  const [featureTodolistId, setFeatureTodolistId] = useState<string | null>(
    saved ? (saved.featureTodolist?.id ?? SAME_LIST) : null,
  );
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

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
  const onRejected = useEffectEvent(onChanged);
  const rejected = [accounts, projects, lists].some((l) => l.rejected);
  useEffect(() => {
    if (rejected) onRejected();
  }, [rejected]);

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

  function save() {
    if (!ready) return;
    const config: DestinationInputs["basecamp"] = {
      accountId: account,
      projectId: project,
      todolistId: todolist,
      ...(featureTodolist !== SAME_LIST && featureTodolist !== todolist && { featureTodolistId: featureTodolist }),
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "basecamp", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (accounts.error) return <p className="text-xs text-error">{accounts.error}</p>;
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
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Mark to-dos and reports done, and not done, on both sides
        </Checkbox>
        {syncStatus && webhookMissing ? (
          <p className="mt-2 text-xs text-error">
            Basecamp didn't let Tellfix add the webhook that tells it when a to-do is completed or uncompleted, so that
            side doesn't sync yet. Save again to retry.
          </p>
        ) : (
          <p className="mt-2 text-xs text-muted">
            {syncStatus
              ? "Tellfix adds a webhook to the project, so Basecamp tells it when a to-do is completed or uncompleted."
              : "To-dos and reports stay as they are on each side."}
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
                  const todo = await api.testDestination(projectId, "basecamp");
                  setSent({ url: todo.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Basecamp"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "basecamp" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "basecamp");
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
        linkText="see the to-do in Basecamp"
        suffix=". It's safe to delete."
      />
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
