import { useRef, useState, type ComponentType, type ReactNode } from "react";
import type { IntegrationConnection, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { removeChatDestinationConfirmationText } from "../lib/integrations";
import { useDestinationAction } from "../lib/use-destination-action";
import { useDestinationData } from "../lib/use-destination-data";
import { useDestinationDismiss } from "../lib/use-destination-dismiss";
import { DisconnectButton, InertDimmedSection, InlineConfirm, SendTest, SendToggle } from "./DestinationControls";
import { DiscordMark, TeamsMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

// Settings → Destinations → Microsoft Teams and Discord: paste the URL a
// channel gives for posting into it (a Teams workflow's, a Discord webhook's),
// and every new report posts there as one message. Built like the webhook
// card, without a signing secret: the URL is the only key, and stays sealed.

type ChatProvider = "teams" | "discord";
type ChatDestinationRecord = Extract<ProjectDestination, { provider: ChatProvider }>;

interface Copy {
  name: string;
  Mark: ComponentType<{ className?: string }>;
  /** One line, before it is set up. */
  pitch: string;
  /** How to get the URL, step by step. */
  steps: ReactNode[];
  placeholder: string;
  docs: string;
  /** Why it stopped, once the URL is gone. */
  gone: string;
}

const COPY: Record<ChatProvider, Copy> = {
  teams: {
    name: "Microsoft Teams",
    Mark: TeamsMark,
    pitch: "post every report in a Teams channel.",
    steps: [
      <>
        In Teams, open the channel's <span className="text-default">⋯</span> menu and pick{" "}
        <span className="text-default">Workflows</span>.
      </>,
      <>
        Choose the template <span className="text-default">Send webhook alerts to a channel</span>, name it, and pick
        the team and channel.
      </>,
      <>Copy the URL it shows at the end and paste it here.</>,
    ],
    placeholder: "https://….powerplatform.com/powerautomate/automations/direct/workflows/…",
    docs: "https://tellfix.app/integrations/microsoft-teams",
    gone: "Teams answered that the workflow is gone: it was deleted or turned off, or the person who made it left. Reports aren't being sent. Remove it and add a new Workflows URL.",
  },
  discord: {
    name: "Discord",
    Mark: DiscordMark,
    pitch: "post every report in a Discord channel.",
    steps: [
      <>
        In Discord, open the channel's settings (<span className="text-default">Edit Channel</span>) and go to{" "}
        <span className="text-default">Integrations</span>, then <span className="text-default">Webhooks</span>.
      </>,
      <>
        Click <span className="text-default">New Webhook</span>, name it (Tellfix posts as "Tellfix" either way), and
        click <span className="text-default">Copy Webhook URL</span>.
      </>,
      <>Paste it here. A forum channel works too: each report starts its own post.</>,
    ],
    placeholder: "https://discord.com/api/webhooks/…",
    docs: "https://tellfix.app/integrations/discord",
    gone: "Discord answered that the webhook is gone: it was deleted, or its URL was reset. Reports aren't being sent. Remove it and add its new URL.",
  },
};

interface Loaded {
  available: boolean;
  destination: ChatDestinationRecord | null;
  connection: IntegrationConnection | null;
}

export function TeamsDestination(props: { projectId: string; projectName?: string; teamId: string }) {
  return <ChatDestination provider="teams" {...props} />;
}

export function DiscordDestination(props: { projectId: string; projectName?: string; teamId: string }) {
  return <ChatDestination provider="discord" {...props} />;
}

function ChatDestination({
  provider,
  projectId,
  projectName,
  teamId,
}: {
  provider: ChatProvider;
  projectId: string;
  projectName?: string;
  teamId: string;
}) {
  const onDismiss = useDestinationDismiss();
  const { data, error, reload, retry } = useDestinationData(teamId, projectId);
  const copy = COPY[provider];

  const destination = data?.destinations.find((d): d is ChatDestinationRecord => d.provider === provider) ?? null;
  const loaded: Loaded | null = data
    ? {
        available: data.state[provider]?.available ?? false,
        destination,
        connection: data.state.connections.find((c) => c.id === destination?.connectionId) ?? null,
      }
    : null;

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {error ? (
        <LoadError variant="inline" compact message={error} onRetry={retry} />
      ) : !loaded ? (
        <Loading />
      ) : !loaded.available ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">{copy.name} isn't set up on this deployment.</p>
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card onClick={onDismiss}>
              Cancel
            </Button>
          )}
        </div>
      ) : loaded.destination && loaded.connection ? (
        <ChatSettings
          key={loaded.destination.id}
          provider={provider}
          projectId={projectId}
          projectName={projectName}
          destination={loaded.destination}
          connection={loaded.connection}
          onChanged={reload}
        />
      ) : (
        <AddChat provider={provider} projectId={projectId} teamId={teamId} onDismiss={onDismiss} onAdded={reload} />
      )}
    </div>
  );
}

