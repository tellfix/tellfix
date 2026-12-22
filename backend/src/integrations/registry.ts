import {
  asanaTasks,
  intercomConversations,
  zendeskTickets,
  azureDevopsWorkItems,
  basecampTodos,
  clickupTasks,
  discordMessages,
  githubApp,
  githubIssues,
  gitlabIssues,
  linearIssues,
  mondayItems,
  shortcutStories,
  jiraIssues,
  slackMessages,
  teamsMessages,
  trelloCards,
  wrikeTasks,
  teamworkTasks,
  notionPages,
  webhook as webhookDestination,
  type Destination,
  type GithubApp,
  type WebhookDestination,
} from "@tellfix/integrations";
import type { IntegrationProvider } from "@tellfix/shared";

import type { ConnectionRecord, DestinationRecord, IntegrationStore } from "../store/types.ts";
import { asanaAccess, tasksOptions as asanaTasksOptions, type AsanaSettings } from "./asana.ts";
import { basecampAccess, todosOptions, type BasecampSettings } from "./basecamp.ts";
import { tasksOptions as wrikeTasksOptions, wrikeGrant, type WrikeSettings } from "./wrike.ts";
import { tasksOptions as teamworkTasksOptions, teamworkGrant, type TeamworkSettings } from "./teamwork.ts";
import { openChatEndpoint } from "./chat.ts";
import { conversationsOptions, type IntercomSettings, type ReporterEmails } from "./intercom.ts";
import { ticketsOptions as zendeskTicketsOptions, type ZendeskSettings } from "./zendesk.ts";
import { authFor, workItemsOptions, type AzureDevopsSettings } from "./azure-devops.ts";
import { tasksOptions, type ClickupSettings } from "./clickup.ts";
import { gitlabAccess, issuesOptions as gitlabIssuesOptions, type GitlabSettings } from "./gitlab.ts";
import { issuesOptions, linearAccess, type LinearSettings } from "./linear.ts";
import { itemsOptions, mondayAccess, type MondaySettings } from "./monday.ts";
import { notionAccess, pagesOptions, type NotionSettings } from "./notion.ts";
import { openShortcut, storiesOptions, type ShortcutSettings } from "./shortcut.ts";
import { issuesOptions as jiraIssuesOptions, jiraAccess, type JiraSettings } from "./jira.ts";
import { messagesOptions, type SlackSettings } from "./slack.ts";
import { cardsOptions, trelloAccess, type TrelloSettings } from "./trello.ts";
import { openToken } from "./tokens.ts";
import { openEndpoint, type WebhookSettings, webhookTransport } from "./webhook.ts";

export { PROVIDER_NAME } from "./tokens.ts";

/** A GitHub App of your own. */
export interface GithubAppSettings {
  appId: string;
  slug: string;
  /** PKCS#8 PEM, raw or base64. */
  privateKey: string;
  /** The app's OAuth client: proves the installing user owns the install. */
  clientId: string;
  clientSecret: string;
  /** Verifies /webhooks/github. Without it every event is refused. */
  webhookSecret?: string;
}

/** Which trackers this deployment can send to. A provider left out answers
 *  503 and the dashboard says it isn't set up. */
export interface IntegrationsOptions {
  github?: GithubAppSettings;
  azureDevops?: AzureDevopsSettings;
  slack?: SlackSettings;
  linear?: LinearSettings;
  webhook?: WebhookSettings;
  shortcut?: ShortcutSettings;
  clickup?: ClickupSettings;
  gitlab?: GitlabSettings;
  jira?: JiraSettings;
  trello?: TrelloSettings;
  asana?: AsanaSettings;
  zendesk?: ZendeskSettings;
  intercom?: IntercomSettings;
  notion?: NotionSettings;
  monday?: MondaySettings;
  basecamp?: BasecampSettings;
  wrike?: WrikeSettings;
  teamwork?: TeamworkSettings;
}

/** What sending needs from the deployment besides each tool's settings:
 *  its own address, where a Trello card's webhook calls back and what
 *  Asana wants named when a token is refreshed. */
