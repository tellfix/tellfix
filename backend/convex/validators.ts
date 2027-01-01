import { v, type Infer, type Validator } from "convex/values";

// Validators for the shapes Tellfix stores, mirroring @tellfix/shared.
// Kept in one place so tables and function arguments agree. A field added to
// the shared report types or to the Postgres schema belongs here too:
// src/db/convex-parity.test.ts fails until it is.

export const nullable = <T extends Parameters<typeof v.union>[0]>(value: T) => v.union(value, v.null());

export const widgetTargetingDevice = v.union(v.literal("desktop"), v.literal("tablet"), v.literal("mobile"));

export const widgetTargetingSegmentOperator = v.union(
  v.literal("equals"),
  v.literal("not_equals"),
  v.literal("contains"),
);

export const widgetTargeting = v.object({
  includePaths: v.optional(v.array(v.string())),
  excludePaths: v.optional(v.array(v.string())),
  devices: v.optional(v.array(widgetTargetingDevice)),
  segments: v.optional(
    v.array(
      v.object({
        field: v.string(),
        operator: widgetTargetingSegmentOperator,
        value: v.string(),
      }),
    ),
  ),
});

export const widgetLauncherStyle = v.union(v.literal("circle"), v.literal("pill"), v.literal("tab"));

export const componentInfo = v.object({
  stack: v.array(v.string()),
  source: v.optional(v.object({ file: v.string(), line: v.number(), column: v.optional(v.number()) })),
});

export const region = v.object({
  x: v.number(),
  y: v.number(),
  width: v.number(),
  height: v.number(),
  selector: v.optional(v.string()),
  component: v.optional(componentInfo),
});

export const consoleEntry = v.object({
  at: v.number(),
  level: v.union(v.literal("error"), v.literal("warn"), v.literal("info"), v.literal("log"), v.literal("debug")),
  text: v.string(),
  repeats: v.optional(v.number()),
});

export const requestEntry = v.object({
  at: v.number(),
  method: v.string(),
  url: v.string(),
  status: v.optional(v.number()),
  ms: v.optional(v.number()),
  failed: v.optional(v.union(v.literal("network"), v.literal("aborted"), v.literal("timeout"))),
  requestHeaders: v.optional(v.record(v.string(), v.string())),
  responseHeaders: v.optional(v.record(v.string(), v.string())),
  requestBody: v.optional(v.string()),
  responseBody: v.optional(v.string()),
});

export const slowInteraction = v.object({
  at: v.number(),
  type: v.union(v.literal("click"), v.literal("keypress")),
  target: v.optional(v.string()),
  ms: v.number(),
});

export const actionEntry = v.object({
  at: v.number(),
  type: v.union(v.literal("click"), v.literal("input"), v.literal("navigate")),
  target: v.optional(v.string()),
  label: v.optional(v.string()),
  url: v.optional(v.string()),
  repeats: v.optional(v.number()),
});

export const capturedMetadata = v.object({
  url: v.string(),
  title: v.string(),
  viewport: v.object({ width: v.number(), height: v.number() }),
  devicePixelRatio: v.number(),
  userAgent: v.string(),
  language: v.string(),
  timezone: v.string(),
  selector: v.optional(v.string()),
  component: v.optional(componentInfo),
  consoleErrors: v.array(v.string()),
  console: v.optional(v.array(consoleEntry)),
  requests: v.optional(v.array(requestEntry)),
  actions: v.optional(v.array(actionEntry)),
  slowInteractions: v.optional(v.array(slowInteraction)),
  identity: v.optional(
    v.object({
      id: v.optional(v.string()),
      email: v.optional(v.string()),
      name: v.optional(v.string()),
      phone: v.optional(v.string()),
    }),
  ),
  fields: v.optional(
    v.array(
      v.object({
        label: v.string(),
        value: v.string(),
        type: v.optional(
          v.union(v.literal("text"), v.literal("email"), v.literal("phone"), v.literal("url"), v.literal("id")),
        ),
        highlight: v.optional(v.boolean()),
      }),
    ),
  ),
  // Set by the backend, never taken from a client: a report sent from the
  // browser extension, and the review link a report came through.
  source: v.optional(v.literal("extension")),
  platform: v.optional(v.union(v.literal("web"), v.literal("ios"), v.literal("android"))),
  app: v.optional(v.object({ id: v.string(), name: v.optional(v.string()), version: v.string(), build: v.string() })),
  device: v.optional(
    v.object({
      model: v.string(),
      manufacturer: v.optional(v.string()),
      osName: v.string(),
      osVersion: v.string(),
      orientation: v.optional(v.union(v.literal("portrait"), v.literal("landscape"))),
      network: v.optional(
        v.union(
          v.literal("wifi"),
          v.literal("cellular"),
          v.literal("ethernet"),
          v.literal("offline"),
          v.literal("unknown"),
        ),
      ),
    }),
  ),
  sdk: v.optional(v.object({ name: v.string(), version: v.string() })),
  reviewLink: v.optional(v.object({ id: v.string(), name: v.string() })),
  comment: v.optional(v.object({ quote: v.optional(v.string()), element: v.optional(v.string()) })),
  forAgent: v.optional(v.boolean()),
  sentry: v.optional(
    v.object({
      eventId: v.optional(v.string()),
      replayId: v.optional(v.string()),
      traceId: v.optional(v.string()),
      orgId: v.optional(v.string()),
      projectId: v.optional(v.string()),
      host: v.optional(v.string()),
    }),
  ),
});

