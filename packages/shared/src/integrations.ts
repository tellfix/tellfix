export const INTEGRATION_PROVIDERS = [
  "github",
  "azure-devops",
  "slack",
  "linear",
  "webhook",
  "teams",
  "discord",
  "shortcut",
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

export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

/** The trackers with two-way status sync: a report and the item it was sent
 *  as move between done and not done together. The backend's syncs
 *  (backend/src/integrations/syncs.ts) can only be for these, and the
 *  plan catalogue (@tellfix/pricing) says which tools sync from this list. */
export const STATUS_SYNC_PROVIDERS = [
  "github",
  "azure-devops",
  "linear",
  "shortcut",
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
] as const satisfies readonly IntegrationProvider[];

export type StatusSyncProvider = (typeof STATUS_SYNC_PROVIDERS)[number];

/** The trackers with two-way comment sync. */
export type CommentSyncProvider = Extract<IntegrationProvider, "github" | "linear" | "jira">;

/** How Tellfix signs in to the tool: as our GitHub App, with an access
 *  token the Customer pasted (Azure DevOps, Shortcut, a GitLab server of
 *  their own), with a token the tool handed over when the Customer approved
 *  our app (Slack, Linear, gitlab.com, Jira, ClickUp, Trello, Asana, Notion, Zendesk,
 *  Intercom, Monday.com, Basecamp, Wrike, Teamwork), or, for a webhook,
 *  by signing each request with a secret Tellfix made for that endpoint.
 *  Microsoft Teams and Discord are `secret` too: their pasted URL is the key. */
export type ConnectionAuth = "app" | "pat" | "oauth" | "secret";

/** `needs_reauth`: the tool rejected the stored credentials. Deliveries stop
 *  until someone connects again. */
export type ConnectionStatus = "active" | "needs_reauth";

/** Team-level link to an external tool: for GitHub, one App installation; for
 *  Azure DevOps, one organization and the token that reaches it; for Slack,
 *  one workspace and our app's token in it; for Linear, one workspace and our
 *  app's tokens there; for Jira, one Atlassian site and the tokens of the
 *  person who approved our app there. Credentials never leave the backend. */
export interface IntegrationConnection {
  id: string;
  provider: IntegrationProvider;
  externalId: string;
  label: string;
  auth: ConnectionAuth;
  status: ConnectionStatus;
  createdAt: string;
  /** Projects in the team that currently have a destination using this connection. */
  usedByProjects?: Array<{ id: string; name: string }>;
}

export interface GithubDestinationConfig {
  owner: string;
  repo: string;
  labels: string[];
  /** Labels for feature requests, in place of `labels`. Absent on
   *  destinations saved before feature requests; those get `enhancement`. */
  featureLabels?: string[];
  /** Whether closing or reopening the issue on one side does the same on the
   *  other. Absent (saved before two-way sync) means on. */
  syncStatus?: boolean;
  /** Whether comments sync both ways between Tellfix and GitHub. Absent means off. */
  syncComments?: boolean;
}

/** Where a work item's sprint comes from. `current` is looked up at send time,
 *  so it follows the team's sprints. */
export type AzureDevopsIterationConfig =
  | { kind: "backlog"; path: string }
  | { kind: "current" }
  | { kind: "fixed"; path: string };

/** Azure DevOps workflow state category, common across Basic, Agile, Scrum, CMMI, and inherited processes. */
export type AzureDevopsStateCategory = "Proposed" | "InProgress" | "Resolved" | "Completed" | "Removed";

/** One workflow state of an Azure DevOps work item type. */
export interface AzureDevopsWorkItemState {
  name: string;
  category: AzureDevopsStateCategory;
}

/** How one kind of report (bug or feature request) is filed. */
export interface AzureDevopsWorkItemConfig {
  /** "Bug", "User Story", ... as the project's process names it. */
  type: string;
  iteration: AzureDevopsIterationConfig;
  tags: string[];
  /** 1 (highest) to 4. Absent when the type has no Priority field. A feature
   *  request's importance overrides it. */
  priority?: number;
  /** Defaults for the type's required fields Tellfix doesn't fill. */
  fields: Array<{ referenceName: string; value: string }>;
  /** Where the report goes (Repro Steps for a Bug). Set by the backend on save. */
  bodyField: string;
  /** Where browser details go, for types that have System Info. Set by the backend. */
  systemInfoField?: string;
  /** State a resolved or closed report moves this type to (Resolved or Completed category). Set by the backend on save. */
  doneState?: string;
  /** State a reopened report moves this type back to (Proposed or InProgress category). Set by the backend on save. */
  reopenState?: string;
  /** Discovered workflow states and their Azure DevOps state categories. Set by the backend on save. */
  states?: AzureDevopsWorkItemState[];
}

/** The Azure DevOps Service Hook subscription Tellfix manages for status sync. */
export interface AzureDevopsHookConfig {
  /** Subscription id when Tellfix registered the Service Hook automatically. */
  id?: string;
  /** Sealed per-destination webhook secret at rest; stripped before leaving the backend. */
  secret?: string;
}

export interface AzureDevopsDestinationConfig {
  organization: string;
  project: { id: string; name: string };
  team: { id: string; name: string };
  /** Puts items on the team's board. */
  areaPath: string;
  /** Email of the person every item is assigned to. */
  assignedTo?: string;
  bug: AzureDevopsWorkItemConfig;
  feature: AzureDevopsWorkItemConfig;
  /** Whether closing or reopening the work item on one side does the same on
   *  the other. Absent (saved before two-way sync) means on. */
  syncStatus?: boolean;
  /** Service Hook metadata for inbound sync. Set by the backend on save. */
  hook?: AzureDevopsHookConfig;
}

/** How an Azure DevOps project tells Tellfix a work item's state changed:
 *  a Service Hook posting to `url` with `X-Tellfix-Secret: <secret>`.
 *  `registered`: Tellfix created the subscription with the PAT; otherwise
 *  an admin adds it in Azure DevOps Project Settings → Service hooks. */
export interface AzureDevopsWebhookSetup {
  url: string;
  secret: string;
  registered: boolean;
}

/** A Slack channel as a destination keeps it: Slack is called with the id;
 *  the name is what it was called when picked, for showing. */
export interface SlackChannelRef {
  id: string;
  name: string;
}

export interface SlackDestinationConfig {
  channel: SlackChannelRef;
  /** Where feature requests post instead. Absent: the same channel. */
  featureChannel?: SlackChannelRef;
  /** Whether Slack alerts include interactive triage controls. Absent means
   *  off: they need Interactivity turned on in the Slack app. */
  interactiveActions?: boolean;
  /** Whether triage changes and public replies post in the alert's thread. Absent means on. */
  threadUpdates?: boolean;
}

/** Something in Linear a destination keeps: Linear is called with the id; the
 *  name is what it was called when picked, for showing. */
export interface LinearRef {
  id: string;
  name: string;
}

/** How one kind of report (bug or feature request) is filed in Linear. */
export interface LinearIssueConfig {
  /** Absent: none. */
  labels: LinearRef[];
  /** The workflow state a new issue starts in. Absent: the team's default
   *  (Triage when the team uses it, else its first Backlog state). */
  state?: LinearRef;
}

export interface LinearDestinationConfig {
  team: LinearTeamSummary;
  /** Absent: no project. */
  project?: LinearRef;
  bug: LinearIssueConfig;
  feature: LinearIssueConfig;
  /** Whether an issue reaching a completed or canceled state on one side
   *  does the same on the other. Absent means on. */
  syncStatus?: boolean;
  /** Whether comments sync both ways between Tellfix and Linear. Absent means off. */
  syncComments?: boolean;
}

/** What a webhook can be sent: a new report, a report's status changing,
 *  and a feature on the board changing status. */
export type WebhookEventType = "issue.created" | "issue.status_changed" | "feature.status_changed";

/** A project's webhook: its connection is the endpoint (URL and signing
 *  secret); a project can send to several. `events` is what it is sent;
 *  absent (every webhook saved before there was a choice) means
 *  `["issue.created"]`, so an automation built on new reports never starts
 *  receiving shapes it wasn't made for. */
export interface WebhookDestinationConfig {
  events?: WebhookEventType[];
}

/** Microsoft Teams (a Workflows webhook) and Discord (a channel webhook)
 *  have nothing to set per project either: their connection holds the URL a
 *  channel posts at, and the one feature requests post at, if another. */
export type ChatWebhookDestinationConfig = Record<string, never>;

/** A Shortcut workflow state as a destination keeps it: Shortcut is called
 *  with the id; the name is what it was called when picked, for showing. */
export interface ShortcutStateRef {
  id: number;
  name: string;
}

export interface ShortcutDestinationConfig {
  workflow: { id: number; name: string };
  /** Where a new story starts, and where a reopened report's story goes back to. */
  state: ShortcutStateRef;
  /** Where a resolved or closed report's story goes: a state of type done. */
  doneState: ShortcutStateRef;
  /** The team (Shortcut calls them groups) every story is given. */
  group?: { id: string; name: string };
  /** Label names; Shortcut makes one that doesn't exist yet. */
  labels: string[];
  /** Whether a story moving in or out of a done state does the same to the
   *  report, and the other way round. Absent means on. */
  syncStatus?: boolean;
}

/** A GitLab project a destination files into. */
export interface GitlabProjectRef {
  id: number;
  /** `group/sub/project`, as it was when picked, for showing. */
  pathWithNamespace: string;
}

export interface GitlabDestinationConfig {
  project: GitlabProjectRef;
  /** Labels for bugs. GitLab makes any that don't exist yet. */
  labels: string[];
  /** Labels for feature requests, in place of `labels`. */
  featureLabels: string[];
  /** Files every issue as confidential. Absent means off. */
  confidential?: boolean;
  /** Whether closing or reopening the issue on one side does the same on the
   *  other. Absent means on. Saved off when the connecting user isn't a
   *  Maintainer of the project, who alone can add the webhook it needs. */
  syncStatus?: boolean;
  /** The project webhook Tellfix made for sync. Set by the backend. */
  hook?: { id: number };
}

/** One of a Jira site's things (a priority, an option of a field) as a
 *  destination keeps it: Jira is called with the id; the name is what it was
 *  called when picked, for showing. */
export interface JiraRef {
  id: string;
  name: string;
}

/** Something in ClickUp a destination names: ClickUp is called with the id;
 *  the name is what it was called when picked, for showing. */
export interface ClickupRef {
  id: string;
  name: string;
}

/** What kind of value a Jira field takes, as far as Tellfix can fill it:
 *  text, a number, one option, or a list of options (by id). */
export type JiraFieldKind = "text" | "number" | "option" | "options";

/** A value for one of an issue type's required fields Tellfix doesn't fill
 *  itself. `value` is the text, the number, or the option's id. */
export interface JiraFieldValue {
  id: string;
  name: string;
  kind: JiraFieldKind;
  value: string;
}

/** How one kind of report (bug or feature request) is filed in Jira. */
export interface JiraIssueConfig {
  issueType: JiraRef;
  /** Jira labels: no spaces. */
  labels: string[];
  /** Absent: the project's default priority (or none, when the type has no
   *  Priority field). */
  priority?: JiraRef;
  /** Defaults for the type's required fields Tellfix doesn't fill. */
  fields: JiraFieldValue[];
  /** Whether the type has the Environment field, which then gets page,
   *  browser, viewport and locale. Set by the backend on save. */
  environment: boolean;
}

export interface JiraDestinationConfig {
  /** The site's address (`https://acme.atlassian.net`), for issue links.
   *  Set by the backend on save, from the connection. */
  siteUrl: string;
  project: { id: string; key: string; name: string };
  bug: JiraIssueConfig;
  feature: JiraIssueConfig;
  /** Whether done in Jira resolves the report, and resolving, closing or
   *  reopening it in Tellfix moves the Jira issue. Absent means on. */
  syncStatus?: boolean;
  /** Whether comments sync both ways between Tellfix and Jira. Absent means off. */
  syncComments?: boolean;
}

/** The webhook ClickUp tells Tellfix about the list's tasks through. The
 *  backend keeps its signing secret, sealed, beside the id; the dashboard is
 *  only ever sent the id. */
export interface ClickupWebhookRef {
  id: string;
  secret?: string;
}

export interface ClickupDestinationConfig {
  /** The Workspace (the API calls them teams). */
  workspace: ClickupRef;
  space: ClickupRef;
  /** Absent for a list that is in no folder. */
  folder?: ClickupRef;
  list: ClickupRef;
  /** The status new tasks start in, and a reopened report's task goes back
   *  to. Absent: the list's first status. */
  status?: string;
  /** Where a resolved or closed report's task goes: one of the list's
   *  statuses, of type closed or done. */
  doneStatus: string;
  /** Tag names, put on every task. */
  tags: string[];
  /** Whether a task moving in or out of a done status does the same to the
   *  report, and the other way round. Absent means on. */
  syncStatus?: boolean;
  /** Absent with sync off, or when ClickUp wouldn't add it. */
  webhook?: ClickupWebhookRef;
}

/** Something in Trello a destination names: Trello is called with the id;
 *  the name is what it was called when picked, for showing. */
export interface TrelloRef {
  id: string;
  name: string;
}

/** A board's label. Trello labels may have no name, only a colour. */
export interface TrelloLabel {
  id: string;
  name: string;
  color?: string;
}

export interface TrelloDestinationConfig {
  board: TrelloRef;
  /** Where new cards go, and a reopened report's card goes back to. */
  list: TrelloRef;
  /** Where a resolved or closed report's card goes; a card moved there
   *  resolves its report. Absent: status sync is off until one is picked. */
  doneList?: TrelloRef;
  /** Put on every card. */
  labels: TrelloLabel[];
  /** Whether a card moving in or out of the done list (or being archived)
   *  does the same to the report, and the other way round. Absent means on,
   *  once there is a done list. */
  syncStatus?: boolean;
}

/** Something in Asana a destination names: Asana is called with the id (its
 *  gid); the name is what it was called when picked, for showing. */
export interface AsanaRef {
  id: string;
  name: string;
}

/** The webhook Asana tells Tellfix about the project's tasks through. The
 *  backend keeps its signing secret, sealed, beside the id, and the key in
 *  its address; the dashboard is only ever sent the id. */
export interface AsanaWebhookRef {
  id: string;
  secret?: string;
  key?: string;
}

export interface AsanaDestinationConfig {
  workspace: AsanaRef;
  project: AsanaRef;
  /** The section new tasks go in. Absent: the project's first. */
  section?: AsanaRef;
  /** The section feature requests go in instead. Absent: `section`. */
  featureSection?: AsanaRef;
  /** Whether a task being marked complete or incomplete does the same to
   *  the report (resolved, or open again), and the other way round. Absent
   *  means on. */
  syncStatus?: boolean;
  /** Absent with sync off, or when Asana wouldn't add it. */
  webhook?: AsanaWebhookRef;
}

/** Something in Zendesk or Intercom a destination names: called with the
 *  id; the name is what it was called when picked, for showing. */
export interface SupportRef {
  id: string;
  name: string;
}

/** A Zendesk destination's status-sync webhook and the trigger that calls
 *  it, both made in the Zendesk account when the destination is saved with
 *  sync on. `secret` is Zendesk's signing secret, sealed; it never leaves
 *  the backend. */
export interface ZendeskWebhookRef {
  id: string;
  triggerId?: string;
  secret?: string;
}

export interface ZendeskDestinationConfig {
  /** The account's subdomain: `<subdomain>.zendesk.com`. The connection's. */
  subdomain: string;
  /** The group new tickets are assigned to. Absent: Zendesk's default. */
  group?: SupportRef;
  /** Put on every ticket, besides `tellfix`. */
  tags: string[];
  /** Whether a ticket being solved (or reopened) does the same to the
   *  report, and the other way round. Absent means on. */
  syncStatus?: boolean;
  /** Absent with sync off, or when Zendesk wouldn't make it. */
  webhook?: ZendeskWebhookRef;
}

export interface IntercomDestinationConfig {
  /** The Intercom workspace: its app id (`id_code`) and name. The connection's. */
  workspace: SupportRef;
  /** The teammate who connected Intercom: the report's note is theirs, and
   *  so are the closes and reopens Tellfix makes. */
  admin: SupportRef;
  /** The team inbox new conversations are assigned to. Absent: unassigned. */
  team?: SupportRef;
  /** Whether a conversation being closed (or reopened) does the same to
   *  the report, and the other way round. Absent means on. */
  syncStatus?: boolean;
}

/** A Notion data source (a database's table of pages) or workspace, as a
 *  destination keeps it: Notion is called with the id; the name is what it
 *  was called when picked, for showing. */
export interface NotionRef {
  id: string;
  name: string;
}

/** The kinds of database property a destination can map. */
export type NotionPropertyType = "title" | "status" | "select" | "multi_select" | "checkbox" | "rich_text";

/** One of the data source's properties. Notion is called with its id, so a
 *  property renamed in Notion keeps working; one deleted is a delivery error. */
export interface NotionPropertyRef {
  id: string;
  name: string;
  type: NotionPropertyType;
}

/** An option of a status or select property. Sent and compared by id, so a
 *  renamed option keeps working. */
export interface NotionOptionRef {
  id: string;
  name: string;
}

/**
 * Which property says a page is done, and how. A status or select property:
 * the page is done while it holds `done`; a new page starts with `open`, and
 * a reopened report's page goes back to it (a select with no `open` is
 * cleared). A checkbox: done while checked.
 */
export type NotionStatusMapping =
  | { property: NotionPropertyRef & { type: "status" }; done: NotionOptionRef; open: NotionOptionRef }
  | { property: NotionPropertyRef & { type: "select" }; done: NotionOptionRef; open?: NotionOptionRef }
  | { property: NotionPropertyRef & { type: "checkbox" } };

export interface NotionDestinationConfig {
  /** The Notion workspace the connection is to, for showing. */
  workspace: NotionRef;
  /** The data source new pages are made in. */
  dataSource: NotionRef;
  /** Where the report's title goes: the data source's title property. */
  title: NotionPropertyRef;
  /** Absent: pages are made without one, and status doesn't sync. */
  status?: NotionStatusMapping;
  /** A select or multi-select set to "Bug" or "Feature request". */
  kind?: NotionPropertyRef;
  /** A select or multi-select set to a feature request's importance. */
  importance?: NotionPropertyRef;
  /** Whether the page moving in or out of done does the same to the report,
   *  and the other way round. Absent means on, once there is a status. */
  syncStatus?: boolean;
}

/** Something on monday.com a destination names (an account, a board, a
 *  group or a column): monday is called with the id; the name is what it was
 *  called when picked, for showing. */
export interface MondayRef {
  id: string;
  name: string;
}

/** A label of a status column, by its id: what monday's API reads and writes
 *  as the value's `index` (not where the label sits in the list). The id
 *  stays when the label is renamed or moved. */
export interface MondayLabelRef {
  id: number;
  name: string;
}

/**
 * Which status column says an item is done, and with which label. The item
 * is done while the column holds `done`. A new item starts with `open`, and
 * a reopened report's item goes back to it; without `open` a reopened item's
 * status is cleared.
 */
export interface MondayStatusMapping {
  column: MondayRef;
  done: MondayLabelRef;
  open?: MondayLabelRef;
}

export interface MondayDestinationConfig {
  /** The monday.com account the board is in; `slug` is its subdomain, part
   *  of every item's link. */
  account: MondayRef & { slug: string };
  board: MondayRef;
  /** The group new items go in. Absent: the board's top group. */
  group?: MondayRef;
  /** The group feature requests go in instead. Absent: `group`. */
  featureGroup?: MondayRef;
  /** Absent: items are made without a status, and status doesn't sync. */
  status?: MondayStatusMapping;
  /** Whether the item's status moving in or out of `done` does the same to
   *  the report, and the other way round. Absent means on, once there is a
   *  status column. */
  syncStatus?: boolean;
  /** The board webhook monday tells Tellfix about status changes through.
   *  Absent with sync off, or when monday wouldn't add it. */
  webhook?: { id: string };
}

/** Something in Basecamp a destination names (an account, a project or a
 *  to-do list): Basecamp is called with the id; the name is what it was
 *  called when picked, for showing. */
export interface BasecampRef {
  id: string;
  name: string;
}

/** The project webhook Basecamp tells Tellfix about to-dos through. Its
 *  address ends in a key no one can guess, as Basecamp signs nothing; the
 *  backend keeps only the key's SHA-256 (`keyHash`), and the dashboard is
 *  only ever sent the id. */
export interface BasecampWebhookRef {
  id: string;
  keyHash?: string;
}

export interface BasecampDestinationConfig {
  /** The Basecamp 4 account the project is in. */
  account: BasecampRef;
  project: BasecampRef;
  /** The to-do list new to-dos go in. */
  todolist: BasecampRef;
  /** The to-do list feature requests go in instead. Absent: `todolist`. */
  featureTodolist?: BasecampRef;
  /** Whether a to-do being completed or uncompleted does the same to the
   *  report (resolved, or open again), and the other way round. Absent
   *  means on. */
  syncStatus?: boolean;
  /** Absent with sync off, or when Basecamp wouldn't add it. */
  webhook?: BasecampWebhookRef;
}

/** Something in Wrike a destination names (a space, a folder or a
 *  project): Wrike is called with the id; the name is what it was called
 *  when picked, for showing. */
export interface WrikeRef {
  id: string;
  name: string;
}

/** A folder or project in a space, named by its path below the space. */
export interface WrikeFolderRef extends WrikeRef {
  /** A Wrike project rather than a plain folder. */
  project: boolean;
  /** The folder or project it is in; absent at the top of the space. */
  parentId?: string;
}

/** The webhooks Wrike tells Tellfix about status changes through: one on
 *  each folder the destination files into. They share one address, which
 *  ends in a key the webhooks' signing secret is made from; the backend
 *  keeps only the key's SHA-256 (`keyHash`), and the dashboard is only ever
 *  sent the ids. */
export interface WrikeWebhookRef {
  hooks: { id: string; folderId: string }[];
  keyHash?: string;
}

export interface WrikeDestinationConfig {
  space: WrikeRef;
  /** The folder or project new tasks go in. */
  folder: WrikeRef;
  /** The folder or project feature requests go in instead. Absent: `folder`. */
  featureFolder?: WrikeRef;
  /** Whether a task moving into or out of a Completed or Cancelled status
   *  does the same to the report (resolved, or open again), and the other
   *  way round. Absent means on. */
  syncStatus?: boolean;
  /** Absent with sync off, or when Wrike wouldn't add one. */
  webhook?: WrikeWebhookRef;
}

/** Something in Teamwork a destination names (a project or a task list):
 *  Teamwork is called with the id (a number, kept as a string); the name is
 *  what it was called when picked, for showing. */
export interface TeamworkRef {
  id: string;
  name: string;
}

/** The webhooks Teamwork tells Tellfix about the project's tasks through:
 *  one per event (a task completed, a task reopened). They share one
 *  address, which ends in a key the webhooks' signing token is made from;
 *  the backend keeps only the key's SHA-256 (`keyHash`), and the dashboard
 *  is only ever sent the ids. */
export interface TeamworkWebhookRef {
  ids: string[];
  keyHash?: string;
}

export interface TeamworkDestinationConfig {
  project: TeamworkRef;
  /** The task list new tasks go in. */
  tasklist: TeamworkRef;
  /** The task list feature requests go in instead. Absent: `tasklist`. */
  featureTasklist?: TeamworkRef;
  /** Whether completing or reopening a task does the same to the report
   *  (resolved, or open again), and the other way round. Absent means on. */
  syncStatus?: boolean;
  /** Absent with sync off, or when Teamwork wouldn't add them (webhooks
   *  need a paid Teamwork plan). */
  webhook?: TeamworkWebhookRef;
}

/** Each provider's destination settings. */
export interface DestinationConfigs {
  github: GithubDestinationConfig;
  "azure-devops": AzureDevopsDestinationConfig;
  slack: SlackDestinationConfig;
  linear: LinearDestinationConfig;
  webhook: WebhookDestinationConfig;
  teams: ChatWebhookDestinationConfig;
  discord: ChatWebhookDestinationConfig;
  shortcut: ShortcutDestinationConfig;
  gitlab: GitlabDestinationConfig;
  jira: JiraDestinationConfig;
  clickup: ClickupDestinationConfig;
  trello: TrelloDestinationConfig;
  asana: AsanaDestinationConfig;
  zendesk: ZendeskDestinationConfig;
  intercom: IntercomDestinationConfig;
  notion: NotionDestinationConfig;
  monday: MondayDestinationConfig;
  basecamp: BasecampDestinationConfig;
  wrike: WrikeDestinationConfig;
  teamwork: TeamworkDestinationConfig;
}

export type DestinationConfig = DestinationConfigs[IntegrationProvider];

/** What the dashboard sends to save a destination: the config minus what the
 *  backend works out itself (the connection's organization, and where each
 *  type puts the report). */
export interface DestinationInputs {
  github: GithubDestinationConfig;
  "azure-devops": Omit<AzureDevopsDestinationConfig, "organization" | "hook" | "bug" | "feature"> & {
    bug: Omit<AzureDevopsWorkItemConfig, "bodyField" | "systemInfoField" | "doneState" | "reopenState" | "states">;
    feature: Omit<AzureDevopsWorkItemConfig, "bodyField" | "systemInfoField" | "doneState" | "reopenState" | "states">;
  };
  /** Channel ids only: the backend reads each one's name from Slack. */
  slack: {
    channelId: string;
    featureChannelId?: string;
    interactiveActions?: boolean;
    threadUpdates?: boolean;
  };
  /** Ids only: the backend checks each against Linear and keeps its name. */
  linear: {
    teamId: string;
    projectId?: string;
    bug: { labelIds: string[]; stateId?: string };
    feature: { labelIds: string[]; stateId?: string };
    syncStatus?: boolean;
    syncComments?: boolean;
  };
  webhook: WebhookDestinationConfig;
  teams: ChatWebhookDestinationConfig;
  discord: ChatWebhookDestinationConfig;
  /** Ids only: the backend reads each one's name from Shortcut, and checks
   *  the states belong to the workflow and the done state is a done one. */
  shortcut: {
    workflowId: number;
    stateId: number;
    doneStateId: number;
    groupId?: string;
    labels: string[];
    syncStatus?: boolean;
  };
  /** The project by id: the backend checks it and keeps its path. */
  gitlab: Omit<GitlabDestinationConfig, "project" | "hook"> & { projectId: number };
  /** The site comes from the connection, and whether each type has an
   *  Environment field from Jira. */
  jira: Omit<JiraDestinationConfig, "siteUrl" | "bug" | "feature"> & {
    bug: Omit<JiraIssueConfig, "environment">;
    feature: Omit<JiraIssueConfig, "environment">;
  };
  /** Ids only: the backend reads each one's name from ClickUp, and checks
   *  the list is in the space and both statuses are the list's. */
  clickup: {
    workspaceId: string;
    spaceId: string;
    folderId?: string;
    listId: string;
    status?: string;
    /** Absent: the list's first closed (or done) status. */
    doneStatus?: string;
    tags: string[];
    syncStatus?: boolean;
  };
  /** Ids only: the backend reads each one's name from Trello, and checks
   *  both lists and the labels are the board's. */
  trello: {
    boardId: string;
    listId: string;
    doneListId?: string;
    labelIds: string[];
    syncStatus?: boolean;
  };
  /** Ids only: the backend reads each one's name from Asana, and checks the
   *  project is the workspace's and the sections the project's. */
  asana: {
    workspaceId: string;
    projectId: string;
    sectionId?: string;
    featureSectionId?: string;
    syncStatus?: boolean;
  };
  /** The group by id: the backend checks it and keeps its name. The
   *  subdomain comes from the connection, the webhook from the backend. */
  zendesk: { groupId?: string; tags: string[]; syncStatus?: boolean };
  /** The team by id: the backend checks it and keeps its name. The
   *  workspace and the admin come from the connection. */
  intercom: { teamId?: string; syncStatus?: boolean };
  /** Ids only: the backend reads the data source's schema from Notion, names
   *  each pick, and checks each property has the right type and each option
   *  is the property's. */
  notion: {
    dataSourceId: string;
    titlePropertyId: string;
    status?: { propertyId: string; doneOptionId?: string; openOptionId?: string };
    kindPropertyId?: string;
    importancePropertyId?: string;
    syncStatus?: boolean;
  };
  /** Ids only: the backend reads the board from monday, names each pick, and
   *  checks the groups and the status column are the board's and the labels
   *  the column's. */
  monday: {
    boardId: string;
    groupId?: string;
    featureGroupId?: string;
    status?: { columnId: string; doneLabelId: number; openLabelId?: number };
    syncStatus?: boolean;
  };
  /** Ids only: the backend reads each one's name from Basecamp, and checks
   *  the account is one the connection reaches, the project the account's,
   *  and the to-do lists the project's. */
  basecamp: {
    accountId: string;
    projectId: string;
    todolistId: string;
    featureTodolistId?: string;
    syncStatus?: boolean;
  };
  /** Ids only: the backend reads each one's name from Wrike, and checks the
   *  folders are the space's. */
  wrike: {
    spaceId: string;
    folderId: string;
    featureFolderId?: string;
    syncStatus?: boolean;
  };
  /** Ids only: the backend reads each one's name from Teamwork, and checks
   *  the task lists are the project's. */
  teamwork: {
    projectId: string;
    tasklistId: string;
    featureTasklistId?: string;
    syncStatus?: boolean;
  };
}

/** Where one project's reports go. One per provider per project, except
 *  webhooks, which can be several (one per endpoint); `config` narrows on
 *  `provider`. `label` is its connection's, so a list of them can be told
 *  apart; absent from a backend older than it. */
export type ProjectDestination = {
  [P in IntegrationProvider]: {
    id: string;
    projectId: string;
    connectionId: string;
    provider: P;
    config: DestinationConfigs[P];
    enabled: boolean;
    label?: string;
    /** Status of the underlying integration connection (`active` or `needs_reauth`). */
    connectionStatus?: ConnectionStatus;
    /** Set while a webhook is paused because its reports kept failing:
     *  when, after how many in a row, and the last one's error. Resume
     *  (saving it `enabled`) clears it. */
    autoPaused?: WebhookAutoPause;
    createdAt: string;
  };
}[IntegrationProvider];

/** Why Tellfix paused a webhook. */
export interface WebhookAutoPause {
  at: string;
  failures: number;
  lastError: string;
}

/** What the dashboard's integrations section needs in one call. */
export interface IntegrationsState {
  github: { available: boolean };
  /** False when the deployment has no INTEGRATIONS_ENCRYPTION_KEY to keep tokens with. */
  azureDevops: { available: boolean };
  /** False without a Slack app's settings, or that key. Absent from a
   *  backend older than Slack. */
  slack?: { available: boolean };
  /** False without a Linear app's settings, or that key. Absent from a
   *  backend older than Linear. */
  linear?: { available: boolean };
  /** False without INTEGRATIONS_ENCRYPTION_KEY, which seals each endpoint's
   *  URL and signing secret. Absent from a backend older than webhooks. */
  webhook?: { available: boolean };
  /** Microsoft Teams and Discord: pasted URLs, sealed with the same key as a
   *  webhook's. Absent from a backend older than them. */
  teams?: { available: boolean };
  discord?: { available: boolean };
  /** False without INTEGRATIONS_ENCRYPTION_KEY, which seals each
   *  workspace's API token. Absent from a backend older than Shortcut. */
  shortcut?: { available: boolean };
  /** `available`: false without INTEGRATIONS_ENCRYPTION_KEY, which seals the
   *  tokens; a GitLab server of the Team's own connects with a pasted token
   *  then. `oauth`: whether this deployment has a GitLab OAuth app to sign in
   *  to `url` (gitlab.com) with. Absent from a backend older than GitLab. */
  gitlab?: { available: boolean; oauth: boolean; url: string };
  /** False without a Jira (Atlassian OAuth 2.0) app's settings, or that key.
   *  Absent from a backend older than Jira. */
  jira?: { available: boolean };
  /** False without our ClickUp OAuth app (CLICKUP_CLIENT_ID and
   *  CLICKUP_CLIENT_SECRET). Absent from a backend older than ClickUp. */
  clickup?: { available: boolean };
  /** False without our Trello OAuth 2.0 client (TRELLO_CLIENT_ID and
   *  TRELLO_CLIENT_SECRET). Absent from a backend older than Trello. */
  trello?: { available: boolean };
  /** False without our Asana OAuth app (ASANA_CLIENT_ID and
   *  ASANA_CLIENT_SECRET). Absent from a backend older than Asana. */
  asana?: { available: boolean };
  /** False without our Zendesk OAuth client (ZENDESK_CLIENT_ID and
   *  ZENDESK_CLIENT_SECRET). Absent from a backend older than Zendesk. */
  zendesk?: { available: boolean };
  /** False without our Intercom app (INTERCOM_CLIENT_ID and
   *  INTERCOM_CLIENT_SECRET). Absent from a backend older than Intercom. */
  intercom?: { available: boolean };
  /** `available`: false without our Notion public integration
   *  (NOTION_CLIENT_ID and NOTION_CLIENT_SECRET). `webhooks`: whether its
   *  webhook subscription is verified here (NOTION_WEBHOOK_TOKEN), so a page
   *  changed in Notion moves its report. Absent from a backend older than Notion. */
  notion?: { available: boolean; webhooks?: boolean };
  /** False without our monday.com app (MONDAY_CLIENT_ID, MONDAY_CLIENT_SECRET
   *  and MONDAY_SIGNING_SECRET). Absent from a backend older than monday. */
  monday?: { available: boolean };
  /** False without our Basecamp (Launchpad) app (BASECAMP_CLIENT_ID and
   *  BASECAMP_CLIENT_SECRET). Absent from a backend older than Basecamp. */
  basecamp?: { available: boolean };
  /** False without our Wrike app (WRIKE_CLIENT_ID and WRIKE_CLIENT_SECRET).
   *  Absent from a backend older than Wrike. */
  wrike?: { available: boolean };
  /** False without our Teamwork app (TEAMWORK_CLIENT_ID and
   *  TEAMWORK_CLIENT_SECRET). Absent from a backend older than Teamwork. */
  teamwork?: { available: boolean };
  connections: IntegrationConnection[];
}

/** A webhook endpoint as its Team's admins see it: where reports are sent,
 *  and the secret each request is signed with (Standard Webhooks). */
export interface WebhookEndpoint {
  url: string;
  /** `whsec_` and the key, base64: what Standard Webhooks libraries take. */
  secret: string;
  /** After "Roll secret", the secret it replaced: every request is signed
   *  with both until `previousSecretUntil` (ISO 8601), so a receiver can
   *  move to the new one without missing a request. Absent otherwise. */
  previousSecret?: string;
  previousSecretUntil?: string;
}

/** A repo a GitHub connection can file into. */
export interface IntegrationRepo {
  owner: string;
  name: string;
  fullName: string;
  private: boolean;
}

// What an Azure DevOps connection offers the setup pickers. The catalog in
// @tellfix/integrations returns these; the backend passes them on.

export interface AzureDevopsProject {
  id: string;
  name: string;
}

export interface AzureDevopsTeam {
  id: string;
  name: string;
}

/** Whether a team's board shows Bugs: beside stories on the backlog
 *  (`asRequirements`), on the sprint taskboard only (`asTasks`), or nowhere. */
export type AzureDevopsBugsBehavior = "asRequirements" | "asTasks" | "off";

export interface AzureDevopsIterationInfo {
  name: string;
  path: string;
  timeFrame?: "past" | "current" | "future";
}

/** What a team's board is made of: the areas it shows, and its sprints. */
export interface AzureDevopsTeamSettings {
  defaultAreaPath: string;
  areaPaths: string[];
  bugsBehavior: AzureDevopsBugsBehavior;
  backlogIteration: string;
  iterations: AzureDevopsIterationInfo[];
}

export interface AzureDevopsWorkItemType {
  name: string;
  color?: string;
}

export interface AzureDevopsField {
  referenceName: string;
  name: string;
  allowedValues: string[];
}

/** How a work item type is filled: where the report goes, and what else it demands. */
export interface AzureDevopsWorkItemTypeInfo {
  bodyField: string;
  systemInfoField?: string;
  hasPriority: boolean;
  /** Always-required fields with no default that Tellfix doesn't fill. */
  required: AzureDevopsField[];
}

// What a Slack connection offers the channel picker.

export interface SlackChannel {
  /** What Slack is called with. A channel can be renamed; its id stays. */
  id: string;
  name: string;
  private: boolean;
  /** Whether the Tellfix app is in it. It can post to a public channel either
   *  way; a private one is only listed once it has been invited. */
  member: boolean;
}

// What a Linear connection offers the destination pickers.

/** A workflow state's category, as Linear names it. */
export type LinearStateType = "triage" | "backlog" | "unstarted" | "started" | "completed" | "canceled";

export interface LinearWorkflowState {
  id: string;
  name: string;
  type: LinearStateType;
}

export interface LinearLabel {
  id: string;
  name: string;
  /** Set for a label of one team; absent for a workspace label. */
  teamId?: string;
}

/** A team as the team picker lists it. `key` prefixes its issues (ENG-123). */
export interface LinearTeamSummary {
  id: string;
  name: string;
  key: string;
}

/** A team, with what an issue filed in it can be given. */
export interface LinearTeam extends LinearTeamSummary {
  states: LinearWorkflowState[];
  /** The team's own labels and the workspace's. */
  labels: LinearLabel[];
  /** Projects the team is part of, that aren't finished. */
  projects: LinearRef[];
}

// What a Shortcut connection offers the destination pickers.

/** `unstarted`, `started` or `done`: what the state means, whatever it is called. */
export type ShortcutStateType = "unstarted" | "started" | "done";

export interface ShortcutWorkflowState {
  id: number;
  name: string;
  type: ShortcutStateType;
}

export interface ShortcutWorkflow {
  id: number;
  name: string;
  /** Where Shortcut starts a story that names no state. */
  defaultStateId: number;
  /** In the workflow's order. */
  states: ShortcutWorkflowState[];
}

/** A Shortcut team. The API calls them groups. */
export interface ShortcutGroup {
  id: string;
  name: string;
  /** The workflows its stories can use. */
  workflowIds: number[];
}

export interface ShortcutLabel {
  id: number;
  name: string;
}

/** How a Shortcut workspace tells Tellfix a story moved: an outgoing webhook
 *  to `url`, signed with `secret`. `registered`: Tellfix added it with the
 *  token; otherwise a workspace admin adds it in Shortcut's settings. */
export interface ShortcutWebhookSetup {
  url: string;
  secret: string;
  registered: boolean;
}

// What a GitLab connection offers the project picker.

/** A project the connection's user can file issues in. */
export interface GitlabProject {
  id: number;
  /** `Group / Sub / Project`. */
  name: string;
  pathWithNamespace: string;
  webUrl: string;
  /** The user's role in it, as GitLab numbers them: 30 Developer, 40
   *  Maintainer, 50 Owner. 0 when GitLab didn't say. Sync needs 40 or more. */
  accessLevel: number;
}

// What a Jira connection offers the setup pickers.

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

export interface JiraIssueType {
  id: string;
  name: string;
}

/** A required field Tellfix doesn't fill. `allowedValues` for an option
 *  field; empty for text and numbers. */
export interface JiraField {
  id: string;
  name: string;
  kind: JiraFieldKind;
  allowedValues: JiraRef[];
}

/** How an issue type is filled: what it has, and what else it demands. */
export interface JiraIssueTypeInfo {
  environment: boolean;
  labels: boolean;
  /** The priorities it takes. Absent: the type has no Priority field. */
  priorities?: JiraRef[];
  /** Required fields with no default that Tellfix can fill with a value
   *  picked here. */
  required: JiraField[];
  /** Required fields with no default that Tellfix can't fill (a user, a
   *  date...): the type can't be used until Jira gives them a default. */
  unsupported: Array<{ id: string; name: string }>;
}

// What a ClickUp connection offers the destination pickers. Workspaces,
// spaces, folders and lists are each a `ClickupRef`.

/** A list, with the folder it is in (none for a folderless list). */
export interface ClickupList extends ClickupRef {
  folder?: ClickupRef;
}

/** What a status means, whatever it is called. ClickUp's own types: a list
 *  starts in an open one and finishes in a closed one; custom ones sit
 *  between; done ones count as finished too. */
export type ClickupStatusType = "open" | "custom" | "done" | "closed";

export interface ClickupStatus {
  name: string;
  type: ClickupStatusType;
  color?: string;
}

/** One list, with its statuses in ClickUp's order. */
export interface ClickupListDetail extends ClickupList {
  space: ClickupRef;
  statuses: ClickupStatus[];
}

export interface ClickupTag {
  name: string;
}

// What a Trello connection offers the destination pickers: its boards,
// a board's lists (each a `TrelloRef`) and labels (`TrelloLabel`).

// What an Asana connection offers the destination pickers: its workspaces,
// a workspace's projects and a project's sections, each an `AsanaRef`.

// What a Notion connection offers the destination pickers.

/** A data source the person shared with the integration. */
export type NotionDataSource = NotionRef;

/** One property of a data source, with its options for a status or select. */
export interface NotionProperty extends NotionPropertyRef {
  /** A status's or select's options, in Notion's order. */
  options?: Array<NotionOptionRef & { color?: string; group?: string }>;
}

/** A data source's schema: what the mapping step picks from. */
export interface NotionSchema extends NotionDataSource {
  properties: NotionProperty[];
}

export type DeliveryStatus = "pending" | "sent" | "failed";

export interface Delivery {
  id: string;
  issueId: string;
  /** The destination it went to; absent once that is removed. A project can
   *  have several webhooks, and this tells their deliveries apart. */
  destinationId?: string;
  provider: IntegrationProvider;
  status: DeliveryStatus;
  externalId?: string;
  url?: string;
  error?: string;
  attempts: number;
  /** A failed delivery that will be tried again on its own, at this time.
   *  Absent on a failed one: it has failed for good and waits for Retry. */
  nextAttemptAt?: string;
  createdAt: string;
  updatedAt: string;
}

// What a monday.com connection offers the destination pickers: its boards
// (each a `MondayRef`), and one board's groups and status columns.

export interface MondayStatusColumn extends MondayRef {
  /** The column's labels, in monday's order. */
  labels: Array<MondayLabelRef & { color?: string; isDone?: boolean }>;
}

/** One board: what the destination step picks from. */
export interface MondayBoardDetail extends MondayRef {
  groups: MondayRef[];
  statusColumns: MondayStatusColumn[];
}

// What a Basecamp connection offers the destination pickers: its Basecamp 4
// accounts, an account's projects and a project's to-do lists, each a
// `BasecampRef`.
