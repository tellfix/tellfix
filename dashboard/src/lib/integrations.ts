import type {
  ClickupList,
  ClickupStatus,
  AzureDevopsBugsBehavior,
  AzureDevopsIterationConfig,
  AzureDevopsWorkItemType,
  Delivery,
  MondayStatusColumn,
  GithubDestinationConfig,
  GitlabProject,
  IntegrationProvider,
  JiraField,
  JiraFieldValue,
  JiraIssueType,
  LinearLabel,
  LinearRef,
  LinearTeam,
  ProjectDestination,
  NotionSchema,
  ShortcutGroup,
  ShortcutWorkflow,
  ShortcutWorkflowState,
  SlackChannel,
  SlackChannelRef,
  WebhookDestinationConfig,
  WebhookEventType,
} from "@tellfix/shared";

import { ApiError } from "./api";

type DeliveryTone = "ok" | "error" | "muted";

interface DeliveryLabel {
  text: string;
  tone: DeliveryTone;
  href?: string;
}

export const PROVIDER_NAME: Record<IntegrationProvider, string> = {
  github: "GitHub",
  "azure-devops": "Azure DevOps",
  slack: "Slack",
  linear: "Linear",
  gitlab: "GitLab",
  jira: "Jira",
  webhook: "Webhook",
  teams: "Microsoft Teams",
  discord: "Discord",
  shortcut: "Shortcut",
  clickup: "ClickUp",
  trello: "Trello",
  asana: "Asana",
  zendesk: "Zendesk",
  intercom: "Intercom",
  notion: "Notion",
  monday: "Monday.com",
  basecamp: "Basecamp",
  wrike: "Wrike",
  teamwork: "Teamwork",
};

/** The destinations a report can still be sent to by hand: each one set up
 *  that takes new reports (a webhook only if it picked `issue.created`, as the
 *  backend sends) and has no delivery of this report yet. Matched by
 *  destination, not provider, so a second webhook, or a repository added after
 *  the first was removed, still gets its button. */
export function unsentDestinations<D extends ProjectDestination>(
  destinations: readonly D[],
  deliveries: readonly Pick<Delivery, "destinationId">[],
): D[] {
  const sent = new Set(deliveries.map((d) => d.destinationId));
  return destinations.filter(
    (d) => !sent.has(d.id) && (d.provider !== "webhook" || webhookEventsOf(d.config).includes("issue.created")),
  );
}

/** "GitHub", "GitHub and Slack", "GitHub, Azure DevOps and Slack". */
export function providerList(providers: readonly IntegrationProvider[]): string {
  const names = providers.map((p) => PROVIDER_NAME[p]);
  const last = names.pop() ?? "";
  return names.length === 0 ? last : `${names.join(", ")} and ${last}`;
}

/** "in under a minute", "in 4 min", "in 2 h": when a retry is due. */
function retryIn(at: string, now: Date): string {
  const minutes = Math.round((new Date(at).getTime() - now.getTime()) / 60_000);
  if (minutes < 1) return "in under a minute";
  if (minutes < 90) return `in ${minutes} min`;
  return `in ${Math.round(minutes / 60)} h`;
}

/**
 * A failed delivery reads one of three ways: one the backend will try again on
 * its own says when; one that failed for good after several tries says how
 * many; one that failed at once (a rejected token, a 404) is just its error.
 * Each failed one has a Retry button beside it. `endpoint` names a webhook's
 * endpoint (its label), as a project can send to several.
 */
