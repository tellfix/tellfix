import { isIntercomId, isZendeskId, WEBHOOK_EVENT_TYPES, type WebhookEventType } from "@tellfix/integrations";
import type { IntegrationProvider } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import {
  adoWebhookSetup,
  isValidAdoSegment,
  prepareDestination,
  removeAzureDevopsHook,
} from "../integrations/azure-devops.ts";
import {
  isAsanaId,
  prepareAsanaDestination,
  projectWebhookRemover as asanaWebhookRemover,
  removeWebhook as removeAsanaWebhook,
  syncWebhook as syncAsanaWebhook,
} from "../integrations/asana.ts";
import {
  isBasecampId,
  prepareBasecampDestination,
  projectWebhookRemover as basecampWebhookRemover,
  removeWebhook as removeBasecampWebhook,
  syncWebhook as syncBasecampWebhook,
} from "../integrations/basecamp.ts";
import {
  isWrikeId,
  prepareWrikeDestination,
  projectWebhookRemover as wrikeWebhookRemover,
  removeWebhooks as removeWrikeWebhooks,
  syncWebhook as syncWrikeWebhook,
} from "../integrations/wrike.ts";
import {
  isTeamworkId,
  prepareTeamworkDestination,
  projectWebhookRemover as teamworkWebhookRemover,
  removeWebhooks as removeTeamworkWebhooks,
  syncWebhook as syncTeamworkWebhook,
} from "../integrations/teamwork.ts";
import {
  isMondayId,
  prepareMondayDestination,
  projectWebhookRemover as mondayWebhookRemover,
  removeWebhook as removeMondayWebhook,
  syncWebhook as syncMondayWebhook,
} from "../integrations/monday.ts";
import { isNotionId, prepareNotionDestination } from "../integrations/notion.ts";
import { isTrelloId, prepareTrelloDestination } from "../integrations/trello.ts";
import {
  prepareClickupDestination,
  projectWebhookRemover,
  removeWebhook,
  syncWebhook,
} from "../integrations/clickup.ts";
import { prepareGitlabDestination, removeGitlabHook } from "../integrations/gitlab.ts";
import { isJiraId, prepareJiraDestination, syncJiraWebhook } from "../integrations/jira.ts";
import { prepareLinearDestination } from "../integrations/linear.ts";
import { prepareShortcutDestination } from "../integrations/shortcut.ts";
import { prepareSlackDestination } from "../integrations/slack.ts";
import { prepareIntercomDestination } from "../integrations/intercom.ts";
import {
  prepareZendeskDestination,
  removeZendeskWebhook,
  syncZendeskWebhook,
  zendeskWebhookRemover,
} from "../integrations/zendesk.ts";
import { sendTicket, sendWebhookMessage, testTicket } from "../integrations/dispatch.ts";
import { testWebhookMessage } from "../integrations/webhook-events.ts";
import { PROVIDER_NAME } from "../integrations/registry.ts";
import { reportUnreadableToken, unreadableToken, type PreparedDestination } from "../integrations/tokens.ts";
import { projectAccess } from "../lib/access.ts";
import { toDestination } from "../lib/serialize.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import { requireModule } from "../store/modules.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, NewDestination } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

/** How many webhooks one project can send to. Each new report is sent to
 *  every one of them in the little time a host such as Workers allows after
 *  the response, so the number is bounded. */
const MAX_WEBHOOKS_PER_PROJECT = 5;

const provider = z.enum([
  "github",
  "azure-devops",
  "slack",
  "linear",
  "jira",
  "webhook",
  "teams",
  "discord",
  "shortcut",
  "gitlab",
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
]);

const ghName = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.-]+$/);

const githubConfig = z.object({
  owner: ghName,
  repo: ghName,
  labels: z.array(z.string().min(1).max(50)).max(10).default([]),
  featureLabels: z.array(z.string().min(1).max(50)).max(10).optional(),
  syncStatus: z.boolean().optional(),
  syncComments: z.boolean().optional(),
});

const adoSegment = (max: number) =>
  z.string().min(1).max(max).refine(isValidAdoSegment, "Invalid Azure DevOps identifier");
const adoNamed = z.object({ id: adoSegment(100), name: adoSegment(256) });
const adoPath = z.string().min(1).max(4000);

const adoWorkItem = z.object({
  type: adoSegment(128),
  iteration: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("backlog"), path: adoPath }),
    z.object({ kind: z.literal("current") }),
    z.object({ kind: z.literal("fixed"), path: adoPath }),
  ]),
  tags: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  priority: z.number().int().min(1).max(4).optional(),
  fields: z
    .array(z.object({ referenceName: z.string().min(1).max(256), value: z.string().max(4000) }))
    .max(50)
    .default([]),
});

const azureDevopsConfig = z.object({
  project: adoNamed,
  team: adoNamed,
  areaPath: adoPath,
  assignedTo: z.string().trim().min(1).max(256).optional(),
  bug: adoWorkItem,
  feature: adoWorkItem,
  syncStatus: z.boolean().optional(),
});

/** A public channel (C...) or a private one (G..., or C... for newer ones).
 *  Never a direct message: a report is for a team. */
const slackChannelId = z.string().regex(/^[CG][A-Z0-9]{5,30}$/, "Not a Slack channel id");

const slackConfig = z.object({
  channelId: slackChannelId,
  featureChannelId: slackChannelId.optional(),
});

