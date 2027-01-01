import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import {
  apiTokenKind,
  billingPeriod,
  commentSyncErrorCode,
  commentSyncStatus,
  connectionAuth,
  connectionStatus,
  deliveryStatus,
  destinationConfig,
  deviceGrantStatus,
  emailCaptureMode,
  inviteRole,
  issueEventKind,
  featureFields,
  issueFields,
  nullable,
  planId,
  provider,
  subscriptionStatus,
  teamRole,
  triageRuleActions,
  triageRuleCondition,
  triageRuleDelivery,
  waitlistEmailStatus,
  webhookAutoPause,
  widgetFormField,
  widgetLauncherStyle,
  widgetTargeting,
} from "./validators.ts";

const statusCounts = v.object({
  new: v.number(),
  open: v.number(),
  in_progress: v.number(),
  resolved: v.number(),
  closed: v.number(),
});

// The Convex store's tables: the same data as the Postgres schema in
// src/db/schema/. Foreign-key cascades that Postgres does for free are done by
// hand in the mutations that delete.
export default defineSchema({
  // Auth.js: users (our Accounts), OAuth links and magic-link tokens.
  users: defineTable({
    id: v.string(),
    email: v.string(),
    name: v.optional(nullable(v.string())),
    firstName: v.optional(nullable(v.string())),
    lastName: v.optional(nullable(v.string())),
    emailVerified: nullable(v.number()),
    image: v.optional(nullable(v.string())),
  })
    .index("with_id", ["id"])
    .index("by_email", ["email"]),

  authAccounts: defineTable({
    userId: v.string(),
    type: v.string(),
    provider: v.string(),
    providerAccountId: v.string(),
    refresh_token: v.optional(v.string()),
    access_token: v.optional(v.string()),
    expires_at: v.optional(v.number()),
    token_type: v.optional(v.string()),
    scope: v.optional(v.string()),
    id_token: v.optional(v.string()),
    session_state: v.optional(v.string()),
  }).index("by_provider_account", ["provider", "providerAccountId"]),

  verificationTokens: defineTable({
    identifier: v.string(),
    token: v.string(),
    expires: v.number(),
  }).index("by_identifier_token", ["identifier", "token"]),

  // When each email last attempted a sign-in code (src/auth/code-attempts.ts).
  signInAttempts: defineTable({
    identifier: v.string(),
    attemptedAt: v.array(v.number()),
  }).index("by_identifier", ["identifier"]),

  // A Team owns projects and connections; people reach them as its members.
  teams: defineTable({
    id: v.string(),
    name: v.string(),
    createdAt: v.number(),
  }).index("with_id", ["id"]),

  teamMembers: defineTable({
    teamId: v.string(),
    userId: v.string(),
    role: teamRole,
    createdAt: v.number(),
  })
    .index("by_team_user", ["teamId", "userId"])
    .index("by_user", ["userId"]),

  // Invites not yet accepted; accepting deletes one. One per (team, email).
  teamInvites: defineTable({
    id: v.string(),
    teamId: v.string(),
    email: v.string(),
    role: inviteRole,
    invitedBy: nullable(v.string()),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_team_email", ["teamId", "email"])
    .index("by_email", ["email"]),

  // Shareable, revocable team invite links. Only the SHA-256 token hash is stored.
  teamInviteLinks: defineTable({
    id: v.string(),
    teamId: v.string(),
    tokenHash: v.string(),
    role: inviteRole,
    createdBy: nullable(v.string()),
    expiresAt: nullable(v.number()),
    maxUses: nullable(v.number()),
    useCount: v.number(),
    revokedAt: nullable(v.number()),
    createdAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_team", ["teamId"])
    .index("by_token_hash", ["tokenHash"]),

  // `ownerId` is how projects and connections were owned before Teams, and
  // `teamId` is optional only so a deployment holding such rows still
  // validates: migrations:teams moves them over. The store refuses a row
  // without a teamId.
  projects: defineTable({
    id: v.string(),
    teamId: v.optional(v.string()),
    ownerId: v.optional(v.string()),
    name: v.string(),
    key: v.string(),
    allowedOrigins: v.array(v.string()),
    // Absent on projects from before app projects: any app.
    allowedApps: v.optional(v.array(v.string())),
    // Client-side widget visibility rules (URL paths, devices, user segments).
    widgetTargeting: v.optional(nullable(widgetTargeting)),
    // The Sentry organization's slug; absent or null when unset.
    sentryOrg: v.optional(v.union(v.string(), v.null())),
    // The project's own OpenAI key, sealed by the backend, for duplicate
    // detection. Absent or null without one.
    aiKey: v.optional(nullable(v.string())),
    emailCapture: v.optional(emailCaptureMode),
    nameCapture: v.optional(v.boolean()),
    widgetFormFields: v.optional(v.array(widgetFormField)),
    widgetBrand: v.optional(nullable(v.string())),
    widgetLocale: v.optional(
      v.union(
        v.literal("auto"),
        v.literal("en"),
        v.literal("es"),
        v.literal("fr"),
        v.literal("de"),
        v.literal("pt"),
        v.literal("ja"),
        v.literal("nl"),
        v.literal("it"),
      ),
    ),
    widgetCopy: v.optional(
      v.object({
        panelTitle: v.optional(v.string()),
        screenshotLabel: v.optional(v.string()),
        submitLabel: v.optional(v.string()),
        confirmationMessage: v.optional(v.string()),
      }),
    ),
    widgetColor: v.optional(nullable(v.string())),
    widgetLauncherStyle: v.optional(widgetLauncherStyle),
    widgetLauncherLabel: v.optional(nullable(v.string())),
    widgetLogoKey: v.optional(nullable(v.string())),
    sendReceiptEmail: v.optional(v.boolean()),
    sendResolutionEmail: v.optional(v.boolean()),
    replyToEmail: v.optional(nullable(v.string())),
    showFixedNotice: v.optional(v.boolean()),
    resolutionMessage: v.optional(nullable(v.string())),
    teamAlertEmails: v.optional(v.array(v.string())),
    portalEnabled: v.optional(v.boolean()),
    portalSlug: v.optional(nullable(v.string())),
    portalShowDeclined: v.optional(v.boolean()),
    portalAllowSubmissions: v.optional(v.boolean()),
    portalAllowComments: v.optional(v.boolean()),
    // The latest widget access pings (POST /ingest/access) let in and turned
    // away by allowedOrigins (lib/install-status.ts). Absent before the first.
    installOkOrigin: v.optional(nullable(v.string())),
    installOkAt: v.optional(nullable(v.number())),
    installBlockedOrigin: v.optional(nullable(v.string())),
    installBlockedAt: v.optional(nullable(v.number())),
    createdAt: v.number(),
    // Kept up to date by issues.create and project deletion, so listing
    // projects never reads every issue.
    issueCount: v.number(),
    // Missing before migrations:issueIndex. A non-null cursor means the
    // counters and search entries are still being built.
    issueIndex: v.optional(
      v.object({
        bug: statusCounts,
        feature: statusCounts,
        oldest: v.optional(nullable(v.number())),
        cursor: nullable(v.string()),
      }),
    ),
    // Missing before migrations:usageBuckets. A non-null cursor means daily
    // usage buckets are still being backfilled for issues before `cutoff`.
    usageIndex: v.optional(
      v.object({
        cursor: nullable(v.string()),
        cutoff: v.number(),
      }),
    ),
    // How many of those are feature requests, kept the same way. Absent on
    // projects from before features: none of their issues were.
    featureRequestCount: v.optional(v.number()),
    // The widget shows only to visitors with a working review link. Absent on
    // projects that never said: false.
    reviewLinksOnly: v.optional(v.boolean()),
  })
    .index("with_id", ["id"])
    .index("by_key", ["key"])
    .index("by_team", ["teamId"])
    .index("by_portal_slug", ["portalSlug"]),

  issues: defineTable(issueFields)
    .index("with_id", ["id"])
    .index("by_project", ["projectId"])
    // a project's issues newest first, read a page at a time; the id
    // settles a tie, as in every store
    .index("by_project_created", ["projectId", "createdAt", "id"])
    .index("by_project_feature_created", ["projectId", "featureId", "createdAt", "id"])
    .index("by_project_duplicate_created", ["projectId", "duplicateOf", "createdAt", "id"])
    // an imported issue by where it came from: one per (source, id)
    .index("by_project_import", ["projectId", "importSource", "importId"])
    .index("by_feature", ["featureId"])
    .index("by_duplicate_of", ["duplicateOf"])
    .index("by_assignee", ["assigneeId"]),

  // Kept separate so even a near-limit report can be indexed. One row per
  // indexed issue, also the marker for concurrent writes during backfill.
  issueSearch: defineTable({
    issue: v.id("issues"),
    projectId: v.string(),
    createdAt: v.number(),
    id: v.string(),
    terms: v.string(),
  })
    .index("by_issue", ["issue"])
    .searchIndex("by_terms", { searchField: "terms", filterFields: ["projectId"] }),

  // An upload's Idempotency-Key and the issue it made (src/store/types.ts,
  // IssueStore.create). Removed with the project (projects.remove).
  ingestKeys: defineTable({
    projectId: v.string(),
    key: v.string(),
    issueId: v.string(),
    createdAt: v.number(),
  })
    .index("by_project_key", ["projectId", "key"])
    .index("by_issue", ["issueId"]),

  features: defineTable(featureFields).index("with_id", ["id"]).index("by_project", ["projectId"]),

  featureVotes: defineTable({
    id: v.string(),
    featureId: v.string(),
    projectId: v.string(),
    voterHash: v.string(),
    voterEmail: nullable(v.string()),
    shippedEmailSentAt: v.optional(nullable(v.number())),
    createdAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_feature", ["featureId"])
    .index("by_feature_voter", ["featureId", "voterHash"])
    .index("by_feature_email", ["featureId", "voterEmail"])
    .index("by_project", ["projectId"]),

  featureComments: defineTable({
    id: v.string(),
    featureId: v.string(),
    projectId: v.string(),
    authorId: nullable(v.string()),
    guestName: nullable(v.string()),
    guestEmail: nullable(v.string()),
    parentCommentId: nullable(v.string()),
    body: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_feature", ["featureId", "createdAt"])
    .index("by_parent", ["parentCommentId"])
    .index("by_project", ["projectId"]),

  // Append-only triage log; removed with its issue (projects.remove).
  issueEvents: defineTable({
    id: v.string(),
    issueId: v.string(),
    actorId: nullable(v.string()),
    kind: issueEventKind,
    from: nullable(v.string()),
    to: nullable(v.string()),
    ruleName: v.optional(nullable(v.string())),
    createdAt: v.number(),
  }).index("by_issue", ["issueId", "createdAt"]),

  // Ordered per-project triage automation rules; removed with their project.
  triageRules: defineTable({
    id: v.string(),
    projectId: v.string(),
    name: v.string(),
    enabled: v.boolean(),
    position: v.number(),
    conditions: v.array(triageRuleCondition),
    actions: triageRuleActions,
    delivery: triageRuleDelivery,
    stopOnMatch: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_project", ["projectId", "position", "createdAt"]),

  // Normalized project-level tags governed by team admins.
  projectTags: defineTable({
    id: v.string(),
    projectId: v.string(),
    name: v.string(),
    slug: v.string(),
    description: nullable(v.string()),
    createdAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_project", ["projectId"])
    .index("by_project_slug", ["projectId", "slug"]),

  // Join table linking issues to normalized project tags.
  issueTags: defineTable({
    issueId: v.string(),
    tagId: v.string(),
    createdAt: v.number(),
  })
    .index("by_issue", ["issueId"])
    .index("by_tag", ["tagId"])
    .index("by_issue_tag", ["issueId", "tagId"]),

  // One-level threaded internal discussions on issues.
  issueComments: defineTable({
    id: v.string(),
    issueId: v.string(),
    // Scopes the unresolved-thread lookup to the project.
    projectId: v.string(),
    authorId: nullable(v.string()),
    guestName: v.optional(nullable(v.string())),
    guestEmail: v.optional(nullable(v.string())),
    parentCommentId: nullable(v.string()),
    visibility: v.optional(v.union(v.literal("internal"), v.literal("public"))),
    body: v.string(),
    resolvedAt: nullable(v.number()),
    resolvedBy: nullable(v.string()),
    externalProvider: v.optional(nullable(provider)),
    externalDestinationId: v.optional(nullable(v.string())),
    externalCommentId: v.optional(nullable(v.string())),
    externalAuthorName: v.optional(nullable(v.string())),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_issue", ["issueId", "createdAt"])
    .index("by_issue_open", ["issueId", "parentCommentId", "resolvedAt"])
    .index("by_parent", ["parentCommentId"])
    .index("by_project_open_issue", ["projectId", "parentCommentId", "resolvedAt", "issueId"]),

  // Deduplication and mapping between Tellfix comments and external tracker comments.
  issueCommentLinks: defineTable({
    commentId: nullable(v.string()),
    provider,
    destinationId: v.string(),
    externalCommentId: v.string(),
    createdAt: v.number(),
  })
    .index("by_provider_dest_external_id", ["provider", "destinationId", "externalCommentId"])
    .index("by_comment", ["commentId"])
    .index("by_destination", ["destinationId"]),

  // Per-destination outbound sync status for public Tellfix comments.
  issueCommentSyncs: defineTable({
    commentId: v.string(),
    destinationId: v.string(),
    provider,
    status: commentSyncStatus,
    error: nullable(v.string()),
    errorCode: nullable(commentSyncErrorCode),
    attempts: v.number(),
    updatedAt: v.number(),
  })
    .index("by_comment", ["commentId"])
    .index("by_comment_dest", ["commentId", "destinationId"])
    .index("by_destination", ["destinationId"]),

  // Teammates @mentioned in comments.
  commentMentions: defineTable({
    commentId: v.string(),
    mentionedUserId: v.string(),
    createdAt: v.number(),
  }).index("by_comment", ["commentId"]),

  connections: defineTable({
    id: v.string(),
    teamId: v.optional(v.string()),
    ownerId: v.optional(v.string()),
    provider,
    externalId: v.string(),
    label: v.string(),
    // Optional: connections from before Azure DevOps lack them, and read as
    // an active GitHub App install with no credentials (src/store/convex.ts).
    auth: v.optional(connectionAuth),
    status: v.optional(connectionStatus),
    credentials: v.optional(nullable(v.string())),
    createdAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_team", ["teamId"])
    .index("by_team_provider_external", ["teamId", "provider", "externalId"])
    .index("by_provider_external", ["provider", "externalId"]),

  destinations: defineTable({
    id: v.string(),
    projectId: v.string(),
    connectionId: v.string(),
    provider,
    config: destinationConfig,
    enabled: v.boolean(),
    // A webhook's run of reports that failed for good, the automatic pause it
    // led to, and when the Team's admins were last emailed about it
    // (src/store/webhook-health.ts). Optional: destinations from before them
    // have none, and read as 0 and null.
    failureStreak: v.optional(v.number()),
    autoPaused: v.optional(nullable(webhookAutoPause)),
    failureAlertAt: v.optional(nullable(v.number())),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_project_provider", ["projectId", "provider"])
    .index("by_connection", ["connectionId"]),

  deliveries: defineTable({
    id: v.string(),
    issueId: v.string(),
    destinationId: nullable(v.string()),
    provider,
    status: deliveryStatus,
    externalId: nullable(v.string()),
    externalUrl: nullable(v.string()),
    error: nullable(v.string()),
    attempts: v.number(),
    // The retry schedule (src/store/delivery-rules.ts). Optional: deliveries
    // from before it have neither, and read as not scheduled.
    nextAttemptAt: v.optional(nullable(v.number())),
    autoAttempts: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_issue_destination", ["issueId", "destinationId"])
    .index("by_status_next_attempt", ["status", "nextAttemptAt"])
    .index("by_destination", ["destinationId"])
    .index("by_provider_url", ["provider", "externalUrl"])
    .index("by_provider_external_id", ["provider", "externalId"]),

  subscriptions: defineTable({
    id: v.string(),
    userId: v.string(),
    dodoSubscriptionId: v.string(),
    dodoCustomerId: v.string(),
    dodoProductId: v.string(),
    plan: planId,
    period: billingPeriod,
    status: subscriptionStatus,
    currentPeriodEnd: nullable(v.number()),
    lastEventAt: nullable(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_dodo_id", ["dodoSubscriptionId"]),

  // One per email address (lowercased), so signing up again with the same
  // address doesn't start a second trial. `userId` is who started it.
  trials: defineTable({
    id: v.string(),
    email: v.string(),
    userId: nullable(v.string()),
    startedAt: v.number(),
    endsAt: v.number(),
    transcriptionsUsed: v.number(),
  }).index("by_email", ["email"]),

  billingSettings: defineTable({
    userId: v.string(),
    spendCapCents: nullable(v.number()),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  usageAlerts: defineTable({
    userId: v.string(),
    periodStart: v.number(),
    threshold: v.number(),
    sentAt: v.number(),
  }).index("by_user_period_threshold", ["userId", "periodStart", "threshold"]),

  // Daily billable issue counts per project (UTC midnight buckets), maintained
  // by issues.create / issues.removeMany and backfilled by migrations:usageBuckets.
  usageBuckets: defineTable({
    projectId: v.string(),
    dayStart: v.number(),
    count: v.number(),
  }).index("by_project_day", ["projectId", "dayStart"]),

  webhookEvents: defineTable({
    id: v.string(),
    type: v.string(),
    receivedAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_received", ["receivedAt"]),

  waitlistSignups: defineTable({
    id: v.string(),
    email: v.string(),
    source: v.string(),
    emailStatus: waitlistEmailStatus,
    emailError: nullable(v.string()),
    createdAt: v.number(),
  })
    .index("with_id", ["id"])
    .index("by_email", ["email"]),

  // Rate-limit hit counts (src/lib/rate-limit.ts): one row per key, its
  // window ending at resetAt. Ended rows are deleted a few at a time.
  rateLimits: defineTable({
    key: v.string(),
    count: v.number(),
    resetAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_reset_at", ["resetAt"]),

  // API tokens (only their SHA-256) and the CLI logins that mint them.
  apiTokens: defineTable({
    id: v.string(),
    userId: v.string(),
    kind: apiTokenKind,
    name: v.string(),
    tokenHash: v.string(),
    createdAt: v.number(),
    lastUsedAt: nullable(v.number()),
    expiresAt: nullable(v.number()),
  })
    .index("with_id", ["id"])
    .index("by_hash", ["tokenHash"])
    .index("by_user", ["userId"]),

  reviewLinks: defineTable({
    id: v.string(),
    projectId: v.string(),
    name: v.string(),
    email: nullable(v.string()),
    tokenHash: v.string(),
    createdBy: nullable(v.string()),
    createdAt: v.number(),
    expiresAt: nullable(v.number()),
    revokedAt: nullable(v.number()),
    lastUsedAt: nullable(v.number()),
  })
    .index("with_id", ["id"])
    .index("by_hash", ["tokenHash"])
    .index("by_project", ["projectId"]),

  issueShares: defineTable({
    id: v.string(),
    issueId: v.string(),
    tokenHash: v.string(),
    includeReporter: v.boolean(),
    allowGuestComments: v.optional(v.boolean()),
    createdBy: nullable(v.string()),
    createdAt: v.number(),
    expiresAt: nullable(v.number()),
    revokedAt: nullable(v.number()),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_issue", ["issueId"]),

  deviceGrants: defineTable({
    id: v.string(),
    deviceCodeHash: v.string(),
    userCode: v.string(),
    clientName: v.string(),
    ip: nullable(v.string()),
    status: deviceGrantStatus,
    userId: nullable(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
    lastPolledAt: nullable(v.number()),
  })
    .index("by_device_code", ["deviceCodeHash"])
    .index("by_user_code", ["userCode"])
    .index("by_expiry", ["expiresAt"]),

  // Shopify stores that installed the app (src/routes/shopify.ts).
  shopifyShops: defineTable({
    shop: v.string(),
    credentials: nullable(v.string()),
    scopes: v.string(),
    tokenHash: nullable(v.string()),
    projectId: nullable(v.string()),
    installedAt: v.number(),
    uninstalledAt: nullable(v.number()),
  })
    .index("by_shop", ["shop"])
    .index("by_project", ["projectId"]),

  // Storage keys (the same "<project>/<issue>/<file>" scheme as every driver)
  // mapped to Convex file storage.
  files: defineTable({
    key: v.string(),
    storageId: v.id("_storage"),
  }).index("by_key", ["key"]),

  // Reporters who clicked a one-click unsubscribe link for a project.
  emailUnsubscribes: defineTable({
    projectId: v.string(),
    email: v.string(),
    createdAt: v.number(),
  }).index("by_project_email", ["projectId", "email"]),

  // Named personal and team saved report filter views.
  savedViews: defineTable({
    id: v.string(),
    projectId: nullable(v.string()),
    teamId: nullable(v.string()),
    createdBy: v.string(),
    name: v.string(),
    visibility: v.union(v.literal("personal"), v.literal("team")),
    pinned: v.boolean(),
    filters: v.any(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("with_id", ["id"])
    // projectId is null for every All-projects view of the deployment, so those
    // are always read by their creator or team too.
    .index("by_project_creator", ["projectId", "createdBy"])
    .index("by_project_team", ["projectId", "teamId"]),
});