interface IntegrationsContext {
  publicUrl: string;
}

/** What the routes and delivery ask of a deployment's integrations. One per
 *  app, so the GitHub App's token cache lives and dies with it. */
export interface Integrations {
  readonly github: GithubAppSettings | null;
  readonly azureDevops: AzureDevopsSettings | null;
  readonly slack: SlackSettings | null;
  readonly linear: LinearSettings | null;
  readonly webhook: WebhookSettings | null;
  readonly shortcut: ShortcutSettings | null;
  readonly clickup: ClickupSettings | null;
  readonly gitlab: GitlabSettings | null;
  readonly jira: JiraSettings | null;
  readonly trello: TrelloSettings | null;
  readonly asana: AsanaSettings | null;
  readonly zendesk: ZendeskSettings | null;
  readonly intercom: IntercomSettings | null;
  readonly notion: NotionSettings | null;
  readonly monday: MondaySettings | null;
  readonly basecamp: BasecampSettings | null;
  readonly wrike: WrikeSettings | null;
  readonly teamwork: TeamworkSettings | null;
  /** Whether this deployment can use the provider. Routes answer 503 when not. */
  configured(provider: IntegrationProvider): boolean;
  /** Throws when GitHub isn't configured. */
  githubApp(): GithubApp;
  /** The sender and the sealed credentials it will use, including any refresh.
   *  A rejection applies only while the connection still holds those credentials.
   *  Throws when the connection's credentials can't be read. `store` keeps
   *  the tokens a Linear, gitlab.com, Jira, Trello, Asana, Notion, Monday.com, Basecamp or Wrike connection refreshes on the way
   *  (and Jira hands a refresh to the Team's other sites signed in with it).
   *  `project`: the destination's project, whose reporter-email opt-in says
   *  whether Intercom may email the reporter. */
  destinationFor(
    dest: DestinationRecord,
    conn: ConnectionRecord,
    store: Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "listConnections">,
    project?: ReporterEmails | null,
  ): Promise<{ destination: Destination; credentials: ConnectionRecord["credentials"] }>;
  /** A webhook destination's sender, for events other than a new report.
   *  Throws as `destinationFor` does, and when webhooks aren't configured. */
  webhookFor(dest: DestinationRecord & { provider: "webhook" }, conn: ConnectionRecord): Promise<WebhookDestination>;
}

/** What a feature request is labelled when its destination doesn't say:
 *  the label GitHub creates in every new repository for one. */
const DEFAULT_FEATURE_LABELS = ["enhancement"];

/** The picture beside Tellfix's Discord posts: the logo on tellfix.app. */
const DISCORD_AVATAR_URL = "https://tellfix.app/assets/tellfix-logo.png";

function using({ credentials }: Pick<ConnectionRecord, "credentials">, destination: Destination) {
  return { destination, credentials };
}

