import { useEffect, useState } from "react";
import { ExternalLink, RotateCw } from "lucide-react";
import type { Delivery, IntegrationProvider, ProjectDestination } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";

import { deliveryLabel, isDeliveryInFlight, PROVIDER_NAME, unsentProviders } from "../lib/integrations";
import { ProviderMark } from "./ProviderMark";
import { Button } from "./ui/button";

const TONE = { ok: "text-default", error: "text-error", muted: "text-muted" } as const;

export function IssueDeliveries({
  issueId,
  projectId,
  deliveries,
  onChange,
}: {
  issueId: string;
  projectId: string;
  deliveries: Delivery[];
  onChange: (next: Delivery[]) => void;
}) {
  const [destinations, setDestinations] = useState<ProjectDestination[]>([]);
  // One mark and name per provider, however many webhooks there are.
  const providers = [...new Set(destinations.map((d) => d.provider))];
  // Several webhooks are told apart by their endpoint's label.
  const endpointOf = (d: Delivery) =>
    d.provider === "webhook" && destinations.filter((x) => x.provider === "webhook").length > 1
      ? destinations.find((x) => x.id === d.destinationId)?.label
      : undefined;
  const remaining = unsentProviders(providers, deliveries);
  const [busy, setBusy] = useState(false);
  const [sendingProvider, setSendingProvider] = useState<IntegrationProvider | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Not an error: a send already running, explained in the backend's words.
  const [notice, setNotice] = useState<string | null>(null);
  // Without the destinations there is no Send button; say why rather than
  // leaving the row silently empty.
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listDestinations(projectId)
      .then((list) => {
        if (!cancelled) setDestinations(list);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setLoadError(`Could not load destinations: ${e.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function send(provider?: IntegrationProvider, destinationId?: string) {
    setBusy(true);
    setSendingProvider(destinationId ? null : (provider ?? null));
    setError(null);
    setNotice(null);
    try {
      onChange(await api.sendIssue(issueId, provider, destinationId));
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
      setSendingProvider(null);
    }
  }

  if (deliveries.length === 0 && providers.length === 0 && !loadError) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
      {deliveries.map((d) => {
        const label = deliveryLabel(d, endpointOf(d));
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
              <span className="truncate">{label.text}</span>
            )}
            {d.status === "failed" && (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void send(d.provider, d.destinationId)}>
                <RotateCw /> {d.nextAttemptAt ? "Retry now" : "Retry"}
              </Button>
            )}
          </span>
        );
      })}
      {remaining.map((p) => (
        <Button key={p} type="button" variant="outline" size="sm" disabled={busy} onClick={() => void send(p)}>
          <ProviderMark provider={p} className="size-3.5" />{" "}
          {sendingProvider === p ? "Sending…" : `Send to ${PROVIDER_NAME[p]}`}
        </Button>
      ))}
      {error && <span className="text-error">{error}</span>}
      {notice && <span className="text-muted">{notice}</span>}
      {loadError && <span className="text-error">{loadError}</span>}
    </div>
  );
}
