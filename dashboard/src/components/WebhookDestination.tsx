import { useRef, useState } from "react";
import { Webhook } from "lucide-react";
import type { IntegrationConnection, ProjectDestination, WebhookEndpoint, WebhookEventType } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import {
  autoPauseNotice,
  MAX_WEBHOOKS,
  removeWebhookConfirmationText,
  WEBHOOK_EVENTS,
  webhookEventsOf,
} from "../lib/integrations";
import { useDestinationAction } from "../lib/use-destination-action";
import { useDestinationData } from "../lib/use-destination-data";
import { useDestinationDismiss } from "../lib/use-destination-dismiss";
import { CopyButton } from "./CopyButton";
import {
  Checkbox,
  DestinationStatusBadge,
  DisconnectButton,
  InertDimmedSection,
  InlineConfirm,
  SendTest,
  SendToggle,
} from "./DestinationControls";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { StatusBanner } from "./ui/status-banner";

type WebhookDestinationRecord = Extract<ProjectDestination, { provider: "webhook" }>;

const DOCS = "https://tellfix.app/integrations/webhooks";

/** Settings → Destinations → Webhooks: paste a URL from Zapier, n8n, Make or
 *  your own server, and every new report is POSTed to it, signed. A project
 *  can send to several, each with its own events, pause and secret. */
