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
  parseLabels,
  shortcutDoneState,
  shortcutStartState,
  shortcutTeamsFor,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useLoaded } from "../lib/use-loaded";
import { CopyButton } from "./CopyButton";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationHeading,
  DestinationSettingsFooter,
} from "./DestinationControls";
import { ShortcutMark } from "./ProviderMark";
import { TokenDestinationCard } from "./TokenDestinationCard";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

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
  return (
    <TokenDestinationCard
      provider="shortcut"
      icon={<ShortcutMark className="size-4 shrink-0" />}
      name="Shortcut"
      projectId={projectId}
      teamId={teamId}
      teamName={teamName}
      isAvailable={(state) => Boolean(state.shortcut?.available)}
      unavailableMessage="Shortcut isn't set up on this deployment."
      reauthMessage={(label) =>
        `Shortcut rejected the token for ${label}: it was revoked, or its member left the workspace. Reports aren't being sent. Paste a new one; the settings below stay as they are.`
      }
      renderTokenForm={({ connection, onConnected, onBusyChange }) => (
        <TokenForm teamId={teamId} replaces={connection?.id} onConnected={onConnected} onBusyChange={onBusyChange} />
      )}
      renderSettings={(props) => (
        <StorySettings projectId={projectId} projectName={projectName} teamName={teamName} {...props} />
      )}
    />
  );
}

function TokenForm({
  teamId,
  replaces,
  onConnected,
  onBusyChange,
}: {
  teamId: string;
  /** The connection a new token is for, when there is one. */
  replaces: string | undefined;
  onConnected: () => void;
  /** Told while a token is being checked, so the card can hold its Cancel. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const reconnecting = replaces !== undefined;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await api.connectShortcut(teamId, token, replaces);
      onConnected();
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
      onBusyChange?.(false);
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
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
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

  if (workflows.error) return <StatusBanner className="text-xs">{workflows.error}</StatusBanner>;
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
      <DestinationHeading>Where stories go</DestinationHeading>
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
              className={`rounded-md border border-interactive px-2 py-0.5 text-xs focus-ring ${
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

      <DestinationSettingsFooter
        saved={Boolean(destination)}
        ready={ready}
        busy={busy}
        pending={pending}
        createLabel="Send reports to Shortcut"
        onTest={() =>
          void run("test", async () => {
            setSent(null);
            const story = await api.testDestination(projectId, "shortcut");
            setSent({ ...story, draft: draftKey });
          })
        }
        confirmingStop={confirmingStop}
        stopMessage={stopSendingConfirmationText({ projectName, teamName, provider: "shortcut" })}
        onRequestStop={onRequestStop}
        onConfirmStop={() =>
          void run("stop", async () => {
            setSent(null);
            await api.deleteDestination(projectId, "shortcut");
            onCancelStop();
            onChanged();
          })
        }
        onCancelStop={onCancelStop}
        error={error ?? loadError}
        sent={sent}
        draftKey={draftKey}
        testLinkText={sent ? `story ${sent.externalId}` : ""}
      />
    </form>
  );
}

/** How Shortcut tells Tellfix a story moved: the webhook Tellfix added, or
 *  the one a workspace admin has to add by hand. */
function WebhookNote({ setup, error }: { setup: ShortcutWebhookSetup | null; error: string | null }) {
  if (error) return <StatusBanner className="mt-2 text-xs">{error}</StatusBanner>;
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
        <span className="min-w-0 flex-1 truncate text-default" title={setup.url}>
          {setup.url}
        </span>
        <CopyButton text={setup.url} />
      </div>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0">Secret</span>
        <span className="min-w-0 flex-1 truncate text-default" title={setup.secret}>
          {setup.secret}
        </span>
        <CopyButton text={setup.secret} />
      </div>
    </div>
  );
}