const jiraId = z.string().refine(isJiraId, "Not a Jira id");
const jiraRef = z.object({ id: jiraId, name: z.string().min(1).max(255) });

const jiraIssue = z.object({
  issueType: jiraRef,
  /** Jira labels hold no spaces: the backend turns each run into a dash. */
  labels: z.array(z.string().trim().min(1).max(255)).max(20).default([]),
  priority: jiraRef.optional(),
  fields: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().min(1).max(255),
        kind: z.enum(["text", "number", "option", "options"]),
        value: z.string().max(4000),
      }),
    )
    .max(50)
    .default([]),
});

const jiraConfig = z.object({
  project: z.object({ id: jiraId, key: z.string().min(1).max(100), name: z.string().min(1).max(255) }),
  bug: jiraIssue,
  feature: jiraIssue,
  syncStatus: z.boolean().optional(),
  syncComments: z.boolean().optional(),
});

/** Linear's ids are UUIDs; checked against the workspace before saving. */
const linearId = z.string().min(1).max(100);
const linearIssue = z.object({
  labelIds: z.array(linearId).max(20).default([]),
  stateId: linearId.optional(),
});
const linearConfig = z.object({
  teamId: linearId,
  projectId: linearId.optional(),
  bug: linearIssue,
  feature: linearIssue,
  syncStatus: z.boolean().optional(),
  syncComments: z.boolean().optional(),
});

const shortcutId = z.number().int().positive();

const shortcutConfig = z.object({
  workflowId: shortcutId,
  stateId: shortcutId,
  doneStateId: shortcutId,
  groupId: z.string().trim().min(1).max(100).optional(),
  labels: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
  syncStatus: z.boolean().optional(),
});

/** A ClickUp id as the dashboard got it from ClickUp: it goes into API paths. */
const clickupId = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/, "Not a ClickUp id");

const clickupConfig = z.object({
  workspaceId: clickupId,
  spaceId: clickupId,
  folderId: clickupId.optional(),
  listId: clickupId,
  status: z.string().trim().min(1).max(200).optional(),
  doneStatus: z.string().trim().min(1).max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
  syncStatus: z.boolean().optional(),
});

/** GitLab labels: GitLab makes any that don't exist, and splits them at commas. */
const gitlabLabel = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^,]+$/, "A GitLab label can't have a comma in it");
const gitlabConfig = z.object({
  projectId: z.number().int().positive(),
  labels: z.array(gitlabLabel).max(20).default([]),
  featureLabels: z.array(gitlabLabel).max(20).default([]),
  confidential: z.boolean().optional(),
  syncStatus: z.boolean().optional(),
});

/** A Trello board, list or label id: it goes into an API path. */
const trelloId = z.string().trim().refine(isTrelloId, "Not a Trello id");

const trelloConfig = z.object({
  boardId: trelloId,
  listId: trelloId,
  doneListId: trelloId.optional(),
  labelIds: z.array(trelloId).max(20).default([]),
  syncStatus: z.boolean().optional(),
});

/** An Asana gid: digits. It goes into an API path. */
const asanaId = z.string().trim().refine(isAsanaId, "Not an Asana id");

const asanaConfig = z.object({
  workspaceId: asanaId,
  projectId: asanaId,
  sectionId: asanaId.optional(),
  featureSectionId: asanaId.optional(),
  syncStatus: z.boolean().optional(),
});

/** A Zendesk group id: digits, as Zendesk makes them. */
const zendeskConfig = z.object({
  groupId: z.string().trim().refine(isZendeskId, "Not a Zendesk id").optional(),
  // Zendesk tags are single words: a space would split one in two.
  tags: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(80)
        .regex(/^[^\s,]+$/, "A tag can't have spaces or commas"),
    )
    .max(20)
    .default([]),
  syncStatus: z.boolean().optional(),
});

/** An Intercom team id: it goes into an API body, checked against the workspace. */
const intercomConfig = z.object({
  teamId: z.string().trim().refine(isIntercomId, "Not an Intercom id").optional(),
  syncStatus: z.boolean().optional(),
});

/** A Notion id: 32 hex digits, with or without dashes. It goes into an API path. */
const notionId = z.string().trim().refine(isNotionId, "Not a Notion id");
/** A property's or option's id, as Notion makes them: short, URL-encoded. */
const notionKey = z.string().min(1).max(200);

const notionConfig = z.object({
  dataSourceId: notionId,
  titlePropertyId: notionKey,
  status: z
    .object({ propertyId: notionKey, doneOptionId: notionKey.optional(), openOptionId: notionKey.optional() })
    .optional(),
  kindPropertyId: notionKey.optional(),
  importancePropertyId: notionKey.optional(),
  syncStatus: z.boolean().optional(),
});

/** A monday board's id: digits. */
const mondayId = z.string().trim().refine(isMondayId, "Not a monday.com id");
/** A group's or column's id, as monday makes them (`topics`, `status`, `color_mkq1`). */
const mondayKey = z.string().trim().min(1).max(100);
/** A status label's id. */
const mondayLabelId = z.number().int().min(0).max(1000);

const mondayConfig = z.object({
  boardId: mondayId,
  groupId: mondayKey.optional(),
  featureGroupId: mondayKey.optional(),
  status: z
    .object({ columnId: mondayKey, doneLabelId: mondayLabelId, openLabelId: mondayLabelId.optional() })
    .optional(),
  syncStatus: z.boolean().optional(),
});

/** Use the same ID rules as the Wrike catalog and webhook parser. */
const wrikeId = z.string().trim().refine(isWrikeId, "Not a Wrike id");

