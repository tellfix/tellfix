import type {
  ApiToken,
  AzureDevopsProject,
  AzureDevopsTeam,
  AzureDevopsTeamSettings,
  AzureDevopsWorkItemType,
  AzureDevopsWorkItemTypeInfo,
  BillingPeriod,
  BillingState,
  CreatedApiToken,
  CreatedInvite,
  CreatedReviewLink,
  Delivery,
  DestinationInputs,
  DeviceGrant,
  Feature,
  FeatureDetail,
  FeatureStatus,
  IntegrationConnection,
  IntegrationProvider,
  IntegrationRepo,
  IntegrationsState,
  InviteRole,
  Issue,
  IssueEvent,
  IssueTriagePatch,
  GitlabProject,
  JiraIssueType,
  JiraIssueTypeInfo,
  JiraProject,
  LinearTeam,
  LinearTeamSummary,
  McpConnectAnswer,
  McpConnectRequest,
  Me,
  PlanId,
  Project,
  ReviewLink,
  ReviewLinks,
  ProjectDestination,
  ClickupList,
  ClickupListDetail,
  ClickupRef,
  ClickupTag,
  TrelloLabel,
  AsanaRef,
  BasecampRef,
  WrikeFolderRef,
  TeamworkRef,
  WrikeRef,
  MondayBoardDetail,
  MondayRef,
  NotionDataSource,
  NotionSchema,
  TrelloRef,
  ReceivedInvite,
  SignInOptions,
  ShortcutGroup,
  ShortcutLabel,
  ShortcutWebhookSetup,
  ShortcutWorkflow,
  SimilarIssue,
  SlackChannel,
  Team,
  TeamInvite,
  TeamMember,
  TeamRole,
  WebhookEndpoint,
} from "@tellfix/shared";

import { API_URL } from "./authConfig";

/**
 * Thrown when the request failed because the session is gone or unpaid, and a
 * redirect is already under way.
 *
 * Callers should swallow it rather than render it: the navigation is async, so
 * every `.catch` in the tree fires first and would paint an error the user sees
 * flash before the page changes. Use `isAuthRedirect()` to skip those.
 */
export class AuthRedirectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthRedirectError";
  }
}

/** What the API says when it refuses. `code` names refusals a page handles
 *  itself, such as an invite meant for another address ("wrong_account"). */
interface ApiErrorBody {
  error?: string;
  code?: string;
  email?: string;
}

/** A request the API answered with an error. */
export class ApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody;

  constructor(message: string, status: number, body: ApiErrorBody) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export function isAuthRedirect(err: unknown): boolean {
  return err instanceof AuthRedirectError;
}

// A page can have many requests in flight at once - the all-projects view fans
// out one per project - and a dead session fails all of them. Without this
// latch each one assigned window.location.href independently, so N failures
// meant N navigations and N error banners. The first one wins; the rest just
// throw so their callers unwind.
let redirecting = false;

function redirectOnce(to: string, message: string): never {
  if (!redirecting) {
    redirecting = true;
    window.location.href = to;
  }
  throw new AuthRedirectError(message);
}

/**
 * `redirects: false` is for public calls made before anyone is signed in: a
 * 401 or 402 then throws like any other error instead of navigating. The login
 * page needs it, since sending it to /login on a 401 would reload it forever.
 */
async function req<T>(path: string, init?: RequestInit, opts?: { redirects?: boolean }): Promise<T> {
  return (await send(path, init, opts)).json() as Promise<T>;
}

/** `req`, for a caller that reads the response's headers too. */
async function send(path: string, init?: RequestInit, { redirects = true } = {}): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...init?.headers },
    ...init,
  });
  if (!redirects && !res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  if (res.status === 401) {
    redirectOnce("/login", "Unauthorized");
  }
  // 402 means signed in but unpaid. Distinct from 401 so the user lands on the
  // plan picker instead of being bounced back through sign-in, which would
  // look like the login failed. /api/billing/* is never gated, so this cannot
  // loop.
  if (res.status === 402) {
    if (window.location.pathname.startsWith("/billing")) {
      throw new Error("Subscription required");
    }
    redirectOnce("/billing", "Subscription required");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body ?? {});
  }
  return res;
}

