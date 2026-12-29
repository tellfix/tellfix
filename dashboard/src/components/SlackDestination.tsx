import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { SlackChannel } from "@tellfix/shared";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import { SLACK_INSTALL_NOTICE, slackChannelOptions, slackInstallResult } from "../lib/integrations";
import { useDestinationSettings } from "../lib/use-destination-settings";
import { Checkbox, DESTINATION_SELECT_CLASS, DestinationSettingsFooter, SendToggle } from "./DestinationControls";
import { OAuthDestinationCard, type OAuthSettingsRenderProps } from "./OAuthDestinationCard";
import { SlackMark } from "./ProviderMark";
import { InlineRetryError } from "./ui/inline-retry-error";
import { Select } from "./ui/select";
import { Loading } from "./ui/loading";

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
      projectName={projectName}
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
      reauthMessage={(label) =>
        `Slack no longer accepts Tellfix in ${label}: the app was removed, or its access was revoked. Reports aren't being posted. Connect Slack again; the channels you picked stay as they are.`
      }
      reauthLabel="Reconnect Slack"
      renderSettings={(props) => <ChannelSettings {...props} />}
    />
  );
}

/** Feature requests go where bugs go. */
const SAME_CHANNEL = "";

function ChannelSettings(props: OAuthSettingsRenderProps<"slack">) {
  const { connectionId, destination, pending, onChanged } = props;
  const busy = pending !== null;
  const saved = destination?.config;
  const [channels, setChannels] = useState<SlackChannel[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const [channel, setChannel] = useState(saved?.channel.id ?? "");
  const [featureChannel, setFeatureChannel] = useState(saved?.featureChannel?.id ?? SAME_CHANNEL);
  const [interactiveActions, setInteractiveActions] = useState(saved?.interactiveActions ?? false);
  const [threadUpdates, setThreadUpdates] = useState(saved?.threadUpdates ?? true);
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const draftKey = JSON.stringify([channel, featureChannel, interactiveActions, threadUpdates]);
  const options = channels ? slackChannelOptions(channels, [saved?.channel, saved?.featureChannel]) : [];
  const picked = options.find((o) => o.value === channel);
  const { save: saveDestination, footerProps } = useDestinationSettings({
    ...props,
    provider: "slack",
    ready: Boolean(picked),
    draftKey,
    enabled,
    flush: true,
    leading: <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />,
    createLabel: picked ? `Send reports to ${picked.label}` : "Choose a channel",
    testLinkPrefix: "Test report posted:",
    testLinkText: "see it in Slack",
    testLinkSuffix: ". It's safe to delete.",
  });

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
    saveDestination({
      channelId: channel,
      ...(featureChannel !== SAME_CHANNEL && { featureChannelId: featureChannel }),
      interactiveActions,
      threadUpdates,
    });
  }

  function retryLoad() {
    containerRef.current?.focus();
    setChannels(null);
    setLoadError(null);
    setRefresh((n) => n + 1);
  }

  return (
    <div ref={containerRef} tabIndex={-1} className="focus-ring-none">
      {loadError ? (
        <InlineRetryError message={loadError} onRetry={retryLoad} />
      ) : !channels ? (
        <Loading />
      ) : (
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
              className="rounded-sm text-emphasis underline underline-offset-4 focus-ring disabled:cursor-not-allowed disabled:text-muted disabled:no-underline"
              disabled={busy}
              onClick={() => setRefresh((n) => n + 1)}
            >
              refresh the list
            </button>
            .
          </p>
          <div className="space-y-2 pt-1">
            <Checkbox checked={interactiveActions} onChange={setInteractiveActions} disabled={busy}>
              Interactive triage controls in Slack (status, priority, and open link)
            </Checkbox>
            <Checkbox checked={threadUpdates} onChange={setThreadUpdates} disabled={busy}>
              Post thread updates for triage changes and public replies
            </Checkbox>
          </div>
          <DestinationSettingsFooter {...footerProps} />
        </form>
      )}
    </div>
  );
}
