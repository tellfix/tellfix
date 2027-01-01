import { Suspense, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { IntegrationProvider, Project } from "@tellfix/shared";

import { destinationEditors } from "../lib/destination-loaders";
import { DESTINATION_PROVIDERS, destinationSummary, isProviderAvailable } from "../lib/destinations";
import { SUPPORT_URL } from "../lib/support";
import { DestinationDataProvider, useDestinationData } from "../lib/use-destination-data";
import { DestinationDismissProvider } from "../lib/use-destination-dismiss";
import { ErrorBoundary } from "./ErrorBoundary";
import { ProviderMark } from "./ProviderMark";
import { Button } from "./ui/button";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";

/** Moves focus to a just-opened editor's first control once its code is in,
 *  unless the user has gone on to something else while it loaded. */
function PanelFocusEffect({
  provider,
  panelRef,
  consumeFocusTarget,
}: {
  provider: IntegrationProvider;
  panelRef: RefObject<HTMLDivElement | null>;
  consumeFocusTarget: (provider: IntegrationProvider) => boolean;
}) {
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || !consumeFocusTarget(provider)) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== panel) return;
    const control =
      panel.querySelector<HTMLElement>(
        "input:not(:disabled, [type=hidden]), select:not(:disabled), button:not(:disabled, [data-dismiss-card]), a[href]",
      ) ?? panel.querySelector<HTMLElement>("button:not(:disabled)");
    (control ?? panel).focus();
  }, [provider, panelRef, consumeFocusTarget]);
  return null;
}

function LazyDestinationEditor({ provider, project }: { provider: IntegrationProvider; project: Project }) {
  const Editor = destinationEditors[provider];
  return (
    <Editor
      key={`${provider}:${project.id}`}
      projectId={project.id}
      projectName={project.name}
      teamId={project.team.id}
      teamName={project.team.name}
    />
  );
}

function DestinationFormPanel({
  provider,
  project,
  panelRef,
  consumeFocusTarget,
}: {
  provider: IntegrationProvider;
  project: Project;
  panelRef: RefObject<HTMLDivElement | null>;
  consumeFocusTarget: (provider: IntegrationProvider) => boolean;
}) {
  return (
    <ErrorBoundary variant="inline" resetKey={`${provider}:${project.id}`}>
      <Suspense
        fallback={
          <div className="rounded-xl bg-elevated px-4 py-3.5">
            <Loading />
          </div>
        }
      >
        <LazyDestinationEditor provider={provider} project={project} />
        <PanelFocusEffect provider={provider} panelRef={panelRef} consumeFocusTarget={consumeFocusTarget} />
      </Suspense>
    </ErrorBoundary>
  );
}

