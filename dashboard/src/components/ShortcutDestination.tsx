import { useCallback, useMemo, useState } from "react";
import type {
  DestinationInputs,
  IntegrationConnection,
  ProjectDestination,
  ShortcutWebhookSetup,
  ShortcutWorkflow,
} from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import {
  disconnectConfirmationText,
  parseLabels,
  shortcutDoneState,
  shortcutStartState,
  shortcutTeamsFor,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useDestinationData } from "../lib/use-destination-data";
import { useLoaded } from "../lib/use-loaded";
import { CopyButton } from "./CopyButton";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  DisconnectButton,
  InlineConfirm,
  SendTest,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { ShortcutMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

type ShortcutDestinationRecord = Extract<ProjectDestination, { provider: "shortcut" }>;

/** Labels in Shortcut offered as a click, past which the rest are typed. */
const LABEL_SUGGESTIONS = 12;

/** Settings → Destinations → Shortcut: connect with an API token, then pick
 *  the workflow states stories start and finish in. Saved means every new
 *  report is filed as a story. */
export function ShortcutDestination({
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
  const { data, error, reload } = useDestinationData(teamId, projectId);
  const [changingToken, setChangingToken] = useState(false);
  // One action for the whole card: a disconnect and a save or test below must
  // not run at once.
  const { busy, pending, setPending, error: disconnectError, run } = useDestinationAction();
  const [confirmAction, setConfirmAction] = useState<"disconnect" | "stop" | null>(null);

  const destination = data?.destinations.find((d): d is ShortcutDestinationRecord => d.provider === "shortcut") ?? null;
  const connections = data?.state.connections.filter((c) => c.provider === "shortcut") ?? [];
  const connection = connections.find((c) => c.id === destination?.connectionId) ?? connections[0];

  const onConnected = () => {
    setChangingToken(false);
    reload();
  };

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShortcutMark className="size-4 shrink-0" />
          <span className="text-sm text-emphasis">Shortcut</span>
          <DestinationStatusBadge
            errorLabel={connection?.status === "needs_reauth" ? "Needs a new token" : null}
            active={Boolean(destination)}
          />
        </div>
        {connection && (
          <div className="flex items-center gap-1">
            <span className="mr-1 text-xs text-muted">{connection.label} · token</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirmAction(null);
                setChangingToken((v) => !v);
              }}
            >
              {changingToken ? "Cancel" : "Change token"}
            </Button>
            <DisconnectButton
              disabled={busy}
              armed={confirmAction === "disconnect"}
              onDisconnect={() => {
                setChangingToken(false);
                setConfirmAction("disconnect");
              }}
            />
          </div>
        )}
      </div>

      {confirmAction === "disconnect" && connection && (
        <div className="mt-3">
          <InlineConfirm
            message={disconnectConfirmationText({
              label: connection.label,
              teamName,
              provider: "shortcut",
              usedByProjects: connection.usedByProjects,
            })}
            confirmLabel="Disconnect from team"
            busyLabel="Disconnecting…"
            busy={pending === "disconnect"}
            onConfirm={() =>
              void run("disconnect", async () => {
                await api.deleteConnection(connection.id);
                setConfirmAction(null);
                setChangingToken(false);
                reload();
              })
            }
            onCancel={() => setConfirmAction(null)}
          />
        </div>
      )}

      {disconnectError && <p className="mt-2 text-xs text-error">{disconnectError}</p>}

      <div
        className={`mt-3 ${confirmAction === "disconnect" ? "pointer-events-none select-none opacity-40" : ""}`}
        aria-hidden={confirmAction === "disconnect" || undefined}
      >
        {error ? (
          <p className="text-xs text-error">{error}</p>
        ) : !data ? (
          <Loading />
        ) : !data.state.shortcut?.available ? (
          <p className="text-sm text-muted">Shortcut isn't set up on this deployment.</p>
        ) : !connection || changingToken ? (
          <TokenForm teamId={teamId} replaces={connection?.id} onConnected={onConnected} />
        ) : connection.status === "needs_reauth" ? (
          <>
            <p className="text-sm text-error">
              Shortcut rejected the token for {connection.label}: it was revoked, or its member left the workspace.
              Reports aren't being sent. Paste a new one; the settings below stay as they are.
            </p>
            <TokenForm teamId={teamId} replaces={connection.id} onConnected={onConnected} />
          </>
        ) : (
          <StorySettings
            key={`${connection.id}:${destination?.id ?? "new"}`}
            projectId={projectId}
            projectName={projectName}
            teamName={teamName}
            connection={connection}
            destination={destination}
            pending={pending}
            setPending={setPending}
            confirmingStop={confirmAction === "stop"}
            onRequestStop={() => setConfirmAction("stop")}
            onCancelStop={() => setConfirmAction(null)}
            onChanged={reload}
          />
        )}
      </div>
    </div>
  );
}

