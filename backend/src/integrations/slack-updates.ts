import {
  parseSlackExternalId,
  postSlackThreadReply,
  renderTicketBlocks,
  SLACK_ACTION_SET_PRIORITY,
  SLACK_ACTION_SET_STATUS,
  slackPriorityLabel,
  slackStatusLabel,
  slackStatusPatch,
  updateSlackMessage,
  verifySlackSignature,
} from "@tellfix/integrations";
import { ISSUE_PRIORITIES, type IssueTriagePatch } from "@tellfix/shared";
import type { Context } from "hono";
import { z } from "zod";

import type { Deps } from "../deps.ts";
import { eventSteps } from "../lib/app-steps.ts";
import { deliveriesForIssues, withoutMemberEmails } from "../lib/collaboration.ts";
import { sendResolutionEmailsForMoves } from "../lib/lifecycle-emails.ts";
import { publicFileUrl } from "../lib/public-files.ts";
import { toTicket } from "../lib/serialize.ts";
import { runInBackground } from "../runtime/background.ts";
import { readStored } from "../storage/types.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import { requireModule } from "../store/modules.ts";
import type {
  ConnectionRecord,
  DeliveryRecord,
  DestinationRecord,
  IssueRecord,
  ProjectRecord,
  TeamMemberProfile,
} from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import type { SlackSettings } from "./slack.ts";
import { pushStatusEverywhere } from "./syncs.ts";
import { markConnectionRejected, openToken, reportUnreadableToken } from "./tokens.ts";
import { pool, sendIssueStatusEvents, START_WITHIN_MS } from "./webhook-events.ts";

const SLACK_URL = "https://slack.com";
const COMMENT_EXCERPT_MAX = 500;

/** Slack takes about one message a second per channel, so a bulk change goes
 *  out a few reports at a time. */
const SLACK_CONCURRENCY = 3;

type SlackDestination = Extract<DestinationRecord, { provider: "slack" }>;
interface SlackTarget {
  destination: SlackDestination;
  connection: ConnectionRecord;
}

const slackInteractionSchema = z.object({
  type: z.string(),
  team: z.object({ id: z.string().optional() }).optional(),
  user: z
    .object({
      id: z.string().optional(),
      name: z.string().optional(),
      username: z.string().optional(),
      /** The person's own workspace: another one's in a Slack Connect channel. */
      team_id: z.string().optional(),
    })
    .optional(),
  channel: z.object({ id: z.string().optional() }).optional(),
  message: z.object({ ts: z.string().optional() }).optional(),
  container: z
    .object({
      channel_id: z.string().optional(),
      message_ts: z.string().optional(),
    })
    .optional(),
  actions: z
    .array(
      z.object({
        action_id: z.string(),
        selected_option: z.object({ value: z.string() }).optional(),
      }),
    )
    .optional(),
});

function slackApiUrl(settings: SlackSettings): string {
  return `${settings.url ?? SLACK_URL}/api`;
}

async function openSlackToken(settings: SlackSettings, conn: ConnectionRecord): Promise<string | null> {
  if (conn.status !== "active") return null;
  try {
    return await openToken(settings.encryptionKey, conn);
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return null;
    }
    throw err;
  }
}

function displayNameOnly(name: string | null | undefined, fallback: string): string {
  const trimmed = name?.trim();
  return trimmed || fallback;
}

function memberDisplayName(
  members: readonly TeamMemberProfile[],
  userId: string | null | undefined,
  fallback: string,
): string {
  if (!userId) return fallback;
  const found = members.find((m) => m.userId === userId);
  return displayNameOnly(found?.name, fallback);
}

async function loadTeamMembers(deps: Deps, teamId: string): Promise<TeamMemberProfile[]> {
  if (!deps.store.teams) return [];
  try {
    return await deps.store.teams.members(teamId);
  } catch {
    return [];
  }
}