export const issueStatus = v.union(
  v.literal("new"),
  v.literal("open"),
  v.literal("in_progress"),
  v.literal("resolved"),
  v.literal("closed"),
);
export const emailCaptureMode = v.union(v.literal("off"), v.literal("optional"), v.literal("required"));

export const widgetFormField = v.object({
  id: v.string(),
  label: v.string(),
  type: v.union(v.literal("select"), v.literal("text"), v.literal("textarea"), v.literal("checkbox")),
  placeholder: v.optional(v.string()),
  options: v.optional(v.array(v.string())),
  required: v.boolean(),
  appliesTo: v.union(v.literal("bug"), v.literal("feature"), v.literal("both")),
});
export const issuePriority = v.union(
  v.literal("none"),
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
  v.literal("urgent"),
);
export const triageRulePriority = v.union(
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
  v.literal("urgent"),
);
export const reportPlatform = v.union(v.literal("web"), v.literal("ios"), v.literal("android"));
export const triageRuleCondition = v.union(
  v.object({
    field: v.literal("kind"),
    operator: v.union(v.literal("is"), v.literal("is_not")),
    value: v.union(v.literal("bug"), v.literal("feature")),
  }),
  v.object({
    field: v.literal("url"),
    operator: v.union(v.literal("contains"), v.literal("starts_with"), v.literal("equals")),
    value: v.string(),
  }),
  v.object({
    field: v.literal("platform"),
    operator: v.union(v.literal("is"), v.literal("is_not")),
    value: reportPlatform,
  }),
  v.object({
    field: v.literal("custom_field"),
    label: v.string(),
    operator: v.union(v.literal("equals"), v.literal("contains")),
    value: v.string(),
  }),
  v.object({
    field: v.literal("reporter_email"),
    operator: v.union(v.literal("domain_is"), v.literal("contains")),
    value: v.string(),
  }),
  v.object({
    field: v.literal("console_errors"),
    operator: v.union(v.literal("present"), v.literal("absent")),
  }),
);
export const triageRuleActions = v.object({
  assigneeId: v.optional(nullable(v.string())),
  priority: v.optional(nullable(triageRulePriority)),
  tagIds: v.optional(v.array(v.string())),
});
export const triageRuleDelivery = v.union(
  v.object({ mode: v.literal("default") }),
  v.object({ mode: v.literal("suppress") }),
  v.object({ mode: v.literal("only"), destinationIds: v.array(v.string()) }),
);
export const issueCloseReason = v.union(
  v.literal("wont_fix"),
  v.literal("duplicate"),
  v.literal("not_reproducible"),
  v.literal("spam"),
);
export const issueEventKind = v.union(
  v.literal("status"),
  v.literal("priority"),
  v.literal("close_reason"),
  v.literal("duplicate_of"),
  v.literal("assignee"),
  v.literal("tags"),
);