const wrikeConfig = z.object({
  spaceId: wrikeId,
  folderId: wrikeId,
  featureFolderId: wrikeId.optional(),
  syncStatus: z.boolean().optional(),
});

/** A Teamwork id: a positive whole number. It goes into an API path. */
const teamworkId = z.string().trim().refine(isTeamworkId, "Not a Teamwork id");

const teamworkConfig = z.object({
  projectId: teamworkId,
  tasklistId: teamworkId,
  featureTasklistId: teamworkId.optional(),
  syncStatus: z.boolean().optional(),
});

/** A Basecamp id: digits. It goes into an API path. */
const basecampId = z.string().trim().refine(isBasecampId, "Not a Basecamp id");

const basecampConfig = z.object({
  accountId: basecampId,
  projectId: basecampId,
  todolistId: basecampId,
  featureTodolistId: basecampId.optional(),
  syncStatus: z.boolean().optional(),
});

/** A destination to save: the body (`DestinationInputs` for its config) plus
 *  the provider from the path, so `config` narrows on it. */

const destinationSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("github"),
    connectionId: z.string().min(1),
    config: githubConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("azure-devops"),
    connectionId: z.string().min(1),
    config: azureDevopsConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("slack"),
    connectionId: z.string().min(1),
    config: slackConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("jira"),
    connectionId: z.string().min(1),
    config: jiraConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("linear"),
    connectionId: z.string().min(1),
    config: linearConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("shortcut"),
    connectionId: z.string().min(1),
    config: shortcutConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("gitlab"),
    connectionId: z.string().min(1),
    config: gitlabConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("clickup"),
    connectionId: z.string().min(1),
    config: clickupConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("trello"),
    connectionId: z.string().min(1),
    config: trelloConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("asana"),
    connectionId: z.string().min(1),
    config: asanaConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("zendesk"),
    connectionId: z.string().min(1),
    config: zendeskConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("intercom"),
    connectionId: z.string().min(1),
    config: intercomConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("notion"),
    connectionId: z.string().min(1),
    config: notionConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("monday"),
    connectionId: z.string().min(1),
    config: mondayConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("basecamp"),
    connectionId: z.string().min(1),
    config: basecampConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("wrike"),
    connectionId: z.string().min(1),
    config: wrikeConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("teamwork"),
    connectionId: z.string().min(1),
    config: teamworkConfig,
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("webhook"),
    connectionId: z.string().min(1),
    // The connection is the endpoint; all a project picks is what it's sent.
    // Without `events`, a webhook keeps the ones it has (new reports, for a
    // new one), so a client that knows nothing of them changes none.
    config: z
      .strictObject({
        events: z
          .array(z.enum(WEBHOOK_EVENT_TYPES as [WebhookEventType, ...WebhookEventType[]]))
          .min(1, "Pick at least one event")
          .transform((events) => WEBHOOK_EVENT_TYPES.filter((e) => events.includes(e)))
          .optional(),
      })
      .default({}),
    enabled: z.boolean().default(true),
  }),
  // The same for Teams and Discord: the connection holds both URLs.
  z.object({
    provider: z.literal("teams"),
    connectionId: z.string().min(1),
    config: z.strictObject({}).default({}),
    enabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal("discord"),
    connectionId: z.string().min(1),
    config: z.strictObject({}).default({}),
    enabled: z.boolean().default(true),
  }),
]);

/** Which destination of the provider a request is about, for webhooks, of
 *  which a project can have several. No body is fine. */
const pickSchema = z.object({ connectionId: z.string().min(1).optional() }).nullable();

type ValidatedProvider = "shortcut" | "slack" | "linear" | "azure-devops";

const JIRA_REJECTED = { error: "Jira no longer accepts Tellfix's access. Connect Jira again.", code: "needs_reauth" };
const TRELLO_REJECTED = { error: "Trello rejected the connection. Connect Trello again.", code: "needs_reauth" };
const CLICKUP_REJECTED = { error: "ClickUp rejected the token. Connect ClickUp again.", code: "needs_reauth" };
const ASANA_REJECTED = { error: "Asana rejected the connection. Connect Asana again.", code: "needs_reauth" };
const ZENDESK_REJECTED = { error: "Zendesk rejected the token. Connect Zendesk again.", code: "needs_reauth" };
const INTERCOM_REJECTED = { error: "Intercom rejected the token. Connect Intercom again.", code: "needs_reauth" };
const NOTION_REJECTED = { error: "Notion rejected the connection. Connect Notion again.", code: "needs_reauth" };
const MONDAY_REJECTED = {
  error: "Monday.com rejected the connection. Connect Monday.com again.",
  code: "needs_reauth",
};
const BASECAMP_REJECTED = { error: "Basecamp rejected the connection. Connect Basecamp again.", code: "needs_reauth" };
const WRIKE_REJECTED = { error: "Wrike rejected the connection. Connect Wrike again.", code: "needs_reauth" };
const TEAMWORK_REJECTED = { error: "Teamwork rejected the connection. Connect Teamwork again.", code: "needs_reauth" };

function rejectedBody(prov: IntegrationProvider) {
  const name = PROVIDER_NAME[prov];
  return { error: `${name} rejected the token. Connect ${name} again.`, code: "needs_reauth" } as const;
}

async function saveValidatedDestination<
  P extends ValidatedProvider,
  TSettings,
  TConfig extends Extract<NewDestination, { provider: P }>["config"],