export function WebhookDestination({
  projectId,
  projectName,
  teamId,
}: {
  projectId: string;
  projectName: string;
  teamId: string;
}) {
  const onDismiss = useDestinationDismiss();
  const { data, error, reload, retry } = useDestinationData(teamId, projectId);
  // The endpoint just added, so its secret shows without another click.
  const [added, setAdded] = useState<{ connectionId: string; endpoint: WebhookEndpoint } | null>(null);

  const available = data?.state.webhook?.available ?? false;
  // Oldest first, so one added goes to the bottom.
  const endpoints = (data?.destinations ?? [])
    .filter((d): d is WebhookDestinationRecord => d.provider === "webhook")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap((destination) => {
      const connection = data?.state.connections.find((c) => c.id === destination.connectionId);
      return connection ? [{ destination, connection }] : [];
    });

  return (
    <div className="rounded-xl bg-elevated px-4 py-3.5">
      {error ? (
        <LoadError variant="inline" compact message={error} onRetry={retry} />
      ) : !data ? (
        <Loading />
      ) : !available ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">Webhooks aren't set up on this deployment.</p>
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card onClick={onDismiss}>
              Cancel
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {endpoints.map(({ destination, connection }) => (
            <section key={destination.id} aria-label={`Webhook ${connection.label}`}>
              <EndpointSettings
                projectId={projectId}
                projectName={projectName}
                destination={destination}
                connection={connection}
                added={added?.connectionId === connection.id ? added.endpoint : null}
                onChanged={() => {
                  setAdded(null);
                  reload();
                }}
              />
            </section>
          ))}
          <div>
            {endpoints.length < MAX_WEBHOOKS ? (
              <AddWebhook
                projectId={projectId}
                teamId={teamId}
                another={endpoints.length > 0}
                onDismiss={endpoints.length === 0 ? onDismiss : undefined}
                onAdded={(connectionId, endpoint) => {
                  setAdded({ connectionId, endpoint });
                  reload();
                }}
              />
            ) : (
              <p className="text-xs text-muted">
                A project can send to {MAX_WEBHOOKS} webhooks. Remove one to add another.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function AddWebhook({
  projectId,
  teamId,
  another,
  onDismiss,
  onAdded,
}: {
  projectId: string;
  teamId: string;
  /** The project already sends to one. */
  another: boolean;
  onDismiss?: () => void;
  onAdded: (connectionId: string, endpoint: WebhookEndpoint) => void;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(e: React.SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let connectionId: string | null = null;
    try {
      const { connection, endpoint } = await api.addWebhook(teamId, url);
      connectionId = connection.id;
      await api.saveDestination(projectId, "webhook", { connectionId, config: {}, enabled: true });
      setOpen(false);
      setUrl("");
      setBusy(false);
      onAdded(connection.id, endpoint);
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setError((err as Error).message);
      setBusy(false);
      // An endpoint no project sends to would only clutter the Team.
      if (connectionId) void api.deleteConnection(connectionId).catch(() => {});
    }
  }

  if (!open) {
    return another ? (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Webhook className="size-4" aria-hidden /> Add another webhook
      </Button>
    ) : (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex min-w-0 items-center gap-2 text-sm text-default">
          <Webhook className="size-4 shrink-0" aria-hidden /> Webhook: send every report to Zapier, n8n, Make or your
          own server.
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {onDismiss && (
            <Button type="button" variant="ghost" size="sm" data-dismiss-card onClick={onDismiss}>
              Cancel
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            <Webhook className="size-4" aria-hidden /> Add webhook
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void add(e)} className="space-y-3">
      <p className="flex items-center gap-2 text-sm text-default">
        <Webhook className="size-4 shrink-0" aria-hidden /> {another ? "Another webhook" : "Webhook"}
      </p>
      <p className="text-sm text-muted">
        Paste the URL your automation gives you: a Zapier <span className="text-default">Catch Hook</span>, an n8n{" "}
        <span className="text-default">Webhook</span> node's production URL, or a Make{" "}
        <span className="text-default">Custom webhook</span>. Each new report is POSTed to it as JSON.{" "}
        <a href={DOCS} target="_blank" rel="noreferrer" className="text-emphasis underline underline-offset-4">
          What's sent
        </a>
      </p>
      <label className="block text-xs text-muted">
        URL
        <Input
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://hooks.zapier.com/hooks/catch/…"
          disabled={busy}
          className="mt-1"
        />
      </label>
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            if (!another && onDismiss) {
              onDismiss();
            } else {
              setOpen(false);
            }
          }}
        >
          Cancel
        </Button>
        <Button type="submit" variant="outline" size="sm" disabled={busy || !url.trim()}>
          {busy ? "Adding…" : "Send reports here"}
        </Button>
      </div>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
    </form>
  );
}

/** "Dec 16, 14:05", in the reader's own time. */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function EndpointSettings({
  projectId,
  projectName,
  destination,
  connection,
  added,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  destination: WebhookDestinationRecord;
  connection: IntegrationConnection;
  added: WebhookEndpoint | null;
  onChanged: () => void;
}) {
  const savedEvents = webhookEventsOf(destination.config);
  const [enabled, setEnabled] = useState(destination.enabled);
  const [events, setEvents] = useState<WebhookEventType[]>(savedEvents);
  const { busy, pending, error, run } = useDestinationAction();
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const removeRef = useRef<HTMLButtonElement>(null);
  const [endpoint, setEndpoint] = useState<WebhookEndpoint | null>(added);
  const [sent, setSent] = useState<string | null>(null);
  const gone = connection.status === "needs_reauth";
  const autoPaused = autoPauseNotice(destination);
  const eventsChanged = events.length !== savedEvents.length || events.some((e) => !savedEvents.includes(e));

  function toggle(type: WebhookEventType, on: boolean) {
    // Kept in the order they're listed, so "changed" compares like with like.
    setEvents((now) => WEBHOOK_EVENTS.map((e) => e.type).filter((t) => (t === type ? on : now.includes(t))));
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Webhook className="size-4 shrink-0" aria-hidden />
        <span className="text-sm text-default">Webhook</span>
        <span className="min-w-0 truncate text-sm text-emphasis" title={connection.label}>
          {connection.label}
        </span>
        <DestinationStatusBadge
          errorLabel={gone ? "URL gone" : autoPaused ? "Paused automatically" : null}
          active
          enabled={destination.enabled}
        />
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
          message={removeWebhookConfirmationText({ label: connection.label, projectName })}
          confirmLabel="Remove webhook"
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
        {gone && (
          <p className="text-sm text-error">
            The webhook answered that its URL is gone (HTTP 410), as Make does for a webhook that isn't connected to any
            scenario for 5 days. Reports aren't being sent. Remove it and add the new URL.
          </p>
        )}

        {autoPaused && !gone && (
          <div className="space-y-2 rounded-lg bg-error p-3 text-sm">
            <p className="text-error">
              {autoPaused.title}, on {when(autoPaused.at)}. New reports aren't being sent here.
            </p>
            <p className="break-words text-xs text-muted">
              Last error: <span className="text-default">{autoPaused.lastError}</span>
            </p>
            <p className="text-xs text-muted">
              Fix the receiver, then resume. Failed reports can be sent again with Retry on each report.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run("resume", async () => {
                  await api.saveDestination(projectId, "webhook", {
                    connectionId: connection.id,
                    config: { events: savedEvents },
                    enabled: true,
                  });
                  setEnabled(true);
                  onChanged();
                })
              }
            >
              {pending === "resume" ? "Resuming…" : "Resume"}
            </Button>
          </div>
        )}

        {endpoint ? (
          <div className="space-y-2 text-xs text-muted">
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0">URL</span>
              <span className="min-w-0 flex-1 truncate text-default" title={endpoint.url}>
                {endpoint.url}
              </span>
              <CopyButton text={endpoint.url} />
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0">Signing secret</span>
              <span className="min-w-0 flex-1 truncate text-default" title={endpoint.secret}>
                {endpoint.secret}
              </span>
              <CopyButton text={endpoint.secret} />
            </div>
            {endpoint.previousSecret && endpoint.previousSecretUntil && (
              <div className="flex items-center gap-2">
                <span className="w-24 shrink-0">Old secret</span>
                <span className="min-w-0 flex-1 truncate text-default" title={endpoint.previousSecret}>
                  {endpoint.previousSecret}
                </span>
                <CopyButton text={endpoint.previousSecret} />
              </div>
            )}
            {endpoint.previousSecretUntil && (
              <p className="text-default">
                Each request is signed with both secrets until {when(endpoint.previousSecretUntil)}, then with the new
                one only. Move your receiver to the new secret before then.
              </p>
            )}
            <p>
              Each request carries <span className="text-default">webhook-id</span>,{" "}
              <span className="text-default">webhook-timestamp</span> and{" "}
              <span className="text-default">webhook-signature</span> headers (Standard Webhooks). Check the signature
              with this secret in an n8n Code node or on your own server; Zapier and Make can't without code.{" "}
              <a href={DOCS} target="_blank" rel="noreferrer" className="text-emphasis underline underline-offset-4">
                How
              </a>
            </p>
            {!gone && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void run("roll", async () => setEndpoint(await api.rollWebhookSecret(connection.id)))}
              >
                {pending === "roll" ? "Rolling…" : "Roll secret"}
              </Button>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="rounded-sm text-sm text-emphasis underline underline-offset-4 focus-ring disabled:cursor-not-allowed disabled:text-muted disabled:no-underline"
            disabled={busy}
            onClick={() => void run("reveal", async () => setEndpoint(await api.getWebhook(connection.id)))}
          >
            {pending === "reveal" ? "Loading…" : "Show URL and signing secret"}
          </button>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run("save", async () => {
              await api.saveDestination(projectId, "webhook", {
                connectionId: connection.id,
                config: { events },
                enabled,
              });
              onChanged();
            });
          }}
          className="space-y-3"
        >
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-xs text-muted">Send it</legend>
            {WEBHOOK_EVENTS.map(({ type, label }) => (
              <Checkbox key={type} checked={events.includes(type)} onChange={(on) => toggle(type, on)} disabled={busy}>
                {label} <span className="text-xs text-muted">{type}</span>
              </Checkbox>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SendToggle enabled={enabled} onChange={setEnabled} disabled={busy} />
            <div className="flex items-center gap-2">
              <SendTest
                disabled={busy || gone}
                pending={pending === "test"}
                onTest={() =>
                  void run("test", async () => {
                    setSent((await api.testDestination(projectId, "webhook", connection.id)).externalId);
                  })
                }
              />
              <Button
                type="submit"
                variant="outline"
                size="sm"
                disabled={busy || events.length === 0 || (enabled === destination.enabled && !eventsChanged)}
              >
                {pending === "save" ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        </form>
        {events.length === 0 && <p className="text-xs text-error">Pick at least one event.</p>}
      </InertDimmedSection>
      {error && <StatusBanner className="text-xs">{error}</StatusBanner>}
      {sent && (
        <StatusBanner variant="status" className="text-xs">
          Test report sent as <span className="text-emphasis">{sent}</span>. Your automation can use it as sample data;
          it has <span className="text-emphasis">"test": true</span>.
        </StatusBanner>
      )}
    </div>
  );
}