export function deliveryLabel(d: Delivery, endpoint?: string, now: Date = new Date()): DeliveryLabel {
  const name = d.provider === "webhook" && endpoint ? `Webhook ${endpoint}` : PROVIDER_NAME[d.provider];
  switch (d.status) {
    case "sent":
      // A Slack message's id is a channel and a timestamp: nothing to read.
      if (d.provider === "slack") return { text: "Slack message", tone: "ok", href: d.url };
      // A webhook keeps no page: the message id is for the receiver's logs.
      if (d.provider === "webhook")
        return { text: endpoint ? `Sent to webhook ${endpoint}` : "Sent to webhook", tone: "ok" };
      // Workflows keeps no message id or link.
      if (d.provider === "teams") return { text: "Sent to Microsoft Teams", tone: "ok" };
      if (d.provider === "discord") return { text: "Discord message", tone: "ok", href: d.url };
      // A Linear issue is kept by its id, which says nothing: its link says ENG-123.
      if (d.provider === "linear") {
        const identifier = d.url ? linearIdentifier(d.url) : null;
        return { text: identifier ? `Linear ${identifier}` : "Linear issue", tone: "ok", href: d.url };
      }
      // A GitLab issue is kept as `<host>:<project id>:<number>`: only the number reads.
      if (d.provider === "gitlab") {
        const iid = d.externalId?.split(":").pop();
        return { text: iid ? `GitLab #${iid}` : "GitLab issue", tone: "ok", href: d.url };
      }
      // A Jira issue goes by its key (WEB-12), which already reads as one.
      if (d.provider === "jira") return { text: d.externalId ? `Jira ${d.externalId}` : name, tone: "ok", href: d.url };
      // A ClickUp task id is letters and digits, not a number to cite.
      if (d.provider === "clickup") return { text: "Sent to ClickUp", tone: "ok", href: d.url };
      // So is a Trello card's.
      if (d.provider === "trello") return { text: "Sent to Trello", tone: "ok", href: d.url };
      // So is an Asana task's.
      if (d.provider === "asana") return { text: "Sent to Asana", tone: "ok", href: d.url };
      // An Intercom conversation's id is a long number nobody cites.
      if (d.provider === "intercom") return { text: "Sent to Intercom", tone: "ok", href: d.url };
      // So is a Notion page's.
      if (d.provider === "notion") return { text: "Sent to Notion", tone: "ok", href: d.url };
      // And a monday item's: its board is in the link.
      if (d.provider === "monday") return { text: "Sent to Monday.com", tone: "ok", href: d.url };
      // And a Basecamp to-do's.
      if (d.provider === "basecamp") return { text: "Sent to Basecamp", tone: "ok", href: d.url };
      // And a Wrike task's permalink.
      if (d.provider === "wrike") return { text: "Sent to Wrike", tone: "ok", href: d.url };
      // And a Teamwork task's page.
      if (d.provider === "teamwork") return { text: "Sent to Teamwork", tone: "ok", href: d.url };
      return { text: d.externalId ? `${name} #${d.externalId}` : name, tone: "ok", href: d.url };
    case "failed": {
      const error = d.error ?? "delivery failed";
      if (d.nextAttemptAt)
        return { text: `${name}: ${error}. Trying again ${retryIn(d.nextAttemptAt, now)}.`, tone: "error" };
      if (d.attempts > 1) return { text: `${name} failed after ${d.attempts} tries: ${error}`, tone: "error" };
      return { text: `${name}: ${error}`, tone: "error" };
    }
    case "pending":
      return { text: `Sending to ${name}…`, tone: "muted" };
  }
}

/** What a webhook can be sent, as Settings offers them. */
export const WEBHOOK_EVENTS: ReadonlyArray<{ type: WebhookEventType; label: string }> = [
  { type: "issue.created", label: "New reports" },
  { type: "issue.status_changed", label: "Report status changes" },
  { type: "feature.status_changed", label: "Feature status changes" },
];

/** How many webhooks a project can send to (the backend's limit too). */
export const MAX_WEBHOOKS = 5;

/** The events a webhook is sent: new reports only, for one saved before
 *  there was a choice. */
export function webhookEventsOf(config: WebhookDestinationConfig | undefined): WebhookEventType[] {
  return config?.events ?? ["issue.created"];
}

/** What Settings says of a webhook Tellfix paused because its reports kept
 *  failing; null when it isn't (or a person paused it). Resume clears it. */
export function autoPauseNotice(
  destination: Pick<Extract<ProjectDestination, { provider: "webhook" }>, "enabled" | "autoPaused">,
): { title: string; lastError: string; at: string } | null {
  const auto = destination.autoPaused;
  if (destination.enabled || !auto) return null;
  const deliveries = auto.failures === 1 ? "1 failed delivery" : `${auto.failures} failed deliveries`;
  return { title: `Paused automatically after ${deliveries}`, lastError: auto.lastError, at: auto.at };
}

/** Outcome of the GitHub install round-trip, from the `?github=` the backend redirects with. */
export function installResult(search: URLSearchParams): "connected" | "error" | null {
  const v = search.get("github");
  return v === "connected" || v === "error" ? v : null;
}

type SlackInstallResult = "connected" | "cancelled" | "org_install" | "error";

const SLACK_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "org_install", "error"];

/** Outcome of the Slack install round-trip, from the `?slack=` the backend redirects with. */
export function slackInstallResult(search: URLSearchParams): SlackInstallResult | null {
  const v = search.get("slack");
  return v !== null && SLACK_INSTALL_RESULTS.includes(v) ? (v as SlackInstallResult) : null;
}

/** What to tell someone who came back from Slack. */
export const SLACK_INSTALL_NOTICE: Record<SlackInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Slack connected. Pick a channel below.", error: false },
  cancelled: { text: "Slack wasn't connected: the request was cancelled in Slack.", error: false },
  org_install: {
    text: "Tellfix was installed for a whole Enterprise Grid organization, which it can't post to. Connect again and pick one workspace.",
    error: true,
  },
  error: { text: "Slack didn't connect. Try again.", error: true },
};

export type ClickupInstallResult = "connected" | "cancelled" | "no_workspace" | "error";

const CLICKUP_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "no_workspace", "error"];