>(
  c: Context<AppEnv>,
  integrations: IntegrationStore,
  conn: ConnectionRecord,
  common: { projectId: string; connectionId: string; enabled: boolean },
  prov: P,
  settings: TSettings | null,
  prepare: (settings: TSettings) => Promise<PreparedDestination<TConfig>>,
  /** What to do with what `prepare` made outside Tellfix (a hook) once the
   *  destination is saved, or when saving it failed. */
  after?: { saved(config: TConfig): Promise<void>; unsaved(config: TConfig): Promise<void> },
): Promise<Response> {
  if (!settings) return c.json({ error: `${PROVIDER_NAME[prov]} is not configured on this deployment` }, 503);
  if (conn.status === "needs_reauth") return c.json(rejectedBody(prov), 409);
  const prepared = await prepare(settings);
  if (!prepared.ok) {
    if (prepared.unreadable) return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
    if (!prepared.rejected) return c.json({ error: prepared.error }, prepared.status);
    await integrations.setConnectionStatus(conn.id, "needs_reauth", {
      credentials: prepared.credentials ?? conn.credentials,
    });
    return c.json(rejectedBody(prov), 409);
  }
  // The cast only bridges TypeScript not narrowing `NewDestination` by a
  // generic `P`: `prepare`'s type already ties the config to `prov`.
  let row;
  try {
    row = await integrations.saveDestination({
      ...common,
      provider: prov,
      config: prepared.config,
    } as NewDestination);
  } catch (err) {
    await after?.unsaved(prepared.config);
    throw err;
  }
  await after?.saved(prepared.config);
  return c.json(toDestination(row));
}

/** A project's destinations: /api/projects/:id/destinations. Mounted with the
 *  integrations module. */
