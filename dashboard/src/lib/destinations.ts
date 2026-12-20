import type {
  IntegrationConnection,
  IntegrationProvider,
  IntegrationsState,
  ProjectDestination,
} from "@tellfix/shared";

export const DESTINATION_PROVIDERS: ReadonlyArray<{ provider: IntegrationProvider; name: string }> = [
  { provider: "github", name: "GitHub" },
  { provider: "azure-devops", name: "Azure DevOps" },
  { provider: "gitlab", name: "GitLab" },
  { provider: "jira", name: "Jira" },
  { provider: "linear", name: "Linear" },
  { provider: "shortcut", name: "Shortcut" },
  { provider: "clickup", name: "ClickUp" },
  { provider: "trello", name: "Trello" },
  { provider: "asana", name: "Asana" },
  { provider: "zendesk", name: "Zendesk" },
  { provider: "intercom", name: "Intercom" },
  { provider: "notion", name: "Notion" },
  { provider: "monday", name: "Monday.com" },
  { provider: "basecamp", name: "Basecamp" },
  { provider: "wrike", name: "Wrike" },
  { provider: "teamwork", name: "Teamwork" },
  { provider: "slack", name: "Slack" },
  { provider: "teams", name: "Microsoft Teams" },
  { provider: "discord", name: "Discord" },
  { provider: "webhook", name: "Webhook" },
];

const OAUTH_PROVIDERS = [
  "github",
  "slack",
  "linear",
  "gitlab",
  "jira",
  "clickup",
  "trello",
  "asana",
  "notion",
  "zendesk",
  "intercom",
  "monday",
  "basecamp",
  "wrike",
  "teamwork",
] as const;
export type OAuthCallbackProvider = (typeof OAUTH_PROVIDERS)[number];

/** Returns the provider that just redirected back from OAuth, if any. */
export function oauthCallbackProvider(params: URLSearchParams): OAuthCallbackProvider | null {
  for (const provider of OAUTH_PROVIDERS) {
    if (params.has(provider)) return provider;
  }
  return null;
}

/** A copy of the params without any OAuth callback outcome. */
export function withoutOauthParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const provider of OAUTH_PROVIDERS) next.delete(provider);
  return next;
}

/** Whether a provider is configured and available on this deployment. */
export function isProviderAvailable(provider: IntegrationProvider, state: IntegrationsState): boolean {
  switch (provider) {
    case "github":
      return state.github.available;
    case "azure-devops":
      return state.azureDevops.available;
    case "gitlab":
      return state.gitlab?.available ?? false;
    case "jira":
      return state.jira?.available ?? false;
    case "linear":
      return state.linear?.available ?? false;
    case "shortcut":
      return state.shortcut?.available ?? false;
    case "clickup":
      return state.clickup?.available ?? false;
    case "trello":
      return state.trello?.available ?? false;
    case "asana":
      return state.asana?.available ?? false;
    case "zendesk":
      return state.zendesk?.available ?? false;
    case "intercom":
      return state.intercom?.available ?? false;
    case "notion":
      return state.notion?.available ?? false;
    case "monday":
      return state.monday?.available ?? false;
    case "basecamp":
      return state.basecamp?.available ?? false;
    case "wrike":
      return state.wrike?.available ?? false;
    case "teamwork":
      return state.teamwork?.available ?? false;
    case "slack":
      return state.slack?.available ?? false;
    case "teams":
      return state.teams?.available ?? false;
    case "discord":
      return state.discord?.available ?? false;
    case "webhook":
      return state.webhook?.available ?? false;
  }
}

/** Quiet footer copy listing how many providers are unavailable on this deployment. */
export function unavailableProvidersNotice(count: number, hasOther: boolean): string {
  const noun = hasOther
    ? count === 1
      ? "other provider is"
      : "other providers are"
    : count === 1
      ? "provider is"
      : "providers are";
  return `${count} ${noun} not set up on this deployment.`;
}