/** Outcome of the ClickUp sign-in round-trip, from the `?clickup=` the backend redirects with. */
export function clickupInstallResult(search: URLSearchParams): ClickupInstallResult | null {
  const v = search.get("clickup");
  return v !== null && CLICKUP_INSTALL_RESULTS.includes(v) ? (v as ClickupInstallResult) : null;
}

/** What to tell someone who came back from ClickUp. */
export const CLICKUP_INSTALL_NOTICE: Record<ClickupInstallResult, { text: string; error: boolean }> = {
  connected: { text: "ClickUp connected. Pick a list below.", error: false },
  cancelled: { text: "ClickUp wasn't connected: the request was cancelled in ClickUp.", error: false },
  no_workspace: {
    text: "ClickUp connected no Workspace. Connect again and select the Workspace reports should go to.",
    error: true,
  },
  error: { text: "ClickUp didn't connect. Try again.", error: true },
};

export type TrelloInstallResult = "connected" | "cancelled" | "error";

const TRELLO_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Trello sign-in round-trip, from the `?trello=` the backend redirects with. */
export function trelloInstallResult(search: URLSearchParams): TrelloInstallResult | null {
  const v = search.get("trello");
  return v !== null && TRELLO_INSTALL_RESULTS.includes(v) ? (v as TrelloInstallResult) : null;
}

/** What to tell someone who came back from Trello. */
export const TRELLO_INSTALL_NOTICE: Record<TrelloInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Trello connected. Pick a board and list below.", error: false },
  cancelled: { text: "Trello wasn't connected: the request was cancelled on Atlassian's screen.", error: false },
  error: { text: "Trello didn't connect. Try again.", error: true },
};

export type AsanaInstallResult = "connected" | "cancelled" | "error";

const ASANA_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Asana sign-in round-trip, from the `?asana=` the backend redirects with. */
export function asanaInstallResult(search: URLSearchParams): AsanaInstallResult | null {
  const v = search.get("asana");
  return v !== null && ASANA_INSTALL_RESULTS.includes(v) ? (v as AsanaInstallResult) : null;
}

/** What to tell someone who came back from Asana. */
export const ASANA_INSTALL_NOTICE: Record<AsanaInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Asana connected. Pick a project below.", error: false },
  cancelled: { text: "Asana wasn't connected: the request was denied on Asana's screen.", error: false },
  error: { text: "Asana didn't connect. Try again.", error: true },
};

/** The section feature requests go to unless someone picks: one whose name
 *  says so, if the project has one. */
export function asanaFeatureSection<T extends { id: string; name: string }>(sections: readonly T[]): T | undefined {
  return sections.find((s) => /\b(feature|idea|wish)/i.test(s.name));
}

export type MondayInstallResult = "connected" | "cancelled" | "error";

const MONDAY_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the monday.com sign-in round-trip, from the `?monday=` the backend redirects with. */
export function mondayInstallResult(search: URLSearchParams): MondayInstallResult | null {
  const v = search.get("monday");
  return v !== null && MONDAY_INSTALL_RESULTS.includes(v) ? (v as MondayInstallResult) : null;
}

/** What to tell someone who came back from monday.com. */
export const MONDAY_INSTALL_NOTICE: Record<MondayInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Monday.com connected. Pick a board below.", error: false },
  cancelled: { text: "Monday.com wasn't connected: the request was declined on monday's screen.", error: false },
  error: { text: "Monday.com didn't connect. Try again.", error: true },
};

/** The group feature requests go to unless someone picks: one named for
 *  them, as Asana's sections are. */
export const mondayFeatureGroup = asanaFeatureSection;

/** What the status step starts from for a column no one has mapped yet: the
 *  label monday marks done (else one named like it) for done, and the first
 *  label that isn't it for new items. */
export function mondaySuggestedStatus(column: MondayStatusColumn | undefined): {
  doneId: number | null;
  openId: number | null;
} {
  const labels = column?.labels ?? [];
  const done = labels.find((l) => l.isDone) ?? labels.find((l) => /\b(done|complete|closed|fixed)\b/i.test(l.name));
  const open = labels.find((l) => l.id !== done?.id);
  return { doneId: done?.id ?? null, openId: open?.id ?? null };
}

export type ZendeskInstallResult = "connected" | "cancelled" | "error";
export type IntercomInstallResult = ZendeskInstallResult;

const SUPPORT_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Zendesk sign-in round-trip, from the `?zendesk=` the backend redirects with. */
export function zendeskInstallResult(search: URLSearchParams): ZendeskInstallResult | null {
  const v = search.get("zendesk");
  return v !== null && SUPPORT_INSTALL_RESULTS.includes(v) ? (v as ZendeskInstallResult) : null;
}

/** What to tell someone who came back from Zendesk. */
export const ZENDESK_INSTALL_NOTICE: Record<ZendeskInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Zendesk connected. Pick where tickets go below.", error: false },
  cancelled: { text: "Zendesk wasn't connected: the request was cancelled in Zendesk.", error: false },
  error: { text: "Zendesk didn't connect. Check the subdomain and try again.", error: true },
};

