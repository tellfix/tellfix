import type {
  AnalyticsRange,
  ApiToken,
  AzureDevopsProject,
  AzureDevopsTeam,
  AzureDevopsTeamSettings,
  AzureDevopsWebhookSetup,
  AzureDevopsWorkItemType,
  AzureDevopsWorkItemTypeInfo,
  BatchInviteResponse,
  BillingPeriod,
  BillingState,
  CommentVisibility,
  CreateTriageRuleInput,
  CreatedApiToken,
  CreatedInvite,
  CreatedIssueShare,
  CreatedReviewLink,
  CreatedTeamInviteLink,
  CreateSavedViewInput,
  Delivery,
  DestinationInputs,
  DeviceGrant,
  EmailCaptureMode,
  WidgetFormField,
  Feature,
  FeatureDetail,
  FeatureStatus,
  ImportRequest,
  ImportResult,
  IntegrationConnection,
  IntegrationProvider,
  IntegrationRepo,
  IntegrationsState,
  InviteRole,
  Issue,
  IssueComment,
  IssueEvent,
  IssueCounts,
  IssueListItem,
  IssuePriority,
  IssueShare,
  IssueSharePatch,
  IssueShareState,
  IssueStatus,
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
  ProjectAnalytics,
  ProjectInstallStatus,
  ProjectTag,
  PublicFeatureComment,
  PublicPortal,
  PublicSubmissionResult,
  PublicVoteResult,
  PublicReplyAudience,
  ReorderTriageRulesInput,
  ReviewLink,
  ReviewLinks,
  SavedView,
  SharedComment,
  SharedIssue,
  WidgetCopyOverrides,
  WidgetLocaleSetting,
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
  SupportRef,
  NotionDataSource,
  NotionSchema,
  TrelloRef,
  ReceivedInvite,
  ReceivedInviteLink,
  SignInOptions,
  ShortcutGroup,
  ShortcutLabel,
  ShortcutWebhookSetup,
  ShortcutWorkflow,
  SimilarIssue,
  SlackChannel,
  TriageRule,
  Team,
  TeamInvite,
  UpdateTriageRuleInput,
  TeamInviteLink,
  TeamMember,
  TeamRole,
  UpdateSavedViewInput,
  WebhookEndpoint,
  WidgetLauncherStyle,
  WidgetTargeting,
} from "@tellfix/shared";

import { API_URL } from "./authConfig";
import { parseFilenameFromDisposition } from "./csv-download";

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

/** Apply the 401/402 navigation policy used by `send(..., { redirects: true })`.
 *  Used when a component consumes a speculative `redirects: false` prefetch that
 *  failed with an auth or subscription error. */
export function handleAuthStatus(status: number): void {
  if (status === 401) {
    redirectOnce("/login", "Unauthorized");
  }
  // 402 means signed in but unpaid. Distinct from 401 so the user lands on the
  // plan picker instead of being bounced back through sign-in, which would
  // look like the login failed. /api/billing/* is never gated, so this cannot
  // loop.
  if (status === 402) {
    if (window.location.pathname.startsWith("/billing")) {
      throw new Error("Subscription required");
    }
    redirectOnce("/billing", "Subscription required");
  }
}

interface RequestOpts {
  redirects?: boolean;
}

/**
 * `redirects: false` is for public or speculative boot calls made before auth
 * or invite checks finish: a 401 or 402 throws a structured `ApiError` instead
 * of navigating. The login page needs it, since sending it to /login on a 401
 * would reload it forever.
 */
async function req<T>(path: string, init?: RequestInit, opts?: RequestOpts): Promise<T> {
  return (await send(path, init, opts)).json() as Promise<T>;
}

/** `req`, for a caller that reads the response's headers too. */
async function send(path: string, init?: RequestInit, { redirects = true } = {}): Promise<Response> {
  const res = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...init?.headers },
    ...init,
  });
  if (redirects) {
    handleAuthStatus(res.status);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body ?? {});
  }
  return res;
}

/** An amount Dodo would charge, in the currency's smallest unit. */
export interface PlanCharge {
  amount: number;
  currency: string;
}