function DestinationPanel({
  provider,
  project,
  onDismiss,
  isFocusTarget,
  consumeFocusTarget,
}: {
  provider: IntegrationProvider;
  project: Project;
  onDismiss?: (provider: IntegrationProvider) => void;
  isFocusTarget: (provider: IntegrationProvider) => boolean;
  consumeFocusTarget: (provider: IntegrationProvider) => boolean;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dismiss = useCallback(() => {
    onDismiss?.(provider);
  }, [onDismiss, provider]);
  // The button that opened this is gone: hold focus here until the editor's
  // code is in. An editor already loaded took it in its own effect, before this.
  useEffect(() => {
    if (isFocusTarget(provider)) panelRef.current?.focus();
  }, [provider, isFocusTarget]);
  return (
    <div
      role="group"
      aria-label={DESTINATION_PROVIDERS.find((entry) => entry.provider === provider)?.name}
      tabIndex={-1}
      ref={panelRef}
    >
      <DestinationDismissProvider onDismiss={onDismiss ? dismiss : undefined}>
        <DestinationFormPanel
          provider={provider}
          project={project}
          panelRef={panelRef}
          consumeFocusTarget={consumeFocusTarget}
        />
      </DestinationDismissProvider>
    </div>
  );
}

export function DestinationsList({
  project,
  admin,
  initialExpanded = null,
}: {
  project: Project;
  admin: boolean;
  initialExpanded?: IntegrationProvider | null;
}) {
  const { data, error, reload, retry } = useDestinationData(project.team.id, project.id);
  const [openedProviders, setOpenedProviders] = useState<IntegrationProvider[]>(() =>
    admin && initialExpanded ? [initialExpanded] : [],
  );

  const focusOnOpen = useRef<IntegrationProvider | null>(null);
  const focusOnDismiss = useRef<IntegrationProvider | null>(null);
  const pickerButtonRefs = useRef<Partial<Record<IntegrationProvider, HTMLButtonElement | null>>>({});
  const isFocusTarget = useCallback((provider: IntegrationProvider) => focusOnOpen.current === provider, []);
  const consumeFocusTarget = useCallback((provider: IntegrationProvider) => {
    if (focusOnOpen.current !== provider) return false;
    focusOnOpen.current = null;
    return true;
  }, []);
  const dismissProvider = useCallback((provider: IntegrationProvider) => {
    if (focusOnOpen.current === provider) focusOnOpen.current = null;
    focusOnDismiss.current = provider;
    setOpenedProviders((prev) => prev.filter((item) => item !== provider));
  }, []);

  useEffect(() => {
    const provider = focusOnDismiss.current;
    if (!provider || openedProviders.includes(provider)) return;
    focusOnDismiss.current = null;
    pickerButtonRefs.current[provider]?.focus();
  }, [openedProviders]);
  // Nothing loaded yet: there are no cards to show, only the way to try again.
  if (error && !data) {
    return (
      <div className="rounded-xl bg-elevated px-4 py-3.5">
        <LoadError variant="inline" compact message={error} onRetry={retry} />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl bg-elevated px-4 py-3.5">
        <Loading />
      </div>
    );
  }

  if (!admin) {
    const configured = DESTINATION_PROVIDERS.filter(({ provider }) =>
      data.destinations.some((d) => d.provider === provider),
    );
    if (configured.length === 0) {
      return (
        <div className="rounded-xl bg-elevated px-4 py-3.5">
          <p className="text-sm text-muted">No destinations configured.</p>
        </div>
      );
    }
    return (
      <div className="space-y-3">
        {configured.map(({ provider, name }) => {
          const summary = destinationSummary(provider, data.destinations, data.state.connections);
          const summaryText = summary.target ? `${summary.target} · ${summary.status}` : summary.status;
          return (
            <div key={provider} className="flex items-center gap-3 rounded-xl bg-elevated px-4 py-3.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-interactive-hover text-emphasis">
                <ProviderMark provider={provider} className="size-4" />
              </span>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-sm font-bold text-emphasis">{name}</span>
                <span className="truncate text-xs text-muted" title={summaryText}>
                  {summaryText}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const activeSet = new Set<IntegrationProvider>();
  for (const d of data.destinations) activeSet.add(d.provider);
  for (const c of data.state.connections) activeSet.add(c.provider);

  const activeProviders = DESTINATION_PROVIDERS.filter(({ provider }) => activeSet.has(provider));
  const pickedProviders = openedProviders.filter((provider) => !activeSet.has(provider));
  // Once saved, a card belongs to the active list. Removing its last
  // connection should return it to the picker without a page reload.
  if (pickedProviders.length !== openedProviders.length) setOpenedProviders(pickedProviders);
  const shownProviders: IntegrationProvider[] = [
    ...activeProviders.map(({ provider }) => provider),
    ...pickedProviders,
  ];
  const shownSet = new Set<IntegrationProvider>(shownProviders);

  const availableToAdd = DESTINATION_PROVIDERS.filter(
    ({ provider }) => !shownSet.has(provider) && isProviderAvailable(provider, data.state),
  );
  const unavailable = DESTINATION_PROVIDERS.filter(
    ({ provider }) => !shownSet.has(provider) && !isProviderAvailable(provider, data.state),
  );

  return (
    <DestinationDataProvider
      teamId={project.team.id}
      projectId={project.id}
      value={{ data, error: null, reload, retry }}
    >
      <div className="space-y-3">
        {/* A reload failed: keep the active cards and picker in reach. */}
        {error && (
          <div className="rounded-xl bg-elevated px-4 py-3.5">
            <LoadError variant="inline" compact message={error} onRetry={retry} />
          </div>
        )}
        {shownProviders.map((provider) => (
          <DestinationPanel
            key={provider}
            provider={provider}
            project={project}
            onDismiss={activeSet.has(provider) ? undefined : dismissProvider}
            isFocusTarget={isFocusTarget}
            consumeFocusTarget={consumeFocusTarget}
          />
        ))}
        {availableToAdd.length > 0 && (
          <div className="space-y-3 rounded-xl bg-elevated px-4 py-3.5">
            <h3 className="text-sm font-bold text-emphasis">Add destination</h3>
            <div className="flex flex-wrap gap-2">
              {availableToAdd.map(({ provider, name }) => (
                <Button
                  key={provider}
                  ref={(el) => {
                    pickerButtonRefs.current[provider] = el;
                  }}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    focusOnDismiss.current = null;
                    focusOnOpen.current = provider;
                    setOpenedProviders((prev) => (prev.includes(provider) ? prev : [...prev, provider]));
                  }}
                >
                  <ProviderMark provider={provider} className="size-4" />
                  {name}
                </Button>
              ))}
            </div>
          </div>
        )}
        {unavailable.length > 0 && (
          <details className="text-xs text-muted">
            <summary className="cursor-pointer hover:text-default">
              {unavailable.length === 1 ? "1 destination needs setup" : `${unavailable.length} destinations need setup`}
            </summary>
            <p className="mt-2 text-default">{unavailable.map(({ name }) => name).join(", ")}</p>
            <p className="mt-1">
              The server administrator needs to configure these integrations before you can connect them.{" "}
              {SUPPORT_URL ? (
                <a href={SUPPORT_URL} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  Contact support
                </a>
              ) : (
                <a
                  href="https://github.com/tellfix/tellfix/blob/main/docs/self-hosting.md#settings-for-each-option"
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2"
                >
                  Setup instructions
                </a>
              )}
            </p>
          </details>
        )}
      </div>
    </DestinationDataProvider>
  );
}
