import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  INTERCOM_INSTALL_NOTICE,
  disconnectConfirmationText,
  intercomInstallResult,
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
import { IntercomMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";
import { StatusBanner } from "./ui/status-banner";

const selectClass = `${DESTINATION_SELECT_CLASS} mt-1`;

type IntercomDestinationRecord = Extract<ProjectDestination, { provider: "intercom" }>;

/** No team: conversations land unassigned. */
const NO_TEAM = "";

/** Settings → Destinations → Intercom: install our app in a workspace, then
 *  pick the team inbox new conversations go to. Saved means every new report
 *  becomes a conversation. */
export function IntercomDestination({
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
    provider: "intercom",
    projectId,
    teamId,
    result: intercomInstallResult,
    start: api.startIntercomInstall,
  });
  const said = notice && INTERCOM_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && (
        <StatusBanner variant={said.error ? "error" : "status"} className="mb-3 text-xs">
          {said.text}
        </StatusBanner>
      )}
      {error ? (
        <StatusBanner className="text-xs">{error}</StatusBanner>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.intercom?.available ? (
        <p className="text-sm text-muted">Intercom isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <IntercomMark className="size-4 shrink-0" /> Intercom: file every report as a conversation in your inbox.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <IntercomMark className="size-4" /> {connecting ? "Connecting…" : "Connect Intercom"}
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
      {connectError && <StatusBanner className="mt-3 text-xs">{connectError}</StatusBanner>}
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
  destination: IntercomDestinationRecord | null;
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
  const reconnect = onConnect;

  return (
    <div className="space-y-3">
      <OAuthConnectionHeader
        icon={<IntercomMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Intercom workspace"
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
        onConnect={reconnect}
        onDisconnect={() => setConfirmAction("disconnect")}
        disconnectArmed={confirmAction === "disconnect"}
      />

      {confirmAction === "disconnect" && connection && (
        <InlineConfirm
          message={disconnectConfirmationText({
            label: connection.label,
            teamName,
            provider: "intercom",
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
            <StatusBanner className="text-sm">
              Intercom no longer accepts Tellfix for {connection.label}: the app was uninstalled. Reports aren't being
              sent. Connect Intercom again; the team you picked stays as it is.
            </StatusBanner>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={reconnect}>
                <IntercomMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Intercom"}
              </Button>
            </div>
          </div>
        ) : (
          <ConversationSettings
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
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </div>
  );
}

function ConversationSettings({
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
  destination: IntercomDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [inboxId, setInboxId] = useState(saved?.team?.id ?? NO_TEAM);
  const [syncStatus, setSyncStatus] = useState(syncsStatus(saved));
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);

  const teams = usePick(useCallback(() => api.intercomTeams(conn), [conn]));
  const onRejected = useEffectEvent(onChanged);
  useEffect(() => {
    if (teams.rejected) onRejected();
  }, [teams.rejected]);

  const inbox = teams.data?.some((t) => t.id === inboxId) ? inboxId : NO_TEAM;
  const draftKey = JSON.stringify([inbox, syncStatus]);
  // Until the teams load, a saved team can't be told from none.
  const ready = !!teams.data;

  function save() {
    if (!ready) return;
    const config: DestinationInputs["intercom"] = { ...(inbox !== NO_TEAM && { teamId: inbox }), syncStatus };
    void run("save", async () => {
      setSent(null);
      await api.saveDestination(projectId, "intercom", { connectionId: conn, config, enabled: true });
      onChanged();
    });
  }

  if (teams.error) return <StatusBanner className="text-xs">{teams.error}</StatusBanner>;
  if (!teams.data) return <Loading />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-1"
    >
      <label className="block text-xs text-muted">
        Assign new conversations to
        <Select
          aria-label="Assign new conversations to"
          value={inbox}
          disabled={busy}
          className={selectClass}
          options={[
            { value: NO_TEAM, label: "Nobody (unassigned)" },
            ...teams.data.map((t) => ({ value: t.id, label: t.name })),
          ]}
          onValueChange={setInboxId}
        />
      </label>
      <p className="pt-1 text-xs text-muted">
        Each conversation starts from a new lead with the sender's name and what they wrote; the page, console errors
        and screenshot follow as an internal note{saved ? ` from ${saved.admin.name}` : ""}. Tellfix can't prove who
        sent a report, so it never files one as a contact you already have, and the lead gets the sender's email (so
        Intercom emails them) only while this project sends reporter emails, under General → Notifications.
      </p>

      <div className="pt-3">
        <Checkbox checked={syncStatus} onChange={setSyncStatus} disabled={busy}>
          Close conversations and resolve reports together, and reopen them together
        </Checkbox>
        <p className="mt-2 text-xs text-muted">
          {syncStatus
            ? "Intercom tells Tellfix when a conversation is closed or reopened, or the customer replies."
            : "Conversations and reports stay where they are on each side."}
        </p>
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
                  const conversation = await api.testDestination(projectId, "intercom");
                  setSent({ url: conversation.url, draft: draftKey });
                })
              }
            />
          </>
        )}
        <Button type="submit" variant="outline" size="sm" disabled={busy || !ready}>
          {pending === "save" ? "Saving…" : destination ? "Save" : "Send reports to Intercom"}
        </Button>
      </div>
      {confirmingStop && destination && (
        <div className="pt-2">
          <InlineConfirm
            message={stopSendingConfirmationText({ projectName, teamName, provider: "intercom" })}
            confirmLabel="Stop sending"
            busyLabel="Stopping…"
            busy={pending === "stop"}
            onConfirm={() =>
              void run("stop", async () => {
                setSent(null);
                await api.deleteDestination(projectId, "intercom");
                onCancelStop();
                onChanged();
              })
            }
            onCancel={onCancelStop}
          />
        </div>
      )}
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report created:"
        linkText="see the conversation in Intercom"
        suffix=". It's safe to close."
      />
    </form>
  );
}