/** Outcome of the Intercom install round-trip, from the `?intercom=` the backend redirects with. */
export function intercomInstallResult(search: URLSearchParams): IntercomInstallResult | null {
  const v = search.get("intercom");
  return v !== null && SUPPORT_INSTALL_RESULTS.includes(v) ? (v as IntercomInstallResult) : null;
}

/** What to tell someone who came back from Intercom. */
export const INTERCOM_INSTALL_NOTICE: Record<IntercomInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Intercom connected. Pick a team inbox below, or leave conversations unassigned.", error: false },
  cancelled: { text: "Intercom wasn't connected: the install was cancelled in Intercom.", error: false },
  error: { text: "Intercom didn't connect. Try again.", error: true },
};

/** What someone typed for their Zendesk account, as its subdomain: `acme`,
 *  `acme.zendesk.com` and `https://acme.zendesk.com/agent` are all `acme`.
 *  Null for anything that can't be one; the backend checks it the same way. */
export function zendeskSubdomain(input: string): string | null {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "");
  const s = host.endsWith(".zendesk.com") ? host.slice(0, -".zendesk.com".length) : host;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s) ? s : null;
}

/** Zendesk tags as typed: split on spaces and commas (a tag is one word), lower-cased, once each. */
export function zendeskTags(input: string): string[] {
  return [
    ...new Set(
      input
        .split(/[\s,]+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export type BasecampInstallResult = "connected" | "cancelled" | "no_account" | "error";

const BASECAMP_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "no_account", "error"];

/** Outcome of the Basecamp sign-in round-trip, from the `?basecamp=` the backend redirects with. */
export function basecampInstallResult(search: URLSearchParams): BasecampInstallResult | null {
  const v = search.get("basecamp");
  return v !== null && BASECAMP_INSTALL_RESULTS.includes(v) ? (v as BasecampInstallResult) : null;
}

/** What to tell someone who came back from Basecamp's sign-in. */
export const BASECAMP_INSTALL_NOTICE: Record<BasecampInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Basecamp connected. Pick a project below.", error: false },
  cancelled: { text: "Basecamp wasn't connected: the request was declined on Basecamp's screen.", error: false },
  no_account: {
    text: "Basecamp wasn't connected: that sign-in has no Basecamp 4 account. Basecamp 2 and Classic aren't supported.",
    error: true,
  },
  error: { text: "Basecamp didn't connect. Try again.", error: true },
};

/** The to-do list feature requests go to unless someone picks: one named
 *  for them, as Asana's sections are. */
export const basecampFeatureTodolist = asanaFeatureSection;

export type WrikeInstallResult = "connected" | "cancelled" | "error";

const WRIKE_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Wrike sign-in round-trip, from the `?wrike=` the backend redirects with. */
export function wrikeInstallResult(search: URLSearchParams): WrikeInstallResult | null {
  const v = search.get("wrike");
  return v !== null && WRIKE_INSTALL_RESULTS.includes(v) ? (v as WrikeInstallResult) : null;
}

/** What to tell someone who came back from Wrike's sign-in. */
export const WRIKE_INSTALL_NOTICE: Record<WrikeInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Wrike connected. Pick a space below.", error: false },
  cancelled: { text: "Wrike wasn't connected: the request was declined on Wrike's screen.", error: false },
  error: { text: "Wrike didn't connect. Try again.", error: true },
};

/** The folder or project feature requests go to unless someone picks: one
 *  named for them, as Asana's sections are. */
export const wrikeFeatureFolder = asanaFeatureSection;

/** A folder as the pickers show it: its path, and whether it is a project. */
export function wrikeFolderLabel(folder: { name: string; project: boolean }): string {
  return folder.project ? `${folder.name} (project)` : folder.name;
}

export type NotionInstallResult = "connected" | "cancelled" | "error";

const NOTION_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Notion sign-in round-trip, from the `?notion=` the backend redirects with. */
export function notionInstallResult(search: URLSearchParams): NotionInstallResult | null {
  const v = search.get("notion");
  return v !== null && NOTION_INSTALL_RESULTS.includes(v) ? (v as NotionInstallResult) : null;
}

/** What to tell someone who came back from Notion. */
export const NOTION_INSTALL_NOTICE: Record<NotionInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Notion connected. Pick a database below.", error: false },
  cancelled: { text: "Notion wasn't connected: the request was cancelled on Notion's screen.", error: false },
  error: { text: "Notion didn't connect. Try again.", error: true },
};

/** What the Notion mapping step starts from for a data source no one has
 *  mapped yet: its title property; its first status property, with the
 *  option Notion groups as Complete for done and its To-do option (or the
 *  first) for new pages; and properties named like a kind and an importance
 *  when they are selects. */