function TokenForm({
  teamId,
  replaces,
  onConnected,
}: {
  teamId: string;
  /** The connection a new token is for, when there is one. */
  replaces: string | undefined;
  onConnected: () => void;
}) {
  const reconnecting = replaces !== undefined;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.connectShortcut(teamId, token, replaces);
      onConnected();
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void connect(e)} className="space-y-3">
      <p className="text-sm text-muted">
        Paste an API token from Shortcut (<span className="text-default">Settings → API Tokens</span>). Stories are
        created as the token's member, so a shared account's token keeps working when people leave. A workspace admin's
        token also lets Tellfix add the webhook that brings status changes back. The token is stored encrypted and never
        shown again.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block min-w-0 flex-1 text-xs text-muted">
          API token
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            disabled={busy}
            className="mt-1"
          />
        </label>
        <Button type="submit" variant="outline" size="sm" disabled={busy || !token.trim()}>
          {busy ? "Checking…" : reconnecting ? "Reconnect" : "Connect"}
        </Button>
      </div>
      {error && <p className="text-xs text-error">{error}</p>}
    </form>
  );
}

function StorySettings({
  projectId,
  projectName,
  teamName,
  connection,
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
  connection: IntegrationConnection;
  destination: ShortcutDestinationRecord | null;
  /** The card's: shared with its Change token and Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const conn = connection.id;
  const [workflowId, setWorkflowId] = useState<number | null>(saved?.workflow.id ?? null);
  const [stateId, setStateId] = useState<number | null>(saved?.state.id ?? null);
  const [doneStateId, setDoneStateId] = useState<number | null>(saved?.doneState.id ?? null);
  const [groupId, setGroupId] = useState(saved?.group?.id ?? "");
  const [labels, setLabels] = useState((saved?.labels ?? ["tellfix"]).join(", "));
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "created" no longer describes what Save would do.
  const [sent, setSent] = useState<{ externalId: string; url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([workflowId, stateId, doneStateId, groupId, labels, syncStatus]);

  const workflows = useLoaded(useCallback(() => api.shortcutWorkflows(conn), [conn]));
  const groups = useLoaded(useCallback(() => api.shortcutGroups(conn), [conn]));
  const known = useLoaded(useCallback(() => api.shortcutLabels(conn), [conn]));
  const webhook = useLoaded(useCallback(() => api.shortcutWebhook(conn), [conn]));

  // Only one workflow: nothing to choose.
  const only = workflows.data?.length === 1 ? workflows.data[0] : undefined;
  const workflow: ShortcutWorkflow | undefined =
    workflows.data?.find((w) => w.id === workflowId) ?? (workflowId === null ? only : undefined);
  const startStates = workflow?.states.filter((s) => s.type !== "done") ?? [];
  const doneStates = workflow?.states.filter((s) => s.type === "done") ?? [];
  const start = startStates.find((s) => s.id === stateId) ?? (workflow && shortcutStartState(workflow));
  const done = doneStates.find((s) => s.id === doneStateId) ?? (workflow && shortcutDoneState(workflow));
  const teams = useMemo(
    () => (workflow && groups.data ? shortcutTeamsFor(groups.data, workflow.id) : []),
    [workflow, groups.data],
  );
  const picked = parseLabels(labels);
  const ready = !!(workflow && start && done);
  const loadError = workflows.error ?? groups.error;

  function save() {
    if (!workflow || !start || !done) return;
    const config: DestinationInputs["shortcut"] = {
      workflowId: workflow.id,
      stateId: start.id,
      doneStateId: done.id,
      // A team that doesn't use this workflow is dropped rather than sent.
      ...(groupId && teams.some((t) => t.id === groupId) && { groupId }),
      labels: picked,
      syncStatus,
    };
    void run("save", async () => {
      setSent(null);
      // Every new report is sent once saved: there's no paused state here.
      await api.saveDestination(projectId, "shortcut", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  function toggleLabel(name: string) {
    setLabels((current) => {
      const list = parseLabels(current);
      return (list.includes(name) ? list.filter((l) => l !== name) : [...list, name]).join(", ");
    });
  }

  if (workflows.error) return <p className="text-xs text-error">{workflows.error}</p>;
  if (!workflows.data) return <Loading />;
  if (workflows.data.length === 0) {
    return <p className="text-sm text-muted">This workspace has no workflows. Add one in Shortcut, then come back.</p>;
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <Heading>Where stories go</Heading>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Workflow
          <Select
            aria-label="Workflow"
            value={workflow ? String(workflow.id) : ""}
            disabled={busy}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder="Choose a workflow…"
            options={workflows.data.map((w) => ({ value: String(w.id), label: w.name }))}
            onValueChange={(id) => {
              setWorkflowId(Number(id));
              setStateId(null);
              setDoneStateId(null);
            }}
          />
        </label>
        <label className="block text-xs text-muted">
          Team <span className="text-muted">(optional)</span>
          <Select
            aria-label="Team"
            value={teams.some((t) => t.id === groupId) ? groupId : ""}
            disabled={busy || !groups.data || !workflow}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            options={[{ value: "", label: "No team" }, ...teams.map((t) => ({ value: t.id, label: t.name }))]}
            onValueChange={setGroupId}
          />
        </label>
        <label className="block text-xs text-muted">
          New stories start in
          <Select
            aria-label="New stories start in"
            value={start ? String(start.id) : ""}
            disabled={busy || !workflow}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder="Pick a workflow first"
            options={startStates.map((s) => ({ value: String(s.id), label: s.name }))}
            onValueChange={(id) => setStateId(Number(id))}
          />
        </label>
        <label className="block text-xs text-muted">
          Resolved reports move to
          <Select
            aria-label="Resolved reports move to"
            value={done ? String(done.id) : ""}
            disabled={busy || !workflow}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder={workflow ? "This workflow has no done state" : "Pick a workflow first"}
            options={doneStates.map((s) => ({ value: String(s.id), label: s.name }))}
            onValueChange={(id) => setDoneStateId(Number(id))}
          />
        </label>
      </div>
      <label className="block pt-2 text-xs text-muted">
        Labels
        <Input value={labels} onChange={(e) => setLabels(e.target.value)} disabled={busy} className="mt-1" />
      </label>
      {known.data && known.data.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1">
          {known.data.slice(0, LABEL_SUGGESTIONS).map((l) => (
            <button
              key={l.id}
              type="button"
              disabled={busy}
              aria-pressed={picked.includes(l.name)}
              onClick={() => toggleLabel(l.name)}
              className={`rounded-md border border-default px-2 py-0.5 text-xs ${
                picked.includes(l.name) ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis"
              }`}
            >
              {l.name}
            </button>
          ))}
        </div>
      )}
      <p className="pt-1 text-xs text-muted">Bugs are filed as bug stories, feature requests as feature stories.</p>

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Move stories and reports to done, and back, on both sides
        </Checkbox>
        {syncStatus && <WebhookNote setup={webhook.data} error={webhook.error} />}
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
                  const story = await api.testDestination(projectId, "shortcut");
                  setSent({ ...story, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Shortcut"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "shortcut" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "shortcut");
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
        linkText={sent ? `story ${sent.externalId}` : ""}
        suffix=". It's safe to close."
      />
    </form>
  );
}

/** How Shortcut tells Tellfix a story moved: the webhook Tellfix added, or
 *  the one a workspace admin has to add by hand. */
function WebhookNote({ setup, error }: { setup: ShortcutWebhookSetup | null; error: string | null }) {
  if (error) return <p className="mt-2 text-xs text-error">{error}</p>;
  if (!setup) return null;
  if (setup.registered) {
    return (
      <p className="mt-2 text-xs text-muted">
        Shortcut tells Tellfix when a story moves: the webhook was added with your token.
      </p>
    );
  }
  return (
    <div className="mt-2 space-y-2 text-xs text-muted">
      <p>
        Your token can't add webhooks, so Shortcut doesn't tell Tellfix yet when a story moves. A workspace admin adds
        one in Shortcut under <span className="text-default">Settings → Integrations → Webhooks</span>, with this URL
        and secret. Or reconnect with an admin's token.
      </p>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">Webhook URL</span>
        <span className="min-w-0 flex-1 truncate text-default">{setup.url}</span>
        <CopyButton text={setup.url} />
      </div>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">Secret</span>
        <span className="min-w-0 flex-1 truncate text-default">{setup.secret}</span>
        <CopyButton text={setup.secret} />
      </div>
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <div className="pt-3 pb-1 text-xs font-bold text-default">{children}</div>;
}
