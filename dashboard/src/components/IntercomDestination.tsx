import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { DestinationInputs, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import {
  INTERCOM_INSTALL_NOTICE,
  intercomInstallResult,
  stopSendingConfirmationText,
  syncsStatus,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { usePick } from "../lib/use-pick";
import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  InlineConfirm,
  SendTest,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { OAuthDestinationCard } from "./OAuthDestinationCard";
import { IntercomMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Select } from "./ui/select";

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
  return (
    <OAuthDestinationCard
      provider="intercom"
      projectId={projectId}
      teamId={teamId}
      teamName={teamName}
      result={intercomInstallResult}
      start={api.startIntercomInstall}
      resolveNotice={(notice) => INTERCOM_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.intercom?.available)}
      unavailableText="Intercom isn't set up on this deployment."
      emptyIcon={<IntercomMark className="size-4 shrink-0" />}
      emptyText="Intercom: file every report as a conversation in your inbox."
      buttonIcon={<IntercomMark className="size-4" />}
      connectLabel="Connect Intercom"
      headerIcon={<IntercomMark className="size-4 shrink-0" />}
      selectLabel="Intercom workspace"
      addLabel="Add account"
      showAdd={false}
      showStatusBadge
      renderReauth={({ connection, busy, connecting, onConnect }) => (
        <div className="space-y-3">
          <p className="text-sm text-error">
            Intercom no longer accepts Tellfix for {connection.label}: the app was uninstalled. Reports aren't being
            sent. Connect Intercom again; the team you picked stays as it is.
          </p>
          <div className="flex justify-end">
            <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
              <IntercomMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Intercom"}
            </Button>
          </div>
        </div>
      )}
      renderSettings={({
        connectionId,
        destination,
        pending,
        setPending,
        confirmingStop,
        onRequestStop,
        onCancelStop,
        onChanged,
      }) => (
        <ConversationSettings
          key={connectionId}
          projectId={projectId}
          projectName={projectName}
          teamName={teamName}
          connectionId={connectionId}
          destination={destination}
          pending={pending}
          setPending={setPending}
          confirmingStop={confirmingStop}
          onRequestStop={onRequestStop}
          onCancelStop={onCancelStop}
          onChanged={onChanged}
        />
      )}
    />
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

  if (teams.error) return <p className="text-xs text-error">{teams.error}</p>;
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
      {error && <p className="text-xs text-error">{error}</p>}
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