export function notionSuggestedMapping(schema: NotionSchema): {
  titleId: string;
  statusId: string;
  doneId: string;
  openId: string;
  kindId: string;
  importanceId: string;
} {
  const props = schema.properties;
  const title = props.find((p) => p.type === "title");
  const status = props.find((p) => p.type === "status");
  const options = status?.options ?? [];
  const done =
    options.find((o) => o.group === "Complete") ??
    options.find((o) => /\b(done|complete|closed|fixed)\b/i.test(o.name));
  const open = options.find((o) => o.group === "To-do") ?? options.find((o) => o.id !== done?.id);
  const select = (re: RegExp) =>
    props.find((p) => (p.type === "select" || p.type === "multi_select") && re.test(p.name));
  const kind = select(/\b(kind|type|category)\b/i);
  const importance = select(/\b(importance|priority|severity)\b/i);
  return {
    titleId: title?.id ?? "",
    statusId: status?.id ?? "",
    doneId: done?.id ?? "",
    openId: open?.id ?? "",
    kindId: kind?.id ?? "",
    importanceId: importance && importance.id !== kind?.id ? importance.id : "",
  };
}

/** A Trello label as a picker shows it: by name, or its colour for one with none. */
export function trelloLabelName(label: { name: string; color?: string }): string {
  return label.name || (label.color ? `${label.color} (no name)` : "(no name)");
}

/** The list resolved reports go to unless someone picks: one called Done, if the board has one. */
export function trelloDoneList<T extends { id: string; name: string }>(
  lists: readonly T[],
  startId: string,
): T | undefined {
  return lists.find((l) => l.id !== startId && /^(done|closed|complete(d)?|shipped|resolved)$/i.test(l.name.trim()));
}

// ClickUp setup.

/** Whether a ClickUp status means a task is finished. */
export function isClickupDone(status: Pick<ClickupStatus, "type">): boolean {
  return status.type === "closed" || status.type === "done";
}

/** Where a resolved report's task goes unless someone picks: the list's
 *  closed status, else its first done one. */
export function clickupDoneStatus(statuses: readonly ClickupStatus[]): ClickupStatus | undefined {
  return statuses.find((s) => s.type === "closed") ?? statuses.find(isClickupDone);
}

/** A list as a picker shows it: under its folder, if it has one. */
export function clickupListLabel(list: ClickupList): string {
  return list.folder ? `${list.folder.name} / ${list.name}` : list.name;
}

export type GitlabInstallResult = "connected" | "cancelled" | "error";

const GITLAB_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of signing in to GitLab, from the `?gitlab=` the backend redirects with. */
export function gitlabInstallResult(search: URLSearchParams): GitlabInstallResult | null {
  const v = search.get("gitlab");
  return v !== null && GITLAB_INSTALL_RESULTS.includes(v) ? (v as GitlabInstallResult) : null;
}

/** What to tell someone who came back from GitLab. */
export const GITLAB_INSTALL_NOTICE: Record<GitlabInstallResult, { text: string; error: boolean }> = {
  connected: { text: "GitLab connected. Pick a project below.", error: false },
  cancelled: { text: "GitLab wasn't connected: the request was cancelled in GitLab.", error: false },
  error: { text: "GitLab didn't connect. Try again.", error: true },
};

/** GitLab's Maintainer role: adding the webhook sync needs takes it. */
export const GITLAB_MAINTAINER = 40;

/** Whether status sync can be set up on a project: its webhook needs a
 *  Maintainer. A role GitLab didn't say (0) is tried. */
export function gitlabCanSync(project: Pick<GitlabProject, "accessLevel">): boolean {
  return project.accessLevel === 0 || project.accessLevel >= GITLAB_MAINTAINER;
}

/** How the project picker lists one project. */
export function gitlabProjectLabel(project: Pick<GitlabProject, "pathWithNamespace" | "accessLevel">): string {
  return gitlabCanSync(project)
    ? project.pathWithNamespace
    : `${project.pathWithNamespace} (no sync: not a Maintainer)`;
}