export const destinationsRoute = new Hono<AppEnv>()
  // Each with its connection's label, so several webhooks can be told apart.
  .get("/:id/destinations", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const integrations = requireModule(c.get("store"), "integrations");
    const rows = await integrations.deliveryTargets(access.project.id, { includePaused: true });
    return c.json(
      rows.map(({ destination, connection }) => ({ ...toDestination(destination), label: connection.label })),
    );
  })
  // Azure DevOps destinations are proved before they are saved: each kind of
  // report is dry-run created, and a rule it breaks comes back as a 422.
  // Slack's are too: each channel is looked up, and one a report couldn't
  // post in (archived, or private without the app) is a 422. Linear's team,
  // labels, states and project are each checked against the workspace.
  // Shortcut's workflow, states and team are looked up, and a state that
  // isn't the workflow's, or a done state that isn't of type done, is a 422.
  // GitLab's project is looked up, and with sync on, its webhook is made
  // (or kept, when the project stays the same), and the old one removed.
  // ClickUp's list and statuses are looked up too, and with sync on, a
  // webhook for the list is added in ClickUp (and the one it replaces removed).
  // Asana's project and sections are looked up too, and with sync on, a
  // webhook for the project is added in Asana the same way. Notion's data
  // source schema is read, and each mapped property and option checked
  // against it. monday's board is read and the groups, status column and
  // labels checked against it; with sync on and a status column, a webhook
  // for the column is added to the board in monday (and the one it replaces
  // removed).
  .put("/:id/destinations/:provider", async (c) => {
    const prov = provider.safeParse(c.req.param("provider"));
    if (!prov.success) return c.json({ error: "Unknown provider" }, 404);
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = destinationSchema.safeParse({
      ...(typeof body === "object" && body !== null ? body : {}),
      provider: prov.data,
    });
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const input = parsed.data;
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const deps = c.get("deps");
    const integrations = requireModule(deps.store, "integrations");
    const conn = await integrations.getConnection(input.connectionId);
    if (!conn || conn.teamId !== access.project.teamId || conn.provider !== input.provider) {
      return c.json({ error: "Connection not found" }, 404);
    }
    const common = { projectId: access.project.id, connectionId: conn.id, enabled: input.enabled };

    if (input.provider === "github") {
      const row = await integrations.saveDestination({ ...common, provider: "github", config: input.config });
      return c.json(toDestination(row));
    }
    if (input.provider === "webhook") {
      if (!deps.integrations.webhook) return c.json({ error: "Webhooks are not configured on this deployment" }, 503);
      const hooks = (await integrations.listDestinations(access.project.id)).filter(isWebhook);
      const saved = hooks.find((d) => d.connectionId === conn.id);
      if (!saved && hooks.length >= MAX_WEBHOOKS_PER_PROJECT) {
        return c.json(
          {
            error: `A project can send to ${MAX_WEBHOOKS_PER_PROJECT} webhooks. Remove one first.`,
            code: "webhook_limit",
          },
          409,
        );
      }
      const events = input.config.events ?? saved?.config.events;
      const row = await integrations.saveDestination({
        ...common,
        provider: "webhook",
        config: events ? { events } : {},
      });
      return c.json(toDestination(row));
    }
    if (input.provider === "teams" || input.provider === "discord") {
      if (!deps.integrations.configured(input.provider)) {
        return c.json({ error: `${PROVIDER_NAME[input.provider]} is not configured on this deployment` }, 503);
      }
      const row = await integrations.saveDestination({ ...common, provider: input.provider, config: {} });
      return c.json(toDestination(row));
    }
    if (input.provider === "shortcut") {
      return saveValidatedDestination(c, integrations, conn, common, "shortcut", deps.integrations.shortcut, (s) =>
        prepareShortcutDestination(s, conn, input.config),
      );
    }
    if (input.provider === "trello") {
      const settings = deps.integrations.trello;
      if (!settings) return c.json({ error: "Trello is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(TRELLO_REJECTED, 409);
      const prepared = await prepareTrelloDestination(settings, integrations, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token or refresh token has marked the connection already.
        if (prepared.rejected) return c.json(TRELLO_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const row = await integrations.saveDestination({ ...common, provider: "trello", config: prepared.config });
      return c.json(toDestination(row));
    }
    if (input.provider === "asana") {
      const settings = deps.integrations.asana;
      if (!settings) return c.json({ error: "Asana is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(ASANA_REJECTED, 409);
      const publicUrl = deps.options.publicUrl;
      const prepared = await prepareAsanaDestination(settings, integrations, publicUrl, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token or refresh token has marked the connection already.
        if (prepared.rejected) return c.json(ASANA_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "asana" } } => t.destination.provider === "asana",
      );
      const { config, obsolete } = await syncAsanaWebhook(
        settings,
        publicUrl,
        { projectId: access.project.id, conn, config: prepared.config, token: prepared.token },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "asana", config });
      } catch (err) {
        // A webhook just made, that nothing stored names, would never be removed.
        const made = config.webhook && config.webhook.id !== previous?.destination.config.webhook?.id;
        if (made && config.webhook)
          await removeAsanaWebhook(settings, integrations, publicUrl, conn, config.webhook.id);
        throw err;
      }
      if (obsolete) await removeAsanaWebhook(settings, integrations, publicUrl, obsolete.conn, obsolete.webhookId);
      return c.json(toDestination(row));
    }
    // Zendesk's group is looked up, and with sync on, a webhook and the
    // trigger that calls it are made in the account (and the ones they
    // replace removed).
    if (input.provider === "zendesk") {
      const settings = deps.integrations.zendesk;
      if (!settings) return c.json({ error: "Zendesk is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(ZENDESK_REJECTED, 409);
      const prepared = await prepareZendeskDestination(settings, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        if (!prepared.rejected) return c.json({ error: prepared.error }, prepared.status);
        await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
        return c.json(ZENDESK_REJECTED, 409);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "zendesk" } } => t.destination.provider === "zendesk",
      );
      const { config, obsolete } = await syncZendeskWebhook(
        settings,
        deps.options.publicUrl,
        { projectId: access.project.id, conn, config: prepared.config, token: prepared.token },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "zendesk", config });
      } catch (err) {
        // A webhook just made, that nothing stored names, would never be removed.
        const made = config.webhook && config.webhook.id !== previous?.destination.config.webhook?.id;
        if (made && config.webhook) await removeZendeskWebhook(settings, conn, config.webhook);
        throw err;
      }
      if (obsolete) await removeZendeskWebhook(settings, obsolete.conn, obsolete.webhook);
      return c.json(toDestination(row));
    }
    // Intercom's team is looked up, and who the notes come from read again.
    if (input.provider === "intercom") {
      const settings = deps.integrations.intercom;
      if (!settings) return c.json({ error: "Intercom is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(INTERCOM_REJECTED, 409);
      const prepared = await prepareIntercomDestination(settings, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        if (!prepared.rejected) return c.json({ error: prepared.error }, prepared.status);
        await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
        return c.json(INTERCOM_REJECTED, 409);
      }
      const row = await integrations.saveDestination({ ...common, provider: "intercom", config: prepared.config });
      return c.json(toDestination(row));
    }
    if (input.provider === "notion") {
      const settings = deps.integrations.notion;
      if (!settings) return c.json({ error: "Notion is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(NOTION_REJECTED, 409);
      const prepared = await prepareNotionDestination(settings, integrations, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token or refresh token has marked the connection already.
        if (prepared.rejected) return c.json(NOTION_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const row = await integrations.saveDestination({ ...common, provider: "notion", config: prepared.config });
      return c.json(toDestination(row));
    }
    if (input.provider === "monday") {
      const settings = deps.integrations.monday;
      if (!settings) return c.json({ error: "Monday.com is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(MONDAY_REJECTED, 409);
      const publicUrl = deps.options.publicUrl;
      const prepared = await prepareMondayDestination(settings, integrations, publicUrl, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token or refresh token has marked the connection already.
        if (prepared.rejected) return c.json(MONDAY_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "monday" } } => t.destination.provider === "monday",
      );
      const { config, obsolete } = await syncMondayWebhook(
        settings,
        publicUrl,
        { projectId: access.project.id, conn, config: prepared.config, token: prepared.token },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "monday", config });
      } catch (err) {
        // A webhook just made, that nothing stored names, would never be removed.
        const made = config.webhook && config.webhook.id !== previous?.destination.config.webhook?.id;
        if (made && config.webhook)
          await removeMondayWebhook(settings, integrations, publicUrl, conn, config.webhook.id);
        throw err;
      }
      if (obsolete) await removeMondayWebhook(settings, integrations, publicUrl, obsolete.conn, obsolete.webhookId);
      return c.json(toDestination(row));
    }
    if (input.provider === "basecamp") {
      const settings = deps.integrations.basecamp;
      if (!settings) return c.json({ error: "Basecamp is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(BASECAMP_REJECTED, 409);
      const publicUrl = deps.options.publicUrl;
      const prepared = await prepareBasecampDestination(settings, integrations, publicUrl, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token or refresh token has marked the connection already.
        if (prepared.rejected) return c.json(BASECAMP_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "basecamp" } } => t.destination.provider === "basecamp",
      );
      const { config, obsolete } = await syncBasecampWebhook(
        settings,
        publicUrl,
        { projectId: access.project.id, conn, config: prepared.config, token: prepared.token },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "basecamp", config });
      } catch (err) {
        // A webhook just made, that nothing stored names, would never be removed.
        const made = config.webhook && config.webhook.id !== previous?.destination.config.webhook?.id;
        if (made && config.webhook) {
          await removeBasecampWebhook(settings, integrations, publicUrl, conn, config.account.id, config.webhook.id);
        }
        throw err;
      }
      if (obsolete)
        await removeBasecampWebhook(
          settings,
          integrations,
          publicUrl,
          obsolete.conn,
          obsolete.accountId,
          obsolete.webhookId,
        );
      return c.json(toDestination(row));
    }
    if (input.provider === "wrike") {
      const settings = deps.integrations.wrike;
      if (!settings) return c.json({ error: "Wrike is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(WRIKE_REJECTED, 409);
      const publicUrl = deps.options.publicUrl;
      const prepared = await prepareWrikeDestination(settings, integrations, publicUrl, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token or refresh token has marked the connection already.
        if (prepared.rejected) return c.json(WRIKE_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "wrike" } } => t.destination.provider === "wrike",
      );
      const { config, obsolete } = await syncWrikeWebhook(
        settings,
        publicUrl,
        {
          projectId: access.project.id,
          conn,
          config: prepared.config,
          grant: prepared.grant,
          folders: prepared.folders,
        },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "wrike", config });
      } catch (err) {
        // Webhooks just made, that nothing stored names, would never be removed.
        const kept = new Set(previous?.destination.config.webhook?.hooks.map((h) => h.id));
        const made = (config.webhook?.hooks ?? []).filter((h) => !kept.has(h.id)).map((h) => h.id);
        await removeWrikeWebhooks(settings, integrations, publicUrl, conn, made);
        throw err;
      }
      if (obsolete) await removeWrikeWebhooks(settings, integrations, publicUrl, obsolete.conn, obsolete.webhookIds);
      return c.json(toDestination(row));
    }
    if (input.provider === "teamwork") {
      const settings = deps.integrations.teamwork;
      if (!settings) return c.json({ error: "Teamwork is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(TEAMWORK_REJECTED, 409);
      const publicUrl = deps.options.publicUrl;
      const prepared = await prepareTeamworkDestination(settings, integrations, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        // A rejected token has marked the connection already.
        if (prepared.rejected) return c.json(TEAMWORK_REJECTED, 409);
        return c.json({ error: prepared.error }, prepared.status);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "teamwork" } } => t.destination.provider === "teamwork",
      );
      const { config, obsolete } = await syncTeamworkWebhook(
        settings,
        publicUrl,
        { projectId: access.project.id, conn, config: prepared.config, grant: prepared.grant },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "teamwork", config });
      } catch (err) {
        // Webhooks just made, that nothing stored names, would never be removed.
        const kept = new Set(previous?.destination.config.webhook?.ids);
        const made = (config.webhook?.ids ?? []).filter((id) => !kept.has(id));
        await removeTeamworkWebhooks(settings, conn, made);
        throw err;
      }
      if (obsolete) await removeTeamworkWebhooks(settings, obsolete.conn, obsolete.webhookIds);
      return c.json(toDestination(row));
    }
    if (input.provider === "clickup") {
      const settings = deps.integrations.clickup;
      if (!settings) return c.json({ error: "ClickUp is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(CLICKUP_REJECTED, 409);
      const prepared = await prepareClickupDestination(settings, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        if (!prepared.rejected) return c.json({ error: prepared.error }, prepared.status);
        await integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
        return c.json(CLICKUP_REJECTED, 409);
      }
      const previous = (await integrations.deliveryTargets(access.project.id, { includePaused: true })).find(
        (t): t is typeof t & { destination: { provider: "clickup" } } => t.destination.provider === "clickup",
      );
      const { config, obsolete } = await syncWebhook(
        settings,
        deps.options.publicUrl,
        { projectId: access.project.id, conn, config: prepared.config, token: prepared.token },
        previous ?? null,
      );
      let row;
      try {
        row = await integrations.saveDestination({ ...common, provider: "clickup", config });
      } catch (err) {
        // A webhook just made, that nothing stored names, would never be removed.
        const made = config.webhook && config.webhook.id !== previous?.destination.config.webhook?.id;
        if (made && config.webhook) await removeWebhook(settings, conn, config.webhook.id);
        throw err;
      }
      if (obsolete) await removeWebhook(settings, obsolete.conn, obsolete.webhookId);
      return c.json(toDestination(row));
    }
    if (input.provider === "slack") {
      return saveValidatedDestination(c, integrations, conn, common, "slack", deps.integrations.slack, (s) =>
        prepareSlackDestination(s, conn, input.config),
      );
    }
    if (input.provider === "jira") {
      const jira = deps.integrations.jira;
      if (!jira) return c.json({ error: "Jira is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(JIRA_REJECTED, 409);
      const prepared = await prepareJiraDestination(jira, integrations, conn, input.config);
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        if (!prepared.rejected) return c.json({ error: prepared.error }, prepared.status);
        await integrations.setConnectionStatus(conn.id, "needs_reauth", {
          credentials: prepared.credentials ?? conn.credentials,
        });
        return c.json(JIRA_REJECTED, 409);
      }
      // The destination this replaces may have gone through another site.
      const before = (await integrations.listDestinations(access.project.id)).find((d) => d.provider === "jira");
      const row = await integrations.saveDestination({ ...common, provider: "jira", config: prepared.config });
      // The site's webhook watches the projects that sync: this one now, or no longer.
      await syncJiraWebhook(deps, conn.id);
      if (before && before.connectionId !== conn.id) await syncJiraWebhook(deps, before.connectionId);
      return c.json(toDestination(row));
    }
    if (input.provider === "linear") {
      return saveValidatedDestination(c, integrations, conn, common, "linear", deps.integrations.linear, (s) =>
        prepareLinearDestination(s, integrations, conn, input.config),
      );
    }
    if (input.provider === "gitlab") {
      const gitlab = deps.integrations.gitlab;
      if (!gitlab) return c.json({ error: "GitLab is not configured on this deployment" }, 503);
      if (conn.status === "needs_reauth") return c.json(rejectedBody("gitlab"), 409);
      const previous = (await integrations.listDestinations(access.project.id)).find((d) => d.provider === "gitlab");
      const prepared = await prepareGitlabDestination(gitlab, integrations, conn, input.config, {
        publicUrl: deps.options.publicUrl,
        previous,
      });
      if (!prepared.ok) {
        if (prepared.unreadable)
          return c.json({ error: prepared.error, code: "credentials_unreadable" }, prepared.status);
        if (!prepared.rejected) return c.json({ error: prepared.error }, prepared.status);
        await integrations.setConnectionStatus(conn.id, "needs_reauth", {
          credentials: prepared.credentials ?? conn.credentials,
        });
        return c.json(rejectedBody("gitlab"), 409);
      }
      const row = await integrations.saveDestination({ ...common, provider: "gitlab", config: prepared.config });
      // The hook it had, unless it is the one this destination keeps.
      const sameHook =
        previous?.provider === "gitlab" &&
        previous.connectionId === conn.id &&
        previous.config.project.id === prepared.config.project.id;
      await removeGitlabHook(gitlab, integrations, previous, sameHook ? prepared.config.hook?.id : undefined);
      return c.json({ ...toDestination(row), ...(prepared.notice && { notice: prepared.notice }) });
    }
    // With sync on, a Service Hook is made (or kept, when the project stays
    // the same): the one it replaces goes once the destination is saved, and
    // a new one goes again when the save fails, so none is left posting
    // with a secret nothing stores.
    const previous = (await integrations.listDestinations(access.project.id)).find(
      (d) => d.provider === "azure-devops",
    );
    const ado = deps.integrations.azureDevops;
    return saveValidatedDestination(
      c,
      integrations,
      conn,
      common,
      "azure-devops",
      ado,
      (s) =>
        prepareDestination(s, conn, input.config, {
          projectId: access.project.id,
          publicUrl: deps.options.publicUrl,
          previous,
        }),
      {
        saved: (config) => {
          const sameHook =
            previous?.provider === "azure-devops" &&
            previous.connectionId === conn.id &&
            previous.config.project.id === config.project.id;
          return removeAzureDevopsHook(ado, integrations, previous, sameHook ? config.hook?.id : undefined);
        },
        unsaved: async (config) => {
          const made = config.hook?.id;
          if (!made || (previous?.provider === "azure-devops" && previous.config.hook?.id === made)) return;
          await removeAzureDevopsHook(ado, integrations, { provider: "azure-devops", connectionId: conn.id, config });
        },
      },
    );
  })
  // Admin-only: the Service Hook URL, per-destination secret, and whether
  // Tellfix registered it automatically in Azure DevOps.
  .get("/:id/destinations/azure-devops/webhook", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const deps = c.get("deps");
    const ado = deps.integrations.azureDevops;
    if (!ado) return c.json({ error: "Azure DevOps is not configured on this deployment" }, 503);
    const integrations = requireModule(deps.store, "integrations");
    const dest = (await integrations.listDestinations(access.project.id)).find(
      (d): d is Extract<DestinationRecord, { provider: "azure-devops" }> => d.provider === "azure-devops",
    );
    if (!dest) return c.json({ error: "Not found" }, 404);
    try {
      const setup = await adoWebhookSetup(deps.options.publicUrl, ado, dest);
      if (!setup) return c.json({ error: "Not found" }, 404);
      return c.json(setup);
    } catch (err) {
      if (!(err instanceof UnreadableCredentialsError)) throw err;
      const conn = await integrations.getConnection(dest.connectionId);
      if (conn) reportUnreadableToken(conn, err);
      return c.json({ error: unreadableToken("azure-devops"), code: "credentials_unreadable" }, 409);
    }
  })
  // Sends a made-up report through the saved destination, paused or not, and
  // links to what it made (a webhook keeps no page: its message id only).
  // Nothing is recorded: there is no issue behind it. `{connectionId}` picks
  // one webhook of several; without it, the project's first.
  .post("/:id/destinations/:provider/test", async (c) => {
    const prov = provider.safeParse(c.req.param("provider"));
    if (!prov.success) return c.json({ error: "Unknown provider" }, 404);
    const picked = pickSchema.safeParse(await c.req.json().catch(() => null));
    if (!picked.success) return c.json({ error: "Invalid body", issues: picked.error.issues }, 400);
    const connectionId = picked.data?.connectionId;
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const deps = c.get("deps");
    const integrations = requireModule(deps.store, "integrations");
    const dest = (await integrations.listDestinations(access.project.id)).find(
      (d) => d.provider === prov.data && (!connectionId || d.connectionId === connectionId),
    );
    const conn = dest && (await integrations.getConnection(dest.connectionId));
    if (!dest || !conn) return c.json({ error: `No ${PROVIDER_NAME[prov.data]} destination to test` }, 404);
    // A webhook is sent a test of the first event it picked.
    const result =
      dest.provider === "webhook"
        ? await (async () => {
            const test = await testWebhookMessage(deps, dest, access.project, access.uid);
            return sendWebhookMessage(deps, dest, conn, test.id, test.message);
          })()
        : await sendTicket(deps, dest, conn, testTicket(deps.options.dashboardOrigin, access.project), access.project);
    if (!result.ok) return c.json({ error: result.error }, 502);
    return c.json({ externalId: result.externalId, url: result.url });
  })
  // `?connectionId=` stops sending to that one webhook of several; without
  // it, to every destination of the provider.
  .delete("/:id/destinations/:provider", async (c) => {
    const prov = provider.safeParse(c.req.param("provider"));
    if (!prov.success) return c.json({ error: "Unknown provider" }, 404);
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const deps = c.get("deps");
    const integrations = requireModule(deps.store, "integrations");
    const connectionId = c.req.query("connectionId");
    if (prov.data === "gitlab") {
      // Its project webhook first, while the destination still says where it is.
      const dest = (await integrations.listDestinations(access.project.id)).find(
        (d) => d.provider === "gitlab" && (connectionId === undefined || d.connectionId === connectionId),
      );
      await removeGitlabHook(deps.integrations.gitlab, integrations, dest);
    }
    if (prov.data === "azure-devops") {
      const dest = (await integrations.listDestinations(access.project.id)).find(
        (d) => d.provider === "azure-devops" && (connectionId === undefined || d.connectionId === connectionId),
      );
      await removeAzureDevopsHook(deps.integrations.azureDevops, integrations, dest);
    }
    // A ClickUp destination's webhook goes with it: read now, while the row
    // that names it is there, and only for the destination that goes.
    const removeClickupWebhook =
      prov.data === "clickup"
        ? await projectWebhookRemover(deps.store, deps.integrations.clickup, access.project.id, connectionId)
        : null;
    // So does an Asana destination's.
    const removeAsanaHook =
      prov.data === "asana"
        ? await asanaWebhookRemover(
            deps.store,
            deps.integrations.asana,
            deps.options.publicUrl,
            access.project.id,
            connectionId,
          )
        : null;
    // And a Zendesk destination's, with its trigger.
    const removeZendeskHook =
      prov.data === "zendesk"
        ? await zendeskWebhookRemover(deps.store, deps.integrations.zendesk, access.project.id, connectionId)
        : null;
    // And a monday destination's.
    const removeMondayHook =
      prov.data === "monday"
        ? await mondayWebhookRemover(
            deps.store,
            deps.integrations.monday,
            deps.options.publicUrl,
            access.project.id,
            connectionId,
          )
        : null;
    // And a Basecamp destination's.
    const removeBasecampHook =
      prov.data === "basecamp"
        ? await basecampWebhookRemover(
            deps.store,
            deps.integrations.basecamp,
            deps.options.publicUrl,
            access.project.id,
            connectionId,
          )
        : null;
    // And a Wrike destination's, one per folder.
    const removeWrikeHooks =
      prov.data === "wrike"
        ? await wrikeWebhookRemover(
            deps.store,
            deps.integrations.wrike,
            deps.options.publicUrl,
            access.project.id,
            connectionId,
          )
        : null;
    // And a Teamwork destination's, one per event.
    const removeTeamworkHooks =
      prov.data === "teamwork"
        ? await teamworkWebhookRemover(deps.store, deps.integrations.teamwork, access.project.id, connectionId)
        : null;
    if (connectionId === undefined) {
      const before = (await integrations.listDestinations(access.project.id)).find((d) => d.provider === prov.data);
      await integrations.deleteDestination(access.project.id, prov.data);
      await removeClickupWebhook?.();
      await removeAsanaHook?.();
      await removeZendeskHook?.();
      await removeMondayHook?.();
      await removeBasecampHook?.();
      await removeWrikeHooks?.();
      await removeTeamworkHooks?.();
      // Its project leaves the site's webhook.
      if (before?.provider === "jira") await syncJiraWebhook(c.get("deps"), before.connectionId);
      return c.json({ ok: true });
    }
    const dest = (await integrations.listDestinations(access.project.id)).find(
      (d) => d.provider === prov.data && d.connectionId === connectionId,
    );
    if (dest) await integrations.deleteDestination(access.project.id, prov.data, dest.id);
    if (dest) await removeClickupWebhook?.();
    if (dest) await removeAsanaHook?.();
    if (dest) await removeZendeskHook?.();
    if (dest) await removeMondayHook?.();
    if (dest) await removeBasecampHook?.();
    if (dest) await removeWrikeHooks?.();
    if (dest) await removeTeamworkHooks?.();
    if (dest?.provider === "jira") await syncJiraWebhook(c.get("deps"), dest.connectionId);
    return c.json({ ok: true });
  });

function isWebhook(d: DestinationRecord): d is Extract<DestinationRecord, { provider: "webhook" }> {
  return d.provider === "webhook";
}