export const issueKind = v.union(v.literal("bug"), v.literal("feature"));
export const issueContentFilter = v.union(
  v.literal("replay"),
  v.literal("video"),
  v.literal("errors"),
  v.literal("crash"),
  v.literal("failed_delivery"),
);
export const importance = v.union(v.literal("nice"), v.literal("important"), v.literal("critical"));
export const featureStatus = v.union(
  v.literal("under_review"),
  v.literal("planned"),
  v.literal("in_progress"),
  v.literal("shipped"),
  v.literal("declined"),
);
export const transcriptStatus = v.union(v.literal("pending"), v.literal("done"), v.literal("failed"));
export const provider = v.union(
  v.literal("github"),
  v.literal("azure-devops"),
  v.literal("slack"),
  v.literal("linear"),
  v.literal("webhook"),
  v.literal("teams"),
  v.literal("discord"),
  v.literal("shortcut"),
  v.literal("gitlab"),
  v.literal("jira"),
  v.literal("clickup"),
  v.literal("trello"),
  v.literal("asana"),
  v.literal("notion"),
  v.literal("zendesk"),
  v.literal("intercom"),
  v.literal("monday"),
  v.literal("basecamp"),
  v.literal("wrike"),
  v.literal("teamwork"),
);
export const connectionAuth = v.union(v.literal("app"), v.literal("pat"), v.literal("oauth"), v.literal("secret"));
export const connectionStatus = v.union(v.literal("active"), v.literal("needs_reauth"));
export const deliveryStatus = v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"));