/** `ENG-123` from a Linear issue's link (`https://linear.app/acme/issue/ENG-123/title`). */
export function linearIdentifier(url: string): string | null {
  return /^https:\/\/linear\.app\/[^/]+\/issue\/([A-Za-z0-9]+-\d+)(?:[/?#]|$)/.exec(url)?.[1] ?? null;
}

type LinearInstallResult = "connected" | "cancelled" | "error";

const LINEAR_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Linear install round-trip, from the `?linear=` the backend redirects with. */
export function linearInstallResult(search: URLSearchParams): LinearInstallResult | null {
  const v = search.get("linear");
  return v !== null && LINEAR_INSTALL_RESULTS.includes(v) ? (v as LinearInstallResult) : null;
}

/** What to tell someone who came back from Linear. */
export const LINEAR_INSTALL_NOTICE: Record<LinearInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Linear connected. Pick a team below.", error: false },
  cancelled: { text: "Linear wasn't connected: the request was cancelled in Linear.", error: false },
  error: { text: "Linear didn't connect. Try again.", error: true },
};

/**
 * What a Linear picker offers: what the team has now, plus what the
 * destination already uses that it no longer lists (a label since deleted, a
 * project since finished), so a saved choice stays visible and the save that
 * would drop it says why.
 */
export function linearOptions(
  current: readonly LinearRef[],
  saved: readonly (LinearRef | undefined)[],
): Array<{ value: string; label: string }> {
  const options = current.map((r) => ({ value: r.id, label: r.name }));
  for (const ref of saved) {
    if (ref && !options.some((o) => o.value === ref.id)) options.push({ value: ref.id, label: ref.name });
  }
  return options;
}

/** "Bug, Customer" for the labels picked; "No labels" for none. */
export function labelSummary(labels: readonly LinearLabel[], picked: readonly string[]): string {
  if (picked.length === 0) return "No labels";
  return picked.map((id) => labels.find((l) => l.id === id)?.name ?? "Unknown label").join(", ");
}

/**
 * The labels a kind's picker offers: the team's, then any saved label Linear
 * no longer lists, marked, so a choice made gone in Linear shows as gone and
 * saving says why it can't be kept rather than dropping it quietly.
 */
export function pickableLabels(current: readonly LinearLabel[], saved: readonly LinearRef[]): LinearLabel[] {
  const gone = saved.filter((l) => !current.some((c) => c.id === l.id));
  return [...current, ...gone.map((l) => ({ id: l.id, name: `${l.name} (removed in Linear)` }))];
}

/** The label a team calls `name`, for a first setup's defaults (Bug, Feature). */
export function labelNamed(team: Pick<LinearTeam, "labels">, names: readonly string[]): string[] {
  for (const name of names) {
    const found = team.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (found) return [found.id];
  }
  return [];
}

export type JiraInstallResult = "connected" | "cancelled" | "no_sites" | "error";

const JIRA_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "no_sites", "error"];

/** Outcome of the Jira sign-in round-trip, from the `?jira=` the backend redirects with. */
export function jiraInstallResult(search: URLSearchParams): JiraInstallResult | null {
  const v = search.get("jira");
  return v !== null && JIRA_INSTALL_RESULTS.includes(v) ? (v as JiraInstallResult) : null;
}

/** What to tell someone who came back from Atlassian. */
export const JIRA_INSTALL_NOTICE: Record<JiraInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Jira connected. Pick a project below.", error: false },
  cancelled: { text: "Jira wasn't connected: access was declined on Atlassian's screen.", error: false },
  no_sites: {
    text: "Jira wasn't connected: the account you approved with can't reach a Jira Cloud site. Connect again and pick a site.",
    error: true,
  },
  error: { text: "Jira didn't connect. Try again.", error: true },
};

/**
 * The channels a Slack picker offers: the ones Slack listed, plus any the
 * destination already uses that the list left out (a private channel the app
 * was removed from, or a workspace with more channels than one listing
 * carries), so a saved choice stays visible and re-saving keeps it.
 */
export function slackChannelOptions(
  channels: readonly SlackChannel[],
  saved: ReadonlyArray<SlackChannelRef | undefined>,
): Array<{ value: string; label: string }> {
  const options = channels.map((c) => ({ value: c.id, label: c.private ? `#${c.name} (private)` : `#${c.name}` }));
  for (const ref of saved) {
    if (ref && !options.some((o) => o.value === ref.id)) options.push({ value: ref.id, label: `#${ref.name}` });
  }
  return options;
}

/**
 * The GitHub account the destination form is on: the one picked, while it is
 * still connected. Once it is disconnected (or was never set), the account the
 * saved destination uses, else the first one - never an id that is gone, which
 * the form would go on saving against.
 */
export function pickConnectionId(
  chosen: string,
  connections: readonly { id: string }[],
  savedConnectionId: string | undefined,
): string {
  const has = (id: string | undefined) => id !== undefined && connections.some((c) => c.id === id);
  if (has(chosen)) return chosen;
  if (has(savedConnectionId) && savedConnectionId !== undefined) return savedConnectionId;
  return connections[0]?.id ?? "";
}

