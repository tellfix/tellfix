import { useState } from "react";
import type { IntegrationProvider, Project } from "@tellfix/shared";

import { DESTINATION_PROVIDERS, destinationSummary } from "../lib/destinations";
import { useDestinationData } from "../lib/use-destination-data";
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
  const [expanded, setExpanded] = useState<IntegrationProvider | null>(() => (admin ? initialExpanded : null));

  // Nothing loaded yet: there are no rows to show, only the way to try again.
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

  const toggle = (provider: IntegrationProvider) => {
    if (expanded === provider) {
      setExpanded(null);
      reload();
    } else {
      if (expanded !== null) reload();
      setExpanded(provider);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* A reload after Hide failed: keep the rows (and every form) in reach. */}
      {error && (
        <div className="rounded-xl bg-elevated px-4 py-3.5">
          <LoadError variant="inline" compact message={error} onRetry={retry} />
        </div>
      )}
      {DESTINATION_PROVIDERS.map(({ provider, name }) => {
        const isExpanded = admin && expanded === provider;
        const summary = destinationSummary(provider, data.destinations, data.state.connections);
        const summaryText = summary.target ? `${summary.target} · ${summary.status}` : summary.status;

        return (
          <div key={provider} className="rounded-xl bg-elevated">
            <div className={`flex items-center justify-between gap-3 px-4 ${isExpanded ? "pt-3.5 pb-1" : "py-3.5"}`}>
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-interactive-hover text-emphasis">
                  <ProviderMark provider={provider} className="size-4" />
                </span>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-sm font-bold text-emphasis">{name}</span>
                  {/* The open form shows its own, current state; the summary
                      was read before it and goes stale on the first save. */}
                  {!isExpanded && <span className="truncate text-xs text-muted">{summaryText}</span>}
                </div>
              </div>
              {admin && (
                <Button
                  type="button"
                  variant={isExpanded ? "ghost" : "secondary"}
                  size="sm"
                  aria-expanded={isExpanded}
                  onClick={() => toggle(provider)}
                >
                  {isExpanded ? "Hide" : "Configure"}
                </Button>
              )}
            </div>
            {isExpanded && <DestinationFormPanel provider={provider} project={project} />}
          </div>
        );
      })}
    </div>
  );
}