export const githubConfig = v.object({
  owner: v.string(),
  repo: v.string(),
  labels: v.array(v.string()),
  featureLabels: v.optional(v.array(v.string())),
  syncStatus: v.optional(v.boolean()),
  syncComments: v.optional(v.boolean()),
});
const named = v.object({ id: v.string(), name: v.string() });
const azureDevopsStateCategory = v.union(
  v.literal("Proposed"),
  v.literal("InProgress"),
  v.literal("Resolved"),
  v.literal("Completed"),
  v.literal("Removed"),
);
const azureDevopsWorkItem = v.object({
  type: v.string(),
  iteration: v.union(
    v.object({ kind: v.literal("backlog"), path: v.string() }),
    v.object({ kind: v.literal("current") }),
    v.object({ kind: v.literal("fixed"), path: v.string() }),
  ),
  tags: v.array(v.string()),
  priority: v.optional(v.number()),
  fields: v.array(v.object({ referenceName: v.string(), value: v.string() })),
  bodyField: v.string(),
  systemInfoField: v.optional(v.string()),
  doneState: v.optional(v.string()),
  reopenState: v.optional(v.string()),
  states: v.optional(v.array(v.object({ name: v.string(), category: azureDevopsStateCategory }))),
});
export const azureDevopsConfig = v.object({
  organization: v.string(),
  project: named,
  team: named,
  areaPath: v.string(),
  assignedTo: v.optional(v.string()),
  bug: azureDevopsWorkItem,
  feature: azureDevopsWorkItem,
  syncStatus: v.optional(v.boolean()),
  hook: v.optional(v.object({ id: v.optional(v.string()), secret: v.optional(v.string()) })),
});
const shortcutState = v.object({ id: v.number(), name: v.string() });
export const shortcutConfig = v.object({
  workflow: shortcutState,
  state: shortcutState,
  doneState: shortcutState,
  group: v.optional(named),
  labels: v.array(v.string()),
  syncStatus: v.optional(v.boolean()),
});
export const jiraIssue = v.object({
  issueType: named,
  labels: v.array(v.string()),
  priority: v.optional(named),
  fields: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      kind: v.union(v.literal("text"), v.literal("number"), v.literal("option"), v.literal("options")),
      value: v.string(),
    }),
  ),
  environment: v.boolean(),
});
export const jiraConfig = v.object({
  siteUrl: v.string(),
  project: v.object({ id: v.string(), key: v.string(), name: v.string() }),
  bug: jiraIssue,
  feature: jiraIssue,
  syncStatus: v.optional(v.boolean()),
  syncComments: v.optional(v.boolean()),
});
export const slackConfig = v.object({
  channel: named,
  featureChannel: v.optional(named),
  interactiveActions: v.optional(v.boolean()),
  threadUpdates: v.optional(v.boolean()),
});
const linearIssue = v.object({ labels: v.array(named), state: v.optional(named) });
export const linearConfig = v.object({
  team: v.object({ id: v.string(), name: v.string(), key: v.string() }),
  project: v.optional(named),
  bug: linearIssue,
  feature: linearIssue,
  syncStatus: v.optional(v.boolean()),
  syncComments: v.optional(v.boolean()),
});
export const gitlabConfig = v.object({
  project: v.object({ id: v.number(), pathWithNamespace: v.string() }),
  labels: v.array(v.string()),
  featureLabels: v.array(v.string()),
  confidential: v.optional(v.boolean()),
  syncStatus: v.optional(v.boolean()),
  hook: v.optional(v.object({ id: v.number() })),
});
export const webhookEventType = v.union(
  v.literal("issue.created"),
  v.literal("issue.status_changed"),
  v.literal("feature.status_changed"),
);
// Absent on webhooks saved before they had a choice: new reports only.
export const webhookConfig = v.object({ events: v.optional(v.array(webhookEventType)) });
export const clickupConfig = v.object({
  workspace: named,
  space: named,
  folder: v.optional(named),
  list: named,
  status: v.optional(v.string()),
  doneStatus: v.string(),
  tags: v.array(v.string()),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(v.object({ id: v.string(), secret: v.optional(v.string()) })),
});
export const trelloConfig = v.object({
  board: named,
  list: named,
  doneList: v.optional(named),
  labels: v.array(v.object({ id: v.string(), name: v.string(), color: v.optional(v.string()) })),
  syncStatus: v.optional(v.boolean()),
});
export const asanaConfig = v.object({
  workspace: named,
  project: named,
  section: v.optional(named),
  featureSection: v.optional(named),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(v.object({ id: v.string(), secret: v.optional(v.string()), key: v.optional(v.string()) })),
});
export const zendeskConfig = v.object({
  subdomain: v.string(),
  group: v.optional(named),
  tags: v.array(v.string()),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(v.object({ id: v.string(), triggerId: v.optional(v.string()), secret: v.optional(v.string()) })),
});
export const intercomConfig = v.object({
  workspace: named,
  admin: named,
  team: v.optional(named),
  syncStatus: v.optional(v.boolean()),
});
const notionProperty = <T extends Validator<string>>(type: T) => v.object({ id: v.string(), name: v.string(), type });
// As loose as NotionPropertyRef: the backend checks which type each mapping
// may be before it saves one (prepareNotionDestination).
const notionAnyProperty = notionProperty(
  v.union(
    v.literal("title"),
    v.literal("status"),
    v.literal("select"),
    v.literal("multi_select"),
    v.literal("checkbox"),
    v.literal("rich_text"),
  ),
);
export const notionConfig = v.object({
  workspace: named,
  dataSource: named,
  title: notionAnyProperty,
  status: v.optional(
    v.union(
      v.object({ property: notionProperty(v.literal("status")), done: named, open: named }),
      v.object({ property: notionProperty(v.literal("select")), done: named, open: v.optional(named) }),
      v.object({ property: notionProperty(v.literal("checkbox")) }),
    ),
  ),
  kind: v.optional(notionAnyProperty),
  importance: v.optional(notionAnyProperty),
  syncStatus: v.optional(v.boolean()),
});
const mondayLabel = v.object({ id: v.number(), name: v.string() });
export const mondayConfig = v.object({
  account: v.object({ id: v.string(), name: v.string(), slug: v.string() }),
  board: named,
  group: v.optional(named),
  featureGroup: v.optional(named),
  status: v.optional(v.object({ column: named, done: mondayLabel, open: v.optional(mondayLabel) })),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(v.object({ id: v.string() })),
});
export const basecampConfig = v.object({
  account: named,
  project: named,
  todolist: named,
  featureTodolist: v.optional(named),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(v.object({ id: v.string(), keyHash: v.optional(v.string()) })),
});
export const wrikeConfig = v.object({
  space: named,
  folder: named,
  featureFolder: v.optional(named),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(
    v.object({ hooks: v.array(v.object({ id: v.string(), folderId: v.string() })), keyHash: v.optional(v.string()) }),
  ),
});
export const teamworkConfig = v.object({
  project: named,
  tasklist: named,
  featureTasklist: v.optional(named),
  syncStatus: v.optional(v.boolean()),
  webhook: v.optional(v.object({ ids: v.array(v.string()), keyHash: v.optional(v.string()) })),
});
export const destinationConfig = v.union(
  githubConfig,
  azureDevopsConfig,
  slackConfig,
  linearConfig,
  webhookConfig,
  shortcutConfig,
  gitlabConfig,
  jiraConfig,
  clickupConfig,
  trelloConfig,
  asanaConfig,
  zendeskConfig,
  intercomConfig,
  notionConfig,
  mondayConfig,
  basecampConfig,
  wrikeConfig,
  teamworkConfig,
);
/** Why Tellfix paused a webhook (src/store/webhook-health.ts), `at` in ms. */
export const webhookAutoPause = v.object({ at: v.number(), failures: v.number(), lastError: v.string() });