export type DestinationSummaryStatus = "Sending" | "Paused" | "Not configured";

export interface DestinationSummary {
  target: string | null;
  status: DestinationSummaryStatus;
}

/** Summarizes a provider's configured target and neutral status without exposing secrets. */
export function destinationSummary(
  provider: IntegrationProvider,
  destinations: ProjectDestination[],
  connections: IntegrationConnection[],
): DestinationSummary {
  if (provider === "webhook") {
    const webhooks = destinations.filter((d) => d.provider === "webhook");
    const first = webhooks[0];
    if (!first) return { target: null, status: "Not configured" };
    const status: DestinationSummaryStatus = webhooks.some((w) => w.enabled) ? "Sending" : "Paused";
    if (webhooks.length > 1) return { target: `${webhooks.length} endpoints`, status };
    const conn = connections.find((c) => c.id === first.connectionId);
    return { target: conn?.label || first.label || "Endpoint", status };
  }

  const dest = destinations.find((d) => d.provider === provider);
  if (!dest) return { target: null, status: "Not configured" };
  const conn = connections.find((c) => c.id === dest.connectionId);
  const status: DestinationSummaryStatus = dest.enabled ? "Sending" : "Paused";

  switch (dest.provider) {
    case "github":
      return { target: `${dest.config.owner}/${dest.config.repo}`, status };
    case "azure-devops":
      return { target: `${dest.config.project.name} / ${dest.config.team.name}`, status };
    case "gitlab":
      return { target: dest.config.project.pathWithNamespace, status };
    case "jira":
      return {
        target: conn?.label
          ? `${conn.label} / ${dest.config.project.key}`
          : `${dest.config.project.name} (${dest.config.project.key})`,
        status,
      };
    case "linear":
      return {
        target: conn?.label
          ? `${conn.label} / ${dest.config.team.key}`
          : `${dest.config.team.name} (${dest.config.team.key})`,
        status,
      };
    case "shortcut":
      return {
        target: dest.config.group
          ? `${dest.config.workflow.name} / ${dest.config.group.name}`
          : dest.config.workflow.name,
        status,
      };
    case "clickup":
      return {
        target: dest.config.folder
          ? `${dest.config.space.name} / ${dest.config.folder.name} / ${dest.config.list.name}`
          : `${dest.config.space.name} / ${dest.config.list.name}`,
        status,
      };
    case "trello":
      return { target: `${dest.config.board.name} / ${dest.config.list.name}`, status };
    case "asana":
      return {
        target: dest.config.section
          ? `${dest.config.project.name} / ${dest.config.section.name}`
          : dest.config.project.name,
        status,
      };
    case "zendesk":
      return {
        target: dest.config.group
          ? `${dest.config.subdomain}.zendesk.com / ${dest.config.group.name}`
          : `${dest.config.subdomain}.zendesk.com`,
        status,
      };
    case "intercom":
      return {
        target: dest.config.team
          ? `${dest.config.workspace.name} / ${dest.config.team.name}`
          : dest.config.workspace.name,
        status,
      };
    case "notion":
      return { target: `${dest.config.workspace.name} / ${dest.config.dataSource.name}`, status };
    case "monday":
      return {
        target: dest.config.group ? `${dest.config.board.name} / ${dest.config.group.name}` : dest.config.board.name,
        status,
      };
    case "basecamp":
      return { target: `${dest.config.project.name} / ${dest.config.todolist.name}`, status };
    case "wrike":
      return { target: `${dest.config.space.name} / ${dest.config.folder.name}`, status };
    case "teamwork":
      return { target: `${dest.config.project.name} / ${dest.config.tasklist.name}`, status };
    case "slack":
      return { target: `#${dest.config.channel.name}`, status };
    case "teams":
    case "discord":
      return { target: conn?.label || dest.label || null, status };
    case "webhook":
      return { target: conn?.label || dest.label || "Endpoint", status };
  }
}
