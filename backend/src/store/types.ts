import type { Adapter } from "@auth/core/adapters";
import type {
  AnalyticsRange,
  ApiTokenKind,
  AppInfo,
  BillingPeriod,
  CapturedMetadata,
  CommentSyncErrorCode,
  CommentSyncStatus,
  CommentVisibility,
  ConnectionAuth,
  ConnectionStatus,
  CrashSummary,
  DeliveryStatus,
  DestinationConfigs,
  DeviceGrantStatus,
  EmailCaptureMode,
  FeatureRequestMetadata,
  FeatureStatus,
  Identity,
  Importance,
  InstallSignalOutcome,
  IntegrationProvider,
  InviteRole,
  IssueCloseReason,
  IssueEvent,
  IssuePriority,
  IssueStatus,
  IssueSummaryMetadata,
  IssueTriagePatch,
  IssueKind,
  PlanId,
  ProjectAnalytics,
  ProjectKey,
  Region,
  ReportPlatform,
  SavedViewFilters,
  SavedViewVisibility,
  StoredAttachment,
  SubscriptionStatus,
  TeamRole,
  TranscriptStatus,
  TriageRuleActions,
  TriageRuleCondition,
  TriageRuleDelivery,
  WidgetCopyOverrides,
  WidgetLauncherStyle,
  WidgetLocaleSetting,
  WidgetTargeting,
} from "@tellfix/shared";

import type { SealedCredentials } from "./credentials.ts";
import type { WebhookAutoPause, WebhookReportOutcome } from "./webhook-health.ts";

// The backend's whole view of persistence. Routes, auth, billing and delivery
// talk to a `Store`; which database sits behind it is a deployment choice
// (DATABASE_DRIVER). A store is a small required core (projects and issues)
// plus optional modules (sign-in, teams, triage, features, integrations,
// billing, waitlist, tokens, shopify, review links), so one written for another database
// can start with the core alone. Every implementation must pass the same integration suite.
//
// Records are plain objects with `Date` timestamps. Ids are strings the store
// assigns, except `issues.create`, whose id the caller picks so file keys can
// be built before the row exists.

export interface TeamRecord {
  id: string;
  name: string;
  createdAt: Date;
}

export interface TeamMemberRecord {
  teamId: string;
  userId: string;
  role: TeamRole;
  createdAt: Date;
}

/** A member with what the dashboard shows of them. */
export type TeamMemberProfile = TeamMemberRecord & {
  email: string;
  name: string | null;
  image: string | null;
};

/** Minimal Owner identity needed for batched billing access checks. */
export interface TeamOwnerRecord {
  teamId: string;
  userId: string;
  email: string;
}