/** How many reports one request reads: the most the API serves at once. */
export const ISSUE_PAGE_SIZE = 100;

/** One page of a project's reports, newest first, along with its next cursor
 *  and total matching count (reported on the first page). */
export interface IssuePage {
  issues: IssueListItem[];
  next: string | null;
  total: number | null;
}

export type IssueContentFilter = "replay" | "video" | "errors" | "crash" | "failed_delivery";

export type IssueSort = "newest" | "priority";

export interface ListIssuesPageOptions {
  kind?: Issue["kind"];
  status?: readonly IssueStatus[];
  priority?: readonly IssuePriority[];
  filter?: IssueContentFilter;
  sort?: IssueSort;
  q?: string;
  cursor?: string;
  limit?: number;
  assigneeId?: string;
  tagId?: string;
  unresolved?: boolean;
  unattached?: boolean;
  view?: "full" | "summary";
  signal?: AbortSignal;
  redirects?: boolean;
}

/** One page of a project's reports, newest first (or priority-sorted), and
 *  the cursor of the next page when there is one. Defaults to `summary` (and
 *  `full` for feature requests unless `view` is explicitly provided). */
async function listIssuesPage(
  id: string,
  {
    kind,
    status,
    priority,
    filter,
    sort,
    q,
    cursor,
    limit,
    assigneeId,
    tagId,
    unresolved,
    unattached,
    view,
    signal,
    redirects,
  }: ListIssuesPageOptions = {},
): Promise<IssuePage> {
  const query = new URLSearchParams({
    limit: String(limit ?? ISSUE_PAGE_SIZE),
    view: view ?? (kind === "feature" ? "full" : "summary"),
  });
  if (kind) query.set("kind", kind);
  if (status?.length) query.set("status", status.join(","));
  if (priority?.length) query.set("priority", priority.join(","));
  if (filter) query.set("filter", filter);
  if (sort === "priority") query.set("sort", "priority");
  const trimmed = q?.trim();
  if (trimmed) query.set("q", trimmed);
  if (cursor) query.set("cursor", cursor);
  if (assigneeId) query.set("assigneeId", assigneeId);
  if (tagId) query.set("tagId", tagId);
  if (unresolved !== undefined) query.set("unresolved", String(unresolved));
  if (unattached !== undefined) query.set("unattached", String(unattached));
  const res = await send(`/api/projects/${id}/issues?${query}`, signal ? { signal } : undefined, { redirects });
  const rawTotal = res.headers.get("X-Total-Count");
  const parsedTotal = rawTotal !== null && rawTotal.trim() !== "" ? Math.trunc(Number(rawTotal)) : Number.NaN;
  return {
    issues: (await res.json()) as IssueListItem[],
    next: res.headers.get("X-Next-Cursor"),
    total: Number.isFinite(parsedTotal) ? parsedTotal : null,
  };
}

/** Which reports to export: all that the list's filters match, in its order, or
 *  the ones picked, in the order given. */
export type ExportIssuesCsvOptions =
  | Omit<ListIssuesPageOptions, "cursor" | "limit" | "view" | "unattached" | "signal" | "redirects">
  | { ids: readonly string[] };

export interface CsvExportResult {
  blob: Blob;
  filename: string;
}

/** A project's reports as a CSV file, or null when no rows match. */
async function exportIssuesCsv(id: string, opts: ExportIssuesCsvOptions = {}): Promise<CsvExportResult | null> {
  const path = `/api/projects/${id}/issues/export.csv`;
  const headers = { Accept: "text/csv" };
  let res: Response;
  if ("ids" in opts) {
    // in the body: a URL has room for only a few hundred
    res = await send(path, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: opts.ids }),
    });
  } else {
    const query = new URLSearchParams();
    if (opts.kind) query.set("kind", opts.kind);
    if (opts.status?.length) query.set("status", opts.status.join(","));
    if (opts.q?.trim()) query.set("q", opts.q.trim());
    if (opts.assigneeId) query.set("assigneeId", opts.assigneeId);
    if (opts.tagId) query.set("tagId", opts.tagId);
    if (opts.unresolved !== undefined) query.set("unresolved", String(opts.unresolved));
    if (opts.priority?.length) query.set("priority", opts.priority.join(","));
    if (opts.filter) query.set("filter", opts.filter);
    if (opts.sort) query.set("sort", opts.sort);
    res = await send(`${path}${query.size > 0 ? `?${query.toString()}` : ""}`, { headers });
  }
  if (res.status === 204) return null;
  const fallback = `issues-${new Date().toISOString().slice(0, 10)}.csv`;
  const filename = parseFilenameFromDisposition(res.headers.get("Content-Disposition"), fallback);
  // The file is read from the database as it downloads, so it can break off.
  const blob = await res.blob().catch(() => {
    throw new Error("The export stopped before the end. Try again.");
  });
  return { blob, filename };
}