function AddChat({
  provider,
  projectId,
  teamId,
  onDismiss,
  onAdded,
}: {
  provider: ChatProvider;
  projectId: string;
  teamId: string;
  onDismiss?: () => void;
  onAdded: () => void;
}) {
  const copy = COPY[provider];
  const { Mark } = copy;
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [splitFeatures, setSplitFeatures] = useState(false);
  const [featureUrl, setFeatureUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(e: React.SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let connectionId: string | null = null;
    try {
      const { connection } = await api.addChatWebhook(provider, teamId, url, splitFeatures ? featureUrl : undefined);
      connectionId = connection.id;
      await api.saveDestination(projectId, provider, { connectionId, config: {}, enabled: true });
      onAdded();
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
      // A connection no project sends to would only clutter the Team.
      if (connectionId) void api.deleteConnection(connectionId).catch(() => {});
    }
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex min-w-0 items-center gap-2 text-sm text-default">
          <Mark className="size-4 shrink-0" /> {copy.name}: {copy.pitch}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card onClick={onDismiss}>
              Cancel
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            <Mark className="size-4" /> Add {copy.name}
          </Button>
        </div>
      </div>
    );
  }

  const field = (label: string, value: string, set: (v: string) => void) => (
    <label className="block text-xs text-muted">
      {label}
      <Input
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={copy.placeholder}
        disabled={busy}
        className="mt-1"
      />
    </label>
  );

  return (
    <form onSubmit={(e) => void add(e)} className="space-y-3">
      <p className="flex items-center gap-2 text-sm text-default">
        <Mark className="size-4 shrink-0" /> {copy.name}
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
        {copy.steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      <p className="text-sm text-muted">
        The URL is all it takes to post in the channel, so Tellfix keeps it encrypted and shows it to no one.{" "}
        <a href={copy.docs} target="_blank" rel="noreferrer" className="text-emphasis underline underline-offset-4">
          Setup guide
        </a>
      </p>
      {field(splitFeatures ? "URL for bug reports" : "URL", url, setUrl)}
      <label className="flex items-center gap-2 text-sm text-default">
        <input
          type="checkbox"
          checked={splitFeatures}
          onChange={(e) => setSplitFeatures(e.target.checked)}
          disabled={busy}
          className="size-4 accent-[var(--bg-brand)]"
        />
        Post feature requests in another channel
      </label>
      {splitFeatures && field("URL for feature requests", featureUrl, setFeatureUrl)}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            if (onDismiss) {
              onDismiss();
            } else {
              setOpen(false);
            }
          }}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={busy || !url.trim() || (splitFeatures && !featureUrl.trim())}
        >
          {busy ? "Adding…" : "Send reports here"}
        </Button>
      </div>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </form>
  );
}

function ChatSettings({
  provider,
  projectId,
  projectName,
  destination,
  connection,
  onChanged,
}: {
  provider: ChatProvider;
  projectId: string;
  projectName?: string;
  destination: ChatDestinationRecord;
  connection: IntegrationConnection;
  onChanged: () => void;
}) {
  const copy = COPY[provider];
  const { Mark } = copy;
  const [enabled, setEnabled] = useState(destination.enabled);
  const { busy, pending, error, run } = useDestinationAction();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const removeRef = useRef<HTMLButtonElement>(null);
  const [sent, setSent] = useState<{ url?: string } | null>(null);
  const gone = connection.status === "needs_reauth";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Mark className="size-4 shrink-0" />
        <span className="text-sm text-default">{copy.name}</span>
        <span className="min-w-0 truncate text-sm text-emphasis" title={connection.label}>
          {connection.label}
        </span>
        {gone ? (
          <span className="text-xs text-error">URL gone</span>
        ) : (
          <span className="text-xs text-default">{destination.enabled ? "Sending" : "Paused"}</span>
        )}
        <span className="flex-1" />
        <DisconnectButton
          ref={removeRef}
          disabled={busy}
          label="Remove"
          armed={confirmingRemove}
          onDisconnect={() => setConfirmingRemove(true)}
        />
      </div>

      {confirmingRemove && (
        <InlineConfirm
          message={removeChatDestinationConfirmationText({
            provider,
            label: connection.label,
            projectName,
          })}
          confirmLabel={`Remove ${copy.name}`}
          busyLabel="Removing…"
          busy={pending === "disconnect"}
          onConfirm={() =>
            void run("disconnect", async () => {
              await api.deleteConnection(connection.id);
              setConfirmingRemove(false);
              onChanged();
            })
          }
          onCancel={() => setConfirmingRemove(false)}
          returnFocusRef={removeRef}
        />
      )}

      <InertDimmedSection inactive={confirmingRemove} className="space-y-3">
        {gone && <p className="text-sm text-error">{copy.gone}</p>}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run("save", async () => {
              await api.saveDestination(projectId, provider, { connectionId: connection.id, config: {}, enabled });
              onChanged();
            });
          }}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
          <div className="flex items-center gap-2">
            <SendTest
              disabled={busy || gone}
              pending={pending === "test"}
              onTest={() =>
                void run("test", async () => {
                  const result = await api.testDestination(projectId, provider);
                  setSent({ ...(result.url && { url: result.url }) });
                })
              }
            />
            <Button type="submit" variant="outline" size="sm" disabled={busy || enabled === destination.enabled}>
              {pending === "save" ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </InertDimmedSection>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
      {sent && (
        <StatusBanner variant="status" className="text-xs">
          Test report posted.{" "}
          {sent.url ? (
            <a href={sent.url} target="_blank" rel="noreferrer" className="text-emphasis underline underline-offset-4">
              See it in {copy.name}
            </a>
          ) : (
            "Check the channel."
          )}
        </StatusBanner>
      )}
    </div>
  );
}