/** How many reports one request reads: the most the API serves at once. */
export const ISSUE_PAGE_SIZE = 100;

/** One page of a project's reports, newest first, and the cursor of the next
 *  page when there is one. */
async function listIssuesPage(
  id: string,
  { kind, cursor }: { kind?: Issue["kind"]; cursor?: string },
): Promise<{ issues: Issue[]; next: string | null }> {
  const query = new URLSearchParams({ limit: String(ISSUE_PAGE_SIZE) });
  if (kind) query.set("kind", kind);
  if (cursor) query.set("cursor", cursor);
  const res = await send(`/api/projects/${id}/issues?${query}`);
  return { issues: (await res.json()) as Issue[], next: res.headers.get("X-Next-Cursor") };
}

/** Every report of a project (or only its bugs, or only its feature requests),
 *  newest first, read a page at a time so no one request reads the project's
 *  whole history. `onPage` gets what has been read so far after each page but
 *  the last, so a list can show it while the rest arrive; once `stopped()`
 *  says so, it reads no further page. */
async function listIssues(
  id: string,
  {
    kind,
    onPage,
    stopped,
  }: { kind?: Issue["kind"]; onPage?: (sofar: Issue[]) => void; stopped?: () => boolean } = {},
): Promise<Issue[]> {
  const issues: Issue[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await listIssuesPage(id, { kind, cursor });
    issues.push(...page.issues);
    if (!page.next || stopped?.()) return issues;
    onPage?.([...issues]);
    cursor = page.next;
  }
}

/** A report's stored file, as text, by the link the report gave. Not an API
 *  call: the link is presigned, or (with local storage) behind the session
 *  cookie, so a failure is the file's, never a reason to sign in again. */