export interface TeamInviteRecord {
  id: string;
  teamId: string;
  /** Lower-cased. */
  email: string;
  role: InviteRole;
  /** Null once the inviter's Account is gone. */
  invitedBy: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface TeamInviteLinkRecord {
  id: string;
  teamId: string;
  /** SHA-256 hex digest of the link token. */
  tokenHash: string;
  role: InviteRole;
  /** Null once the creator's Account is gone. */
  createdBy: string | null;
  /** Null never expires. */
  expiresAt: Date | null;
  /** Null allows unlimited uses. */
  maxUses: number | null;
  useCount: number;
  revokedAt: Date | null;
  createdAt: Date;
}

type NewTeamInviteLink = Pick<
  TeamInviteLinkRecord,
  "teamId" | "tokenHash" | "role" | "createdBy" | "expiresAt" | "maxUses"
>;

/** How a change to a membership went. A Team always keeps an Owner, so the
 *  change that would leave it with none is refused as `last_owner`. A change
 *  made by an `actorId` whose role, at that moment, doesn't allow it
 *  (`mayManage` in `store/team-rules.ts`) is refused as `forbidden`. */
export type MembershipChange = "done" | "not_found" | "last_owner" | "forbidden";

export type InviteAcceptance = { status: "accepted"; teamId: string } | { status: "not_found" } | { status: "expired" };

export type InviteLinkAcceptance =
  | { status: "accepted"; teamId: string; alreadyMember: boolean }
  | { status: "not_found" }
  | { status: "revoked" }
  | { status: "expired" }
  | { status: "exhausted" };

export interface ProjectRecord {
  id: string;
  /** The Team that owns it. */
  teamId: string;
  name: string;
  key: ProjectKey;
  /** Ingest origin allowlist; empty allows every origin. */
  allowedOrigins: string[];
  /** Bundle IDs and package names whose reports ingest takes; empty allows
   *  any app. */
  allowedApps: string[];
  /** Client-side widget visibility rules (URL paths, devices, user segments).
   *  Absent or null when unrestricted. */
  widgetTargeting?: WidgetTargeting | null;
  /** The Sentry organization's slug, for links to a report's Sentry ids.
   *  Null when unset. */
  sentryOrg: string | null;
  /** The project's own OpenAI key, sealed with `projectKeyContext`, used
   *  only to embed reports for duplicate detection. Null without one: then
   *  duplicates are found by heuristics alone. */
  aiKey: SealedCredentials | null;
  /** Whether the widget asks unauthenticated visitors for an email address. */
  emailCapture: EmailCaptureMode;
  /** Whether the widget asks unauthenticated visitors for an optional name. */
  nameCapture: boolean;
  /** Custom form fields shown in the widget bug/feature composers (max 10). */
  widgetFormFields?: import("@tellfix/shared").WidgetFormField[];
  /** Null for Tellfix, empty to hide, otherwise a plain-text brand name. */
  widgetBrand?: string | null;
  /** Project default widget language (`"auto"` or a built-in locale). */
  widgetLocale?: WidgetLocaleSetting;
  /** Optional plain-text overrides for key widget labels. */
  widgetCopy?: WidgetCopyOverrides;
  /** 6-digit #RRGGBB accent color; null for default monochrome. */
  widgetColor?: string | null;
  /** Floating launcher shape; default "circle". */
  widgetLauncherStyle?: WidgetLauncherStyle;
  /** Custom launcher label (max 24 chars); null for default "Send feedback". */
  widgetLauncherLabel?: string | null;
  /** Storage key for the uploaded chooser logo; null when unset. */
  widgetLogoKey?: string | null;
  /** Send an automated confirmation email to reporters who supply an email. */
  sendReceiptEmail: boolean;
  /** Send an automated update email to reporters when their issue resolves. */
  sendResolutionEmail: boolean;
  /** Optional Reply-To email address for automated reporter emails. */
  replyToEmail: string | null;
  /** Show "Fixed since you reported it" in the widget, on the reporter's next
   *  visit after a bug report their browser sent is resolved. */
  showFixedNotice: boolean;
  /** The project's own words for a resolved report, in the resolution email
   *  and the widget's fixed notice. Plain text; null for none. */
  resolutionMessage: string | null;
  /** Team email addresses alerted when a new report arrives (max 20). */
  teamAlertEmails: string[];
  /** Whether the opt-in public feature-voting portal and roadmap is enabled. */
  portalEnabled: boolean;
  /** Unique URL slug for `/p/:slug/features`; null when unset. */
  portalSlug: string | null;
  /** Whether declined features appear on the public roadmap. */
  portalShowDeclined: boolean;
  /** Whether visitors can submit new feature ideas from the public portal. */
  portalAllowSubmissions: boolean;
  /** Whether visitors can read and post public comments on portal features. */
  portalAllowComments: boolean;
  createdAt: Date;
  /** Whether the widget is only for visitors with a working review link, when
   *  the store reads it with the project (`reviewLinks.required` otherwise). */
  reviewLinksOnly?: boolean;
  /** The latest widget access ping (POST /ingest/access) let in, and the
   *  latest turned away by `allowedOrigins`: its origin (null when it wasn't
   *  an http(s) one) and when. Absent or null before the first. */
  installOkOrigin?: string | null;
  installOkAt?: Date | null;
  installBlockedOrigin?: string | null;
  installBlockedAt?: Date | null;
}

/** A widget access ping, kept for live install verification. */
interface InstallSignalWrite {
  origin: string | null;
  outcome: InstallSignalOutcome;
  seenAt: Date;
}

/** A new project starts with no `sentryOrg`, no AI key, email capture off,
 *  and with any app unless `allowedApps` says otherwise. */
type NewProject = Omit<
  ProjectRecord,
  | "id"
  | "createdAt"
  | "allowedApps"
  | "widgetTargeting"
  | "sentryOrg"
  | "aiKey"
  | "emailCapture"
  | "widgetBrand"
  | "widgetLocale"
  | "widgetCopy"
  | "widgetColor"
  | "widgetLauncherStyle"
  | "widgetLauncherLabel"
  | "widgetLogoKey"
  | "nameCapture"
  | "widgetFormFields"
  | "sendReceiptEmail"
  | "sendResolutionEmail"
  | "replyToEmail"
  | "showFixedNotice"
  | "resolutionMessage"
  | "teamAlertEmails"
  | "portalEnabled"
  | "portalSlug"
  | "portalShowDeclined"
  | "portalAllowSubmissions"
  | "portalAllowComments"
  | "installOkOrigin"
  | "installOkAt"
  | "installBlockedOrigin"
  | "installBlockedAt"
> & {
  allowedApps?: string[];
  widgetTargeting?: WidgetTargeting | null;
  emailCapture?: EmailCaptureMode;
  nameCapture?: boolean;
  widgetFormFields?: import("@tellfix/shared").WidgetFormField[];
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
};

export interface IssueRecord {
  id: string;
  projectId: string;
  createdAt: Date;
  status: IssueStatus;
  priority: IssuePriority;
  closeReason: IssueCloseReason | null;
  statusChangedAt: Date | null;
  /** The issue this one was merged into. Only on an issue closed as a
   *  duplicate (`planTriageWrite` keeps it so). */
  duplicateOf: string | null;
  /** Teammate assigned to this issue; null when unassigned. */
  assigneeId: string | null;
  /** What the report says as a vector, when the project has an AI key
   *  (`triage.setEmbedding`). Compared for duplicate detection only. */
  embedding: number[] | null;
  kind: IssueKind;
  /** Only on a feature request, and only when the end-user picked one. */
  importance: Importance | null;
  /** The Feature a feature request is attached to; null while unsorted. */
  featureId: string | null;
  text: string | null;
  screenshotKey: string | null;
  cropKey: string | null;
  videoKey: string | null;
  videoMime: string | null;
  videoTranscript: string | null;
  videoTranscriptStatus: TranscriptStatus | null;
  sessionKey: string | null;
  /** From a native app: its steps, as sent (`events.json`). */
  eventsKey: string | null;
  /** From a native app after a crash: the whole crash (`crash.json`). */
  crashKey: string | null;
  /** The crash with its stack cut short, for every reader that shows it. */
  crash: CrashSummary | null;
  audioKey: string | null;
  audioMime: string | null;
  audioTranscript: string | null;
  audioTranscriptStatus: TranscriptStatus | null;
  /** User-uploaded supporting file attachments; null when none were attached. */
  attachments: StoredAttachment[] | null;
  region: Region | null;
  metadata: CapturedMetadata;
  /** For an issue imported from another tool: the tool, and the issue's id
   *  there. Both or neither; a project has one issue per pair. */
  importSource: string | null;
  importId: string | null;
  /** When the automated reporter receipt email was sent, if ever. */
  receiptEmailSentAt: Date | null;
  /** When the automated reporter resolution email was sent, if ever. */
  resolutionEmailSentAt: Date | null;
}

/** Projected row returned by `IssueStore.listSummariesForProject`. Omits
 *  embeddings, transcripts, region, and full console/network log arrays. */
export interface IssueSummaryRecord {
  id: string;
  projectId: string;
  createdAt: Date;
  status: IssueStatus;
  priority: IssuePriority;
  closeReason: IssueCloseReason | null;
  duplicateOf: string | null;
  assigneeId: string | null;
  kind: IssueKind;
  importance: Importance | null;
  featureId: string | null;
  text: string | null;
  /** Short single-line title from the audio or video transcript when `text` is absent. */
  transcriptTitle: string | null;
  screenshotKey: string | null;
  cropKey: string | null;
  videoKey: string | null;
  hasSession: boolean;
  hasAudio: boolean;
  hasCrashFile: boolean;
  crash: CrashSummary | null;
  consoleErrorCount: number;
  metadata: IssueSummaryMetadata;
}

/** Lean metadata projected for CSV export (`IssueStore.listExportRows`, `IssueStore.getExportRowsByIds`).
 *  Omits heavy diagnostic arrays (`console`, `requests`, `actions`, `slowInteractions`, `sentry`, `consoleErrors`)
 *  and environment fields not written to CSV. */
export interface IssueExportMetadata {
  url: string;
  title: string;
  platform?: ReportPlatform;
  identity?: Identity;
  app?: AppInfo;
  userAgent?: string;
  viewport?: CapturedMetadata["viewport"];
}

/** Projected row returned by `IssueStore.listExportRows` and `IssueStore.getExportRowsByIds`.
 *  Contains only the fields read by CSV export and `issueTitle`, omitting embeddings,
 *  transcripts, region, and full diagnostic metadata blobs. */
export interface IssueExportRecord {
  id: string;
  projectId: string;
  createdAt: Date;
  status: IssueStatus;
  priority: IssuePriority;
  statusChangedAt: Date | null;
  assigneeId: string | null;
  kind: IssueKind;
  text: string | null;
  crash: CrashSummary | null;
  consoleErrorCount: number;
  metadata: IssueExportMetadata;
}

/** Projected row returned by `IssueStore.listFeatureRequests`. Carries only
 *  the fields rendered in a feature's request list, omitting embeddings,
 *  region, diagnostic logs, and attachment keys. */
export interface FeatureRequestRecord {
  id: string;
  createdAt: Date;
  importance: Importance | null;
  text: string | null;
  audioTranscript: string | null;
  videoTranscript: string | null;
  hasAudio: boolean;
  metadata: FeatureRequestMetadata;
}

/** Projected row returned by `IssueStore.listFeatureRecipients`. Carries only
 *  the issue id and raw reporter email needed to notify attached reporters
 *  when a feature ships, omitting heavy columns and diagnostic logs. */
export interface FeatureRecipientRecord {
  id: string;
  email: string;
}

/** Lean metadata projected for similarity matching (`IssueStore.listSimilarityCandidates`).
 *  Omits heavy log arrays (`console`, `requests`, `slowInteractions`) and environment fields. */
export type SimilarityMetadata = Pick<CapturedMetadata, "url" | "selector" | "consoleErrors">;

/** Lean region projected for similarity matching (`IssueStore.listSimilarityCandidates`). */
export type SimilarityRegion = Pick<Region, "selector">;

/** Projected row returned by `IssueStore.listSimilarityCandidates`: only the
 *  columns and JSONB subfields `Comparable` reads in `lib/similarity.ts`. */
export type SimilarityCandidate = Pick<
  IssueRecord,
  "id" | "kind" | "text" | "audioTranscript" | "videoTranscript" | "embedding"
> & {
  region: SimilarityRegion | null;
  metadata: SimilarityMetadata;
};

/** A new issue. Transcripts arrive later through `issues.setTranscript`, and
 *  every new issue starts in triage as `new` with no priority. What an
 *  imported issue brings along is optional: `createdAt` (default now), its
 *  triage (`status`, `priority` and `closeReason`, which `triageError`
 *  must accept) and where it came from. A native app's steps and crash
 *  are optional too: absent is none. */
export type NewIssue = Omit<
  IssueRecord,
  | "createdAt"
  | "audioTranscript"
  | "videoTranscript"
  | "featureId"
  | "status"
  | "priority"
  | "closeReason"
  | "statusChangedAt"
  | "eventsKey"
  | "crashKey"
  | "crash"
  | "attachments"
  | "duplicateOf"
  | "assigneeId"
  | "embedding"
  | "importSource"
  | "importId"
  | "receiptEmailSentAt"
  | "resolutionEmailSentAt"
> &
  Partial<
    Pick<
      IssueRecord,
      | "status"
      | "priority"
      | "closeReason"
      | "assigneeId"
      | "importSource"
      | "importId"
      | "eventsKey"
      | "crashKey"
      | "crash"
      | "attachments"
    >
  > & {
    createdAt?: Date;
  };

/** How long an upload's Idempotency-Key names the report it made: a retry
 *  within it gets that report back, and after it the key starts afresh. */
export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** An Idempotency-Key, and the oldest of its earlier uses still to count
 *  (now less `IDEMPOTENCY_WINDOW_MS`). */
export interface IdempotencyKey {
  key: string;
  since: Date;
}

/** One row of an issue's activity log. `actorId` is null for system changes
 *  and for an Account that has since been deleted. */
export interface IssueEventRecord {
  id: string;
  issueId: string;
  actorId: string | null;
  kind: IssueEvent["kind"];
  from: string | null;
  to: string | null;
  ruleName?: string | null;
  createdAt: Date;
}

/** One ordered per-project triage automation rule. */
export interface TriageRuleRecord {
  id: string;
  projectId: string;
  name: string;
  enabled: boolean;
  position: number;
  conditions: TriageRuleCondition[];
  actions: TriageRuleActions;
  delivery: TriageRuleDelivery;
  stopOnMatch: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type NewTriageRule = Pick<
  TriageRuleRecord,
  "projectId" | "name" | "enabled" | "conditions" | "actions" | "delivery" | "stopOnMatch"
>;

export type TriageRulePatch = Partial<
  Pick<TriageRuleRecord, "name" | "enabled" | "conditions" | "actions" | "delivery" | "stopOnMatch">
>;

export interface FeatureRecord {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  status: FeatureStatus;
  isPublic: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface FeatureVoteRecord {
  id: string;
  featureId: string;
  projectId: string;
  voterHash: string;
  voterEmail: string | null;
  shippedEmailSentAt: Date | null;
  createdAt: Date;
}

export type FeatureVoteAction = "toggle" | "vote" | "unvote";

export interface FeatureCommentRecord {
  id: string;
  featureId: string;
  projectId: string;
  authorId: string | null;
  guestName: string | null;
  guestEmail: string | null;
  parentCommentId: string | null;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConnectionRecord {
  id: string;
  /** The Team whose projects can use it. */
  teamId: string;
  provider: IntegrationProvider;
  /** The provider's id for the link: a GitHub App installation id,
   *  `pat:<organization>` for an Azure DevOps token, a Slack team id, a
   *  Linear organization id, a Jira site's cloud id. */
  externalId: string;
  label: string;
  auth: ConnectionAuth;
  status: ConnectionStatus;
  /** Null for a GitHub App install, which mints its own tokens. For Linear,
   *  the access and refresh tokens together (integrations/linear.ts); for
   *  Jira, the tokens and the site's webhook together (integrations/jira.ts). */
  credentials: SealedCredentials | null;
  createdAt: Date;
}

/** One project's destination for one provider; `config` narrows on `provider`. */
export type DestinationRecord = {
  [P in IntegrationProvider]: {
    id: string;
    projectId: string;
    connectionId: string;
    provider: P;
    config: DestinationConfigs[P];
    enabled: boolean;
    /** Reports in a row that failed for good (store/webhook-health.ts).
     *  Kept for webhooks; 0 for the rest. */
    failureStreak: number;
    /** Set when Tellfix paused it after `failureStreak` reached
     *  WEBHOOK_AUTO_PAUSE_AFTER; cleared by Resume. */
    autoPaused: WebhookAutoPause | null;
    /** When the Team's admins were last emailed that it keeps failing. */
    failureAlertAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  };
}[IntegrationProvider];

/** What the store keeps about a destination's failures, not set by a save. */
type DestinationHealthFields = "failureStreak" | "autoPaused" | "failureAlertAt";

/** A destination to save: a record without what the store assigns. */
export type NewDestination = {
  [P in IntegrationProvider]: Omit<
    Extract<DestinationRecord, { provider: P }>,
    "id" | "createdAt" | "updatedAt" | DestinationHealthFields
  >;
}[IntegrationProvider];

export interface DeliveryRecord {
  id: string;
  issueId: string;
  /** Null once the destination is removed, so the sent ticket's link survives. */
  destinationId: string | null;
  provider: IntegrationProvider;
  status: DeliveryStatus;
  externalId: string | null;
  externalUrl: string | null;
  error: string | null;
  attempts: number;
  /** When the scheduled job (integrations/retry.ts) tries a failed delivery
   *  again. Null while pending or sent, and once it has failed for good. */
  nextAttemptAt: Date | null;
  /** Scheduled retries since it was first sent or last sent by hand: the
   *  step of the retry schedule it is on (store/delivery-rules.ts). */
  autoAttempts: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubscriptionRecord {
  id: string;
  userId: string;
  dodoSubscriptionId: string;
  dodoCustomerId: string;
  dodoProductId: string;
  plan: PlanId;
  period: BillingPeriod;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  /** When the event that produced this state was sent; orders late retries. */
  lastEventAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

type WaitlistEmailStatus = "pending" | "sent" | "failed";

export interface WaitlistSignupRecord {
  id: string;
  email: string;
  source: string;
  emailStatus: WaitlistEmailStatus;
  emailError: string | null;
  createdAt: Date;
}

/** Which attempt at a delivery is finishing: the row `claimDelivery` returned. */
type DeliveryClaim = Pick<DeliveryRecord, "id" | "attempts">;

/** What a destination reported back, recorded by `integrations.finishDelivery`. */
type DeliveryOutcome =
  | { ok: true; externalId: string; url?: string }
  | { ok: false; error: string; retryAt?: Date | null };

/** A delivery the scheduled job should try now. */
export interface DueDelivery {
  issueId: string;
  destinationId: string;
}

type TranscriptOutcome = { status: "done"; text: string } | { status: "failed" };

/** A Dodo subscription webhook, already validated and mapped by the route.
 *  `change` is null for events that only need recording (not about a
 *  subscription, or a status we do not map). */
interface SubscriptionEvent {
  eventId: string;
  eventType: string;
  change: SubscriptionChange | null;
}

export interface SubscriptionChange {
  dodoSubscriptionId: string;
  status: SubscriptionStatus;
  /** Null when the event carries no billing date; the stored one is kept. */
  currentPeriodEnd: Date | null;
  sentAt: Date;
  /** The product the event says the subscription is on, when it is one this
   *  deployment sells: applied to an existing row, so a plan change lands.
   *  Absent, the row keeps its plan. */
  product?: Pick<NewSubscription, "dodoProductId" | "plan" | "period"> | null;
  /** Used only when no row has this `dodoSubscriptionId` yet: the checkout we
   *  started. `error` explains why such an event cannot be applied. It also
   *  names the Account whose row the event is then checked against
   *  (`planSubscriptionWrite`). */
  create: NewSubscription | { error: string };
}

export interface NewSubscription {
  userId: string;
  dodoCustomerId: string;
  dodoProductId: string;
  plan: PlanId;
  period: BillingPeriod;
}

/**
 * A tool's webhook about its connections. `removedExternalId` is set when
 * the tool says the link is gone: the GitHub App was uninstalled (its
 * installation id), our Slack app was removed from a workspace (its team
 * id), or our Linear app's access to a workspace was revoked (its
 * organization id). Every Team's connection to it goes, since the tool has ended them all.
 */
interface ConnectionEvent {
  eventId: string;
  eventType: string;
  provider: IntegrationProvider;
  removedExternalId: string | null;
}

/** "duplicate" means the event id was already recorded and nothing changed. */
type WebhookResult = "applied" | "duplicate";

/** Projects: the core of every store. `listForTeams` is how the dashboard
 *  finds them, so a store without the teams module still keeps each
 *  project's `teamId` as given. */
interface ProjectStore {
  /** Newest first, each with its issue count and how many of those are
   *  feature requests. */
  listForTeams(
    teamIds: string[],
    sinceByTeam?: ReadonlyMap<string, number>,
  ): Promise<Array<ProjectRecord & { issueCount: number; featureRequestCount: number }>>;
  create(input: NewProject): Promise<ProjectRecord>;
  get(id: string): Promise<ProjectRecord | null>;
  getByKey(key: ProjectKey): Promise<ProjectRecord | null>;
  getByPortalSlug(slug: string): Promise<ProjectRecord | null>;
  /** `sentryOrg: null` clears it. Throws `PortalSlugConflictError` when
   *  `portalSlug` is already used by another project. */
  update(
    id: string,
    patch: {
      name?: string;
      allowedOrigins?: string[];
      allowedApps?: string[];
      /** null clears all targeting rules. */
      widgetTargeting?: WidgetTargeting | null;
      sentryOrg?: string | null;
      aiKey?: SealedCredentials | null;
      emailCapture?: EmailCaptureMode;
      nameCapture?: boolean;
      widgetFormFields?: import("@tellfix/shared").WidgetFormField[];
      widgetBrand?: string | null;
      widgetLocale?: WidgetLocaleSetting;
      widgetCopy?: WidgetCopyOverrides;
      widgetColor?: string | null;
      widgetLauncherStyle?: WidgetLauncherStyle;
      widgetLauncherLabel?: string | null;
      widgetLogoKey?: string | null;
      sendReceiptEmail?: boolean;
      sendResolutionEmail?: boolean;
      /** null clears it. */
      replyToEmail?: string | null;
      showFixedNotice?: boolean;
      /** null clears it. */
      resolutionMessage?: string | null;
      teamAlertEmails?: string[];
      portalEnabled?: boolean;
      /** null clears it. */
      portalSlug?: string | null;
      portalShowDeclined?: boolean;
      portalAllowSubmissions?: boolean;
      portalAllowComments?: boolean;
    },
  ): Promise<ProjectRecord | null>;
  /** Whether `email` (matched case-insensitively) unsubscribed from automated
   *  reporter emails for this project. */
  isEmailUnsubscribed(projectId: string, email: string): Promise<boolean>;
  /** Which addresses in `emails` (matched case-insensitively) unsubscribed from
   *  automated reporter emails for this project, returned trimmed and lowercased. */
  listUnsubscribedEmails(projectId: string, emails: readonly string[]): Promise<Set<string>>;
  /** Records that `email` unsubscribed from automated reporter emails for this
   *  project. Idempotent. */
  unsubscribeEmail(projectId: string, email: string): Promise<void>;
  /** Keeps a widget access ping as the project's latest of its outcome. */
  recordInstallSignal(id: string, signal: InstallSignalWrite): Promise<void>;
  /** Also removes its issues, and whatever the store's other modules keep
   *  for them (features, destinations, deliveries, activity). */
  delete(id: string): Promise<void>;
}

/** Content/signal filter keys supported on `GET /api/projects/:id/issues`. */
export type IssueContentFilter = "replay" | "video" | "errors" | "crash" | "failed_delivery";

/** Sort orders supported on `GET /api/projects/:id/issues`. */
export type IssueSort = "newest" | "priority";

/** Which of a project's issues to read. Every part given must match; an
 *  empty filter matches every issue. */
export interface IssueFilter {
  /** Inclusive server-side history boundary, in epoch milliseconds. */
  since?: number;
  /** One of these statuses. Empty means any. */
  status?: readonly IssueStatus[];
  /** One of these priorities. Empty means any. */
  priority?: readonly IssuePriority[];
  /** Only issues carrying this content/signal. */
  filter?: IssueContentFilter;
  kind?: IssueKind;
  /** Only the reports the end-user sent to a coding agent
   *  (`metadata.forAgent`). Absent or false means any. */
  forAgent?: boolean;
  /** A search: every word of it (`searchTerms`) appears in the issue, in
   *  any case, in what `issueMatches` reads (lib/issue-search.ts). Blank
   *  means any. A store folds case one way for both the words and the issue:
   *  in code with `toLowerCase()`, or with the database's own (Postgres
   *  `lower()`, which follows the database's locale). The two can differ
   *  outside ASCII, as on Greek final sigma. */
  q?: string;
  /** Only the issues merged into this one. */
  duplicateOf?: string;
  /** Only the requests attached to this feature, or null for unattached requests. */
  featureId?: string | null;
  /** Only issues assigned to this user id, or null for unassigned. */
  assigneeId?: string | null;
  /** Only issues carrying this normalized project tag id. */
  tagId?: string;
  /** When true, only issues with at least one unresolved root discussion thread. */
  unresolved?: boolean;
}

/** Where a page of a project's issues starts and how long it is. */
export interface IssuePage {
  limit?: number;
  /** Sort order: "newest" (default) or "priority". */
  sort?: IssueSort;
  /** The last issue of the page before, as it was listed. Its `createdAt`
   *  places the page when that issue has since been deleted; a store that
   *  keeps times finer than a millisecond reads the issue's own. */
  after?: IssueCursor;
}

/** An issue's place in its project's list. */
export interface IssueCursor {
  createdAt: Date;
  id: string;
  /** Present when paging with `sort: "priority"` (0=urgent .. 4=none). */
  priorityRank?: number;
  /** Optional priority fallback when callers pass an IssueRecord directly. */
  priority?: IssuePriority;
}

/** Where an imported issue came from: the tool, and its id there. */
export interface ImportedRef {
  source: string;
  importId: string;
}

export interface ImportedMatch extends ImportedRef {
  id: string;
}

/** Issues: the core of every store. Triage and features change an issue
 *  through their own modules; without them an issue stays as created. */
export interface IssueStore {
  /** The most `create` calls for one project to have in flight, for a store
   *  where they get in each other's way. Unset: the caller's own limit. */
  readonly createConcurrency?: number;
  /** Newest first, and of two created at once, the higher id first. With a
   *  filter, only the issues that match it; with a limit (a positive
   *  integer), only the first that many; with `after`, only those listed
   *  after that issue (older, or as old with a lower id), so the next page
   *  starts where the last one ended. The store does all three, so a page of
   *  a long history never reads the whole of it into the caller's memory. */
  listForProject(projectId: string, filter?: IssueFilter & IssuePage): Promise<IssueRecord[]>;
  /** Same ordering, filtering, and keyset paging as `listForProject`, but
   *  projects only the lean summary fields needed by the dashboard list. */
  listSummariesForProject(projectId: string, filter?: IssueFilter & IssuePage): Promise<IssueSummaryRecord[]>;
  /** Same ordering, filtering, and keyset paging as `listForProject`, but
   *  projects only the lean fields needed for CSV export. */
  listExportRows(projectId: string, filter?: IssueFilter & IssuePage): Promise<IssueExportRecord[]>;
  /** Newest first (with `id` tie-breaking) requests attached to `featureId`,
   *  projecting only the lean columns and JSONB subfields shown on a feature
   *  detail page. */
  listFeatureRequests(
    projectId: string,
    filter: { featureId: string; since?: number } & Pick<IssuePage, "limit" | "after">,
  ): Promise<FeatureRequestRecord[]>;
  /** Newest first (with `id` tie-breaking) attached issues that carry a string
   *  `metadata.identity.email`, projecting only `id` and the raw `email` for
   *  feature-shipped notifications. */
  listFeatureRecipients(projectId: string, featureId: string): Promise<FeatureRecipientRecord[]>;
  /** Newest unmerged issues matching `status`/`kind` up to `limit`, projecting
   *  only the `Comparable` columns and JSONB subfields used for duplicate detection. */
  listSimilarityCandidates(
    projectId: string,
    filter?: Pick<IssueFilter, "status" | "kind" | "since"> & Pick<IssuePage, "limit">,
  ): Promise<SimilarityCandidate[]>;
  /** How many of the project's issues match the filter. */
  countForProject(projectId: string, filter?: IssueFilter): Promise<number>;
  /** How many of the project's issues that match the filter are in each
   *  status (every status listed, 0 for none): one read, not one per status. */
  countByStatus(projectId: string, filter?: IssueFilter): Promise<Record<IssueStatus, number>>;
  /** On-demand feedback analytics rollups for a single project, clamped to
   *  `query.since` when provided. */
  getAnalytics(
    projectId: string,
    query: { range: AnalyticsRange; kind?: IssueKind; since?: number; now?: Date },
  ): Promise<ProjectAnalytics>;
  /** How many of the project's issues are merged into each of `ids`
   *  (`duplicateOf`). Ids with zero merged duplicates may be omitted. */
  mergedCounts(projectId: string, ids: readonly string[], since?: number): Promise<Map<string, number>>;
  get(id: string): Promise<IssueRecord | null>;
  /** The issues with these ids, in no particular order; ids with no issue
   *  are left out and a repeated id comes back once. */
  getMany(ids: readonly string[]): Promise<IssueRecord[]>;
  /** Same lookup semantics as `getMany`, but projects only the lean fields
   *  needed for CSV export. */
  getExportRowsByIds(ids: readonly string[]): Promise<IssueExportRecord[]>;
  /** The project's issue imported from `source` with this id there. */
  findImported(projectId: string, source: string, importId: string): Promise<IssueRecord | null>;
  /** Existing issues in `projectId` matching any `(source, importId)` in `refs`,
   *  in no particular order. Missing pairs are omitted and repeated refs come
   *  back once. */
  findImportedMany(projectId: string, refs: readonly ImportedRef[]): Promise<ImportedMatch[]>;
  /** Returns the id of the issue the project's report now has. Throws when
   *  there is no such project, when the id is taken, and when the project
   *  already has an issue imported with the same (`importSource`,
   *  `importId`): checked in the same atomic step as the write, so two
   *  imports of one export at once add each issue once. With `once`, if the
   *  project used that key since `once.since`, that is the earlier issue's id
   *  and nothing is stored; otherwise the key is recorded for this issue
   *  (replacing a use older than `since`), atomically too. */
  create(input: NewIssue, once?: IdempotencyKey): Promise<string>;
  /** The issue the project's upload with this key made since `since`, if any:
   *  read before the files are stored, so a retry stores nothing again. */
  findByIdempotencyKey(projectId: string, once: IdempotencyKey): Promise<string | null>;
  setTranscript(id: string, kind: "audio" | "video", outcome: TranscriptOutcome): Promise<void>;
  /** Returns false if the issue disappeared before the crop could be attached. */
  setCropKey(id: string, cropKey: string): Promise<boolean>;
  /** Reserve a single notification for a recipient's reports atomically.
   *  Fails if any id is missing or already claimed/sent. Keep the timestamp
   *  on success, release only this attempt's marks on a mailer error. */
  claimResolutionEmail(ids: string[], at: Date): Promise<boolean>;
  releaseResolutionEmail(ids: string[], at: Date): Promise<void>;
  /** Records when an automated reporter email was sent for this issue. */
  markEmailSent(id: string, kind: "receipt" | "resolution", at: Date): Promise<void>;
}

/** Accounts and sign-in: Auth.js persistence (users, OAuth account links,
 *  magic-link tokens) and the sign-in code attempt counter. */
export interface AuthStore {
  adapter(): Adapter;
  /** Records an attempt for this email made `at`, and returns how many of
   *  its attempts fall at or after `since`, this one included. One atomic
   *  step, so attempts arriving together each get their own number. Keeps
   *  only the latest `keep` attempt times. Records nothing and returns 0
   *  when the email has no code pending, so attempts at addresses that never
   *  asked for a code store nothing. (auth/code-attempts.ts) */
  recordAttempt(identifier: string, attempt: { at: Date; since: Date; keep: number }): Promise<number>;
  /** Stores a new code for this email and deletes the ones before it, in one
   *  atomic step, so codes requested together still leave only one. */
  replaceCode(code: { identifier: string; token: string; expires: Date }): Promise<void>;
  /** Deletes every code still pending for this email. */
  revokeCodes(identifier: string): Promise<void>;
  /** Deletes this email's count. */
  forgetAttempts(identifier: string): Promise<void>;
}

/** Teams, their members and invites. Members are Auth.js users,
 *  so a store with teams also has auth. */
export interface TeamStore {
  /** A new Team with `ownerId` as its Owner, in one step. */
  create(input: { name: string; ownerId: string }): Promise<TeamRecord>;
  get(id: string): Promise<TeamRecord | null>;
  rename(id: string, name: string): Promise<TeamRecord | null>;
  /** Every Team the user belongs to, oldest first, with their role in it. */
  listForUser(userId: string): Promise<Array<TeamRecord & { role: TeamRole }>>;
  membership(teamId: string, userId: string): Promise<TeamMemberRecord | null>;
  /** Oldest first. */
  members(teamId: string): Promise<TeamMemberProfile[]>;
  /** Every Owner of the listed Teams, with their email. Empty for no teams;
   *  teams with no owners and repeated team ids are harmless. */
  ownersForTeams(teamIds: readonly string[]): Promise<TeamOwnerRecord[]>;
  /** With `actorId`, made by that member: their role and the target's are
   *  checked with `mayManage` in the same atomic step as the change. */
  setRole(teamId: string, userId: string, role: TeamRole, actorId?: string): Promise<MembershipChange>;
  /** With `actorId`, checked as `setRole` is. Someone leaving passes none. */
  removeMember(teamId: string, userId: string, actorId?: string): Promise<MembershipChange>;

  /** Insert, or replace the invite already open for (team, email), which
   *  gets a new id: the old link stops working. */
  createInvite(input: Omit<TeamInviteRecord, "id" | "createdAt">): Promise<TeamInviteRecord>;
  getInvite(id: string): Promise<TeamInviteRecord | null>;
  /** Newest first, expired ones included. */
  listInvites(teamId: string): Promise<TeamInviteRecord[]>;
  /** Invites sent to this (lower-cased) address, expired ones included. */
  invitesForEmail(email: string): Promise<TeamInviteRecord[]>;
  revokeInvite(teamId: string, id: string): Promise<void>;
  /** Joins the user to the invite's Team with its role and deletes the
   *  invite, in one step, unless it is past `now`. Someone already a member
   *  keeps the role they have. */
  acceptInvite(id: string, userId: string, now: Date): Promise<InviteAcceptance>;

  /** Creates a shareable team invite link storing only its SHA-256 token hash. */
  createInviteLink(input: NewTeamInviteLink): Promise<TeamInviteLinkRecord>;
  /** Finds a shareable team invite link by its SHA-256 token hash, expired or revoked included. */
  findInviteLink(tokenHash: string): Promise<TeamInviteLinkRecord | null>;
  /** Newest first, revoked and expired included. */
  listInviteLinks(teamId: string): Promise<TeamInviteLinkRecord[]>;
  /** Stamps `revokedAt` unless already revoked. Null when the link does not exist for this team. */
  revokeInviteLink(teamId: string, id: string, at: Date): Promise<TeamInviteLinkRecord | null>;
  /** Atomically validates revoked/expired/maxUses, joins the user to the team if not already
   *  a member, and increments `useCount` (only for new joins). Existing members keep their role.
   *  Joining also deletes the email invite their address had to this Team. */
  acceptInviteLink(tokenHash: string, userId: string, now: Date): Promise<InviteLinkAcceptance>;
}

/** An issue's status, priority and close reason, and its activity log. */
interface TriageStore {
  /** Applies one triage patch to every listed issue as `planTriageWrite`
   *  decides, atomically: the issues and their activity events are all
   *  written, or (when the patch is rejected for any of them) none are.
   *  When assigning, check membership in the same transaction and throw
   *  InvalidAssigneeError if any target team no longer includes the user.
   *  Returns the issues that exist, after the change. */
  apply(ids: readonly string[], patch: IssueTriagePatch, actorId: string | null): Promise<IssueRecord[]>;
  /** Oldest first. */
  listEvents(issueId: string): Promise<IssueEventRecord[]>;
  /** Appends system or automated triage events for an issue. */
  recordEvents(
    issueId: string,
    events: ReadonlyArray<{
      kind: IssueEvent["kind"];
      from: string | null;
      to: string | null;
      ruleName?: string | null;
    }>,
    actorId: string | null,
  ): Promise<void>;
  /** Ordered per-project triage rules (`position ASC, createdAt ASC`). */
  listRules(projectId: string): Promise<TriageRuleRecord[]>;
  /** One triage rule belonging to `projectId`, or null when missing. */
  getRule(projectId: string, ruleId: string): Promise<TriageRuleRecord | null>;
  /** Appends a new triage rule at the end of the project's rule order. */
  createRule(input: NewTriageRule): Promise<TriageRuleRecord>;
  /** Updates fields on a project's triage rule. Null when missing. */
  updateRule(projectId: string, ruleId: string, patch: TriageRulePatch): Promise<TriageRuleRecord | null>;
  /** Deletes a project's triage rule. True when a row was deleted. */
  deleteRule(projectId: string, ruleId: string): Promise<boolean>;
  /** Reorders a project's triage rules to match `ruleIds` (0..n-1) and returns the ordered list. */
  reorderRules(projectId: string, ruleIds: readonly string[]): Promise<TriageRuleRecord[]>;
  /** Stores what the issue says as a vector, for duplicate detection. No
   *  event: nobody triaged anything. Nothing happens when it is gone. */
  setEmbedding(issueId: string, embedding: readonly number[]): Promise<void>;
  /** Permanently deletes these issues and cascades their events, comments,
   *  tags, shares, deliveries, and ingest keys while clearing duplicate links
   *  on other issues. Callers delete stored media files first. */
  deleteIssues(ids: readonly string[]): Promise<number>;
}

/** Features and the feature requests attached to them. */
export interface FeatureStore {
  /** Newest first, each with how many requests and public votes it has. */
  listForProject(
    projectId: string,
    since?: number,
  ): Promise<Array<FeatureRecord & { requestCount: number; voteCount: number }>>;
  /** Public features for a project, newest first, with requestCount (of the
   *  requests since `since`, as in `listForProject`), voteCount, commentCount,
   *  and whether `voterHash` currently has an active vote. */
  listPublicForProject(
    projectId: string,
    voterHash?: string | null,
    since?: number,
  ): Promise<Array<FeatureRecord & { requestCount: number; voteCount: number; commentCount: number; voted: boolean }>>;
  get(id: string): Promise<FeatureRecord | null>;
  /** Number of public votes currently recorded for a feature. */
  countVotes(featureId: string): Promise<number>;
  hasVoted(featureId: string, voterHash: string): Promise<boolean>;
  /** Toggle, add, or remove a public vote: one per (feature, voterHash). The
   *  email is only kept, on a new vote or on one that has none yet; it never
   *  changes the outcome. Null when the feature is gone. */
  toggleVote(input: {
    featureId: string;
    projectId: string;
    voterHash: string;
    voterEmail: string | null;
    action?: FeatureVoteAction;
  }): Promise<{ voted: boolean; voteCount: number } | null>;
  /** The votes on a feature that left an email, oldest first. */
  listEmailVotes(featureId: string): Promise<FeatureVoteRecord[]>;
  /** Reserve a shipped notification for a voter's vote rows atomically.
   *  Fails if any id is missing or already claimed/sent. */
  claimVoteShippedEmail(ids: string[], at: Date): Promise<boolean>;
  /** Release only this attempt's marks on a mailer error. */
  releaseVoteShippedEmail(ids: string[], at: Date): Promise<void>;
  /** Starts `under_review` and private unless specified. */
  create(input: {
    projectId: string;
    title: string;
    description: string | null;
    status?: FeatureStatus;
    isPublic?: boolean;
  }): Promise<FeatureRecord>;
  update(
    id: string,
    patch: { title?: string; description?: string | null; status?: FeatureStatus; isPublic?: boolean },
  ): Promise<FeatureRecord | null>;
  /** Its requests go back to waiting. */
  delete(id: string): Promise<void>;
  /** Moves every request of `fromId` onto `intoId` and deletes `fromId`, in
   *  one step: two features found to be the same thing become one. */
  merge(fromId: string, intoId: string): Promise<void>;
  /** Attach a feature request to a Feature, or with null send it back to
   *  waiting. The caller checks both belong to the same project. Throws when
   *  the Feature doesn't exist (deleted since the caller looked). */
  attach(issueId: string, featureId: string | null): Promise<void>;
  /** Attach many feature requests to a Feature in one call, or with null send
   *  them back to waiting. Does nothing when `issueIds` is empty and skips ids
   *  with no request. Throws when the Feature doesn't exist; Postgres only
   *  notices when at least one of the requests does, so the caller checks the
   *  requests first, as for `attach`. */
  attachMany(issueIds: readonly string[], featureId: string | null): Promise<void>;
  /** Public comments on a feature, oldest first. */
  listComments(featureId: string): Promise<FeatureCommentRecord[]>;
  getComment(id: string): Promise<FeatureCommentRecord | null>;
  createComment(input: {
    featureId: string;
    projectId: string;
    authorId: string | null;
    guestName?: string | null;
    guestEmail?: string | null;
    parentCommentId: string | null;
    body: string;
  }): Promise<FeatureCommentRecord>;
  /** Deletes a comment and any direct replies. Returns false if not found. */
  deleteComment(id: string): Promise<boolean>;
}

interface ConnectionProjectRef {
  id: string;
  name: string;
}

/** Connections to external tools, each project's destinations, and the
 *  deliveries of issues to them. */
export interface IntegrationStore {
  /** Newest first, each with the projects that currently use it. */
  listConnections(teamId: string): Promise<Array<ConnectionRecord & { usedByProjects: ConnectionProjectRef[] }>>;
  getConnection(id: string): Promise<ConnectionRecord | null>;
  /** Insert, or replace the label, auth and credentials of the same (team,
   *  provider, externalId). Either way it ends up `active`: saving is how
   *  a connection is connected again. */
  saveConnection(input: Omit<ConnectionRecord, "id" | "createdAt" | "status">): Promise<ConnectionRecord>;
  /**
   * With `expected`, only while the connection still holds those
   * credentials, compared in the same atomic step: a 401 for a token that
   * someone has since replaced (by connecting again) leaves the new one
   * alone. True when the connection was there to change.
   */
  setConnectionStatus(
    id: string,
    status: ConnectionStatus,
    expected?: { credentials: SealedCredentials | null },
  ): Promise<boolean>;
  /**
   * Swap a connection's credentials for refreshed ones (a Linear or Jira
   * token pair), only while it still holds `expected`, in one atomic step: of
   * two refreshes at once only one is kept, and one that lands after a
   * reconnect leaves the new credentials alone. Status is left as it is. True
   * when it swapped.
   */
  replaceCredentials(id: string, expected: SealedCredentials | null, next: SealedCredentials): Promise<boolean>;
  /** Every Team's connections to one tool, for the jobs that look after them
   *  (refreshing Jira's webhooks). Oldest first. */
  listConnectionsByProvider(provider: IntegrationProvider): Promise<ConnectionRecord[]>;
  /** Remove a stale member name without overwriting credentials or reactivating the connection. */
  setConnectionLabel(id: string, label: string): Promise<void>;
  /** Also removes its destinations; their deliveries keep their links. */
  deleteConnection(id: string): Promise<void>;

  listDestinations(projectId: string): Promise<DestinationRecord[]>;
  /** The destinations, in any project, that send through one connection. */
  listDestinationsByConnection(connectionId: string): Promise<DestinationRecord[]>;
  /** Insert or replace: one destination per (project, provider), except
   *  webhooks, which are one per (project, connection), so a project can
   *  send to several endpoints. How many is the caller's to limit. Turning a
   *  paused one back on sets its failure count back to 0 and forgets an
   *  automatic pause (`savedWebhookHealth`). */
  saveDestination(input: NewDestination): Promise<DestinationRecord>;
  /** The project's destinations for the provider; with `destinationId`, only
   *  that one (one webhook of several). */
  deleteDestination(projectId: string, provider: IntegrationProvider, destinationId?: string): Promise<void>;
  /** A project's destinations with their connections; paused ones only on request. */
  deliveryTargets(
    projectId: string,
    opts: { includePaused: boolean },
  ): Promise<Array<{ destination: DestinationRecord; connection: ConnectionRecord }>>;

  listDeliveries(issueId: string): Promise<DeliveryRecord[]>;
  /** All deliveries for the given issues, in no particular order. */
  listDeliveriesForIssues(issueIds: readonly string[]): Promise<DeliveryRecord[]>;
  /** The sent delivery whose ticket lives at `externalUrl`, such as the
   *  GitHub issue a webhook is about. Null when none was sent there. */
  findSentDelivery(provider: IntegrationProvider, externalUrl: string): Promise<DeliveryRecord | null>;
  /** All sent deliveries for `provider` whose ticket lives at one of
   *  `externalUrls`, in no particular order. */
  findSentDeliveries(provider: IntegrationProvider, externalUrls: readonly string[]): Promise<DeliveryRecord[]>;
  /** The same, by the id the tool gave the ticket (a Linear issue's id, which
   *  outlives its URL when it is renamed or moves team). `destinationId`
   *  keeps to one destination's, for a tool whose ids are only unique within
   *  one organization (an Azure DevOps work item's number). */
  findSentDeliveryByExternalId(
    provider: IntegrationProvider,
    externalId: string,
    destinationId?: string,
  ): Promise<DeliveryRecord | null>;
  /** All sent deliveries for `provider` whose ticket has one of `externalIds`,
   *  of `destinationId`'s when given, in no particular order. */
  findSentDeliveriesByExternalIds(
    provider: IntegrationProvider,
    externalIds: readonly string[],
    destinationId?: string,
  ): Promise<DeliveryRecord[]>;
  /**
   * Start one attempt at a delivery: `pending`, counted in `attempts`, and
   * stamped `now`. Returns null when this (issue, destination) already has
   * one, which is the idempotency guard. With `retry` the existing row is
   * claimed again instead when `mayReclaimDelivery` allows it: a failed one,
   * or a pending one whose attempt has outlived `DELIVERY_LEASE_MS`
   * (`store/delivery-rules.ts`). Never one that was sent, so a retry never
   * files the same report twice, and never one still in flight, so two
   * retries at once send once. All in one atomic step.
   *
   * `scheduled` is the retry job's claim: it only takes a delivery that
   * exists (never starts one, so a destination added later gets no old
   * reports), only a failed one once its `nextAttemptAt` is due, and counts
   * it in `autoAttempts`. Any other claim sets `autoAttempts` back to 0, so a
   * Retry by hand starts the schedule over.
   */
  claimDelivery(input: {
    issueId: string;
    destinationId: string;
    provider: IntegrationProvider;
    retry: boolean;
    scheduled?: boolean;
    now: Date;
  }): Promise<DeliveryRecord | null>;
  /**
   * Up to `limit` deliveries the retry job should try at `now`, soonest due
   * first: failed ones whose `nextAttemptAt` has come, and pending ones whose
   * lease ran out (the attempt died) that haven't used up the schedule. Only
   * to destinations still configured and not paused.
   */
  dueDeliveries(now: Date, limit: number): Promise<DueDelivery[]>;
  /**
   * Record the outcome of the attempt `claim` (what `claimDelivery` returned)
   * started. Only while that attempt is still the delivery's own: pending,
   * with the same `attempts`. Otherwise (another attempt has claimed it since,
   * or it is no longer pending) nothing changes and it returns null, so a slow
   * attempt cannot overwrite a newer outcome. A failure keeps any earlier link,
   * and is tried again at its `retryAt` (none: failed for good).
   */
  finishDelivery(claim: DeliveryClaim, outcome: DeliveryOutcome): Promise<DeliveryRecord | null>;
  /**
   * Count a report's final outcome at a webhook, in one atomic step: sent
   * sets the count of failures in a row back to 0, failed for good adds one
   * and pauses the destination when that reaches `pauseAfter`
   * (`nextWebhookHealth`, store/webhook-health.ts). Returns the destination
   * as it is now, with `paused` true only when this call paused it; null when
   * it is gone.
   */
  recordWebhookOutcome(
    destinationId: string,
    outcome: WebhookReportOutcome,
    opts: { pauseAfter: number; now: Date },
  ): Promise<(DestinationRecord & { paused: boolean }) | null>;
  /** Stamp `now` as when the admins were emailed about the destination's
   *  failures, only when they weren't in the last day
   *  (`mayAlertWebhookFailure`), in one atomic step. True when this call
   *  stamped it, so two failures at once send one email. */
  claimFailureAlert(destinationId: string, now: Date): Promise<boolean>;

  /** Records a tool's webhook by its id and applies it atomically: a
   *  failure leaves no record, so the sender's retry is processed rather
   *  than skipped. */
  applyConnectionEvent(event: ConnectionEvent): Promise<WebhookResult>;
}

/** The one-time 14-day cardless free trial of an email address. */
export interface TrialRecord {
  id: string;
  /** Lowercased: one trial per address, whichever Account holds it. */
  email: string;
  /** The Account that started it; null once that Account is deleted. */
  userId: string | null;
  startedAt: Date;
  endsAt: Date;
  transcriptionsUsed: number;
}

/** Subscriptions, as Dodo's webhooks report them, plus cardless trials. */
export interface BillingStore {
  subscriptionFor(userId: string): Promise<SubscriptionRecord | null>;
  /** Subscriptions for the listed Accounts, in no particular order; accounts
   *  with no subscription are left out and a repeated user id comes back once. */
  subscriptionsForUsers(userIds: readonly string[]): Promise<SubscriptionRecord[]>;
  /** Counts tickets created in `[since, until)` across every project in a team
   *  owned by `userId`. */
  countUsageForUser(userId: string, since: Date, until?: Date): Promise<number>;
  /** Records the webhook's id and applies it atomically: a failure leaves no
   *  record, so the sender's retry is processed rather than skipped. */
  applySubscriptionEvent(event: SubscriptionEvent): Promise<WebhookResult>;
  /** The trials of the listed email addresses (any casing), in no particular
   *  order; an address that never started one has none. */
  trialsForEmails(emails: readonly string[]): Promise<TrialRecord[]>;
  /**
   * Starts the one-time trial of `email` for `userId` if that address has
   * none yet, returning the existing or newly created record. Idempotent and
   * race-safe: calling it concurrently or repeatedly never resets
   * `startedAt`/`endsAt`, and a trial outlives its Account, so a new Account
   * with the same address gets the old trial back.
   */
  ensureTrial(userId: string, email: string, startedAt: Date, endsAt: Date): Promise<TrialRecord>;
  /**
   * Atomically increments `transcriptionsUsed` for the address's trial while
   * it is below `cap`. Returns true when a slot was claimed, false when the
   * cap is reached or no trial exists.
   */
  claimTrialTranscription(email: string, cap: number): Promise<boolean>;
  /** Gives back a slot `claimTrialTranscription` took, for a report that
   *  wasn't kept. Never takes the count below zero. */
  releaseTrialTranscription(email: string): Promise<void>;
  /** Projects across every team `userId` owns: what a plan's project cap counts. */
  countProjectsForUser(userId: string): Promise<number>;
  /** The Owner's monthly cap on overage spend, in cents; null when none is set. */
  spendCapFor(userId: string): Promise<number | null>;
  /** Sets (or with null, clears) the monthly cap on overage spend. */
  setSpendCap(userId: string, cents: number | null): Promise<void>;
  /**
   * Records that the `threshold` percent usage email for the period starting
   * `periodStart` is being sent. True the first time only, so concurrent
   * reports crossing the threshold together send one email.
   */
  claimUsageAlert(userId: string, periodStart: Date, threshold: number): Promise<boolean>;
}

/** The marketing site's early-access list. */
interface WaitlistStore {
  /** Null when the email is already on the list. */
  add(email: string, source: string): Promise<WaitlistSignupRecord | null>;
  setEmailStatus(id: string, outcome: { status: "sent" } | { status: "failed"; error: string }): Promise<void>;
}

/** An API token: what the CLI, CI or an agent sends as `Authorization:
 *  Bearer` in place of the dashboard's session. Only its SHA-256 is kept. */
export interface ApiTokenRecord {
  id: string;
  userId: string;
  kind: ApiTokenKind;
  name: string;
  tokenHash: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  /** Null never expires. */
  expiresAt: Date | null;
}

/** A token with whose it is, as the bearer gate needs it on every request. */
type ApiTokenOwner = ApiTokenRecord & { email: string; userName: string | null };

type NewApiToken = Pick<ApiTokenRecord, "userId" | "kind" | "name" | "tokenHash" | "expiresAt">;

/** One `tellfix login` in progress (RFC 8628). The CLI holds the device code
 *  and polls with it; its owner types or opens the user code in the
 *  dashboard and answers. Only the device code's SHA-256 is kept. */
export interface DeviceGrantRecord {
  id: string;
  deviceCodeHash: string;
  /** Upper-case letters, no separator. */
  userCode: string;
  clientName: string;
  ip: string | null;
  status: DeviceGrantStatus;
  /** Who approved; null until someone has. */
  userId: string | null;
  createdAt: Date;
  expiresAt: Date;
  lastPolledAt: Date | null;
}

type NewDeviceGrant = Pick<DeviceGrantRecord, "deviceCodeHash" | "userCode" | "clientName" | "ip" | "expiresAt">;

type GrantDecision = { status: "approved"; userId: string } | { status: "denied" };

/** API tokens and the CLI logins that mint them. Tokens belong to Auth.js
 *  users, so a store with tokens also has auth. When a token has expired,
 *  and what a poll is answered, is decided beside the stores
 *  (`store/token-rules.ts`): a store only keeps the rows. */
export interface TokenStore {
  create(input: NewApiToken): Promise<ApiTokenRecord>;
  /** The token with this hash and its owner, expired or not. */
  find(tokenHash: string): Promise<ApiTokenOwner | null>;
  /** Records a use: when, and the expiry that use moves it to. */
  touch(id: string, use: { lastUsedAt: Date; expiresAt: Date | null }): Promise<void>;
  /** Newest first. */
  listForUser(userId: string): Promise<ApiTokenRecord[]>;
  /** Deletes the user's token. False when they have none with this id. */
  revoke(userId: string, id: string): Promise<boolean>;
  /** Deletes the token with this hash, which is how a CLI logs out. */
  revokeByHash(tokenHash: string): Promise<boolean>;

  /** Starts a login, and deletes the grants that had expired by `now`. Null
   *  when a grant still open has this user code: the caller picks another. */
  createGrant(input: NewDeviceGrant, now: Date): Promise<DeviceGrantRecord | null>;
  grantByUserCode(userCode: string): Promise<DeviceGrantRecord | null>;
  /** Answers a grant that is pending and not expired at `now`, in one atomic
   *  step, so it is answered once. Null when there is none to answer. */
  decideGrant(userCode: string, decision: GrantDecision, now: Date): Promise<DeviceGrantRecord | null>;
  /** Stamps a poll at `now` and returns the grant as it was just before, so
   *  `lastPolledAt` is the poll before this one. One atomic step: polls
   *  arriving together each see the one before. */
  pollGrant(deviceCodeHash: string, now: Date): Promise<DeviceGrantRecord | null>;
  /** Trades an approved grant for its token, in one atomic step: the grant is
   *  deleted and a `cli` token made for whoever approved. Null when the
   *  grant is not approved, so two polls arriving together get one token
   *  between them. */
  redeemGrant(
    deviceCodeHash: string,
    token: Pick<NewApiToken, "tokenHash" | "name" | "expiresAt">,
  ): Promise<ApiTokenRecord | null>;
}

/** A Shopify store that installed the Tellfix app (routes/shopify.ts). */
export interface ShopifyShopRecord {
  /** The shop's permanent `*.myshopify.com` host, lower-cased: its id. */
  shop: string;
  /** The shop's Admin API grant (lib/shopify.ts), sealed. Null once the app
   *  is uninstalled. */
  credentials: SealedCredentials | null;
  /** The access scopes the shop granted, comma-separated. */
  scopes: string;
  /** The SHA-256 of the API token minted when a Tellfix Account connected
   *  the shop through the device login. The token is not kept anywhere; the
   *  link is only as good as the token row, so revoking it in the dashboard
   *  (or deleting the Account) disconnects the shop. Null until connected. */
  tokenHash: string | null;
  /** The project the shop's storefront reports to. Null until one is chosen,
   *  and again when it is deleted. */
  projectId: string | null;
  installedAt: Date;
  /** When the app was last uninstalled; null while installed. */
  uninstalledAt: Date | null;
}

/** What a compliance webhook names a customer by. */
export interface ShopifyCustomerRef {
  /** Shopify's numeric customer id, as a string. */
  id: string;
  email: string | null;
}

/** Shops that installed the Shopify app, and the privacy requests Shopify
 *  forwards for them. */
export interface ShopifyStore {
  get(shop: string): Promise<ShopifyShopRecord | null>;
  /** Insert, or replace the grant of the same shop: installing again keeps
   *  the shop's link to Tellfix and its project. Either way it is installed
   *  as of `installedAt`. */
  install(input: {
    shop: string;
    credentials: SealedCredentials;
    scopes: string;
    installedAt: Date;
  }): Promise<ShopifyShopRecord>;
  /** Changes what is given. Null when there is no such shop. */
  update(
    shop: string,
    patch: Partial<Pick<ShopifyShopRecord, "credentials" | "tokenHash" | "projectId" | "uninstalledAt">>,
  ): Promise<ShopifyShopRecord | null>;
  /** Forgets the shop (shop/redact). */
  delete(shop: string): Promise<void>;
  /** The project's reports sent by this customer: those whose identity
   *  carries their id, or their email in any case. customers/redact deletes
   *  their files, then the rows (`retention.deleteIssues`), as retention does. */
  listCustomer(projectId: string, customer: ShopifyCustomerRef): Promise<IssueRecord[]>;
  /** How many of the project's reports were sent by this customer, matched
   *  as `listCustomer` matches them. */
  countCustomer(projectId: string, customer: ShopifyCustomerRef): Promise<number>;
}

/** A review link: a secret a project's team hands to someone without an
 *  account, which names them on every report they send through it. Only its
 *  SHA-256 is kept. Revoking keeps the row, so reports sent through it still
 *  say whose they were. */
export interface ReviewLinkRecord {
  id: string;
  projectId: string;
  name: string;
  email: string | null;
  tokenHash: string;
  /** Who made it; null once their Account is gone. */
  createdBy: string | null;
  createdAt: Date;
  /** Null never expires. */
  expiresAt: Date | null;
  /** Null while it works. */
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

type NewReviewLink = Pick<ReviewLinkRecord, "projectId" | "name" | "email" | "tokenHash" | "createdBy" | "expiresAt">;

/** Review links and the project setting that shows the widget only to
 *  visitors who came through one. Whether a link still works is decided
 *  beside the stores (`lib/review-links.ts`): a store only keeps the rows.
 *  Deleting a project deletes its links. */
export interface ReviewLinkStore {
  create(input: NewReviewLink): Promise<ReviewLinkRecord>;
  /** The link with this hash, revoked or expired or not. */
  find(tokenHash: string): Promise<ReviewLinkRecord | null>;
  /** Newest first, revoked ones included. */
  listForProject(projectId: string): Promise<ReviewLinkRecord[]>;
  /** Marks the project's link revoked at `at`, unless it already is (the
   *  first revocation's time stays). Null when the project has no link with
   *  this id. */
  revoke(projectId: string, id: string, at: Date): Promise<ReviewLinkRecord | null>;
  /** Records that a page opened with the link at `at`. */
  touch(id: string, at: Date): Promise<void>;
  /** Whether the project's widget is only for visitors with a working link.
   *  False for a project that never said, or doesn't exist. */
  required(projectId: string): Promise<boolean>;
  setRequired(projectId: string, required: boolean): Promise<void>;
}

/** Hit counts for rate limits, shared by every instance of the app that uses
 *  this store (`lib/rate-limit.ts`). Fixed windows: a key's window opens with
 *  its first hit after the last one ended, and lasts `windowMs`. */
export interface RateLimitStore {
  /** Counts `amount` hits (default 1) on `key` at `now`, in one atomic step, so
   *  hits arriving together are each counted. Returns the hits in the key's
   *  current window, these included, and when that window ends. May delete
   *  windows that ended before `now`. */
  hit(key: string, windowMs: number, now: Date, amount?: number): Promise<{ count: number; resetAt: Date }>;
}

/** Deleting reports past a deployment's retention period (lib/retention.ts).
 *  The store deletes rows only; the caller deletes each report's files first,
 *  so a run that stops halfway leaves rows that point at files, never files
 *  nothing points at. */
export interface RetentionStore {
  /** How many issues were created before `before`, across every project. */
  countExpired(before: Date): Promise<number>;
  /** Up to `limit` (a positive integer) issues created before `before`,
   *  across every project, in no promised order. */
  listExpired(before: Date, limit: number): Promise<IssueRecord[]>;
  /** Deletes these issues and what the store's other modules keep for them
   *  (activity, deliveries), as `projects.delete` does for a whole project.
   *  Ids that no longer exist are skipped. Returns how many were deleted. */
  deleteIssues(ids: readonly string[]): Promise<number>;
  /** How many webhook event ids (what `billing.applySubscriptionEvent` and
   *  `integrations.applyConnectionEvent` record to skip a resent event) were
   *  received before `before`. 0 for a store that records none. */
  countWebhookEvents(before: Date): Promise<number>;
  /** Deletes up to `limit` (a positive integer) of those ids, in no promised
   *  order. Returns how many were deleted. */
  deleteWebhookEvents(before: Date, limit: number): Promise<number>;
}

/** What every store implements: enough to receive reports and read them
 *  back. Files are not here; they go to `Storage`. */
interface CoreStore {
  readonly projects: ProjectStore;
  readonly issues: IssueStore;
}

/** A revocable guest share link for a single report. Only its SHA-256 token
 *  hash is kept. Revoking keeps the row; creating a new share link for an
 *  issue revokes any earlier active link for that issue. */
export interface IssueShareRecord {
  id: string;
  issueId: string;
  tokenHash: string;
  includeReporter: boolean;
  allowGuestComments: boolean;
  /** Who made it; null once their Account is gone. */
  createdBy: string | null;
  createdAt: Date;
  /** Null never expires. */
  expiresAt: Date | null;
  /** Null while active. */
  revokedAt: Date | null;
}

type NewIssueShare = Pick<IssueShareRecord, "issueId" | "tokenHash" | "includeReporter" | "createdBy" | "expiresAt"> & {
  allowGuestComments?: boolean;
};

/** One Team Owner's billing state as read alongside a guest share lookup. */
export interface ResolvedShareOwner {
  userId: string;
  email: string;
  subscription: SubscriptionRecord | null;
  trial: TrialRecord | null;
}

/** Everything needed to serve or deny a guest share request in one round-trip. */
interface ResolvedIssueShare {
  share: IssueShareRecord;
  issue: IssueRecord;
  project: ProjectRecord;
  owners: ResolvedShareOwner[];
}

/** Per-report guest share links. Whether a link still works is decided beside
 *  the stores (`lib/shares.ts`): a store only keeps the rows. Deleting an
 *  issue deletes its share links. */
interface ShareStore {
  /** Creates a share link for `input.issueId`, revoking any earlier unrevoked
   *  share for that issue at `now` so each report has at most one active link. */
  create(input: NewIssueShare, now: Date): Promise<IssueShareRecord>;
  /** The active (unrevoked) share for `issueId`, or null when none exists. */
  getForIssue(issueId: string): Promise<IssueShareRecord | null>;
  /** The share with this token hash, revoked or expired or not. */
  findByTokenHash(tokenHash: string): Promise<IssueShareRecord | null>;
  /** Resolves a share by token hash together with its issue, project, and Team
   *  Owners' billing rows in one round-trip. Null when no share, issue, or
   *  project exists. Optional so custom stores can omit it and fall back to
   *  separate reads. */
  resolveByTokenHash?(tokenHash: string): Promise<ResolvedIssueShare | null>;
  /** Updates `includeReporter`, `allowGuestComments`, and/or `expiresAt` on
   *  the active (unrevoked) share for `issueId`. Null when there is no active share. */
  updateForIssue(
    issueId: string,
    patch: { includeReporter?: boolean; allowGuestComments?: boolean; expiresAt?: Date | null },
  ): Promise<IssueShareRecord | null>;
  /** Marks the active share for `issueId` revoked at `at`. Null when there is
   *  no active share. */
  revokeForIssue(issueId: string, at: Date): Promise<IssueShareRecord | null>;
}

/** A normalized project-level tag governed by team admins. */
export interface ProjectTagRecord {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  description: string | null;
  createdAt: Date;
}

/** One discussion comment on an issue (root or 1-level reply). */
export interface IssueCommentRecord {
  id: string;
  issueId: string;
  authorId: string | null;
  guestName: string | null;
  guestEmail: string | null;
  parentCommentId: string | null;
  visibility: CommentVisibility;
  body: string;
  mentionedUserIds: string[];
  resolvedAt: Date | null;
  resolvedBy: string | null;
  externalProvider: IntegrationProvider | null;
  externalDestinationId: string | null;
  externalCommentId: string | null;
  externalAuthorName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Per-destination outbound sync state for a public comment. */
export interface CommentSyncRecord {
  commentId: string;
  destinationId: string;
  provider: IntegrationProvider;
  status: CommentSyncStatus;
  error: string | null;
  errorCode: CommentSyncErrorCode | null;
  attempts: number;
  updatedAt: Date;
}

/** A named personal or team saved report filter view. */
export interface SavedViewRecord {
  id: string;
  projectId: string | null;
  teamId: string | null;
  createdBy: string;
  name: string;
  visibility: SavedViewVisibility;
  pinned: boolean;
  filters: SavedViewFilters;
  createdAt: Date;
  updatedAt: Date;
}

/** Normalized project tags, issue tag links, and one-level threaded comments
 *  with @mentions. */
interface CollaborationStore {
  /** Alphabetical by name. */
  listTags(projectId: string): Promise<ProjectTagRecord[]>;
  /** Throws when (projectId, slug) already exists. */
  createTag(input: {
    projectId: string;
    name: string;
    slug: string;
    description: string | null;
  }): Promise<ProjectTagRecord>;
  /** Null when the project has no tag with this id. Throws on slug conflict. */
  updateTag(
    projectId: string,
    tagId: string,
    patch: { name?: string; slug?: string; description?: string | null },
  ): Promise<ProjectTagRecord | null>;
  /** Deletes the tag and its issue_tags links. */
  deleteTag(projectId: string, tagId: string): Promise<boolean>;
  /** Batch-fetch tags for a list of issues (no N+1). */
  tagsForIssues(issueIds: readonly string[]): Promise<Map<string, ProjectTagRecord[]>>;
  /** Atomically replaces an issue's tags and logs a `tags` activity event if changed. */
  setIssueTags(
    issueId: string,
    tagIds: readonly string[],
    actorId: string | null,
    opts?: { ruleName?: string | null },
  ): Promise<ProjectTagRecord[]>;
  /** Atomically replaces tags across multiple issues and logs `tags` events for each issue that changed. */
  bulkSetIssueTags(issueIds: readonly string[], tagIds: readonly string[], actorId: string | null): Promise<void>;
  /** Atomically adds/removes tags across issues and logs `tags` events for each issue that changed. */
  bulkUpdateIssueTags(
    issueIds: readonly string[],
    change: { addTagIds?: readonly string[]; removeTagIds?: readonly string[] },
    actorId: string | null,
  ): Promise<void>;

  /** Oldest first, with each comment's mentionedUserIds. Optionally filtered by visibility at the query layer. */
  listComments(issueId: string, opts?: { visibility?: CommentVisibility }): Promise<IssueCommentRecord[]>;
  getComment(id: string): Promise<IssueCommentRecord | null>;
  /** Creates a root comment or 1-level reply. Throws if `parentCommentId` does
   *  not reference a root comment on the same issue. Replies inherit the parent's visibility. */
  createComment(input: {
    issueId: string;
    authorId: string | null;
    guestName?: string | null;
    guestEmail?: string | null;
    parentCommentId: string | null;
    visibility?: CommentVisibility;
    body: string;
    mentionedUserIds: readonly string[];
  }): Promise<IssueCommentRecord>;
  /** Atomically inserts an inbound tracker comment as a root comment and records
   *  its `(provider, destinationId, externalCommentId)` link. Returns null when
   *  that external comment ID has already been recorded for this destination
   *  (replay, outbound echo, or tombstone from a deleted comment). */
  createSyncedComment(input: {
    issueId: string;
    body: string;
    provider: IntegrationProvider;
    destinationId: string;
    externalCommentId: string;
    externalAuthorName: string;
  }): Promise<IssueCommentRecord | null>;
  /** Records an outbound `(provider, destinationId, externalCommentId)` mapping
   *  for a Tellfix comment so its inbound webhook is recognized as an echo.
   *  Returns false if already recorded. */
  recordExternalCommentLink(input: {
    commentId: string;
    provider: IntegrationProvider;
    destinationId: string;
    externalCommentId: string;
  }): Promise<boolean>;
  /** True when `(provider, destinationId, externalCommentId)` is already recorded. */
  hasExternalComment(provider: IntegrationProvider, destinationId: string, externalCommentId: string): Promise<boolean>;
  /** Atomically takes the right to post a comment to a destination, marking it
   *  `pending` and counting the attempt. False when it must not be posted:
   *  already synced, already linked to a comment there (which marks it
   *  `synced`), or `pending` since `staleBefore` or later, so another push has it. */
  claimCommentSync(input: {
    commentId: string;
    destinationId: string;
    provider: IntegrationProvider;
    staleBefore: Date;
  }): Promise<boolean>;
  /** Records how a claimed sync ended. Does nothing when the comment or the
   *  destination was deleted meanwhile. */
  finishCommentSync(input: {
    commentId: string;
    destinationId: string;
    status: Exclude<CommentSyncStatus, "pending">;
    error: string | null;
    errorCode?: CommentSyncErrorCode | null;
  }): Promise<void>;
  /** Batch-fetch outbound sync states for a list of comment IDs (no N+1). */
  listCommentSyncs(commentIds: readonly string[]): Promise<Map<string, CommentSyncRecord[]>>;
  /** Updates body, updatedAt, and replaces comment mentions. Null when missing. */
  updateComment(id: string, body: string, mentionedUserIds: readonly string[]): Promise<IssueCommentRecord | null>;
  /** Deletes a comment, its replies (if root), and their mentions. */
  deleteComment(id: string): Promise<boolean>;
  /** Sets or clears resolvedAt/resolvedBy on a root comment. Throws on a reply. Null when missing. */
  setCommentResolved(id: string, resolved: boolean, actorId: string | null): Promise<IssueCommentRecord | null>;
  /** Batch-fetch count of unresolved root threads for a list of issues. */
  unresolvedThreadCounts(issueIds: readonly string[]): Promise<Map<string, number>>;

  /** Lists saved views visible to `userId` in a project scope or All-projects scope (`projectId: null`). */
  listSavedViews(scope: {
    projectId: string | null;
    userId: string;
    teamIds?: readonly string[];
  }): Promise<SavedViewRecord[]>;
  getSavedView(id: string): Promise<SavedViewRecord | null>;
  /** Counts saved views in a scope for enforcing the per-scope cap. */
  countSavedViews(scope: { projectId: string | null; userId: string; teamId: string | null }): Promise<number>;
  createSavedView(input: {
    projectId: string | null;
    teamId: string | null;
    createdBy: string;
    name: string;
    visibility: SavedViewVisibility;
    pinned: boolean;
    filters: SavedViewFilters;
  }): Promise<SavedViewRecord>;
  updateSavedView(
    id: string,
    patch: {
      name?: string;
      visibility?: SavedViewVisibility;
      teamId?: string | null;
      pinned?: boolean;
      filters?: SavedViewFilters;
    },
  ): Promise<SavedViewRecord | null>;
  deleteSavedView(id: string): Promise<boolean>;
}

/** The parts a store may leave out. Each is all or nothing, and the backend
 *  serves only what the store has: no `features`, no feature routes. */
export interface StoreModules {
  readonly auth: AuthStore;
  readonly teams: TeamStore;
  readonly triage: TriageStore;
  readonly collaboration: CollaborationStore;
  readonly features: FeatureStore;
  readonly integrations: IntegrationStore;
  readonly billing: BillingStore;
  readonly waitlist: WaitlistStore;
  readonly tokens: TokenStore;
  readonly shopify: ShopifyStore;
  readonly reviewLinks: ReviewLinkStore;
  readonly shares: ShareStore;
  readonly rateLimits: RateLimitStore;
  readonly retention: RetentionStore;
}

export type StoreModule = keyof StoreModules;

/** Any store: the core, plus whichever modules it has. */
export type Store = CoreStore & Partial<StoreModules>;

/** A store with these modules, such as `StoreWith<"auth" | "teams">`. */
export type StoreWith<M extends StoreModule> = Store & Pick<StoreModules, M>;

/** A store with every module, as Postgres and Convex are. */
export type FullStore = CoreStore & StoreModules;