function truncateExcerpt(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(normalized);
  if (chars.length <= max) return normalized;
  return `${chars
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/** Re-renders the parent Slack alert with current triage state and updates it
 *  in place via `chat.update`. Never throws. */
export async function refreshSlackMessage(
  deps: Deps,
  issue: IssueRecord,
  target: SlackTarget,
  delivery: Pick<DeliveryRecord, "externalId">,
  opts: { project?: ProjectRecord | null; assigneeName?: string } = {},
): Promise<void> {
  const slack = deps.integrations.slack;
  if (!slack) return;
  const loc = parseSlackExternalId(delivery.externalId);
  if (!loc) return;
  const token = await openSlackToken(slack, target.connection);
  if (!token) return;

  try {
    const project = opts.project ?? (await deps.store.projects.get(issue.projectId)) ?? null;
    let assigneeName = opts.assigneeName;
    if (assigneeName === undefined && issue.assigneeId && project) {
      const members = await loadTeamMembers(deps, project.teamId);
      const found = members.find((m) => m.userId === issue.assigneeId);
      if (found?.name?.trim()) assigneeName = found.name.trim();
    }
    const { eventsKey } = issue;
    const steps = eventsKey ? await eventSteps(() => readStored(deps.storage, eventsKey), issue.crash) : null;
    const ticket = toTicket(
      issue,
      {
        dashboardOrigin: deps.options.dashboardOrigin,
        fileUrl: (key) => publicFileUrl(deps.options, key),
        ...(steps && { steps }),
        ...(assigneeName && { assigneeName }),
      },
      project?.sentryOrg,
    );
    const { text, blocks } = renderTicketBlocks(ticket, {
      interactiveActions: target.destination.config.interactiveActions === true,
      triageSummary: true,
    });
    const res = await updateSlackMessage({
      channel: loc.channel,
      ts: loc.ts,
      text,
      blocks,
      token,
      apiUrl: slackApiUrl(slack),
    });
    if (!res.ok) {
      if (res.status === 401) {
        await markConnectionRejected(deps.store.integrations, target.connection);
      } else {
        console.error(`[integrations] failed to update Slack message for issue ${issue.id}: ${res.error}`);
      }
    }
  } catch (err) {
    console.error(`[integrations] failed to refresh Slack message for issue ${issue.id}:`, err);
  }
}

async function postThreadUpdate(
  deps: Deps,
  target: SlackTarget,
  delivery: Pick<DeliveryRecord, "externalId">,
  text: string,
  issueId: string,
): Promise<void> {
  const slack = deps.integrations.slack;
  if (!slack) return;
  const loc = parseSlackExternalId(delivery.externalId);
  if (!loc) return;
  const token = await openSlackToken(slack, target.connection);
  if (!token) return;

  const res = await postSlackThreadReply({
    channel: loc.channel,
    threadTs: loc.ts,
    text,
    token,
    apiUrl: slackApiUrl(slack),
  });
  if (!res.ok) {
    if (res.status === 401) {
      await markConnectionRejected(deps.store.integrations, target.connection);
    } else {
      console.error(`[integrations] failed to post Slack thread reply for issue ${issueId}: ${res.error}`);
    }
  }
}

function describeTriageChanges(
  before: IssueRecord,
  after: IssueRecord,
  actorName: string,
  members: readonly TeamMemberProfile[],
  source: "Tellfix" | "Slack",
): string | null {
  const statusChanged = before.status !== after.status || before.closeReason !== after.closeReason;
  const priorityChanged = before.priority !== after.priority;
  const assigneeChanged = before.assigneeId !== after.assigneeId;
  if (!statusChanged && !priorityChanged && !assigneeChanged) return null;

  if (source === "Tellfix" && statusChanged && !priorityChanged && !assigneeChanged) {
    return `Status updated to ${slackStatusLabel(after.status, after.closeReason)} by ${actorName} in Tellfix.`;
  }

  const parts: string[] = [];
  if (statusChanged) {
    const from = slackStatusLabel(before.status, before.closeReason);
    parts.push(`Status from ${from} to ${slackStatusLabel(after.status, after.closeReason)}`);
  }
  if (priorityChanged) {
    parts.push(`Priority to ${slackPriorityLabel(after.priority)}`);
  }
  if (assigneeChanged) {
    const assignee = after.assigneeId ? memberDisplayName(members, after.assigneeId, "a teammate") : "Unassigned";
    parts.push(`Assignee to ${assignee}`);
  }
  const verb = source === "Slack" ? "changed" : "updated";
  const suffix = source === "Slack" ? "via Slack" : "in Tellfix";
  return `${actorName} ${verb} ${parts.join(" and ")} ${suffix}.`;
}

export interface SlackTriageMove {
  before: IssueRecord;
  after: IssueRecord;
}

/** Updates Slack parent alert cards and posts thread replies for dashboard
 *  triage changes (single or bulk). Never throws. */
export async function notifySlackTriageBatch(
  deps: Deps,
  moves: readonly SlackTriageMove[],
  opts: {
    actorId: string;
    deliveriesByIssue?: ReturnType<typeof deliveriesForIssues>;
    projects?: ReadonlyMap<string, ProjectRecord>;
  },
): Promise<void> {
  try {
    const integrations = deps.store.integrations;
    if (!integrations || !deps.integrations.slack || moves.length === 0) return;

    const changed = moves.filter(
      ({ before, after }) =>
        before.status !== after.status ||
        before.closeReason !== after.closeReason ||
        before.priority !== after.priority ||
        before.assigneeId !== after.assigneeId,
    );
    if (changed.length === 0) return;

    const deliveriesMap = await (opts.deliveriesByIssue ??
      deliveriesForIssues(
        deps.store,
        changed.map(({ after }) => after.id),
      ));
    if (!deliveriesMap) return;

    const targetsByProject = new Map<string, SlackTarget[]>();
    const membersByTeam = new Map<string, TeamMemberProfile[]>();
    const projectsById = new Map<string, ProjectRecord>(opts.projects);
    const tasks: Array<() => Promise<void>> = [];

    for (const { before, after } of changed) {
      const deliveries = (deliveriesMap.get(after.id) ?? []).filter(
        (d): d is DeliveryRecord & { destinationId: string } =>
          d.provider === "slack" && d.status === "sent" && d.destinationId !== null && d.externalId !== null,
      );
      if (deliveries.length === 0) continue;

      let targets = targetsByProject.get(after.projectId);
      if (!targets) {
        const all = await integrations.deliveryTargets(after.projectId, { includePaused: true });
        targets = all.filter((t): t is SlackTarget => t.destination.provider === "slack");
        targetsByProject.set(after.projectId, targets);
      }
      if (targets.length === 0) continue;

      let project = projectsById.get(after.projectId);
      if (!project) {
        const loaded = await deps.store.projects.get(after.projectId);
        if (loaded) {
          project = loaded;
          projectsById.set(after.projectId, loaded);
        }
      }
      let members: TeamMemberProfile[] = [];
      if (project) {
        const cached = membersByTeam.get(project.teamId);
        if (cached) {
          members = cached;
        } else {
          members = await loadTeamMembers(deps, project.teamId);
          membersByTeam.set(project.teamId, members);
        }
      }

      const actorName = memberDisplayName(members, opts.actorId, "A teammate");
      const assigneeName = after.assigneeId ? memberDisplayName(members, after.assigneeId, "Assigned") : undefined;
      const replyText = describeTriageChanges(before, after, actorName, members, "Tellfix");

      for (const delivery of deliveries) {
        const target = targets.find((t) => t.destination.id === delivery.destinationId);
        if (!target) continue;
        tasks.push(async () => {
          await refreshSlackMessage(deps, after, target, delivery, { project, assigneeName });
          if (replyText && target.destination.config.threadUpdates !== false) {
            await postThreadUpdate(deps, target, delivery, replyText, after.id);
          }
        });
      }
    }
    const skipped = await pool(tasks, SLACK_CONCURRENCY, Date.now() + START_WITHIN_MS);
    if (skipped > 0) {
      console.warn(`[integrations] ${skipped} Slack alerts were not updated: out of time after the change`);
    }
  } catch (err) {
    console.error("[integrations] failed to notify Slack of triage update:", err);
  }
}

export async function notifySlackTriageUpdate(
  deps: Deps,
  before: IssueRecord,
  after: IssueRecord,
  opts: {
    actorId: string;
    project?: ProjectRecord;
    deliveriesByIssue?: ReturnType<typeof deliveriesForIssues>;
  },
): Promise<void> {
  const projects = opts.project ? new Map([[opts.project.id, opts.project]]) : undefined;
  await notifySlackTriageBatch(deps, [{ before, after }], {
    actorId: opts.actorId,
    deliveriesByIssue: opts.deliveriesByIssue,
    projects,
  });
}

/** Posts a sanitized thread reply under the original Slack alert when a
 *  public reply is added in Tellfix. The caller leaves out internal comments
 *  and a guest thread's, which go to no integration. Never throws. */
export async function notifySlackComment(
  deps: Deps,
  input: {
    issue: IssueRecord;
    commentBody: string;
    /** Display name only (never an email). */
    authorName: string;
    members: readonly TeamMemberProfile[];
  },
): Promise<void> {
  try {
    const integrations = deps.store.integrations;
    if (!integrations || !deps.integrations.slack) return;

    const deliveries = (await integrations.listDeliveries(input.issue.id)).filter(
      (d): d is DeliveryRecord & { destinationId: string } =>
        d.provider === "slack" && d.status === "sent" && d.destinationId !== null && d.externalId !== null,
    );
    if (deliveries.length === 0) return;

    const targets = (await integrations.deliveryTargets(input.issue.projectId, { includePaused: true })).filter(
      (t): t is SlackTarget => t.destination.provider === "slack",
    );
    if (targets.length === 0) return;

    const sanitized = truncateExcerpt(withoutMemberEmails(input.commentBody, input.members), COMMENT_EXCERPT_MAX);
    if (!sanitized) return;
    const author = displayNameOnly(input.authorName, "A teammate");
    const text = `${author} commented in Tellfix: ${sanitized}`;

    for (const delivery of deliveries) {
      const target = targets.find((t) => t.destination.id === delivery.destinationId);
      if (!target || target.destination.config.threadUpdates === false) continue;
      await postThreadUpdate(deps, target, delivery, text, input.issue.id);
    }
  } catch (err) {
    console.error(`[integrations] failed to notify Slack of comment on issue ${input.issue.id}:`, err);
  }
}

/** Handles `POST /webhooks/slack/interactions` (Slack `block_actions` sent as
 *  form-encoded JSON). Verifies signature and workspace `team.id`, applies the
 *  triage patch, answers HTTP 200 within Slack's 3-second window, and runs
 *  Slack card refresh, thread confirmation, and tracker sync in the background. */
export async function handleSlackInteraction(c: Context<AppEnv>): Promise<Response> {
  const deps = c.get("deps");
  const secret = deps.integrations.slack?.signingSecret;
  if (!secret) {
    console.error(
      "[webhooks] Slack isn't set up (SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, SLACK_SIGNING_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 500);
  }

  const raw = await c.req.text();
  const ok = await verifySlackSignature(
    raw,
    { signature: c.req.header("x-slack-signature"), timestamp: c.req.header("x-slack-request-timestamp") },
    secret,
  );
  if (!ok) return c.json({ error: "Invalid signature" }, 400);

  const payloadRaw = new URLSearchParams(raw).get("payload");
  if (!payloadRaw) return c.json({ error: "Missing payload" }, 400);

  let payload: z.infer<typeof slackInteractionSchema>;
  try {
    const parsed = slackInteractionSchema.safeParse(JSON.parse(payloadRaw));
    if (!parsed.success) return c.json({ error: "Invalid payload" }, 400);
    payload = parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  if (payload.type !== "block_actions") return c.json({ ok: true });

  const action = (payload.actions ?? []).find(
    (a) => a.action_id === SLACK_ACTION_SET_STATUS || a.action_id === SLACK_ACTION_SET_PRIORITY,
  );
  // The Open in Tellfix button sends one too; its link needs nothing from here.
  if (!action) return c.json({ ok: true });

  const teamId = payload.team?.id;
  const channelId = payload.channel?.id ?? payload.container?.channel_id;
  const messageTs = payload.message?.ts ?? payload.container?.message_ts;
  const selected = action.selected_option?.value;
  if (!teamId || !channelId || !messageTs || !selected) {
    return c.json({ error: "Incomplete interaction payload" }, 400);
  }

  let patch: IssueTriagePatch | null;
  if (action.action_id === SLACK_ACTION_SET_STATUS) {
    patch = slackStatusPatch(selected);
  } else {
    const priority = ISSUE_PRIORITIES.find((p) => p === selected);
    patch = priority ? { priority } : null;
  }
  if (!patch) return c.json({ error: "Invalid option" }, 400);

  const store = deps.store;
  const integrations = requireModule(store, "integrations");
  const delivery = await integrations.findSentDeliveryByExternalId("slack", `${channelId}/${messageTs}`);
  if (!delivery || !delivery.destinationId) return c.json({ ok: true });

  const issue = await store.issues.get(delivery.issueId);
  if (!issue) return c.json({ ok: true });

  const targets = await integrations.deliveryTargets(issue.projectId, { includePaused: true });
  const target = targets.find(
    (t): t is SlackTarget => t.destination.provider === "slack" && t.destination.id === delivery.destinationId,
  );
  if (!target) return c.json({ ok: true });

  if (target.connection.status !== "active" || target.connection.externalId !== teamId) {
    return c.json({ error: "Workspace mismatch" }, 403);
  }
  // `team` is where the app is installed, whoever clicked. In a channel shared
  // with another company (Slack Connect) its people see the menus too, and
  // only `user.team_id` tells them apart.
  if (payload.user?.team_id !== teamId) return c.json({ error: "Not a member of this workspace" }, 403);

  if (target.destination.config.interactiveActions !== true) {
    return c.json({ ok: true });
  }

  if (!store.triage) return c.json({ ok: true });

  const [updated] = await store.triage.apply([issue.id], patch, null);
  if (!updated) return c.json({ ok: true });

  const actorName = displayNameOnly(payload.user?.name ?? payload.user?.username, "A Slack user");

  if (issue.status !== updated.status) {
    const move = { from: issue.status, issue: updated };
    runInBackground(c, pushStatusEverywhere(deps, issue.status, updated, "slack"));
    runInBackground(c, sendIssueStatusEvents(deps, [move], { type: "user", id: null }));
    runInBackground(c, sendResolutionEmailsForMoves(deps, [move]));
  }

  runInBackground(
    c,
    (async () => {
      const project = await store.projects.get(updated.projectId);
      const members = project ? await loadTeamMembers(deps, project.teamId) : [];
      const assigneeName = updated.assigneeId ? memberDisplayName(members, updated.assigneeId, "Assigned") : undefined;
      await refreshSlackMessage(deps, updated, target, delivery, { project, assigneeName });
      if (target.destination.config.threadUpdates !== false) {
        const replyText = describeTriageChanges(issue, updated, actorName, members, "Slack");
        if (replyText) await postThreadUpdate(deps, target, delivery, replyText, updated.id);
      }
    })(),
  );

  return c.json({ ok: true });
}
