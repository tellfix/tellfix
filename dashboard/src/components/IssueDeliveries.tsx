import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useInRouterContext } from "react-router";
import { CircleAlert, ExternalLink, MessageSquare, RotateCw } from "lucide-react";
import type { Delivery, IntegrationProvider, IssueComment, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import {
  deliveryLabel,
  isDeliveryInFlight,
  PROVIDER_NAME,
  syncsComments,
  unsentDestinations,
} from "../lib/integrations";
import { useLoaded } from "../lib/use-loaded";
import { ProviderMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { InlineRetryError } from "./ui/inline-retry-error";
import { useLiveAnnouncer } from "./ui/live-announcer-context";
import { StatusBanner } from "./ui/status-banner";

const TONE = { ok: "text-default", error: "text-error", muted: "text-muted" } as const;
const EMPTY_DESTINATIONS: ProjectDestination[] = [];
const EMPTY_COMMENTS: readonly IssueComment[] = [];

function SettingsLink({ to, className, children }: { to: string; className: string; children: React.ReactNode }) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link to={to} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <a href={to} className={className}>
      {children}
    </a>
  );
}

export function IssueDeliveries({
  issueId,
  projectId,
  deliveries,
  comments = EMPTY_COMMENTS,
  refreshKey = 0,
  onChange,
  onDestinationsChange,
}: {
  issueId: string;
  projectId: string;
  deliveries: Delivery[];
  comments?: readonly IssueComment[];
  refreshKey?: number;
  onChange: (next: Delivery[]) => void;
  onDestinationsChange?: (destinations: ProjectDestination[]) => void;
}) {
  const { announce } = useLiveAnnouncer();
  const loadDestinations = useCallback(() => api.listDestinations(projectId), [projectId]);
  const {
    data: loadedDestinations,
    loading: destinationsLoading,
    error: loadError,
    reload: reloadDestinations,
  } = useLoaded(loadDestinations);
  const initialRefresh = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === initialRefresh.current) return;
    initialRefresh.current = refreshKey;
    reloadDestinations();
  }, [refreshKey, reloadDestinations]);
  const destinations = loadedDestinations ?? EMPTY_DESTINATIONS;
  const rowRef = useRef<HTMLDivElement>(null);
  // Said only once Retry is pressed: most projects send nowhere, and a line
  // that comes and goes would move every report on the way in.
  const [retried, setRetried] = useState(false);
  const retrying = retried && destinationsLoading;
  // Several webhooks are told apart by their endpoint's label.
  const severalWebhooks = destinations.filter((x) => x.provider === "webhook").length > 1;
  const endpointOf = (d: Pick<Delivery, "provider" | "destinationId">) =>
    d.provider === "webhook" && severalWebhooks ? destinations.find((x) => x.id === d.destinationId)?.label : undefined;
  // One button per destination this report hasn't gone to yet.
  const unsent = unsentDestinations(destinations, deliveries);
  const [busy, setBusy] = useState(false);
  // The destination whose button says Sending…; a Retry says nothing.
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Not an error: a send already running, explained in the backend's words.
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    onDestinationsChange?.(loadedDestinations ?? EMPTY_DESTINATIONS);
  }, [loadedDestinations, onDestinationsChange]);

  async function send(provider?: IntegrationProvider, destinationId?: string, fromButton = false) {
    setBusy(true);
    setSendingTo(fromButton ? (destinationId ?? null) : null);
    setError(null);
    setNotice(null);
    try {
      const next = await api.sendIssue(issueId, provider, destinationId);
      onChange(next);
      const target = provider ? PROVIDER_NAME[provider] : null;
      const delivered = destinationId
        ? next.find((d) => d.destinationId === destinationId)
        : provider
          ? next.find((d) => d.provider === provider)
          : undefined;
      if (delivered?.status === "failed") {
        announce(target ? `Delivery to ${target} failed` : "Delivery failed", "polite");
      } else if (delivered?.status === "pending") {
        announce(target ? `Sending to ${target}` : "Delivery started", "polite");
      } else {
        announce(target ? `Sent to ${target}` : "Delivery sent", "polite");
      }
    } catch (e) {
      if (isAuthRedirect(e)) return;
      if (isDeliveryInFlight(e)) {
        setNotice((e as Error).message);
        // Fetch the pending delivery so it shows, which also starts the
        // pane's poll until it lands.
        try {
          onChange((await api.getIssue(issueId)).deliveries ?? []);
        } catch {
          /* the notice already says what's happening */
        }
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
      setSendingTo(null);
    }
  }

  if (deliveries.length === 0 && unsent.length === 0 && !retrying && !loadError) return null;

  return (
    <div ref={rowRef} tabIndex={-1} className="mt-3 flex flex-wrap items-center gap-2 text-xs focus-ring">
      {deliveries.map((d) => {
        const label = deliveryLabel(d, endpointOf(d));
        const dest = d.destinationId ? destinations.find((x) => x.id === d.destinationId) : undefined;
        const commentSyncEnabled =
          d.status === "sent" && dest !== undefined && "syncComments" in dest.config && syncsComments(dest.config);
        const commentSyncNeedsReauth = commentSyncEnabled && dest.connectionStatus === "needs_reauth";
        const commentSyncFailed =
          commentSyncEnabled &&
          comments.some((c) => c.outboundSyncs?.some((s) => s.destinationId === dest.id && s.status === "failed"));
        const commentsSynced = commentSyncEnabled && !commentSyncNeedsReauth && !commentSyncFailed;
        return (
          <span key={d.id} className={`flex min-w-0 items-center gap-1.5 ${TONE[label.tone]}`}>
            <ProviderMark provider={d.provider} className="size-3.5 shrink-0" />
            {label.href ? (
              <a
                href={label.href}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 text-emphasis underline underline-offset-4"
              >
                {label.text} <ExternalLink className="h-3 w-3" />
              </a>
            ) : (
              <span className="truncate" title={label.text}>
                {label.text}
              </span>
            )}
            {commentSyncNeedsReauth && (
              <span
                className="inline-flex items-center gap-1 text-error"
                title={`${PROVIDER_NAME[d.provider]} needs reconnection to sync comments`}
              >
                <CircleAlert className="size-3 shrink-0" aria-hidden />
                <SettingsLink
                  to={`/projects/${projectId}/settings?tab=destinations`}
                  className="underline underline-offset-4 focus-ring"
                >
                  Reconnect {PROVIDER_NAME[d.provider]} for comment sync
                </SettingsLink>
              </span>
            )}
            {!commentSyncNeedsReauth && commentSyncFailed && (
              <span
                className="inline-flex items-center gap-1 text-error"
                title={`One or more public replies failed to sync to ${PROVIDER_NAME[d.provider]}`}
              >
                <CircleAlert className="size-3 shrink-0" aria-hidden />
                <span>Comment sync failed</span>
              </span>
            )}
            {commentsSynced && (
              <span
                className="inline-flex items-center gap-1 text-muted"
                title={`Comments synced with ${PROVIDER_NAME[d.provider]}`}
              >
                <MessageSquare className="size-3 shrink-0" aria-hidden />
                <span>Comments synced</span>
              </span>
            )}
            {/* One whose destination was removed has nowhere to go again. */}
            {d.status === "failed" && d.destinationId && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void send(d.provider, d.destinationId)}
              >
                <RotateCw /> {d.nextAttemptAt ? "Retry now" : "Retry"}
              </Button>
            )}
          </span>
        );
      })}
      {unsent.map((dest) => {
        const endpoint = endpointOf({ provider: dest.provider, destinationId: dest.id });
        return (
          <Button
            key={dest.id}
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void send(dest.provider, dest.id, true)}
          >
            <ProviderMark provider={dest.provider} className="size-3.5" />{" "}
            {sendingTo === dest.id
              ? "Sending…"
              : `Send to ${PROVIDER_NAME[dest.provider]}${endpoint ? ` (${endpoint})` : ""}`}
          </Button>
        );
      })}
      {retrying && (
        <StatusBanner variant="status" as="span" className="text-muted">
          Loading destinations...
        </StatusBanner>
      )}
      {error && <StatusBanner as="span">{error}</StatusBanner>}
      {notice && (
        <StatusBanner variant="status" as="span" className="text-muted">
          {notice}
        </StatusBanner>
      )}
      {loadError && (
        <InlineRetryError
          message={`Could not load destinations: ${loadError}`}
          onRetry={() => {
            rowRef.current?.focus();
            setRetried(true);
            reloadDestinations();
          }}
        />
      )}
    </div>
  );
}
