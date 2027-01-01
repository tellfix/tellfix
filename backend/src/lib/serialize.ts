import type { Ticket, TicketFile, TicketStep } from "@tellfix/integrations";
import type {
  ApiToken,
  Delivery,
  DeviceGrant,
  DuplicateTarget,
  Feature,
  FeatureRequest,
  IntegrationConnection,
  Issue,
  IssueEvent,
  IssueShare,
  IssueSummary,
  Project,
  ProjectDestination,
  ProjectTeam,
  PublicFeature,
  PublicFeatureComment,
  ReviewLink,
  SharedIssue,
  Team,
  TeamInvite,
  TeamInviteLink,
  TeamMember,
  TeamRole,
  TriageRule,
} from "@tellfix/shared";

import { issueTitle as sharedIssueTitle } from "@tellfix/cli/src/title.ts";
import { issueSentry } from "@tellfix/cli/src/sentry.ts";

import { formatUserCode } from "../auth/tokens.ts";
import type { Deps } from "../deps.ts";
import { presignGetMany, type FileLinks } from "../storage/types.ts";
import { mimeForKey } from "../storage/mime.ts";
import type {
  ApiTokenRecord as ApiTokenRow,
  ConnectionRecord as ConnectionRow,
  FeatureCommentRecord as FeatureCommentRow,
  DeliveryRecord as DeliveryRow,
  DestinationRecord as DestinationRow,
  DeviceGrantRecord as DeviceGrantRow,
  IssueEventRecord as IssueEventRow,
  FeatureRecord as FeatureRow,
  FeatureRequestRecord as FeatureRequestRow,
  IssueRecord as IssueRow,
  IssueShareRecord as IssueShareRow,
  IssueSummaryRecord as IssueSummaryRow,
  ProjectRecord as ProjectRow,
  ReviewLinkRecord as ReviewLinkRow,
  TeamInviteLinkRecord as TeamInviteLinkRow,
  TeamInviteRecord as TeamInviteRow,
  TeamMemberProfile,
  TeamRecord as TeamRow,
  TriageRuleRecord as TriageRuleRow,
} from "../store/types.ts";
import type { SharedFileKind } from "./shares.ts";
import { inviteUrl } from "./teams.ts";

/** An unexpiring storage URL (e.g. Convex) would bypass later history
 * checks. Time-limited reports always link to the authenticated file route. */
export function reportLinks(deps: Deps, limited: boolean): FileLinks {
  return limited ? { presignGet: async (key) => `${deps.options.publicUrl}/api/files/${key}` } : deps.storage;
}

interface ToIssuesOptions {
  /** The project's Sentry organization (or a per-row lookup for cross-project
   *  batches), for links to each report's Sentry ids. */
  sentryOrg?: string | null | ((row: IssueRow) => string | null | undefined);
  /** Optional deliveries keyed by issue id. */
  deliveries?: ReadonlyMap<string, DeliveryRow[]>;
  /** Optional duplicate target lookup for each row. */
  duplicateTarget?: (row: IssueRow) => DuplicateTarget | undefined;
}

/** One-line label for a report, as the dashboard titles it. */
export function issueTitle(row: Parameters<typeof sharedIssueTitle>[0]): string {
  return sharedIssueTitle(row);
}

export function toDuplicateTarget(
  row: Pick<IssueRow, "id" | "text" | "metadata" | "crash" | "status">,
): DuplicateTarget {
  return { id: row.id, title: issueTitle(row), status: row.status };
}

/** Collect every storage key that `buildIssue` will turn into a signed URL. */
function issueAttachmentKeys(row: IssueRow): string[] {
  const keys: string[] = [];
  if (row.screenshotKey) keys.push(row.screenshotKey);
  if (row.cropKey) keys.push(row.cropKey);
  if (row.videoKey) keys.push(row.videoKey);
  if (row.sessionKey) keys.push(row.sessionKey);
  if (row.eventsKey) keys.push(row.eventsKey);
  if (row.crash && row.crashKey) keys.push(row.crashKey);
  if (row.audioKey) keys.push(row.audioKey);
  if (row.attachments) {
    for (const att of row.attachments) keys.push(att.key);
  }
  return keys;
}