/** A report's stored file, as text, by the link the report gave. Not an API
 *  call: the link is presigned, or (with local storage) behind the session
 *  cookie, so a failure is the file's, never a reason to sign in again. */
export async function fileText(
  url: string,
  signal?: AbortSignal,
  credentials: RequestCredentials = "include",
): Promise<string> {
  const res = await fetch(url, { credentials, signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export const api = {
  // Public: the login page reads it before anyone is signed in. A backend
  // older than this endpoint answers 401, which must not redirect.
  getSignInOptions: () => req<SignInOptions>("/api/sign-in-options", undefined, { redirects: false }),
  /** Public guest report view: no cookies and never redirects to /login or /billing. */
  getSharedIssue: (token: string) =>
    req<SharedIssue>(`/api/shared/${encodeURIComponent(token)}`, { credentials: "omit" }, { redirects: false }),
  /** Public voting portal & roadmap: no cookies and never redirects to /login or /billing. */
  getPublicPortal: (slug: string, voterId?: string) =>
    req<PublicPortal>(
      `/api/portal/${encodeURIComponent(slug)}/features`,
      {
        credentials: "omit",
        ...(voterId ? { headers: { "x-portal-voter": voterId } } : {}),
      },
      { redirects: false },
    ),
  votePublicFeature: (
    slug: string,
    featureId: string,
    body: { voterId?: string; email?: string; action?: "toggle" | "vote" | "unvote" },
  ) =>
    req<PublicVoteResult>(
      `/api/portal/${encodeURIComponent(slug)}/features/${encodeURIComponent(featureId)}/vote`,
      {
        method: "POST",
        credentials: "omit",
        body: JSON.stringify(body),
      },
      { redirects: false },
    ),
  submitPortalIdea: (
    slug: string,
    body: { title: string; description?: string | null; guestName?: string | null; guestEmail?: string | null },
  ) =>
    req<PublicSubmissionResult>(
      `/api/portal/${encodeURIComponent(slug)}/submissions`,
      {
        method: "POST",
        credentials: "omit",
        body: JSON.stringify(body),
      },
      { redirects: false },
    ),
  listPublicFeatureComments: (slug: string, featureId: string) =>
    req<PublicFeatureComment[]>(
      `/api/portal/${encodeURIComponent(slug)}/features/${encodeURIComponent(featureId)}/comments`,
      { credentials: "omit" },
      { redirects: false },
    ),
  createPublicFeatureComment: (
    slug: string,
    featureId: string,
    body: { guestName: string; guestEmail?: string | null; body: string; parentCommentId?: string | null },
  ) =>
    req<PublicFeatureComment>(
      `/api/portal/${encodeURIComponent(slug)}/features/${encodeURIComponent(featureId)}/comments`,
      {
        method: "POST",
        credentials: "omit",
        body: JSON.stringify(body),
      },
      { redirects: false },
    ),
  /** Public comments on a shared report when guest comments are enabled. */
  getSharedComments: (token: string) =>
    req<SharedComment[]>(
      `/api/shared/${encodeURIComponent(token)}/comments`,
      { credentials: "omit" },
      { redirects: false },
    ),
  /** Post a guest comment on a shared report when guest comments are enabled. */
  createSharedComment: (
    token: string,
    body: { guestName: string; guestEmail?: string | null; body: string; parentCommentId?: string | null },
  ) =>
    req<SharedComment>(
      `/api/shared/${encodeURIComponent(token)}/comments`,
      { method: "POST", credentials: "omit", body: JSON.stringify(body) },
      { redirects: false },
    ),
  /** The signed-in Account, and which optional parts this backend has. */
  getMe: (opts?: RequestOpts) => req<Partial<Me>>("/api/me", undefined, opts),
  listProjects: (opts?: RequestOpts) => req<Project[]>("/api/projects", undefined, opts),
  /** Into `teamId` when given; otherwise into the Team the caller owns, made
   *  for them when they own none. */
  createProject: (body: { name: string; allowedOrigins?: string[]; teamId?: string }) =>
    req<Project>("/api/projects", { method: "POST", body: JSON.stringify(body) }),
  getInstallStatus: (id: string) => req<ProjectInstallStatus>(`/api/projects/${id}/install-status`),
  createSampleReport: (id: string) => req<Issue>(`/api/projects/${id}/sample-report`, { method: "POST" }),
  importIssues: (id: string, body: ImportRequest) =>
    req<ImportResult>(`/api/projects/${id}/issues/import`, { method: "POST", body: JSON.stringify(body) }),
  /** `aiKey`: the project's own OpenAI key for duplicate detection; null removes it. */
  updateProject: (
    id: string,
    body: {
      name?: string;
      allowedOrigins?: string[];
      allowedApps?: string[];
      sentryOrg?: string | null;
      aiKey?: string | null;
      emailCapture?: EmailCaptureMode;
      nameCapture?: boolean;
      widgetFormFields?: WidgetFormField[];
      widgetBrand?: string | null;
      widgetLocale?: WidgetLocaleSetting;
      widgetCopy?: WidgetCopyOverrides;
      widgetColor?: string | null;
      widgetLauncherStyle?: WidgetLauncherStyle;
      widgetLauncherLabel?: string | null;
      sendReceiptEmail?: boolean;
      sendResolutionEmail?: boolean;
      replyToEmail?: string | null;
      showFixedNotice?: boolean;
      resolutionMessage?: string | null;
      teamAlertEmails?: string[];
      portalEnabled?: boolean;
      portalSlug?: string | null;
      portalShowDeclined?: boolean;
      portalAllowSubmissions?: boolean;
      portalAllowComments?: boolean;
      widgetTargeting?: WidgetTargeting | null;
    },
  ) => req<Project>(`/api/projects/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  uploadProjectLogo: async (id: string, file: File): Promise<Project> => {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${API_URL}/api/projects/${id}/logo`, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    handleAuthStatus(res.status);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
      throw new ApiError(body?.error ?? `HTTP ${res.status}`, res.status, body ?? {});
    }
    return res.json() as Promise<Project>;
  },
  deleteProjectLogo: (id: string) => req<Project>(`/api/projects/${id}/logo`, { method: "DELETE" }),
  listIssuesPage,
  exportIssuesCsv,
  /** How many of a project's reports are in each status, and in all, with the
   *  list's filters: the Reports tabs' counts, in one read. */
  issueCounts: (id: string, { kind }: { kind?: Issue["kind"] } = {}) =>
    req<IssueCounts>(`/api/projects/${id}/issues/counts${kind ? `?kind=${kind}` : ""}`),
  getIssue: (id: string, opts?: RequestOpts) => req<Issue>(`/api/issues/${id}`, undefined, opts),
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
  /** Permanently deletes one issue and all attached media (team admins/owners only). */
  deleteIssue: (id: string) => req<{ ok: boolean; deleted: number }>(`/api/issues/${id}`, { method: "DELETE" }),
  /** Permanently deletes up to 100 issues and all attached media (team admins/owners only). */
  deleteIssues: (ids: string[]) =>
    req<{ ok: boolean; deleted: number }>("/api/issues", { method: "DELETE", body: JSON.stringify({ ids }) }),
  getIssueActivity: (id: string) => req<IssueEvent[]>(`/api/issues/${id}/activity`),
  listProjectTags: (projectId: string) => req<ProjectTag[]>(`/api/projects/${projectId}/tags`),
  createProjectTag: (projectId: string, body: { name: string; description?: string | null }) =>
    req<ProjectTag>(`/api/projects/${projectId}/tags`, { method: "POST", body: JSON.stringify(body) }),
  updateProjectTag: (projectId: string, tagId: string, body: { name?: string; description?: string | null }) =>
    req<ProjectTag>(`/api/projects/${projectId}/tags/${tagId}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteProjectTag: (projectId: string, tagId: string) =>
    req<{ ok: boolean }>(`/api/projects/${projectId}/tags/${tagId}`, { method: "DELETE" }),
  listSavedViews: (scopeId: string) => req<SavedView[]>(`/api/projects/${scopeId}/views`),
  createSavedView: (scopeId: string, body: CreateSavedViewInput) =>
    req<SavedView>(`/api/projects/${scopeId}/views`, { method: "POST", body: JSON.stringify(body) }),
  updateSavedView: (scopeId: string, viewId: string, body: UpdateSavedViewInput) =>
    req<SavedView>(`/api/projects/${scopeId}/views/${viewId}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteSavedView: (scopeId: string, viewId: string) =>
    req<{ ok: boolean }>(`/api/projects/${scopeId}/views/${viewId}`, { method: "DELETE" }),
  listTriageRules: (projectId: string) => req<TriageRule[]>(`/api/projects/${projectId}/triage-rules`),
  createTriageRule: (projectId: string, body: CreateTriageRuleInput) =>
    req<TriageRule>(`/api/projects/${projectId}/triage-rules`, { method: "POST", body: JSON.stringify(body) }),
  updateTriageRule: (projectId: string, ruleId: string, body: UpdateTriageRuleInput) =>
    req<TriageRule>(`/api/projects/${projectId}/triage-rules/${ruleId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteTriageRule: (projectId: string, ruleId: string) =>
    req<{ ok: boolean }>(`/api/projects/${projectId}/triage-rules/${ruleId}`, { method: "DELETE" }),
  reorderTriageRules: (projectId: string, body: ReorderTriageRulesInput) =>
    req<TriageRule[]>(`/api/projects/${projectId}/triage-rules/reorder`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  listIssueComments: (issueId: string) => req<IssueComment[]>(`/api/issues/${issueId}/comments`),
  /** Who a public comment on this report would reach if it were sent now. */
  getPublicReplyAudience: (issueId: string) => req<PublicReplyAudience>(`/api/issues/${issueId}/comments/audience`),
  createIssueComment: (
    issueId: string,
    body: {
      body: string;
      parentCommentId?: string | null;
      mentionedUserIds?: string[];
      visibility?: CommentVisibility;
    },
  ) => req<IssueComment>(`/api/issues/${issueId}/comments`, { method: "POST", body: JSON.stringify(body) }),
  updateIssueComment: (issueId: string, commentId: string, body: { body: string; mentionedUserIds?: string[] }) =>
    req<IssueComment>(`/api/issues/${issueId}/comments/${commentId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteIssueComment: (issueId: string, commentId: string) =>
    req<{ ok: boolean }>(`/api/issues/${issueId}/comments/${commentId}`, { method: "DELETE" }),
  resolveIssueComment: (issueId: string, commentId: string, resolved: boolean) =>
    req<IssueComment>(`/api/issues/${issueId}/comments/${commentId}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolved }),
    }),
  retryIssueCommentSync: (issueId: string, commentId: string, destinationId?: string) =>
    req<IssueComment>(`/api/issues/${issueId}/comments/${commentId}/retry-sync`, {
      method: "POST",
      body: JSON.stringify(destinationId ? { destinationId } : {}),
    }),
  /** Attach a feature request to a feature, or send it back to waiting with null. */
  setIssueFeature: (id: string, featureId: string | null) =>
    req<Issue>(`/api/issues/${id}/feature`, { method: "PUT", body: JSON.stringify({ featureId }) }),

  listFeatures: (projectId: string) => req<Feature[]>(`/api/projects/${projectId}/features`),
  getProjectAnalytics: (
    projectId: string,
    opts?: { range?: AnalyticsRange; kind?: Issue["kind"]; signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams();
    if (opts?.range) qs.set("range", opts.range);
    if (opts?.kind) qs.set("kind", opts.kind);
    const query = qs.toString();
    return req<ProjectAnalytics>(
      `/api/projects/${projectId}/analytics${query ? `?${query}` : ""}`,
      opts?.signal ? { signal: opts.signal } : undefined,
    );
  },
  createFeature: (
    projectId: string,
    body: { title: string; description?: string; status?: FeatureStatus; isPublic?: boolean; requestIds?: string[] },
  ) => req<Feature>(`/api/projects/${projectId}/features`, { method: "POST", body: JSON.stringify(body) }),
  getFeature: (id: string, opts?: { limit?: number; cursor?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.limit !== undefined) qs.set("limit", String(opts.limit));
    if (opts?.cursor) qs.set("cursor", opts.cursor);
    const query = qs.toString();
    return req<FeatureDetail>(`/api/features/${id}${query ? `?${query}` : ""}`);
  },
  updateFeature: (
    id: string,
    body: { title?: string; description?: string | null; status?: FeatureStatus; isPublic?: boolean },
  ) => req<Feature>(`/api/features/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteFeature: (id: string) => req<{ ok: boolean }>(`/api/features/${id}`, { method: "DELETE" }),
  /** Fold a duplicate into `into`; its requests move over and it is gone. */
  mergeFeature: (id: string, into: string) =>
    req<Feature>(`/api/features/${id}/merge`, { method: "POST", body: JSON.stringify({ into }) }),
  listFeatureComments: (id: string) => req<PublicFeatureComment[]>(`/api/features/${id}/comments`),
  createFeatureComment: (id: string, body: { body: string; parentCommentId?: string | null }) =>
    req<PublicFeatureComment>(`/api/features/${id}/comments`, { method: "POST", body: JSON.stringify(body) }),
  deleteFeatureComment: (id: string, commentId: string) =>
    req<{ ok: boolean }>(`/api/features/${id}/comments/${commentId}`, { method: "DELETE" }),

  getIntegrations: (teamId: string) => req<IntegrationsState>(`/api/integrations?teamId=${encodeURIComponent(teamId)}`),
  /** Returns the GitHub App install url to send the browser to. */
  startGithubInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/github/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  listRepos: (connectionId: string) => req<IntegrationRepo[]>(`/api/integrations/connections/${connectionId}/repos`),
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
    req<AzureDevopsTeam[]>(`/api/integrations/connections/${connectionId}/teams?${new URLSearchParams({ project })}`),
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
  /** The Service Hook URL and secret for an Azure DevOps destination, for the Team's admins. */
  adoWebhook: (projectId: string) =>
    req<AzureDevopsWebhookSetup>(`/api/projects/${projectId}/destinations/azure-devops/webhook`),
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
    req<ClickupList[]>(
      `/api/integrations/connections/${connectionId}/clickup-spaces/${encodeURIComponent(spaceId)}/lists`,
    ),
  clickupTags: (connectionId: string, spaceId: string) =>
    req<ClickupTag[]>(
      `/api/integrations/connections/${connectionId}/clickup-spaces/${encodeURIComponent(spaceId)}/tags`,
    ),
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
  trelloBoards: (connectionId: string) =>
    req<TrelloRef[]>(`/api/integrations/connections/${connectionId}/trello-boards`),
  trelloLists: (connectionId: string, boardId: string) =>
    req<TrelloRef[]>(
      `/api/integrations/connections/${connectionId}/trello-boards/${encodeURIComponent(boardId)}/lists`,
    ),
  trelloLabels: (connectionId: string, boardId: string) =>
    req<TrelloLabel[]>(
      `/api/integrations/connections/${connectionId}/trello-boards/${encodeURIComponent(boardId)}/labels`,
    ),
  /** Returns Asana's authorize url to send the browser to. */
  startAsanaInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/asana/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What an Asana connection offers the destination pickers.
  asanaWorkspaces: (connectionId: string) =>
    req<AsanaRef[]>(`/api/integrations/connections/${connectionId}/asana-workspaces`),
  asanaProjects: (connectionId: string, workspaceId: string) =>
    req<AsanaRef[]>(
      `/api/integrations/connections/${connectionId}/asana-workspaces/${encodeURIComponent(workspaceId)}/projects`,
    ),
  asanaSections: (connectionId: string, projectId: string) =>
    req<AsanaRef[]>(
      `/api/integrations/connections/${connectionId}/asana-projects/${encodeURIComponent(projectId)}/sections`,
    ),
  /** Returns Basecamp's (Launchpad's) authorize url to send the browser to. */
  startBasecampInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/basecamp/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Basecamp connection offers the destination pickers.
  basecampAccounts: (connectionId: string) =>
    req<BasecampRef[]>(`/api/integrations/connections/${connectionId}/basecamp-accounts`),
  basecampProjects: (connectionId: string, accountId: string) =>
    req<BasecampRef[]>(
      `/api/integrations/connections/${connectionId}/basecamp-accounts/${encodeURIComponent(accountId)}/projects`,
    ),
  /** Returns Wrike's authorize url to send the browser to. */
  startWrikeInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/wrike/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Wrike connection offers the destination pickers.
  wrikeSpaces: (connectionId: string) => req<WrikeRef[]>(`/api/integrations/connections/${connectionId}/wrike-spaces`),
  wrikeFolders: (connectionId: string, spaceId: string) =>
    req<WrikeFolderRef[]>(
      `/api/integrations/connections/${connectionId}/wrike-spaces/${encodeURIComponent(spaceId)}/folders`,
    ),
  /** Returns Teamwork's sign-in url to send the browser to. */
  startTeamworkInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/teamwork/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  // What a Teamwork connection offers the destination pickers.
  teamworkProjects: (connectionId: string) =>
    req<TeamworkRef[]>(`/api/integrations/connections/${connectionId}/teamwork-projects`),
  teamworkTasklists: (connectionId: string, projectId: string) =>
    req<TeamworkRef[]>(
      `/api/integrations/connections/${connectionId}/teamwork-projects/${encodeURIComponent(projectId)}/tasklists`,
    ),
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
  mondayBoards: (connectionId: string) =>
    req<MondayRef[]>(`/api/integrations/connections/${connectionId}/monday-boards`),
  mondayBoard: (connectionId: string, boardId: string) =>
    req<MondayBoardDetail>(
      `/api/integrations/connections/${connectionId}/monday-boards/${encodeURIComponent(boardId)}`,
    ),
  /** Returns the Zendesk account's own authorize url to send the browser to. */
  startZendeskInstall: (projectId: string, subdomain: string) =>
    req<{ url: string }>("/api/integrations/zendesk/install", {
      method: "POST",
      body: JSON.stringify({ projectId, subdomain }),
    }),
  /** The groups a Zendesk connection's tickets can be assigned to. */
  zendeskGroups: (connectionId: string) =>
    req<SupportRef[]>(`/api/integrations/connections/${connectionId}/zendesk-groups`),
  /** Returns Intercom's authorize url to send the browser to. */
  startIntercomInstall: (projectId: string) =>
    req<{ url: string }>("/api/integrations/intercom/install", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    }),
  /** The teams (team inboxes) of an Intercom connection's workspace. */
  intercomTeams: (connectionId: string) =>
    req<SupportRef[]>(`/api/integrations/connections/${connectionId}/intercom-teams`),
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
    req<NotionSchema>(
      `/api/integrations/connections/${connectionId}/notion-data-sources/${encodeURIComponent(dataSourceId)}`,
    ),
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
  getWebhook: (connectionId: string) => req<WebhookEndpoint>(`/api/integrations/connections/${connectionId}/webhook`),
  /** A new signing secret; the old one signs beside it for a day. */
  rollWebhookSecret: (connectionId: string) =>
    req<WebhookEndpoint>(`/api/integrations/connections/${connectionId}/webhook/roll`, { method: "POST" }),
  listDestinations: (projectId: string) => req<ProjectDestination[]>(`/api/projects/${projectId}/destinations`),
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
    req<
      { externalId: string } & (P extends "webhook" | "teams"
        ? { url?: undefined }
        : P extends "discord"
          ? { url?: string }
          : { url: string })
    >(`/api/projects/${projectId}/destinations/${provider}/test`, {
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
  createInvitesBatch: (teamId: string, emails: string[], role: InviteRole) =>
    req<BatchInviteResponse>(`/api/teams/${teamId}/invites/batch`, {
      method: "POST",
      body: JSON.stringify({ emails, role }),
    }),
  revokeInvite: (teamId: string, inviteId: string) =>
    req<{ ok: boolean }>(`/api/teams/${teamId}/invites/${inviteId}`, { method: "DELETE" }),
  listTeamInviteLinks: (teamId: string) => req<TeamInviteLink[]>(`/api/teams/${teamId}/invite-links`),
  createTeamInviteLink: (teamId: string, input: { expiresInDays: number | null; maxUses: number | null }) =>
    req<CreatedTeamInviteLink>(`/api/teams/${teamId}/invite-links`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  revokeTeamInviteLink: (teamId: string, linkId: string) =>
    req<TeamInviteLink>(`/api/teams/${teamId}/invite-links/${linkId}`, { method: "DELETE" }),

  // The invited person's side. Never behind the paywall.
  myInvites: (opts?: RequestOpts) => req<ReceivedInvite[]>("/api/invites", undefined, opts),
  getInvite: (inviteId: string) => req<ReceivedInvite>(`/api/invites/${inviteId}`),
  acceptInvite: (inviteId: string) => req<{ teamId: string }>(`/api/invites/${inviteId}/accept`, { method: "POST" }),
  getInviteLink: (token: string) => req<ReceivedInviteLink>(`/api/invites/links/${encodeURIComponent(token)}`),
  acceptInviteLink: (token: string) =>
    req<{ teamId: string; alreadyMember: boolean }>(`/api/invites/links/${encodeURIComponent(token)}/accept`, {
      method: "POST",
    }),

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

  // Per-report guest share links.
  getIssueShare: (issueId: string) => req<IssueShareState>(`/api/issues/${issueId}/share`),
  createIssueShare: (
    issueId: string,
    input: { includeReporter?: boolean; allowGuestComments?: boolean; expiresInDays?: number | null } = {},
  ) =>
    req<{ share: CreatedIssueShare }>(`/api/issues/${issueId}/share`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateIssueShare: (issueId: string, patch: IssueSharePatch) =>
    req<{ share: IssueShare }>(`/api/issues/${issueId}/share`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  revokeIssueShare: (issueId: string) =>
    req<{ revoked: boolean }>(`/api/issues/${issueId}/share`, { method: "DELETE" }),

  getBillingState: () => req<BillingState>("/api/billing/subscription"),
  /** Returns the hosted Dodo checkout url to send the browser to. */
  startCheckout: (plan: PlanId, period: BillingPeriod) =>
    req<{ checkoutUrl: string }>("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan, period }),
    }),
  /** Sets (or with null, clears) the monthly cap on overage spend, in cents. */
  setSpendCap: (spendCapCents: number | null) =>
    req<{ spendCapCents: number | null }>("/api/billing/spend-cap", {
      method: "PUT",
      body: JSON.stringify({ spendCapCents }),
    }),
  /** What moving an active subscription to `plan` would charge now. */
  previewPlanChange: (plan: PlanId, period: BillingPeriod) =>
    req<{ charge: PlanCharge }>("/api/billing/change-plan/preview", {
      method: "POST",
      body: JSON.stringify({ plan, period }),
    }),
  /** Asks for the move. The plan changes once the charge goes through, so
   *  `getBillingState` may still name the old one for a while. */
  changePlan: (plan: PlanId, period: BillingPeriod) =>
    req<{ plan: PlanId; period: BillingPeriod }>("/api/billing/change-plan", {
      method: "POST",
      body: JSON.stringify({ plan, period }),
    }),
  /** Returns the hosted Dodo Customer Portal url to send the browser to. */
  openBillingPortal: () => req<{ portalUrl: string }>("/api/billing/portal", { method: "POST" }),
};