export function createIntegrations(options: IntegrationsOptions = {}, context?: IntegrationsContext): Integrations {
  const github = options.github ?? null;
  const azureDevops = options.azureDevops ?? null;
  const slack = options.slack ?? null;
  const linear = options.linear ?? null;
  const webhook = options.webhook ?? null;
  const shortcut = options.shortcut ?? null;
  const clickup = options.clickup ?? null;
  const gitlab = options.gitlab ?? null;
  const jira = options.jira ?? null;
  const trello = options.trello ?? null;
  const asana = options.asana ?? null;
  const zendesk = options.zendesk ?? null;
  const intercom = options.intercom ?? null;
  const notion = options.notion ?? null;
  const monday = options.monday ?? null;
  const basecamp = options.basecamp ?? null;
  const wrike = options.wrike ?? null;
  const teamwork = options.teamwork ?? null;
  let app: GithubApp | null = null;

  const integrations: Integrations = {
    github,
    azureDevops,
    slack,
    linear,
    webhook,
    shortcut,
    clickup,
    gitlab,
    jira,
    trello,
    asana,
    zendesk,
    intercom,
    notion,
    monday,
    basecamp,
    wrike,
    teamwork,
    configured(provider) {
      switch (provider) {
        case "github":
          return github !== null;
        // Tokens are stored, so they need a key to be sealed with.
        case "azure-devops":
          return azureDevops !== null;
        case "slack":
          return slack !== null;
        case "linear":
          return linear !== null;
        // Teams and Discord are pasted URLs, kept and checked like a webhook's.
        case "webhook":
        case "teams":
        case "discord":
          return webhook !== null;
        case "shortcut":
          return shortcut !== null;
        case "clickup":
          return clickup !== null;
        // A Team's own server connects with a pasted token, so the key is
        // enough; gitlab.com's OAuth app is on top of that.
        case "gitlab":
          return gitlab !== null;
        case "jira":
          return jira !== null;
        case "trello":
          return trello !== null;
        case "asana":
          return asana !== null;
        case "zendesk":
          return zendesk !== null;
        case "intercom":
          return intercom !== null;
        case "notion":
          return notion !== null;
        case "monday":
          return monday !== null;
        case "basecamp":
          return basecamp !== null;
        case "wrike":
          return wrike !== null;
        case "teamwork":
          return teamwork !== null;
      }
    },
    githubApp() {
      if (!github) throw new Error("GitHub App is not configured");
      app ??= githubApp({
        appId: github.appId,
        privateKey: decodePrivateKey(github.privateKey),
        clientId: github.clientId,
        clientSecret: github.clientSecret,
      });
      return app;
    },
    async destinationFor(dest, conn, store, project) {
      switch (dest.provider) {
        case "github":
          return using(
            conn,
            githubIssues({
              owner: dest.config.owner,
              repo: dest.config.repo,
              labels: dest.config.labels,
              // Destinations saved before feature requests have no featureLabels.
              featureLabels: dest.config.featureLabels ?? DEFAULT_FEATURE_LABELS,
              token: () => integrations.githubApp().installationToken(conn.externalId),
            }),
          );
        case "azure-devops": {
          if (!azureDevops) throw new Error("Azure DevOps is not configured");
          return using(
            conn,
            azureDevopsWorkItems(workItemsOptions(azureDevops, dest.config, await authFor(azureDevops, conn))),
          );
        }
        case "slack": {
          if (!slack) throw new Error("Slack is not configured");
          return using(
            conn,
            slackMessages(messagesOptions(slack, dest.config, await openToken(slack.encryptionKey, conn))),
          );
        }
        case "linear": {
          if (!linear) throw new Error("Linear is not configured");
          const access = await linearAccess(linear, store, conn);
          return using(access, linearIssues(issuesOptions(linear, dest.config, access.token)));
        }
        case "webhook":
          return using(conn, await integrations.webhookFor(dest, conn));
        case "teams": {
          if (!webhook) throw new Error("Microsoft Teams is not configured");
          const endpoint = await openChatEndpoint(webhook.encryptionKey, conn);
          return using(
            conn,
            teamsMessages({
              url: endpoint.url,
              ...(endpoint.feature && { featureUrl: endpoint.feature.url }),
              allowPrivateUrls: webhook.allowPrivateUrls,
              ...webhookTransport(webhook),
            }),
          );
        }
        case "discord": {
          if (!webhook) throw new Error("Discord is not configured");
          return using(
            conn,
            discordMessages({
              ...(await openChatEndpoint(webhook.encryptionKey, conn)),
              avatarUrl: DISCORD_AVATAR_URL,
              allowPrivateUrls: webhook.allowPrivateUrls,
              ...webhookTransport(webhook),
            }),
          );
        }
        case "shortcut": {
          if (!shortcut) throw new Error("Shortcut is not configured");
          return using(
            conn,
            shortcutStories(storiesOptions(shortcut, dest.config, await openShortcut(shortcut, conn))),
          );
        }
        case "jira": {
          if (!jira) throw new Error("Jira is not configured");
          const access = await jiraAccess(jira, store, conn);
          return using(access, jiraIssues(jiraIssuesOptions(jira, dest.config, conn, access.token)));
        }
        case "gitlab": {
          if (!gitlab) throw new Error("GitLab is not configured");
          const access = await gitlabAccess(gitlab, store, conn);
          return using(access, gitlabIssues(gitlabIssuesOptions(dest.config, access)));
        }
        case "clickup": {
          if (!clickup) throw new Error("ClickUp is not configured");
          return using(
            conn,
            clickupTasks(tasksOptions(clickup, dest.config, await openToken(clickup.encryptionKey, conn))),
          );
        }
        case "trello": {
          if (!trello) throw new Error("Trello is not configured");
          if (!context) throw new Error("Trello needs the deployment's public URL");
          const access = await trelloAccess(trello, store, conn);
          return using(access, trelloCards(cardsOptions(trello, context.publicUrl, conn, dest.config, access.token)));
        }
        case "asana": {
          if (!asana) throw new Error("Asana is not configured");
          if (!context) throw new Error("Asana needs the deployment's public URL");
          const access = await asanaAccess(asana, store, context.publicUrl, conn);
          return using(access, asanaTasks(asanaTasksOptions(asana, dest.config, access.token)));
        }
        case "zendesk": {
          if (!zendesk) throw new Error("Zendesk is not configured");
          return using(
            conn,
            zendeskTickets(zendeskTicketsOptions(zendesk, dest.config, await openToken(zendesk.encryptionKey, conn))),
          );
        }
        case "intercom": {
          if (!intercom) throw new Error("Intercom is not configured");
          return using(
            conn,
            intercomConversations(
              conversationsOptions(intercom, dest.config, await openToken(intercom.encryptionKey, conn), project),
            ),
          );
        }
        case "notion": {
          if (!notion) throw new Error("Notion is not configured");
          const access = await notionAccess(notion, store, conn);
          return using(access, notionPages(pagesOptions(notion, dest.config, access.token)));
        }
        case "monday": {
          if (!monday) throw new Error("Monday.com is not configured");
          if (!context) throw new Error("Monday.com needs the deployment's public URL");
          const access = await mondayAccess(monday, store, context.publicUrl, conn);
          return using(access, mondayItems(itemsOptions(monday, dest.config, access.token)));
        }
        case "basecamp": {
          if (!basecamp) throw new Error("Basecamp is not configured");
          if (!context) throw new Error("Basecamp needs the deployment's public URL");
          const access = await basecampAccess(basecamp, store, context.publicUrl, conn);
          return using(access, basecampTodos(todosOptions(basecamp, dest.config, access.token)));
        }
        case "wrike": {
          if (!wrike) throw new Error("Wrike is not configured");
          if (!context) throw new Error("Wrike needs the deployment's public URL");
          const grant = await wrikeGrant(wrike, store, context.publicUrl, conn);
          return using(grant, wrikeTasks(wrikeTasksOptions(dest.config, grant)));
        }
        case "teamwork": {
          if (!teamwork) throw new Error("Teamwork is not configured");
          // A site this server won't send the token to throws as a refused
          // token does, and the send marks the connection.
          const grant = await teamworkGrant(teamwork, conn);
          return using(conn, teamworkTasks(teamworkTasksOptions(dest.config, grant)));
        }
      }
    },
    async webhookFor(dest, conn) {
      if (!webhook) throw new Error("Webhooks are not configured");
      const { url, secret, previousSecret, previousSecretUntil } = await openEndpoint(webhook.encryptionKey, conn);
      return webhookDestination({
        url,
        secret,
        // Only there while it still signs (openEndpoint).
        ...(previousSecret &&
          previousSecretUntil && { previousSecret: { secret: previousSecret, until: new Date(previousSecretUntil) } }),
        projectId: dest.projectId,
        allowPrivateUrls: webhook.allowPrivateUrls,
        ...webhookTransport(webhook),
      });
    },
  };
  return integrations;
}

function decodePrivateKey(value: string): string {
  if (value.includes("-----BEGIN")) return value;
  return Buffer.from(value, "base64").toString("utf8");
}