/** Pure mapping from a DB issue row + pre-resolved attachment URLs → Issue.
 *  A key with no URL (nothing stored under it) leaves that attachment out. */
function buildIssue(
  row: IssueRow,
  urls: ReadonlyMap<string, string>,
  deliveryRows?: DeliveryRow[],
  sentryOrg?: string | null,
  duplicateTarget?: DuplicateTarget,
): Issue {
  const file = (key: string | null) => {
    const url = key ? urls.get(key) : undefined;
    return key && url !== undefined ? { key, url } : undefined;
  };
  const sentry = issueSentry(row.metadata, sentryOrg);
  const screenshot = file(row.screenshotKey);
  const crop = file(row.cropKey);
  const videoFile = file(row.videoKey);
  const video = videoFile
    ? {
        ...videoFile,
        mime: row.videoMime ?? "video/webm",
        transcript: row.videoTranscript ?? undefined,
        transcriptStatus: row.videoTranscriptStatus ?? undefined,
      }
    : undefined;
  const session = file(row.sessionKey);
  const events = file(row.eventsKey);
  const crashFile = row.crash ? file(row.crashKey) : undefined;
  const crash = row.crash && crashFile ? { ...row.crash, ...crashFile } : undefined;
  const audioFile = file(row.audioKey);
  const audio = audioFile
    ? {
        ...audioFile,
        mime: row.audioMime ?? "application/octet-stream",
        transcript: row.audioTranscript ?? undefined,
        transcriptStatus: row.audioTranscriptStatus ?? undefined,
      }
    : undefined;
  const attachments =
    row.attachments && row.attachments.length > 0
      ? row.attachments.flatMap((att) => {
          const url = urls.get(att.key);
          return url !== undefined ? [{ ...att, url }] : [];
        })
      : undefined;
  return {
    id: row.id,
    projectId: row.projectId,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
    priority: row.priority,
    closeReason: row.closeReason ?? undefined,
    duplicateOf: row.duplicateOf ?? undefined,
    ...(duplicateTarget && { duplicateTarget }),
    assigneeId: row.assigneeId ?? undefined,
    statusChangedAt: row.statusChangedAt?.toISOString(),
    kind: row.kind,
    importance: row.importance ?? undefined,
    featureId: row.featureId ?? undefined,
    text: row.text ?? undefined,
    screenshot,
    crop,
    video,
    session,
    events,
    crash,
    audio,
    ...(attachments && attachments.length > 0 && { attachments }),
    region: row.region ?? undefined,
    metadata: row.metadata,
    ...(sentry && { sentry }),
    ...(row.importSource !== null &&
      row.importId !== null && { imported: { source: row.importSource, originalId: row.importId } }),
    ...(deliveryRows && { deliveries: deliveryRows.map(toDelivery) }),
    ...((row.receiptEmailSentAt || row.resolutionEmailSentAt) && {
      emails: {
        ...(row.receiptEmailSentAt && { receiptSentAt: row.receiptEmailSentAt.toISOString() }),
        ...(row.resolutionEmailSentAt && { resolutionSentAt: row.resolutionEmailSentAt.toISOString() }),
      },
    }),
  };
}

/** Map a DB issue row → the shared Issue, minting file URLs in one batch.
 *  `sentryOrg` is the project's Sentry organization, for links to the
 *  report's Sentry ids. */
export async function toIssue(
  row: IssueRow,
  storage: FileLinks,
  deliveryRows?: DeliveryRow[],
  sentryOrg?: string | null,
  duplicateTarget?: DuplicateTarget,
): Promise<Issue> {
  const urls = await presignGetMany(storage, issueAttachmentKeys(row));
  return buildIssue(row, urls, deliveryRows, sentryOrg, duplicateTarget);
}

/** Map many DB issue rows → shared Issues, resolving all attachment URLs in a
 *  single batched pass through storage. */
