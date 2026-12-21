import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { IntegrationProvider } from "@tellfix/shared";

export interface DestinationEditorProps {
  projectId: string;
  projectName: string;
  teamId: string;
  teamName: string;
}

type DestinationEditorComponent = ComponentType<DestinationEditorProps>;
type DestinationEditorLoader = () => Promise<{ default: DestinationEditorComponent }>;

/** Dynamic import loaders for each destination provider editor. */
export const destinationEditorLoaders: Record<IntegrationProvider, DestinationEditorLoader> = {
  github: () => import("../components/GithubDestination").then((m) => ({ default: m.GithubDestination })),
  "azure-devops": () =>
    import("../components/AzureDevopsDestination").then((m) => ({ default: m.AzureDevopsDestination })),
  gitlab: () => import("../components/GitlabDestination").then((m) => ({ default: m.GitlabDestination })),
  jira: () => import("../components/JiraDestination").then((m) => ({ default: m.JiraDestination })),
  linear: () => import("../components/LinearDestination").then((m) => ({ default: m.LinearDestination })),
  shortcut: () => import("../components/ShortcutDestination").then((m) => ({ default: m.ShortcutDestination })),
  clickup: () => import("../components/ClickupDestination").then((m) => ({ default: m.ClickupDestination })),
  trello: () => import("../components/TrelloDestination").then((m) => ({ default: m.TrelloDestination })),
  asana: () => import("../components/AsanaDestination").then((m) => ({ default: m.AsanaDestination })),
  zendesk: () => import("../components/ZendeskDestination").then((m) => ({ default: m.ZendeskDestination })),
  intercom: () => import("../components/IntercomDestination").then((m) => ({ default: m.IntercomDestination })),
  notion: () => import("../components/NotionDestination").then((m) => ({ default: m.NotionDestination })),
  monday: () => import("../components/MondayDestination").then((m) => ({ default: m.MondayDestination })),
  basecamp: () => import("../components/BasecampDestination").then((m) => ({ default: m.BasecampDestination })),
  wrike: () => import("../components/WrikeDestination").then((m) => ({ default: m.WrikeDestination })),
  teamwork: () => import("../components/TeamworkDestination").then((m) => ({ default: m.TeamworkDestination })),
  slack: () => import("../components/SlackDestination").then((m) => ({ default: m.SlackDestination })),
  teams: () => import("../components/ChatDestination").then((m) => ({ default: m.TeamsDestination })),
  discord: () => import("../components/ChatDestination").then((m) => ({ default: m.DiscordDestination })),
  webhook: () => import("../components/WebhookDestination").then((m) => ({ default: m.WebhookDestination })),
};

function makeLazyEditor(provider: IntegrationProvider): LazyExoticComponent<DestinationEditorComponent> {
  return lazy(() => destinationEditorLoaders[provider]());
}

/** Stable module-level lazy components keyed by provider so cards keep local state across renders. */
export const destinationEditors: Record<IntegrationProvider, LazyExoticComponent<DestinationEditorComponent>> = {
  github: makeLazyEditor("github"),
  "azure-devops": makeLazyEditor("azure-devops"),
  gitlab: makeLazyEditor("gitlab"),
  jira: makeLazyEditor("jira"),
  linear: makeLazyEditor("linear"),
  shortcut: makeLazyEditor("shortcut"),
  clickup: makeLazyEditor("clickup"),
  trello: makeLazyEditor("trello"),
  asana: makeLazyEditor("asana"),
  zendesk: makeLazyEditor("zendesk"),
  intercom: makeLazyEditor("intercom"),
  notion: makeLazyEditor("notion"),
  monday: makeLazyEditor("monday"),
  basecamp: makeLazyEditor("basecamp"),
  wrike: makeLazyEditor("wrike"),
  teamwork: makeLazyEditor("teamwork"),
  slack: makeLazyEditor("slack"),
  teams: makeLazyEditor("teams"),
  discord: makeLazyEditor("discord"),
  webhook: makeLazyEditor("webhook"),
};

/** Replaces a provider's cached lazy wrapper after a failed import so Try again re-fetches it. */
export function resetDestinationEditor(provider: IntegrationProvider): void {
  destinationEditors[provider] = makeLazyEditor(provider);
}

/** Replaces every provider's cached lazy wrapper (for test isolation). */
export function resetAllDestinationEditors(): void {
  for (const provider of Object.keys(destinationEditors) as IntegrationProvider[]) {
    destinationEditors[provider] = makeLazyEditor(provider);
  }
}