export async function fileText(url: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(url, { credentials: "include", signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export const api = {
  // Public: the login page reads it before anyone is signed in. A backend
  // older than this endpoint answers 401, which must not redirect.
  getSignInOptions: () => req<SignInOptions>("/api/sign-in-options", undefined, { redirects: false }),
  /** The signed-in Account, and which optional parts this backend has. */
  getMe: () => req<Partial<Me>>("/api/me"),
  listProjects: () => req<Project[]>("/api/projects"),
  /** Into `teamId` when given; otherwise into the Team the caller owns, made
   *  for them when they own none. */
  createProject: (body: { name: string; allowedOrigins?: string[]; teamId?: string }) =>
    req<Project>("/api/projects", { method: "POST", body: JSON.stringify(body) }),
  getProject: (id: string) => req<Project>(`/api/projects/${id}`),
  /** `aiKey`: the project's own OpenAI key for duplicate detection; null removes it. */
  updateProject: (
    id: string,
    body: {
      name?: string;
      allowedOrigins?: string[];
      allowedApps?: string[];
      sentryOrg?: string | null;
      aiKey?: string | null;
    },
  ) =>
    req<Project>(`/api/projects/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  listIssues,
  getIssue: (id: string) => req<Issue>(`/api/issues/${id}`),
  /** Open reports that look like the same problem, most alike first. */
  getSimilarIssues: (id: string) => req<SimilarIssue[]>(`/api/issues/${id}/similar`),
  /** The reports merged into this one. */
  listMergedIssues: (projectId: string, id: string) =>
    req<Issue[]>(`/api/projects/${projectId}/issues?duplicateOf=${encodeURIComponent(id)}`),
  /** Every delivery of the issue after sending; `provider` retries that
   *  provider's only, `destinationId` that one destination (one webhook of several). */
  sendIssue: (id: string, provider?: IntegrationProvider, destinationId?: string) =>
    req<Delivery[]>(`/api/issues/${id}/deliveries`, {
      method: "POST",
      ...(provider && { body: JSON.stringify({ provider, ...(destinationId && { destinationId }) }) }),
    }),
  triageIssue: (id: string, patch: IssueTriagePatch) =>
    req<Issue>(`/api/issues/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  /** One patch for up to 100 issues; all or nothing. */
  triageIssues: (ids: string[], patch: IssueTriagePatch) =>
    req<Issue[]>("/api/issues", { method: "PATCH", body: JSON.stringify({ ids, patch }) }),
  getIssueActivity: (id: string) => req<IssueEvent[]>(`/api/issues/${id}/activity`),
  /** Attach a feature request to a feature, or send it back to waiting with null. */
  setIssueFeature: (id: string, featureId: string | null) =>
    req<Issue>(`/api/issues/${id}/feature`, { method: "PUT", body: JSON.stringify({ featureId }) }),

  listFeatures: (projectId: string) => req<Feature[]>(`/api/projects/${projectId}/features`),
  createFeature: (
    projectId: string,
    body: { title: string; description?: string; status?: FeatureStatus; requestIds?: string[] },
  ) => req<Feature>(`/api/projects/${projectId}/features`, { method: "POST", body: JSON.stringify(body) }),
  getFeature: (id: string) => req<FeatureDetail>(`/api/features/${id}`),
  updateFeature: (
    id: string,
    body: { title?: string; description?: string | null; status?: FeatureStatus },
  ) => req<Feature>(`/api/features/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteFeature: (id: string) => req<{ ok: boolean }>(`/api/features/${id}`, { method: "DELETE" }),
  /** Fold a duplicate into `into`; its requests move over and it is gone. */
  mergeFeature: (id: string, into: string) =>
    req<Feature>(`/api/features/${id}/merge`, { method: "POST", body: JSON.stringify({ into }) }),

  getIntegrations: (teamId: string) =>
    req<IntegrationsState>(`/api/integrations?teamId=${encodeURIComponent(teamId)}`),
  /** Returns the GitHub App install url to send the browser to. */
  startGithubInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/github/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  listRepos: (connectionId: string) =>
    req<IntegrationRepo[]>(`/api/integrations/connections/${connectionId}/repos`),
  deleteConnection: (connectionId: string) =>
    req<{ ok: boolean }>(`/api/integrations/connections/${connectionId}`, { method: "DELETE" }),
  /** Connects (or reconnects) an Azure DevOps organization with a personal access token. */
  connectAzureDevops: (teamId: string, organization: string, token: string) =>
    req<IntegrationConnection>("/api/integrations/azure-devops/pat", {
      method: "POST",
      body: JSON.stringify({ teamId, organization, token }),
    }),
  // What an Azure DevOps connection offers the destination pickers.
  adoProjects: (connectionId: string) =>
    req<AzureDevopsProject[]>(`/api/integrations/connections/${connectionId}/projects`),
  adoTeams: (connectionId: string, project: string) =>
    req<AzureDevopsTeam[]>(
      `/api/integrations/connections/${connectionId}/teams?${new URLSearchParams({ project })}`,
    ),
  adoTeam: (connectionId: string, project: AzureDevopsProject, team: string) =>
    req<AzureDevopsTeamSettings>(
      `/api/integrations/connections/${connectionId}/team?${new URLSearchParams({ project: project.id, projectName: project.name, team })}`,
    ),
  adoTypes: (connectionId: string, project: string) =>
    req<AzureDevopsWorkItemType[]>(
      `/api/integrations/connections/${connectionId}/work-item-types?${new URLSearchParams({ project })}`,
    ),
  adoType: (connectionId: string, project: string, type: string) =>
    req<AzureDevopsWorkItemTypeInfo>(
      `/api/integrations/connections/${connectionId}/work-item-type?${new URLSearchParams({ project, type })}`,
    ),
  /** Connects (or reconnects) a Shortcut workspace with an API token; says
   *  whether Tellfix could add the webhook that syncs status back. */
  // `replaces`: the connection a new token is for, refused for another workspace.
  connectShortcut: (teamId: string, token: string, replaces?: string) =>
    req<{ connection: IntegrationConnection; webhook: ShortcutWebhookSetup }>("/api/integrations/shortcut/token", {
      method: "POST",
      body: JSON.stringify({ teamId, token, replaces }),
    }),
  // What a Shortcut connection offers the destination pickers.
  shortcutWorkflows: (connectionId: string) =>
    req<ShortcutWorkflow[]>(`/api/integrations/connections/${connectionId}/workflows`),
  shortcutGroups: (connectionId: string) =>
    req<ShortcutGroup[]>(`/api/integrations/connections/${connectionId}/groups`),
  shortcutLabels: (connectionId: string) =>
    req<ShortcutLabel[]>(`/api/integrations/connections/${connectionId}/labels`),
  /** The webhook a Shortcut workspace sends story moves to, for the Team's admins. */
  shortcutWebhook: (connectionId: string) =>
    req<ShortcutWebhookSetup>(`/api/integrations/connections/${connectionId}/shortcut-webhook`),
  /** Returns ClickUp's authorize url to send the browser to. */
  startClickupInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/clickup/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a ClickUp connection offers the destination pickers.
  clickupWorkspaces: (connectionId: string) =>
    req<ClickupRef[]>(`/api/integrations/connections/${connectionId}/clickup-workspaces`),
  clickupSpaces: (connectionId: string, workspaceId: string) =>
    req<ClickupRef[]>(
      `/api/integrations/connections/${connectionId}/clickup-workspaces/${encodeURIComponent(workspaceId)}/spaces`,
    ),
  clickupLists: (connectionId: string, spaceId: string) =>
    req<ClickupList[]>(`/api/integrations/connections/${connectionId}/clickup-spaces/${encodeURIComponent(spaceId)}/lists`),
  clickupTags: (connectionId: string, spaceId: string) =>
    req<ClickupTag[]>(`/api/integrations/connections/${connectionId}/clickup-spaces/${encodeURIComponent(spaceId)}/tags`),
  /** One list, with its statuses in ClickUp's order. */
  clickupList: (connectionId: string, listId: string) =>
    req<ClickupListDetail>(`/api/integrations/connections/${connectionId}/clickup-lists/${encodeURIComponent(listId)}`),
  /** Returns Atlassian's authorize url, for Trello, to send the browser to. */
  startTrelloInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/trello/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Trello connection offers the destination pickers.
  trelloBoards: (connectionId: string) => req<TrelloRef[]>(`/api/integrations/connections/${connectionId}/trello-boards`),
  trelloLists: (connectionId: string, boardId: string) =>
    req<TrelloRef[]>(`/api/integrations/connections/${connectionId}/trello-boards/${encodeURIComponent(boardId)}/lists`),
  trelloLabels: (connectionId: string, boardId: string) =>
    req<TrelloLabel[]>(`/api/integrations/connections/${connectionId}/trello-boards/${encodeURIComponent(boardId)}/labels`),
  /** Returns Asana's authorize url to send the browser to. */
  startAsanaInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/asana/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What an Asana connection offers the destination pickers.
  asanaWorkspaces: (connectionId: string) => req<AsanaRef[]>(`/api/integrations/connections/${connectionId}/asana-workspaces`),
  asanaProjects: (connectionId: string, workspaceId: string) =>
    req<AsanaRef[]>(`/api/integrations/connections/${connectionId}/asana-workspaces/${encodeURIComponent(workspaceId)}/projects`),
  asanaSections: (connectionId: string, projectId: string) =>
    req<AsanaRef[]>(`/api/integrations/connections/${connectionId}/asana-projects/${encodeURIComponent(projectId)}/sections`),
  /** Returns Basecamp's (Launchpad's) authorize url to send the browser to. */
  startBasecampInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/basecamp/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Basecamp connection offers the destination pickers.
  basecampAccounts: (connectionId: string) => req<BasecampRef[]>(`/api/integrations/connections/${connectionId}/basecamp-accounts`),
  basecampProjects: (connectionId: string, accountId: string) =>
    req<BasecampRef[]>(`/api/integrations/connections/${connectionId}/basecamp-accounts/${encodeURIComponent(accountId)}/projects`),
  /** Returns Wrike's authorize url to send the browser to. */
  startWrikeInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/wrike/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Wrike connection offers the destination pickers.
  wrikeSpaces: (connectionId: string) => req<WrikeRef[]>(`/api/integrations/connections/${connectionId}/wrike-spaces`),
  wrikeFolders: (connectionId: string, spaceId: string) =>
    req<WrikeFolderRef[]>(`/api/integrations/connections/${connectionId}/wrike-spaces/${encodeURIComponent(spaceId)}/folders`),
  /** Returns Teamwork's sign-in url to send the browser to. */
  startTeamworkInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/teamwork/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Teamwork connection offers the destination pickers.
  teamworkProjects: (connectionId: string) => req<TeamworkRef[]>(`/api/integrations/connections/${connectionId}/teamwork-projects`),
  teamworkTasklists: (connectionId: string, projectId: string) =>
    req<TeamworkRef[]>(`/api/integrations/connections/${connectionId}/teamwork-projects/${encodeURIComponent(projectId)}/tasklists`),
  basecampTodolists: (connectionId: string, accountId: string, projectId: string) =>
    req<BasecampRef[]>(
      `/api/integrations/connections/${connectionId}/basecamp-accounts/${encodeURIComponent(accountId)}/projects/${encodeURIComponent(projectId)}/todolists`,
    ),
  /** Returns monday.com's authorize url to send the browser to. */
  startMondayInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/monday/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a monday.com connection offers the destination pickers.
  mondayBoards: (connectionId: string) => req<MondayRef[]>(`/api/integrations/connections/${connectionId}/monday-boards`),
  mondayBoard: (connectionId: string, boardId: string) =>
    req<MondayBoardDetail>(`/api/integrations/connections/${connectionId}/monday-boards/${encodeURIComponent(boardId)}`),
  /** Returns Notion's authorize url to send the browser to. */
  startNotionInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/notion/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Notion connection offers the destination pickers.
  notionDataSources: (connectionId: string) =>
    req<NotionDataSource[]>(`/api/integrations/connections/${connectionId}/notion-data-sources`),
  notionSchema: (connectionId: string, dataSourceId: string) =>
    req<NotionSchema>(`/api/integrations/connections/${connectionId}/notion-data-sources/${encodeURIComponent(dataSourceId)}`),
  /** Returns Slack's authorize url to send the browser to. */
  startSlackInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/slack/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  /** The channels a Slack connection can post to: public ones, and private ones the app is in. */
  listSlackChannels: (connectionId: string) =>
    req<SlackChannel[]>(`/api/integrations/connections/${connectionId}/channels`),
  /** Returns Linear's consent screen url to send the browser to. */
  startLinearInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/linear/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  /** The teams a Linear connection can file issues in. */
  listLinearTeams: (connectionId: string) =>
    req<LinearTeamSummary[]>(`/api/integrations/connections/${connectionId}/linear/teams`),
  /** One Linear team's states, labels and open projects. */
  getLinearTeam: (connectionId: string, teamId: string) =>
    req<LinearTeam>(`/api/integrations/connections/${connectionId}/linear/teams/${encodeURIComponent(teamId)}`),
  /** Returns Atlassian's authorize url to send the browser to. */
  startJiraInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/jira/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Jira connection offers the destination pickers.
  jiraProjects: (connectionId: string) =>
    req<JiraProject[]>(`/api/integrations/connections/${connectionId}/jira-projects`),
  jiraIssueTypes: (connectionId: string, project: string) =>
    req<JiraIssueType[]>(
      `/api/integrations/connections/${connectionId}/jira-issue-types?${new URLSearchParams({ project })}`,
    ),
  jiraIssueType: (connectionId: string, project: string, type: string) =>
    req<JiraIssueTypeInfo>(
      `/api/integrations/connections/${connectionId}/jira-issue-type?${new URLSearchParams({ project, type })}`,
    ),
  /** Returns GitLab's sign-in url to send the browser to (gitlab.com). */
  startGitlabInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/gitlab/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  /** Connects a GitLab server of the Team's own with an access token, tried first. */
  connectGitlab: (teamId: string, url: string, token: string) =>
    req<IntegrationConnection>("/api/integrations/gitlab/token", {
      method: "POST",
      body: JSON.stringify({ teamId, url, token }),
    }),
  /** The projects a GitLab connection can file into, narrowed by `search`. */
  listGitlabProjects: (connectionId: string, search = "") =>
    req<GitlabProject[]>(
      `/api/integrations/connections/${connectionId}/gitlab-projects${search.trim() ? `?search=${encodeURIComponent(search.trim())}` : ""}`,
    ),
  /** Adds a webhook endpoint to the Team: returns it, with the signing secret made for it. */
  addWebhook: (teamId: string, url: string) =>
    req<{ connection: IntegrationConnection; endpoint: WebhookEndpoint }>("/api/integrations/webhook", {
      method: "POST",
      body: JSON.stringify({ teamId, url }),
    }),
  /** Adds a Microsoft Teams (Workflows) or Discord connection to the Team
   *  from its pasted URL, and the feature requests one if another. */
  addChatWebhook: (provider: "teams" | "discord", teamId: string, url: string, featureUrl?: string) =>
    req<{ connection: IntegrationConnection }>(`/api/integrations/${provider}`, {
      method: "POST",
      body: JSON.stringify({ teamId, url, ...(featureUrl?.trim() && { featureUrl }) }),
    }),
  /** A webhook's URL and signing secret, for the Team's admins. */
  getWebhook: (connectionId: string) =>
    req<WebhookEndpoint>(`/api/integrations/connections/${connectionId}/webhook`),
  /** A new signing secret; the old one signs beside it for a day. */
  rollWebhookSecret: (connectionId: string) =>
    req<WebhookEndpoint>(`/api/integrations/connections/${connectionId}/webhook/roll`, { method: "POST" }),
  listDestinations: (projectId: string) =>
    req<ProjectDestination[]>(`/api/projects/${projectId}/destinations`),
  /** Azure DevOps answers 422 with the rule its process enforces when the setup
   *  can't work; Slack, with why a report couldn't post in the channel. */
  saveDestination: <P extends IntegrationProvider>(
    projectId: string,
    provider: P,
    body: { connectionId: string; config: DestinationInputs[P]; enabled: boolean },
  ) =>
    // `notice`: saved, with something changed to say (GitLab: sync left off).
    req<ProjectDestination & { notice?: string }>(`/api/projects/${projectId}/destinations/${provider}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  /** Files a made-up report through the saved destination; returns what it
   *  made (no `url` for a webhook, which keeps no page). `connectionId` picks
   *  one webhook of several. */
  testDestination: <P extends IntegrationProvider>(projectId: string, provider: P, connectionId?: string) =>
    req<{ externalId: string } & (P extends "webhook" | "teams" ? { url?: undefined } : P extends "discord" ? { url?: string } : { url: string })>(`/api/projects/${projectId}/destinations/${provider}/test`, {
      method: "POST",
      ...(connectionId && { body: JSON.stringify({ connectionId }) }),
    }),
  deleteDestination: (projectId: string, provider: IntegrationProvider) =>
    req<{ ok: boolean }>(`/api/projects/${projectId}/destinations/${provider}`, {
      method: "DELETE",
    }),

  listTeams: () => req<Team[]>("/api/teams"),
  renameTeam: (teamId: string, name: string) =>
    req<Team>(`/api/teams/${teamId}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  listMembers: (teamId: string) => req<TeamMember[]>(`/api/teams/${teamId}/members`),
  setMemberRole: (teamId: string, userId: string, role: TeamRole) =>
    req<{ ok: boolean }>(`/api/teams/${teamId}/members/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),
  /** Removes someone; with your own id, leaves the Team. */
  removeMember: (teamId: string, userId: string) =>
    req<{ ok: boolean }>(`/api/teams/${teamId}/members/${userId}`, { method: "DELETE" }),
  listInvites: (teamId: string) => req<TeamInvite[]>(`/api/teams/${teamId}/invites`),
  /** Inviting an address again replaces its invite, which is how to resend one. */
  createInvite: (teamId: string, email: string, role: InviteRole) =>
    req<CreatedInvite>(`/api/teams/${teamId}/invites`, {
      method: "POST",
      body: JSON.stringify({ email, role }),
    }),
  revokeInvite: (teamId: string, inviteId: string) =>
    req<{ ok: boolean }>(`/api/teams/${teamId}/invites/${inviteId}`, { method: "DELETE" }),

  // The invited person's side. Never behind the paywall.
  myInvites: () => req<ReceivedInvite[]>("/api/invites"),
  getInvite: (inviteId: string) => req<ReceivedInvite>(`/api/invites/${inviteId}`),
  acceptInvite: (inviteId: string) =>
    req<{ teamId: string }>(`/api/invites/${inviteId}/accept`, { method: "POST" }),

  // API tokens and the CLI's login. Never behind the paywall.
  /** The `tellfix login` waiting on this code; 404 when there is none. */
  getCliLogin: (code: string) => req<DeviceGrant>(`/api/cli/grants/${encodeURIComponent(code)}`),
  /** 409 with `code: "already_answered"` when someone answered it first. */
  answerCliLogin: (code: string, decision: "approve" | "deny") =>
    req<DeviceGrant>(`/api/cli/grants/${encodeURIComponent(code)}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
  /** An MCP client asking for access (/connect): 404 once it has expired. */
  getMcpConnect: (request: string) => req<McpConnectRequest>(`/api/connect?request=${encodeURIComponent(request)}`),
  /** Where to send the browser next: back to the client, with its answer. */
  answerMcpConnect: (request: string, decision: "approve" | "deny") =>
    req<McpConnectAnswer>("/api/connect", { method: "POST", body: JSON.stringify({ request, decision }) }),
  listTokens: () => req<ApiToken[]>("/api/tokens"),
  /** The token itself comes back this once. `expiresInDays: null` never expires. */
  createToken: (name: string, expiresInDays: number | null) =>
    req<CreatedApiToken>("/api/tokens", { method: "POST", body: JSON.stringify({ name, expiresInDays }) }),
  revokeToken: (tokenId: string) => req<{ ok: boolean }>(`/api/tokens/${tokenId}`, { method: "DELETE" }),

  // Review links: one per person outside the team who sends reports.
  listReviewLinks: (projectId: string) => req<ReviewLinks>(`/api/projects/${projectId}/review-links`),
  /** The token comes back this once. `expiresInDays: null` never expires. */
  createReviewLink: (projectId: string, input: { name: string; email: string | null; expiresInDays: number | null }) =>
    req<CreatedReviewLink>(`/api/projects/${projectId}/review-links`, { method: "POST", body: JSON.stringify(input) }),
  revokeReviewLink: (projectId: string, linkId: string) =>
    req<ReviewLink>(`/api/projects/${projectId}/review-links/${linkId}`, { method: "DELETE" }),
  /** Whether the widget shows only to visitors who came through a working link. */
  setReviewLinksRequired: (projectId: string, required: boolean) =>
    req<{ required: boolean }>(`/api/projects/${projectId}/review-links/required`, {
      method: "PUT",
      body: JSON.stringify({ required }),
    }),

  getBillingState: () => req<BillingState>("/api/billing/subscription"),
  /** Returns the hosted Dodo checkout url to send the browser to. */
  startCheckout: (plan: PlanId, period: BillingPeriod) =>
    req<{ checkoutUrl: string }>("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan, period }),
    }),
  /** Returns the hosted Dodo Customer Portal url to send the browser to. */
  openBillingPortal: () => req<{ portalUrl: string }>("/api/billing/portal", { method: "POST" }),
};
