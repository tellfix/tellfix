import { useRef, useState } from "react";
import type { IntegrationProvider, Project } from "@tellfix/shared";

import { DESTINATION_PROVIDERS, destinationSummary, isProviderAvailable } from "../lib/destinations";
import { SUPPORT_URL } from "../lib/support";
import { DestinationDataProvider, useDestinationData } from "../lib/use-destination-data";
import { AsanaDestination } from "./AsanaDestination";
import { BasecampDestination } from "./BasecampDestination";
import { IntercomDestination } from "./IntercomDestination";
import { ZendeskDestination } from "./ZendeskDestination";
import { AzureDevopsDestination } from "./AzureDevopsDestination";
import { DiscordDestination, TeamsDestination } from "./ChatDestination";
import { ClickupDestination } from "./ClickupDestination";
import { GithubDestination } from "./GithubDestination";
import { GitlabDestination } from "./GitlabDestination";
import { JiraDestination } from "./JiraDestination";
import { LinearDestination } from "./LinearDestination";
import { MondayDestination } from "./MondayDestination";
import { NotionDestination } from "./NotionDestination";
import { ProviderMark } from "./ProviderMark";
import { ShortcutDestination } from "./ShortcutDestination";
import { SlackDestination } from "./SlackDestination";
import { TrelloDestination } from "./TrelloDestination";
import { WebhookDestination } from "./WebhookDestination";
import { WrikeDestination } from "./WrikeDestination";
import { TeamworkDestination } from "./TeamworkDestination";
import { Button } from "./ui/button";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";

function DestinationFormPanel({ provider, project }: { provider: IntegrationProvider; project: Project }) {
  switch (provider) {
    case "github":
      return (
        <GithubDestination
          key={`github:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "azure-devops":
      return (
        <AzureDevopsDestination
          key={`azure:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "gitlab":
      return (
        <GitlabDestination
          key={`gitlab:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "jira":
      return (
        <JiraDestination
          key={`jira:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "linear":
      return (
        <LinearDestination
          key={`linear:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "shortcut":
      return (
        <ShortcutDestination
          key={`shortcut:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "clickup":
      return (
        <ClickupDestination
          key={`clickup:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "trello":
      return (
        <TrelloDestination
          key={`trello:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "asana":
      return (
        <AsanaDestination
          key={`asana:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "zendesk":
      return (
        <ZendeskDestination
          key={`zendesk:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "intercom":
      return (
        <IntercomDestination
          key={`intercom:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "notion":
      return (
        <NotionDestination
          key={`notion:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "monday":
      return (
        <MondayDestination
          key={`monday:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "basecamp":
      return (
        <BasecampDestination
          key={`basecamp:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "wrike":
      return (
        <WrikeDestination
          key={`wrike:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "teamwork":
      return (
        <TeamworkDestination
          key={`teamwork:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "slack":
      return (
        <SlackDestination
          key={`slack:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
          teamName={project.team.name}
        />
      );
    case "teams":
      return <TeamsDestination key={`teams:${project.id}`} projectId={project.id} teamId={project.team.id} />;
    case "discord":
      return <DiscordDestination key={`discord:${project.id}`} projectId={project.id} teamId={project.team.id} />;
    case "webhook":
      return (
        <WebhookDestination
          key={`webhook:${project.id}`}
          projectId={project.id}
          projectName={project.name}
          teamId={project.team.id}
        />
      );
  }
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
          <div
            key={provider}
            role="group"
            aria-label={DESTINATION_PROVIDERS.find((entry) => entry.provider === provider)?.name}
            tabIndex={-1}
            ref={(panel) => {
              if (!panel || focusOnOpen.current !== provider) return;
              focusOnOpen.current = null;
              const control = panel.querySelector<HTMLElement>(
                "input:not(:disabled, [type=hidden]), select:not(:disabled), button:not(:disabled), a[href]",
              );
              (control ?? panel).focus();
            }}
          >
            <DestinationFormPanel provider={provider} project={project} />
          </div>
        ))}
        {availableToAdd.length > 0 && (
          <div className="space-y-3 rounded-xl bg-elevated px-4 py-3.5">
            <h3 className="text-sm font-bold text-emphasis">Add destination</h3>
            <div className="flex flex-wrap gap-2">
              {availableToAdd.map(({ provider, name }) => (
                <Button
                  key={provider}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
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