/** "bug, feedback ,," → ["bug", "feedback"], de-duplicated. */
export function parseLabels(input: string): string[] {
  return [
    ...new Set(
      input
        .split(",")
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  ];
}

/** Whether a GitHub destination closes and reopens issues both ways. A new
 *  one does, and so does one saved before the setting existed. */
export function syncsStatus(config: Pick<GithubDestinationConfig, "syncStatus"> | undefined): boolean {
  return config?.syncStatus !== false;
}

/** Whether a destination syncs comments both ways. Absent means off (opt-in). */
export function syncsComments(config: { syncComments?: boolean } | undefined): boolean {
  return config?.syncComments === true;
}

// Shortcut setup.

/** Where a workflow's new stories start unless someone picks: Shortcut's own
 *  default for it, unless that is a done state; then its first to-do state. */
export function shortcutStartState(workflow: ShortcutWorkflow): ShortcutWorkflowState | undefined {
  const notDone = workflow.states.filter((s) => s.type !== "done");
  return (
    notDone.find((s) => s.id === workflow.defaultStateId) ?? notDone.find((s) => s.type === "unstarted") ?? notDone[0]
  );
}

/** Where a resolved report's story goes unless someone picks: the
 *  workflow's first done state. */
export function shortcutDoneState(workflow: ShortcutWorkflow): ShortcutWorkflowState | undefined {
  return workflow.states.find((s) => s.type === "done");
}

/** The teams whose stories can use a workflow. A team that names no
 *  workflows takes any. */
export function shortcutTeamsFor(groups: readonly ShortcutGroup[], workflowId: number): ShortcutGroup[] {
  return groups.filter((g) => g.workflowIds.length === 0 || g.workflowIds.includes(workflowId));
}

// Azure DevOps setup.

/** The first of `preferred` the project's process has, else its first type. */
function firstOf(types: AzureDevopsWorkItemType[], preferred: string[]): string {
  const names = types.map((t) => t.name);
  return preferred.find((p) => names.includes(p)) ?? names[0] ?? "";
}

/** What bugs are filed as by default: Bug, or Issue in the Basic process. */
export function defaultBugType(types: AzureDevopsWorkItemType[]): string {
  return firstOf(types, ["Bug", "Issue"]);
}

/** What feature requests are filed as by default: each process's backlog
 *  item (Agile, Scrum, CMMI, Basic), else whatever bugs use. */
export function defaultFeatureType(types: AzureDevopsWorkItemType[]): string {
  return firstOf(types, ["User Story", "Product Backlog Item", "Requirement", "Issue", "Bug"]);
}

/**
 * Why a Bug wouldn't show where the team looks, given how the team works with
 * bugs. Only the Bug type is affected; other types follow their own backlog.
 */
export function bugVisibilityWarning(
  type: string,
  bugsBehavior: AzureDevopsBugsBehavior,
  iteration: AzureDevopsIterationConfig["kind"],
): string | null {
  if (type !== "Bug") return null;
  if (bugsBehavior === "off") {
    return "This team doesn't show Bugs on its boards. Pick another type, or change the team's bug setting in Azure DevOps.";
  }
  if (bugsBehavior === "asTasks" && iteration === "backlog") {
    return "This team shows Bugs on the sprint taskboard only, so on the backlog they'd show on no board. Send them to the current sprint.";
  }
  return null;
}

/** What an iteration picker saves: null while "Fixed" has no iteration chosen,
 *  so it can't be saved as something else. */
export function iterationInput(
  kind: AzureDevopsIterationConfig["kind"],
  fixedPath: string,
  backlogIteration: string,
): AzureDevopsIterationConfig | null {
  if (kind === "current") return { kind: "current" };
  if (kind === "fixed") return fixedPath ? { kind: "fixed", path: fixedPath } : null;
  return { kind: "backlog", path: backlogIteration };
}

// Jira setup.

/** The first issue type whose name is one of `preferred`, else the first one. */
function firstJiraType(types: readonly JiraIssueType[], preferred: string[]): JiraIssueType | undefined {
  const lower = (s: string) => s.toLowerCase();
  for (const name of preferred) {
    const found = types.find((t) => lower(t.name) === lower(name));
    if (found) return found;
  }
  return types[0];
}

/** What bugs are filed as by default: Bug, else the project's first type. */
export function defaultJiraBugType(types: readonly JiraIssueType[]): JiraIssueType | undefined {
  return firstJiraType(types, ["Bug"]);
}

/** What feature requests are filed as by default: a Story, a Feature or a
 *  Task, else whatever bugs use. */
export function defaultJiraFeatureType(types: readonly JiraIssueType[]): JiraIssueType | undefined {
  return firstJiraType(types, ["Story", "Feature", "Improvement", "New Feature", "Task", "Bug"]);
}

/** "bug, needs triage" → ["bug", "needs-triage"]: Jira labels can't hold spaces. */
export function parseJiraLabels(input: string): string[] {
  return [
    ...new Set(
      input
        .split(",")
        .map((l) => l.trim().replace(/\s+/g, "-"))
        .filter(Boolean),
    ),
  ];
}

/** Whether a labels input has a label with a space in it, which is saved with a dash. */
export function jiraLabelsHaveSpaces(input: string): boolean {
  return input.split(",").some((l) => /\s/.test(l.trim()));
}

/**
 * The required fields' values as the backend takes them: one for every field
 * filled in, trimmed. A number field's value must read as a number, and an
 * option's must be one of its options; anything else is left out, so the
 * backend names the field as missing.
 */
export function jiraFieldValues(required: readonly JiraField[], values: Record<string, string>): JiraFieldValue[] {
  return required.flatMap((f) => {
    const value = values[f.id]?.trim() ?? "";
    if (!value) return [];
    if (f.kind === "number" && !Number.isFinite(Number(value))) return [];
    if ((f.kind === "option" || f.kind === "options") && !f.allowedValues.some((v) => v.id === value)) return [];
    return [{ id: f.id, name: f.name, kind: f.kind, value }];
  });
}

/** The required fields still without a value: Save waits for them. */
export function missingJiraFields(required: readonly JiraField[], values: Record<string, string>): JiraField[] {
  const filled = new Set(jiraFieldValues(required, values).map((v) => v.id));
  return required.filter((f) => !filled.has(f.id));
}

/** The backend's 409 for a Send while this report's delivery is already
 *  running (another tab, a retry, the ingest itself). Not a failure: the
 *  delivery is pending, and the issue should be fetched again to show it. */
export function isDeliveryInFlight(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.body.code === "delivery_in_flight";
}

export type TeamworkInstallResult = "connected" | "cancelled" | "error";

const TEAMWORK_INSTALL_RESULTS: readonly string[] = ["connected", "cancelled", "error"];

/** Outcome of the Teamwork sign-in round-trip, from the `?teamwork=` the backend redirects with. */
export function teamworkInstallResult(search: URLSearchParams): TeamworkInstallResult | null {
  const v = search.get("teamwork");
  return v !== null && TEAMWORK_INSTALL_RESULTS.includes(v) ? (v as TeamworkInstallResult) : null;
}

/** What to tell someone who came back from Teamwork's sign-in. */
export const TEAMWORK_INSTALL_NOTICE: Record<TeamworkInstallResult, { text: string; error: boolean }> = {
  connected: { text: "Teamwork connected. Pick a project below.", error: false },
  cancelled: { text: "Teamwork wasn't connected: the request was declined on Teamwork's screen.", error: false },
  error: { text: "Teamwork didn't connect. Try again.", error: true },
};

/** The task list feature requests go to unless someone picks: one named
 *  for them, as Asana's sections are. */
export const teamworkFeatureTasklist = asanaFeatureSection;

/** Confirmation copy for disconnecting a team-level integration connection. */
export function disconnectConfirmationText({
  label,
  teamName,
  provider,
  usedByProjects,
}: {
  label: string;
  teamName: string;
  provider: Exclude<IntegrationProvider, "webhook">;
  usedByProjects?: ReadonlyArray<{ id: string; name: string }>;
}): string {
  const adoLoss =
    provider === "azure-devops"
      ? " and permanently deletes the saved personal access token and work item mappings"
      : provider === "shortcut"
        ? " and permanently deletes the saved API token and story settings"
        : "";
  if (!usedByProjects) {
    return `Disconnect ${label} from ${teamName}? This stops delivery for every project in ${teamName} that uses it${adoLoss}.`;
  }
  if (usedByProjects.length === 0) {
    if (provider === "azure-devops") {
      return `Disconnect ${label} from ${teamName}? No projects currently send reports through it, and the saved personal access token will be permanently deleted.`;
    }
    if (provider === "shortcut") {
      return `Disconnect ${label} from ${teamName}? No projects currently send reports through it, and the saved API token will be permanently deleted.`;
    }
    return `Disconnect ${label} from ${teamName}? No projects currently send reports through it.`;
  }
  const names = usedByProjects.map((p) => p.name).join(", ");
  const noun = usedByProjects.length === 1 ? "project" : "projects";
  return `Disconnect ${label} from ${teamName}? This stops delivery for ${usedByProjects.length} ${noun} (${names})${adoLoss}.`;
}

/** Confirmation copy for stopping delivery on a single project while keeping the team connection. */
export function stopSendingConfirmationText({
  projectName,
  teamName,
  provider,
}: {
  projectName: string;
  teamName: string;
  provider: Exclude<IntegrationProvider, "webhook">;
}): string {
  return `Stop sending reports from ${projectName} to ${PROVIDER_NAME[provider]}? Only ${projectName} stops sending; the ${teamName} connection stays active for other projects.`;
}

/** Confirmation copy for permanently removing a project's webhook endpoint. */
export function removeWebhookConfirmationText({ label, projectName }: { label: string; projectName: string }): string {
  return `Remove webhook ${label} from ${projectName}? Reports will stop being sent, and the endpoint URL and signing secret are permanently deleted and cannot be recovered.`;
}

/** Confirmation copy for permanently removing a project's Microsoft Teams or Discord destination. */
export function removeChatDestinationConfirmationText({
  provider,
  label,
  projectName,
}: {
  provider: "teams" | "discord";
  label: string;
  projectName?: string;
}): string {
  const scope = projectName ? ` from ${projectName}` : "";
  return `Remove ${PROVIDER_NAME[provider]} ${label}${scope}? Reports will stop being sent, and the encrypted webhook URL is permanently deleted and cannot be recovered.`;
}