export async function toIssues(
  rows: readonly IssueRow[],
  storage: FileLinks,
  options?: ToIssuesOptions,
): Promise<Issue[]> {
  if (rows.length === 0) return [];
  const keys = rows.flatMap(issueAttachmentKeys);
  const urls = await presignGetMany(storage, keys);
  const orgOption = options?.sentryOrg;
  return rows.map((row) => {
    const org = typeof orgOption === "function" ? orgOption(row) : orgOption;
    return buildIssue(row, urls, options?.deliveries?.get(row.id), org, options?.duplicateTarget?.(row));
  });
}

const TRANSCRIPT_TITLE_MAX = 80;

/** Short single-line title extracted from audio or video transcripts when an
 *  issue has no typed text. Returns `null` whenever `text` has content so
 *  summary payloads never leak transcripts for text reports. */
export function transcriptTitleFrom(
  text: string | null,
  audioTranscript: string | null,
  videoTranscript: string | null,
): string | null {
  if (text && text.trim().length > 0) return null;
  const line = [audioTranscript, videoTranscript]
    .flatMap((s) => (s ?? "").split("\n"))
    .map((part) => part.trim().replace(/\s+/g, " "))
    .find((part) => part.length > 0);
  if (!line) return null;
  // by whole characters, so the cut can't leave half an emoji
  const chars = Array.from(line);
  return chars.length <= TRANSCRIPT_TITLE_MAX
    ? line
    : `${chars
        .slice(0, TRANSCRIPT_TITLE_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

/** Collect the single visual preview key (crop, screenshot, or video) to presign
 *  for a summary row. */
function issueSummaryPreviewKey(row: IssueSummaryRow): string | null {
  return row.cropKey ?? row.screenshotKey ?? row.videoKey;
}

function buildIssueSummary(
  row: IssueSummaryRow,
  urls: ReadonlyMap<string, string>,
  deliveryRows?: DeliveryRow[],
): IssueSummary {
  const file = (key: string | null) => {
    const url = key ? urls.get(key) : undefined;
    return key && url !== undefined ? { key, url } : undefined;
  };
  const crop = file(row.cropKey);
  const screenshot = !crop ? file(row.screenshotKey) : undefined;
  const videoUrl = !crop && !screenshot && row.videoKey ? urls.get(row.videoKey) : undefined;
  const video = row.videoKey ? (videoUrl !== undefined ? { url: videoUrl } : {}) : undefined;
  return {
    id: row.id,
    projectId: row.projectId,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
    priority: row.priority,
    ...(row.closeReason !== null && { closeReason: row.closeReason }),
    ...(row.duplicateOf !== null && { duplicateOf: row.duplicateOf }),
    ...(row.assigneeId !== null && { assigneeId: row.assigneeId }),
    kind: row.kind,
    ...(row.importance !== null && { importance: row.importance }),
    ...(row.featureId !== null && { featureId: row.featureId }),
    ...(row.text !== null && { text: row.text }),
    ...(row.transcriptTitle !== null && { transcriptTitle: row.transcriptTitle }),
    ...(crop && { crop }),
    ...(screenshot && { screenshot }),
    ...(video && { video }),
    ...(row.hasSession && { session: true as const }),
    ...(row.crash && row.hasCrashFile && { crash: row.crash }),
    ...(row.hasAudio && { audio: true as const }),
    consoleErrorCount: row.consoleErrorCount,
    metadata: row.metadata,
    ...(deliveryRows && { deliveries: deliveryRows.map(toDelivery) }),
  };
}

/** Map many projected summary rows → lean `IssueSummary[]`, presigning only
 *  the single preview asset per row in one batch. */
export async function toIssueSummaries(
  rows: readonly IssueSummaryRow[],
  storage: FileLinks,
  options?: { deliveries?: ReadonlyMap<string, DeliveryRow[]> },
): Promise<IssueSummary[]> {
  if (rows.length === 0) return [];
  const keys = rows.flatMap((row) => {
    const key = issueSummaryPreviewKey(row);
    return key ? [key] : [];
  });
  const urls = await presignGetMany(storage, keys);
  return rows.map((row) => buildIssueSummary(row, urls, options?.deliveries?.get(row.id)));
}

/** `names` maps actor ids to display names; an actor missing from it shows
 *  by id alone. `targetTitles` maps merged-target report ids to their titles. */
export function toIssueEvent(
  row: IssueEventRow,
  names: ReadonlyMap<string, string>,
  targetTitles?: ReadonlyMap<string, string>,
): IssueEvent {
  const name = row.actorId ? names.get(row.actorId) : undefined;
  const targetTitle = row.kind === "duplicate_of" && row.to ? targetTitles?.get(row.to) : undefined;
  return {
    id: row.id,
    issueId: row.issueId,
    kind: row.kind,
    from: row.from,
    to: row.to,
    ...(targetTitle && { targetTitle }),
    ...(row.ruleName && { ruleName: row.ruleName }),
    ...(row.actorId && { actor: { id: row.actorId, ...(name && { name }) } }),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toTriageRule(row: TriageRuleRow): TriageRule {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    enabled: row.enabled,
    position: row.position,
    conditions: row.conditions,
    actions: row.actions,
    delivery: row.delivery,
    stopOnMatch: row.stopOnMatch,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toFeature(row: FeatureRow, requestCount: number, voteCount = 0): Feature {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    description: row.description ?? undefined,
    status: row.status,
    isPublic: row.isPublic,
    requestCount,
    voteCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Map a projected feature-request row → lean `FeatureRequest` without
 *  presigning any storage URLs. */
export function toFeatureRequest(row: FeatureRequestRow): FeatureRequest {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    ...(row.importance !== null && { importance: row.importance }),
    ...(row.text !== null && { text: row.text }),
    ...(row.audioTranscript !== null && { audioTranscript: row.audioTranscript }),
    ...(row.videoTranscript !== null && { videoTranscript: row.videoTranscript }),
    hasAudio: row.hasAudio,
    metadata: row.metadata,
  };
}

/** Public portal projection: only customer-authored fields and aggregate counts,
 *  never `projectId`, attached requests, or reporter metadata. */
export function toPublicFeature(
  row: FeatureRow,
  counts: { requestCount: number; voteCount: number; commentCount: number; voted: boolean },
): PublicFeature {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    status: row.status,
    requestCount: counts.requestCount,
    voteCount: counts.voteCount,
    demandCount: counts.requestCount + counts.voteCount,
    voted: counts.voted,
    commentCount: counts.commentCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `team` is the project's Team as the caller sees it. Whether it has an AI
 *  key, never the key. */
export function toProject(row: ProjectRow, team: ProjectTeam, logoUrl?: string | null): Project {
  return {
    id: row.id,
    name: row.name,
    key: row.key,
    allowedOrigins: row.allowedOrigins,
    allowedApps: row.allowedApps,
    ...(row.widgetTargeting && { widgetTargeting: row.widgetTargeting }),
    ...(row.sentryOrg && { sentryOrg: row.sentryOrg }),
    emailCapture: row.emailCapture,
    nameCapture: row.nameCapture,
    ...(row.widgetFormFields !== undefined && { widgetFormFields: row.widgetFormFields }),
    widgetLocale: row.widgetLocale ?? "en",
    widgetCopy: row.widgetCopy ?? {},
    widgetColor: row.widgetColor ?? null,
    widgetLauncherStyle: row.widgetLauncherStyle ?? "circle",
    widgetLauncherLabel: row.widgetLauncherLabel ?? null,
    widgetLogoUrl: logoUrl ?? null,
    sendReceiptEmail: row.sendReceiptEmail,
    sendResolutionEmail: row.sendResolutionEmail,
    replyToEmail: row.replyToEmail,
    showFixedNotice: row.showFixedNotice,
    resolutionMessage: row.resolutionMessage,
    teamAlertEmails: row.teamAlertEmails,
    portalEnabled: row.portalEnabled,
    portalSlug: row.portalSlug,
    portalShowDeclined: row.portalShowDeclined,
    portalAllowSubmissions: row.portalAllowSubmissions,
    portalAllowComments: row.portalAllowComments,
    aiKey: row.aiKey !== null,
    team,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toTeam(row: TeamRow, role: TeamRole): Team {
  return { id: row.id, name: row.name, role, createdAt: row.createdAt.toISOString() };
}

export function toTeamMember(row: TeamMemberProfile): TeamMember {
  return {
    userId: row.userId,
    email: row.email,
    name: row.name,
    image: row.image,
    role: row.role,
    joinedAt: row.createdAt.toISOString(),
  };
}

export function toTeamInvite(row: TeamInviteRow, dashboardOrigin: string): TeamInvite {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    url: inviteUrl(dashboardOrigin, row.id),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** A shareable team invite link as admins see it listed: never its token hash. */
export function toTeamInviteLink(row: TeamInviteLinkRow): TeamInviteLink {
  return {
    id: row.id,
    role: row.role,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    maxUses: row.maxUses,
    useCount: row.useCount,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toDelivery(row: DeliveryRow): Delivery {
  return {
    id: row.id,
    issueId: row.issueId,
    destinationId: row.destinationId ?? undefined,
    provider: row.provider,
    status: row.status,
    externalId: row.externalId ?? undefined,
    url: row.externalUrl ?? undefined,
    error: row.error ?? undefined,
    attempts: row.attempts,
    ...(row.status === "failed" && row.nextAttemptAt && { nextAttemptAt: row.nextAttemptAt.toISOString() }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDestination(row: DestinationRow): ProjectDestination {
  const { updatedAt, failureStreak, failureAlertAt, autoPaused, ...destination } = row;
  void updatedAt;
  void failureStreak;
  void failureAlertAt;
  const out = {
    ...destination,
    ...(autoPaused && { autoPaused: { ...autoPaused, at: autoPaused.at.toISOString() } }),
    createdAt: row.createdAt.toISOString(),
  } as ProjectDestination;
  // An Azure DevOps hook's secret, sealed or not, stays in the backend.
  if (out.provider === "azure-devops" && out.config.hook) {
    return {
      ...out,
      config: { ...out.config, hook: out.config.hook.id ? { id: out.config.hook.id } : {} },
    };
  }
  // A ClickUp or Asana webhook's secret, sealed or not, stays in the backend
  // (and the key in an Asana webhook's address with it).
  if (out.provider === "clickup" && out.config.webhook) {
    return { ...out, config: { ...out.config, webhook: { id: out.config.webhook.id } } };
  }
  if (out.provider === "asana" && out.config.webhook) {
    return { ...out, config: { ...out.config, webhook: { id: out.config.webhook.id } } };
  }
  // A Zendesk webhook's signing secret too; its trigger's id is no secret.
  if (out.provider === "zendesk" && out.config.webhook) {
    const { id, triggerId } = out.config.webhook;
    return { ...out, config: { ...out.config, webhook: { id, ...(triggerId && { triggerId }) } } };
  }
  // A Basecamp webhook's key hash stays in the backend too.
  if (out.provider === "basecamp" && out.config.webhook) {
    return { ...out, config: { ...out.config, webhook: { id: out.config.webhook.id } } };
  }
  // And a Wrike webhook's.
  if (out.provider === "wrike" && out.config.webhook) {
    return { ...out, config: { ...out.config, webhook: { hooks: out.config.webhook.hooks } } };
  }
  // A Teamwork webhook's key hash stays in the backend too.
  if (out.provider === "teamwork" && out.config.webhook) {
    return { ...out, config: { ...out.config, webhook: { ids: out.config.webhook.ids } } };
  }
  return out;
}

/** Never the credentials: they stay in the backend. */
export function toConnection(
  row: ConnectionRow & { usedByProjects?: Array<{ id: string; name: string }> },
): IntegrationConnection {
  return {
    id: row.id,
    provider: row.provider,
    externalId: row.externalId,
    label: row.label,
    auth: row.auth,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    ...(row.usedByProjects !== undefined && { usedByProjects: row.usedByProjects }),
  };
}

interface TicketLinkOptions {
  dashboardOrigin: string;
  fileUrl: (key: string) => string;
  /** Reads a stored file, for trackers that keep their own copy. Without it
   *  the ticket carries links only. */
  loadFile?: (key: string) => Promise<Uint8Array>;
  /** The steps the user took, read from the app's `events.json`. */
  steps?: TicketStep[];
  /** Display name of the current assignee (never an email). */
  assigneeName?: string;
}

export function toTicket(row: IssueRow, links: TicketLinkOptions, sentryOrg?: string | null): Ticket {
  const sentry = issueSentry(row.metadata, sentryOrg);
  const { loadFile } = links;
  // Named as stored: screenshot.png (or .jpg, .webp), crop.png, recording.webm, audio.webm.
  const file = (key: string | null, contentType: string | null): TicketFile | undefined =>
    key && loadFile
      ? { name: key.split("/").pop() ?? key, contentType: contentType ?? mimeForKey(key), load: () => loadFile(key) }
      : undefined;
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    kind: row.kind,
    importance: row.importance ?? undefined,
    status: row.status,
    closeReason: row.closeReason,
    priority: row.priority,
    ...(links.assigneeName && { assigneeName: links.assigneeName }),
    text: row.text ?? undefined,
    transcript: row.audioTranscript ?? row.videoTranscript ?? undefined,
    metadata: row.metadata,
    region: row.region ?? undefined,
    ...(links.steps && links.steps.length > 0 && { steps: links.steps }),
    ...(row.crash && { crash: row.crash }),
    ...(sentry && { sentry }),
    links: {
      dashboard: `${links.dashboardOrigin}/projects/${row.projectId}/issues/${row.id}`,
      screenshot: row.screenshotKey ? links.fileUrl(row.screenshotKey) : undefined,
      crop: row.cropKey ? links.fileUrl(row.cropKey) : undefined,
      audio: row.audioKey ? links.fileUrl(row.audioKey) : undefined,
      video: row.videoKey ? links.fileUrl(row.videoKey) : undefined,
    },
    files: {
      // png, jpg or webp, as ingest read it from the bytes: the key says which.
      screenshot: file(row.screenshotKey, null),
      crop: file(row.cropKey, "image/png"),
      audio: file(row.audioKey, row.audioMime),
      video: file(row.videoKey, row.videoMime),
    },
  };
}

/** A token as its owner sees it listed: never its hash. */
export function toApiToken(row: ApiTokenRow): ApiToken {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    ...(row.lastUsedAt && { lastUsedAt: row.lastUsedAt.toISOString() }),
    ...(row.expiresAt && { expiresAt: row.expiresAt.toISOString() }),
  };
}

/** A CLI login as the person answering it sees it: never the device code's
 *  hash, nor who else answered. */
export function toDeviceGrant(row: DeviceGrantRow): DeviceGrant {
  return {
    userCode: formatUserCode(row.userCode),
    clientName: row.clientName,
    ...(row.ip && { ip: row.ip }),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** A review link as its project's team sees it listed: never the token's
 *  hash, nor who made it. */
export function toReviewLink(row: ReviewLinkRow): ReviewLink {
  return {
    id: row.id,
    name: row.name,
    ...(row.email && { email: row.email }),
    createdAt: row.createdAt.toISOString(),
    ...(row.expiresAt && { expiresAt: row.expiresAt.toISOString() }),
    ...(row.revokedAt && { revokedAt: row.revokedAt.toISOString() }),
    ...(row.lastUsedAt && { lastUsedAt: row.lastUsedAt.toISOString() }),
  };
}

/** A report share link as the team sees it: never its token hash. */
export function toIssueShare(row: IssueShareRow): IssueShare {
  return {
    id: row.id,
    issueId: row.issueId,
    includeReporter: row.includeReporter,
    allowGuestComments: row.allowGuestComments,
    createdAt: row.createdAt.toISOString(),
    ...(row.expiresAt && { expiresAt: row.expiresAt.toISOString() }),
    ...(row.revokedAt && { revokedAt: row.revokedAt.toISOString() }),
  };
}

/** A report as a guest sees it through a share link (`SharedIssue`): no
 *  triage internals, team discussion, assignee, tags or deliveries, and file
 *  URLs from `fileUrl` (the share's own, see lib/shares.ts) with the file's
 *  kind for its key, so no storage key or project id reaches the guest.
 *  Without `includeReporter`, the reporter's identity, custom fields and
 *  review link go, and so do captured request headers and bodies. */
export function toSharedIssue(
  row: IssueRow,
  project: Pick<ProjectRow, "name" | "sentryOrg">,
  fileUrl: (kind: SharedFileKind) => string,
  includeReporter: boolean,
  allowGuestComments = false,
  whiteLabel = false,
  attachmentUrl?: (attachmentId: string) => string,
): SharedIssue {
  const file = (kind: SharedFileKind) => ({ key: kind, url: fileUrl(kind) });
  const sentry = issueSentry(row.metadata, project.sentryOrg);

  const metadata = includeReporter
    ? row.metadata
    : (() => {
        const { identity: _id, fields: _fields, reviewLink: _review, requests, ...rest } = row.metadata;
        return {
          ...rest,
          ...(requests && {
            requests: requests.map(
              ({ requestHeaders: _qh, responseHeaders: _sh, requestBody: _qb, responseBody: _sb, ...entry }) => entry,
            ),
          }),
        };
      })();

  return {
    id: row.id,
    projectName: project.name,
    allowGuestComments,
    whiteLabel,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
    priority: row.priority,
    closeReason: row.closeReason ?? undefined,
    statusChangedAt: row.statusChangedAt?.toISOString(),
    kind: row.kind,
    importance: row.importance ?? undefined,
    text: row.text ?? undefined,
    screenshot: row.screenshotKey ? file("screenshot") : undefined,
    crop: row.cropKey ? file("crop") : undefined,
    video: row.videoKey
      ? {
          ...file("video"),
          mime: row.videoMime ?? "video/webm",
          transcript: row.videoTranscript ?? undefined,
          transcriptStatus: row.videoTranscriptStatus ?? undefined,
        }
      : undefined,
    session: row.sessionKey ? file("session") : undefined,
    events: row.eventsKey ? file("events") : undefined,
    crash: row.crash && row.crashKey ? { ...row.crash, ...file("crash") } : undefined,
    audio: row.audioKey
      ? {
          ...file("audio"),
          mime: row.audioMime ?? "application/octet-stream",
          transcript: row.audioTranscript ?? undefined,
          transcriptStatus: row.audioTranscriptStatus ?? undefined,
        }
      : undefined,
    ...(row.attachments &&
      row.attachments.length > 0 &&
      attachmentUrl && {
        attachments: row.attachments.map((att) => ({
          ...att,
          key: att.id,
          url: attachmentUrl(att.id),
        })),
      }),
    region: row.region ?? undefined,
    metadata,
    ...(sentry && { sentry }),
    ...(row.importSource !== null &&
      row.importId !== null && { imported: { source: row.importSource, originalId: row.importId } }),
  };
}

/** Public portal comment projection — never exposes guest emails or internal author IDs. */
export function toPublicFeatureComment(
  row: FeatureCommentRow,
  teamNames: ReadonlyMap<string, string>,
): PublicFeatureComment {
  const isTeam = row.guestName === null;
  const authorName = row.guestName ?? ((row.authorId !== null && teamNames.get(row.authorId)) || "Team");
  return {
    id: row.id,
    ...(row.parentCommentId && { parentCommentId: row.parentCommentId }),
    body: row.body,
    authorName,
    authorKind: isTeam ? "team" : "guest",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
