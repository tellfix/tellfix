import { useEffect, useEffectEvent, useState } from "react";
import type { IntegrationConnection, ProjectDestination, SlackChannel } from "@tellfix/shared";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import {
  disconnectConfirmationText,
  pickConnectionId,
  SLACK_INSTALL_NOTICE,
  slackChannelOptions,
  slackInstallResult,
  stopSendingConfirmationText,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import { useInstallCard } from "../lib/use-install-card";
import {
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  InlineConfirm,
  OAuthConnectionHeader,
  SendTest,
  SendToggle,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { SlackMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";

type SlackDestinationRecord = Extract<ProjectDestination, { provider: "slack" }>;

/** Settings → Destinations → Slack: add our app to a workspace, then pick the
 *  channel reports post in. Saved means every new report is posted. */
export function SlackDestination({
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
    provider: "slack",
    projectId,
    teamId,
    result: slackInstallResult,
    start: api.startSlackInstall,
  });
  const said = notice && SLACK_INSTALL_NOTICE[notice];

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {said && <p className={`mb-3 text-xs ${said.error ? "text-error" : "text-default"}`}>{said.text}</p>}
      {error ? (
        <p className="text-xs text-error">{error}</p>
      ) : !loaded ? (
        <Loading />
      ) : !loaded.state.slack?.available ? (
        <p className="text-sm text-muted">Slack isn't set up on this deployment.</p>
      ) : loaded.connections.length === 0 ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-default">
            <SlackMark className="size-4 shrink-0" /> Slack: post every report in a channel.
          </p>
          <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={connect}>
            <SlackMark className="size-4" /> {connecting ? "Connecting…" : "Connect Slack"}
          </Button>
        </div>
      ) : (
        <WorkspaceForm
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

function WorkspaceForm({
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
  destination: SlackDestinationRecord | null;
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
        icon={<SlackMark className="size-4 shrink-0" />}
        connections={connections}
        connectionId={connectionId}
        onSelectConnection={(id) => {
          setConnectionId(id);
          setConfirmAction(null);
        }}
        selectLabel="Slack workspace"
        status={
          <DestinationStatusBadge
            errorLabel={rejected ? "Needs reconnecting" : null}
            active={Boolean(saved)}
            enabled={saved?.enabled}
          />
        }
        addLabel="Add workspace"
        showAdd={!rejected}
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
            provider: "slack",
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
              Slack no longer accepts Tellfix in {connection.label}: the app was removed, or its access was revoked.
              Reports aren't being posted. Connect Slack again; the channels you picked stay as they are.
            </p>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
                <SlackMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Slack"}
              </Button>
            </div>
          </div>
        ) : (
          <ChannelSettings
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

/** Feature requests go where bugs go. */
const SAME_CHANNEL = "";

function ChannelSettings({
  projectId,
  projectName,
  teamName,
  connectionId,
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
  destination: SlackDestinationRecord | null;
  /** The card's: shared with its Disconnect. */
  pending: DestinationAction | null;
  setPending: (pending: DestinationAction | null) => void;
  confirmingStop: boolean;
  onRequestStop: () => void;
  onCancelStop: () => void;
  onChanged: () => void;
}) {
  const saved = destination?.config;
  const [channels, setChannels] = useState<SlackChannel[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [channel, setChannel] = useState(saved?.channel.id ?? "");
  const [featureChannel, setFeatureChannel] = useState(saved?.featureChannel?.id ?? SAME_CHANNEL);
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const { busy, error, run } = useDestinationAction({ pending, setPending });
  // The test report, with the form as it stood when sent: once the form is
  // edited, "posted" no longer describes what Save would do.
  const [sent, setSent] = useState<{ url: string; draft: string } | null>(null);
  const draftKey = JSON.stringify([channel, featureChannel]);

  // Slack turned the token down just now: the card has more to say about
  // that than this list does.
  const onRejected = useEffectEvent(onChanged);

  useEffect(() => {
    let cancelled = false;
    api
      .listSlackChannels(connectionId)
      .then((list) => {
        if (cancelled) return;
        setChannels(list);
        setLoadError(null);
      })
      .catch((e: Error) => {
        if (cancelled || isAuthRedirect(e)) return;
        // Said here too: the card says more once it reloads, but a
        // connection that turns out fine again would leave this loading.
        setLoadError(e.message);
        if (e instanceof ApiError && e.body.code === "needs_reauth") onRejected();
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, refresh]);

  function save() {
    if (!channel) return;
    void run("save", async () => {
      await api.saveDestination(projectId, "slack", {
        connectionId,
        config: { channelId: channel, ...(featureChannel !== SAME_CHANNEL && { featureChannelId: featureChannel }) },
        enabled,
      });
      onChanged();
    });
  }

  if (loadError) return <p className="text-xs text-error">{loadError}</p>;
  if (!channels) return <Loading />;

  const options = slackChannelOptions(channels, [saved?.channel, saved?.featureChannel]);
  const picked = options.find((o) => o.value === channel);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="space-y-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Channel
          <Select
            aria-label="Channel"
            value={channel}
            onValueChange={setChannel}
            disabled={busy}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            placeholder="Choose a channel…"
            options={options}
          />
        </label>
        <label className="block text-xs text-muted">
          Feature requests
          <Select
            aria-label="Feature requests channel"
            value={featureChannel}
            onValueChange={setFeatureChannel}
            disabled={busy}
            className={`${DESTINATION_SELECT_CLASS} mt-1`}
            options={[{ value: SAME_CHANNEL, label: "Same channel" }, ...options]}
          />
        </label>
      </div>
      <p className="text-sm text-muted">
        Don't see a private channel? Invite Tellfix to it in Slack (type{" "}
        <span className="text-default">/invite @Tellfix</span> in the channel), then{" "}
        <button
          type="button"
          className="text-emphasis underline underline-offset-4 disabled:opacity-50"
          disabled={busy}
          onClick={() => setRefresh((n) => n + 1)}
        >
          refresh the list
        </button>
        .
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
        <div className="flex items-center gap-2">
          {destination && (
            <>
              <StopSending disabled={busy} onStop={onRequestStop} />
              <SendTest
                disabled={busy}
                pending={pending === "test"}
                onTest={() =>
                  void run("test", async () => {
                    const message = await api.testDestination(projectId, "slack");
                    setSent({ url: message.url, draft: draftKey });
                  })
                }
              />
            </>
          )}
          <Button type="submit" variant="outline" size="sm" disabled={busy || !picked}>
            {pending === "save"
              ? "Saving…"
              : destination
                ? "Save"
                : picked
                  ? `Send reports to ${picked.label}`
                  : "Choose a channel"}
          </Button>
        </div>
      </div>
      {confirmingStop && destination && (
        <InlineConfirm
          message={stopSendingConfirmationText({ projectName, teamName, provider: "slack" })}
          confirmLabel="Stop sending"
          busyLabel="Stopping…"
          busy={pending === "stop"}
          onConfirm={() =>
            void run("stop", async () => {
              await api.deleteDestination(projectId, "slack");
              onCancelStop();
              onChanged();
            })
          }
          onCancel={onCancelStop}
        />
      )}
      {error && <p className="text-xs text-error">{error}</p>}
      <TestReportLink
        sent={sent}
        draftKey={draftKey}
        prefix="Test report posted:"
        linkText="see it in Slack"
        suffix=". It's safe to delete."
      />
    </form>
  );
}
