import { useEffect, useEffectEvent, useState } from "react";
import type { ProjectDestination, SlackChannel } from "@tellfix/shared";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import {
  SLACK_INSTALL_NOTICE,
  slackChannelOptions,
  slackInstallResult,
  stopSendingConfirmationText,
} from "../lib/integrations";
import { useDestinationAction, type DestinationAction } from "../lib/use-destination-action";
import {
  DESTINATION_SELECT_CLASS,
  InlineConfirm,
  SendTest,
  SendToggle,
  StopSending,
  TestReportLink,
} from "./DestinationControls";
import { OAuthDestinationCard } from "./OAuthDestinationCard";
import { SlackMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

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
  return (
    <OAuthDestinationCard
      provider="slack"
      projectId={projectId}
      teamId={teamId}
      teamName={teamName}
      result={slackInstallResult}
      start={api.startSlackInstall}
      resolveNotice={(notice) => SLACK_INSTALL_NOTICE[notice]}
      isAvailable={(state) => Boolean(state.slack?.available)}
      unavailableText="Slack isn't set up on this deployment."
      emptyIcon={<SlackMark className="size-4 shrink-0" />}
      emptyText="Slack: post every report in a channel."
      buttonIcon={<SlackMark className="size-4" />}
      connectLabel="Connect Slack"
      headerIcon={<SlackMark className="size-4 shrink-0" />}
      selectLabel="Slack workspace"
      addLabel="Add workspace"
      showStatusBadge
      renderReauth={({ connection, busy, connecting, onConnect }) => (
        <div className="space-y-3">
          <StatusBanner className="text-sm">
            Slack no longer accepts Tellfix in {connection.label}: the app was removed, or its access was revoked.
            Reports aren't being posted. Connect Slack again; the channels you picked stay as they are.
          </StatusBanner>
          <div className="flex justify-end">
            <Button type="button" variant="outline" size="sm" disabled={busy || connecting} onClick={onConnect}>
              <SlackMark className="size-4" /> {connecting ? "Connecting…" : "Reconnect Slack"}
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
        <ChannelSettings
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

  if (loadError) return <StatusBanner className="text-xs">{loadError}</StatusBanner>;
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
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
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