export const planId = v.union(
  v.literal("starter"),
  v.literal("team"),
  v.literal("agency"),
  v.literal("pro"),
  v.literal("business"),
);
export const billingPeriod = v.union(v.literal("monthly"), v.literal("annual"));
export const subscriptionStatus = v.union(
  v.literal("active"),
  v.literal("on_hold"),
  v.literal("cancelled"),
  v.literal("expired"),
  v.literal("pending"),
);
export const apiTokenKind = v.union(v.literal("cli"), v.literal("personal"));
export const deviceGrantStatus = v.union(v.literal("pending"), v.literal("approved"), v.literal("denied"));
export const waitlistEmailStatus = v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"));

// Timestamps are epoch milliseconds; the backend's Convex store turns them
// into Dates. Ids are UUID strings in an `id` field, the same ids the Postgres
// store hands out, so records look identical whichever store holds them.

export const crashSummary = v.object({
  kind: v.union(v.literal("crash"), v.literal("anr"), v.literal("hang")),
  at: v.number(),
  reason: v.string(),
  exception: v.optional(v.string()),
  signal: v.optional(v.string()),
  appVersion: v.string(),
  build: v.string(),
  stackHead: v.string(),
  stackLines: v.number(),
});

export const storedAttachment = v.object({
  id: v.string(),
  key: v.string(),
  filename: v.string(),
  mime: v.string(),
  sizeBytes: v.number(),
});

export const issueFields = {
  id: v.string(),
  projectId: v.string(),
  createdAt: v.number(),
  // Triage. Optional because issues stored before triage existed lack them;
  // the backend reads a missing status as "open" (see src/store/convex.ts),
  // the same backfill the Postgres migration did.
  status: v.optional(issueStatus),
  priority: v.optional(issuePriority),
  closeReason: v.optional(nullable(issueCloseReason)),
  statusChangedAt: v.optional(nullable(v.number())),
  // Optional because issues stored before duplicate detection have neither:
  // the issue merged into (only on one closed as a duplicate), and what the
  // report says as a vector when its project has an AI key of its own.
  duplicateOf: v.optional(nullable(v.string())),
  assigneeId: v.optional(nullable(v.string())),
  embedding: v.optional(nullable(v.array(v.float64()))),
  // Optional because issues stored before feature requests have neither; the
  // backend's Convex store reads a missing kind as "bug".
  kind: v.optional(issueKind),
  importance: v.optional(nullable(importance)),
  // Optional for the same reason: issues stored before features have none.
  featureId: v.optional(nullable(v.string())),
  text: nullable(v.string()),
  screenshotKey: nullable(v.string()),
  cropKey: nullable(v.string()),
  videoKey: nullable(v.string()),
  videoMime: nullable(v.string()),
  videoTranscript: nullable(v.string()),
  videoTranscriptStatus: nullable(transcriptStatus),
  sessionKey: nullable(v.string()),
  // Optional: issues stored before native apps' steps and crashes lack them.
  eventsKey: v.optional(nullable(v.string())),
  crashKey: v.optional(nullable(v.string())),
  crash: v.optional(nullable(crashSummary)),
  audioKey: nullable(v.string()),
  audioMime: nullable(v.string()),
  audioTranscript: nullable(v.string()),
  audioTranscriptStatus: nullable(transcriptStatus),
  // Optional: issues stored before file attachments lack this field.
  attachments: v.optional(nullable(v.array(storedAttachment))),
  region: nullable(region),
  metadata: capturedMetadata,
  // An imported issue's tool and its id there. Optional: issues stored
  // before imports have neither, and read as not imported.
  importSource: v.optional(nullable(v.string())),
  importId: v.optional(nullable(v.string())),
  receiptEmailSentAt: v.optional(nullable(v.number())),
  resolutionEmailSentAt: v.optional(nullable(v.number())),
};

export const featureFields = {
  id: v.string(),
  projectId: v.string(),
  title: v.string(),
  description: nullable(v.string()),
  status: featureStatus,
  isPublic: v.optional(v.boolean()),
  // Kept up to date by features.toggleVote and features.merge so listing and
  // counting votes never scans featureVotes. Absent on features from before
  // migrations:featureVoteCounts.
  voteCount: v.optional(v.number()),
  // Kept up to date by features.createComment, deleteComment and merge, so the
  // public portal never reads every comment to count them. Absent means none.
  commentCount: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
};

export const issueDoc = v.object(issueFields);
export type IssueDoc = Infer<typeof issueDoc>;

export const teamRole = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));
export const inviteRole = v.union(v.literal("admin"), v.literal("member"));
export const commentSyncStatus = v.union(v.literal("pending"), v.literal("synced"), v.literal("failed"));
export const commentSyncErrorCode = v.literal("needs_reauth");
