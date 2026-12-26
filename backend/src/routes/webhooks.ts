import {
  asanaCompletedTasks,
  asanaTaskUrl,
  verifyAsanaSignature,
  notionPropertiesEvent,
  notionVerificationToken,
  verifyNotionSignature,
  AZURE_DEVOPS_SECRET_HEADER,
  mondayChallenge,
  mondayStatusEvent,
  verifyMondayJwt,
  basecampTodoEvent,
  verifyWrikeSignature,
  teamworkTaskEvent,
  verifyTeamworkSignature,
  wrikeHandshakeAnswer,
  wrikeStatusEvents,
  clickupTaskEvent,
  clickupTaskUrl,
  extractJiraCommentText,
  shortcutStoriesMoved,
  shortcutStoryUrl,
  trelloCardEvent,
  verifyAzureDevopsSecret,
  verifyClickupSignature,
  verifyGithubSignature,
  verifyGitlabToken,
  verifyJiraWebhookJwt,
  verifyLinearSignature,
  verifyShortcutSignature,
  verifySlackSignature,
  verifyTrelloSignature,
  intercomConversationEvent,
  verifyIntercomSignature,
  verifyZendeskSignature,
  zendeskTicketEvent,
} from "@tellfix/integrations";
import { Hono } from "hono";
import { Webhook } from "standardwebhooks";
import { z } from "zod";
import type { SubscriptionStatus } from "@tellfix/shared";

import {
  appUrlOf as asanaAppUrlOf,
  openWebhookSecret as openAsanaWebhookSecret,
  staleWebhookKey,
} from "../integrations/asana.ts";
import { pullStatusFromAsana } from "../integrations/asana-sync.ts";
import { pullStatusFromNotion } from "../integrations/notion-sync.ts";
import { openAdoWebhookSecret } from "../integrations/azure-devops.ts";
import { pullStatusFromAzureDevops } from "../integrations/azure-devops-sync.ts";
import { mondayWebhookUrl } from "../integrations/monday.ts";
import { pullStatusFromMonday } from "../integrations/monday-sync.ts";
import { webhookKeyMatches } from "../integrations/basecamp.ts";
import { pullStatusFromBasecamp } from "../integrations/basecamp-sync.ts";
import {
  staleWebhookKey as staleWrikeWebhookKey,
  webhookKeyMatches as wrikeWebhookKeyMatches,
  wrikeWebhookSecret,
} from "../integrations/wrike.ts";
import { pullStatusFromWrike } from "../integrations/wrike-sync.ts";
import {
  staleWebhookKey as staleTeamworkWebhookKey,
  teamworkWebhookToken,
  webhookKeyMatches as teamworkWebhookKeyMatches,
} from "../integrations/teamwork.ts";
import { pullStatusFromTeamwork } from "../integrations/teamwork-sync.ts";
import { appUrlOf as clickupAppUrlOf, openWebhookSecret } from "../integrations/clickup.ts";
import { pullStatusFromClickup } from "../integrations/clickup-sync.ts";
import { pullCommentFromGithub, pullCommentFromJira, pullCommentFromLinear } from "../integrations/comment-sync.ts";
import { pullStatusFromGithub } from "../integrations/github-sync.ts";
import { gitlabHookSecret } from "../integrations/gitlab.ts";
import { pullStatusFromGitlab } from "../integrations/gitlab-sync.ts";
import { pullStatusFromJira } from "../integrations/jira-sync.ts";
import { pullStatusFromLinear } from "../integrations/linear-sync.ts";
import { appUrlOf, openShortcut, type ShortcutCredentials } from "../integrations/shortcut.ts";
import { pullStatusFromShortcut } from "../integrations/shortcut-sync.ts";
import { handleSlackInteraction } from "../integrations/slack-updates.ts";
import { pushStatusEverywhere } from "../integrations/syncs.ts";
import { reportUnreadableToken } from "../integrations/tokens.ts";
import { trelloWebhookUrl } from "../integrations/trello.ts";
import { cardSync, pullStatusFromTrello, staleCard } from "../integrations/trello-sync.ts";
import { answerWithinBudget, dispatchStatusMoveEffects, runWebhookSyncBatch } from "../integrations/webhook-batch.ts";
import { sendIssueStatusEvents } from "../integrations/webhook-events.ts";
import { pullStatusFromIntercom } from "../integrations/intercom-sync.ts";
import { openWebhookSecret as openZendeskSecret } from "../integrations/zendesk.ts";
import { pullStatusFromZendesk } from "../integrations/zendesk-sync.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import { planForProductId, type DodoSettings } from "../lib/dodo.ts";
import { requireBilling } from "../lib/billing.ts";
import { sendResolutionEmailsForMoves } from "../lib/lifecycle-emails.ts";
import { runInBackground } from "../runtime/background.ts";
import { requireModule } from "../store/modules.ts";
import type { DeliveryRecord, DestinationRecord, SubscriptionChange } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// Dodo's subscription states -> ours. Anything unmapped is ignored rather than
// guessed at: writing a wrong status here either locks a paying customer out or
// lets a lapsed one stay in.
const STATUS: Record<string, SubscriptionStatus> = {
  active: "active",
  on_hold: "on_hold",
  cancelled: "cancelled",
  canceled: "cancelled",
  expired: "expired",
  pending: "pending",
  failed: "on_hold",
};

interface SubscriptionPayload {
  subscription_id?: string;
  customer?: { customer_id?: string };
  product_id?: string;
  status?: string;
  next_billing_date?: string;
  metadata?: Record<string, string>;
}

// Public: authenticated by signature, not by session. Mounted before the auth
// gate in create-app.ts, each with what it changes: Dodo's with billing, and
// GitHub's with the integrations module.

export const dodoWebhook = new Hono<AppEnv>().post("/dodo", async (c) => {
  const billing = requireBilling(c);
  if (!billing.webhookSecret) {
    // Refusing unverifiable payment events is the only safe default. 500 (not
    // 4xx) so Dodo retries once the secret is configured instead of discarding.
    console.error("[webhooks] the Dodo webhook secret (DODO_WEBHOOK_SECRET) is not set - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }

  // Signature covers the exact bytes sent, so verify the raw text before any
  // parsing. Re-serialising a parsed object would change the bytes and fail.
  const raw = await c.req.text();
  const headers = {
    "webhook-id": c.req.header("webhook-id") ?? "",
    "webhook-signature": c.req.header("webhook-signature") ?? "",
    "webhook-timestamp": c.req.header("webhook-timestamp") ?? "",
  };

  try {
    new Webhook(billing.webhookSecret).verify(raw, headers);
  } catch (err) {
    console.error("[webhooks] signature verification failed:", err);
    return c.json({ error: "Invalid signature" }, 400);
  }

  const event = JSON.parse(raw) as { type?: string; data?: SubscriptionPayload };
  const type = event.type ?? "";
  // Dodo sends unix seconds. Used to order events, not to trust their clock.
  const sentAtSeconds = Number(headers["webhook-timestamp"]);
  const sentAt = Number.isFinite(sentAtSeconds) ? new Date(sentAtSeconds * 1000) : new Date();

  try {
    // The store records the event id and applies the change in one
    // transaction. Recording first is what makes redelivery a no-op; doing
    // both atomically means a failure leaves no record, so Dodo's retry is
    // processed rather than skipped as a duplicate.
    const result = await billing.store.applySubscriptionEvent({
      eventId: headers["webhook-id"],
      eventType: type,
      change: subscriptionChange(billing.dodo, type, event.data ?? {}, sentAt),
    });
    return c.json(result === "applied" ? { received: true } : { received: true, duplicate: true });
  } catch (err) {
    // 500 so Dodo retries; nothing was recorded. The type is quoted so a line
    // break in it can't forge a log line.
    console.error(`[webhooks] failed to apply ${JSON.stringify(type)}:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
});

// GitHub App events. An uninstall removes its connections, and their
// destinations with them. An issue Tellfix filed being closed or reopened
// does the same to its report (integrations/github-sync.ts).
export const githubWebhook = new Hono<AppEnv>().post("/github", async (c) => {
  const deps = c.get("deps");
  const github = deps.integrations.github;
  const secret = github?.webhookSecret;
  if (!secret) {
    console.error("[webhooks] the GitHub webhook secret (GITHUB_WEBHOOK_SECRET) is not set - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const raw = await c.req.text();
  const ok = await verifyGithubSignature(raw, c.req.header("x-hub-signature-256"), secret);
  const deliveryId = c.req.header("x-github-delivery");
  if (!ok || !deliveryId) return c.json({ error: "Invalid signature" }, 400);

  const type = c.req.header("x-github-event") ?? "";
  let payload: {
    action?: string;
    installation?: { id?: number };
    issue?: { html_url?: string };
    comment?: { id?: number | string; body?: string; user?: { login?: string; type?: string } };
    sender?: { login?: string; type?: string };
  };
  try {
    payload = JSON.parse(raw) as typeof payload;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const installationId = payload.installation?.id;
  const uninstalled = type === "installation" && payload.action === "deleted" && installationId !== undefined;

  // Issue events aren't recorded: there are many (every edit and label in
  // every repository the app can see), and a close or reopen is applied as
  // the issue is when it is read, so one handled twice changes nothing.
  if (type === "issues") {
    const issueUrl = payload.issue?.html_url;
    const statusChange = payload.action === "closed" || payload.action === "reopened";
    // A change Tellfix made itself comes back as one by the app's bot.
    const ours = github?.slug !== undefined && payload.sender?.login === `${github.slug}[bot]`;
    if (!statusChange || !issueUrl || installationId === undefined || ours) return c.json({ received: true });
    try {
      const moved = await pullStatusFromGithub(deps, { issueUrl, installationId: String(installationId) });
      // After the answer: GitHub gives up on a webhook that takes 10 seconds.
      if (moved) {
        runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "github"));
        runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "github" }));
        runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
      }
      return c.json({ received: true });
    } catch (err) {
      console.error(`[webhooks] failed to sync github issue status from ${JSON.stringify(issueUrl)}:`, err);
      return c.json({ error: "Processing failed" }, 500);
    }
  }

  if (type === "issue_comment") {
    const issueUrl = payload.issue?.html_url;
    const commentId = payload.comment?.id;
    const body = payload.comment?.body?.trim();
    const isBot =
      payload.sender?.type === "Bot" ||
      payload.comment?.user?.type === "Bot" ||
      (github?.slug !== undefined && payload.sender?.login === `${github.slug}[bot]`);
    if (
      payload.action !== "created" ||
      !issueUrl ||
      commentId === undefined ||
      !body ||
      installationId === undefined ||
      isBot
    ) {
      return c.json({ received: true });
    }
    try {
      await pullCommentFromGithub(deps, {
        installationId: String(installationId),
        issueUrl,
        externalCommentId: String(commentId),
        body,
        authorName: payload.comment?.user?.login ?? payload.sender?.login ?? "GitHub user",
      });
      return c.json({ received: true });
    } catch (err) {
      console.error(`[webhooks] failed to sync github comment from ${JSON.stringify(issueUrl)}:`, err);
      return c.json({ error: "Processing failed" }, 500);
    }
  }

  try {
    const result = await requireModule(c.get("store"), "integrations").applyConnectionEvent({
      eventId: `github:${deliveryId}`,
      eventType: `${type}.${payload.action ?? ""}`,
      provider: "github",
      removedExternalId: uninstalled ? String(installationId) : null,
    });
    return c.json(result === "applied" ? { received: true } : { received: true, duplicate: true });
  } catch (err) {
    console.error(`[webhooks] failed to apply github ${type}:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
});

const slackEvent = z.object({
  type: z.string(),
  challenge: z.string().optional(),
  event_id: z.string().optional(),
  team_id: z.string().optional(),
  event: z
    .object({
      type: z.string(),
      tokens: z.object({ bot: z.array(z.string()).optional() }).optional(),
    })
    .optional(),
});

// Slack's Events API, for our Slack app. Two events change anything: the app
// was removed from a workspace, or its bot token there was revoked. Either
// way that workspace's connections go, for every Team that had one, and
// their destinations with them. Slack wants an answer within three seconds
// and sends an event again when it doesn't get one; the event id makes the
// second one a no-op.
export const slackWebhook = new Hono<AppEnv>()
  .post("/slack", async (c) => {
    const secret = c.get("deps").integrations.slack?.signingSecret;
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

    let payload: z.infer<typeof slackEvent>;
    try {
      const parsed = slackEvent.safeParse(JSON.parse(raw));
      if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
      payload = parsed.data;
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }
    // Slack checks the URL once, when it is set in the app's settings.
    if (payload.type === "url_verification") return c.json({ challenge: payload.challenge ?? "" });
    if (payload.type !== "event_callback" || !payload.event || !payload.event_id) return c.json({ received: true });

    const type = payload.event.type;
    // `tokens.bot` lists the bot users whose token was revoked. A user's own
    // token being revoked (`tokens.oauth`) leaves the bot's working.
    const removed =
      type === "app_uninstalled" || (type === "tokens_revoked" && (payload.event.tokens?.bot?.length ?? 0) > 0);

    try {
      const result = await requireModule(c.get("store"), "integrations").applyConnectionEvent({
        eventId: `slack:${payload.event_id}`,
        eventType: type,
        provider: "slack",
        removedExternalId: removed && payload.team_id ? payload.team_id : null,
      });
      return c.json(result === "applied" ? { received: true } : { received: true, duplicate: true });
    } catch (err) {
      // 500 so Slack sends it again; nothing was recorded.
      console.error(`[webhooks] failed to apply slack ${JSON.stringify(type)}:`, err);
      return c.json({ error: "Processing failed" }, 500);
    }
  })
  .post("/slack/interactions", handleSlackInteraction);

const linearEvent = z.object({
  type: z.string(),
  action: z.string(),
  organizationId: z.string().optional(),
  actor: z.object({ type: z.string().optional(), name: z.string().optional() }).loose().optional(),
  data: z
    .object({
      id: z.string().optional(),
      issueId: z.string().optional(),
      body: z.string().optional(),
      botActor: z.unknown().optional(),
      issue: z.object({ id: z.string().optional() }).loose().optional(),
      user: z.object({ name: z.string().optional(), isMe: z.boolean().optional() }).loose().optional(),
    })
    .loose()
    .optional(),
  updatedFrom: z.record(z.string(), z.unknown()).optional(),
});

// Our Linear app's webhook, set once in the app's settings and sent for every
// workspace that approved it. Two events change anything: an issue's state
// changed, which moves the report it was filed for (integrations/linear-sync.ts),
// and the app's access to a workspace was revoked, which removes that
// workspace's connections, for every Team that had one, and their
// destinations with them. Linear wants a 200 within five seconds.
export const linearWebhook = new Hono<AppEnv>().post("/linear", async (c) => {
  const deps = c.get("deps");
  const secret = deps.integrations.linear?.webhookSecret;
  if (!secret) {
    console.error(
      "[webhooks] Linear isn't set up (LINEAR_CLIENT_ID, LINEAR_CLIENT_SECRET, LINEAR_WEBHOOK_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const raw = await c.req.text();
  if (!(await verifyLinearSignature(raw, c.req.header("linear-signature"), secret))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  let payload: z.infer<typeof linearEvent>;
  try {
    const parsed = linearEvent.safeParse(JSON.parse(raw));
    if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
    payload = parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const { type, action, organizationId } = payload;
  if (!organizationId) return c.json({ received: true });

  // Issue events aren't recorded: Linear sends one for every change to every
  // issue in the workspace. Only a state change matters, and it is applied as
  // the issue is when it is read, so one handled twice changes nothing.
  if (type === "Issue") {
    const issueId = payload.data?.id;
    const stateChanged = action === "update" && payload.updatedFrom !== undefined && "stateId" in payload.updatedFrom;
    if (!stateChanged || !issueId) return c.json({ received: true });
    try {
      const moved = await pullStatusFromLinear(deps, { organizationId, issueId });
      // After the answer: Linear wants one within five seconds.
      if (moved) {
        runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "linear"));
        runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "linear" }));
        runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
      }
      return c.json({ received: true });
    } catch (err) {
      console.error(
        `[webhooks] failed to sync linear issue ${JSON.stringify(issueId)}'s status:`,
        err instanceof Error ? err.message : err,
      );
      return c.json({ error: "Processing failed" }, 500);
    }
  }

  if (type === "Comment") {
    const commentId = payload.data?.id;
    const issueId = payload.data?.issueId ?? payload.data?.issue?.id;
    const body = payload.data?.body?.trim();
    const isBot =
      payload.data?.botActor != null ||
      payload.actor?.type === "application" ||
      payload.actor?.type === "integration" ||
      payload.data?.user?.isMe === true;
    if (action !== "create" || !commentId || !issueId || !body || isBot) return c.json({ received: true });
    try {
      await pullCommentFromLinear(deps, {
        organizationId,
        issueId,
        externalCommentId: commentId,
        body,
        authorName: payload.data?.user?.name ?? payload.actor?.name ?? "Linear user",
      });
      return c.json({ received: true });
    } catch (err) {
      console.error(
        `[webhooks] failed to sync linear comment on issue ${JSON.stringify(issueId)}:`,
        err instanceof Error ? err.message : err,
      );
      return c.json({ error: "Processing failed" }, 500);
    }
  }

  if (type !== "OAuthApp" || action !== "revoked") return c.json({ received: true });
  const deliveryId = c.req.header("linear-delivery");
  if (!deliveryId) return c.json({ error: "Missing Linear-Delivery" }, 400);
  try {
    const result = await requireModule(c.get("store"), "integrations").applyConnectionEvent({
      eventId: `linear:${deliveryId}`,
      eventType: `${type}.${action}`,
      provider: "linear",
      removedExternalId: organizationId,
    });
    return c.json(result === "applied" ? { received: true } : { received: true, duplicate: true });
  } catch (err) {
    // 500 so Linear sends it again; nothing was recorded.
    console.error("[webhooks] failed to apply linear OAuthApp.revoked:", err);
    return c.json({ error: "Processing failed" }, 500);
  }
});

// A Shortcut workspace's outgoing webhook, one per connection: the path
// names the connection, whose sealed secret signs the body (`Payload-
// Signature`). A story Tellfix filed moving to another workflow state moves
// its report to the side the story is on now (integrations/shortcut-sync.ts).
// Every other event (any change to any story, epic or comment in the
// workspace) is answered and ignored. Nothing is recorded: a move is applied
// as the story is when it is read, so one handled twice changes nothing.
export const shortcutWebhook = new Hono<AppEnv>().post("/shortcut/:connectionId", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.shortcut;
  if (!settings) {
    console.error("[webhooks] Shortcut isn't set up (INTEGRATIONS_ENCRYPTION_KEY) - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const raw = await c.req.text();
  const integrations = requireModule(c.get("store"), "integrations");
  const conn = await integrations.getConnection(c.req.param("connectionId"));
  // Disconnected: Shortcut gives no way to remove the webhook through the
  // API, so it may keep sending until an admin deletes it there.
  if (!conn || conn.provider !== "shortcut") return c.json({ error: "Unknown webhook" }, 404);
  let creds: ShortcutCredentials;
  try {
    creds = await openShortcut(settings, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // 500 so Shortcut sends it again once the key is put back.
    reportUnreadableToken(conn, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  if (!(await verifyShortcutSignature(raw, c.req.header("payload-signature"), creds.webhookSecret))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const storyIds = shortcutStoriesMoved(payload);
  if (storyIds.length === 0) return c.json({ received: true });
  // Newest slug first: a story filed before a slug change keeps its old URL.
  const slugs = [...new Set([creds.slug, ...creds.pastSlugs])];
  const appUrl = appUrlOf(settings);
  const candidates = storyIds.map((storyId) => ({
    storyId,
    urls: slugs.map((slug) => shortcutStoryUrl(slug, storyId, appUrl)),
  }));
  let deliveries: DeliveryRecord[];
  try {
    deliveries = await integrations.findSentDeliveries(
      "shortcut",
      candidates.flatMap((candidate) => candidate.urls),
    );
  } catch (err) {
    console.error("[webhooks] failed to look up shortcut deliveries:", err);
    return c.json({ error: "Processing failed" }, 500);
  }
  const byUrl = new Map<string, DeliveryRecord>();
  for (const delivery of deliveries) {
    if (delivery.externalUrl && !byUrl.has(delivery.externalUrl)) byUrl.set(delivery.externalUrl, delivery);
  }
  const matched: Array<{ storyId: number; delivery: DeliveryRecord }> = [];
  for (const { storyId, urls } of candidates) {
    const delivery = urls.map((url) => byUrl.get(url)).find((found) => found !== undefined);
    if (delivery) matched.push({ storyId, delivery });
  }
  const outcome = await runWebhookSyncBatch(c, deps, {
    provider: "shortcut",
    items: matched,
    label: ({ storyId }) => `shortcut story ${storyId}`,
    pull: ({ delivery }) => pullStatusFromShortcut(deps, { connectionId: conn.id, delivery }),
  });
  if (outcome === "failed") return c.json({ error: "Processing failed" }, 500);
  return c.json({ received: true });
});

const azureDevopsEvent = z.object({
  eventType: z.string().optional(),
  resource: z
    .object({
      // In a workitem.updated event, `resource.id` is the update's number:
      // the work item's is `workItemId`, or the revision's `id`.
      workItemId: z.number().int().positive().optional(),
      fields: z.record(z.string(), z.unknown()).optional(),
      revision: z.object({ id: z.number().int().positive().optional() }).loose().optional(),
    })
    .loose()
    .optional(),
});

/** Extracts the incoming webhook secret from `X-Tellfix-Secret` (registered
 *  automatically) or `Authorization` (Bearer / Basic password fallback for
 *  manual Service Hook setups). */
function adoIncomingSecret(c: { req: { header: (name: string) => string | undefined } }): string | undefined {
  const direct = c.req.header(AZURE_DEVOPS_SECRET_HEADER.toLowerCase());
  if (direct) return direct.trim();
  const auth = c.req.header("authorization");
  if (!auth) return undefined;
  if (auth.startsWith("Bearer ")) return auth.slice("Bearer ".length).trim();
  if (auth.startsWith("Basic ")) {
    try {
      const decoded = atob(auth.slice("Basic ".length).trim());
      const colon = decoded.indexOf(":");
      return colon >= 0 ? decoded.slice(colon + 1) : decoded;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

// An Azure DevOps Service Hook for a project's destination, at
// /webhooks/azure-devops/<projectId>. Authenticated by the per-destination
// secret encrypted at rest with INTEGRATIONS_ENCRYPTION_KEY and compared in
// constant time. On workitem.updated with a System.State change, fetches the
// live work item state and updates Tellfix triage without echo loops.
export const azureDevopsWebhook = new Hono<AppEnv>().post("/azure-devops/:projectId", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.azureDevops;
  if (!settings) {
    console.error("[webhooks] Azure DevOps isn't set up (INTEGRATIONS_ENCRYPTION_KEY) - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const projectId = c.req.param("projectId");
  const integrations = requireModule(c.get("store"), "integrations");
  const dest = (await integrations.listDestinations(projectId)).find(
    (d): d is Extract<DestinationRecord, { provider: "azure-devops" }> => d.provider === "azure-devops",
  );
  if (!dest) return c.json({ error: "Not found" }, 404);
  const sealed = dest.config.hook?.secret;
  if (!sealed) return c.json({ error: "Invalid secret" }, 401);
  let expected: string;
  try {
    expected = await openAdoWebhookSecret(settings, dest.projectId, dest.connectionId, sealed);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    const conn = await integrations.getConnection(dest.connectionId);
    if (conn) reportUnreadableToken(conn, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  if (!(await verifyAzureDevopsSecret(adoIncomingSecret(c), expected))) {
    return c.json({ error: "Invalid secret" }, 401);
  }
  let payload: z.infer<typeof azureDevopsEvent>;
  try {
    const parsed = azureDevopsEvent.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
    payload = parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  if (payload.eventType !== "workitem.updated") return c.json({ received: true });
  const resource = payload.resource;
  const stateChanged = resource?.fields !== undefined && "System.State" in resource.fields;
  const workItemId = resource?.workItemId ?? resource?.revision?.id;
  if (!stateChanged || workItemId === undefined) return c.json({ received: true });
  try {
    const moved = await pullStatusFromAzureDevops(deps, { destination: dest, workItemId });
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "azure-devops"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "azure-devops" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
    return c.json({ received: true });
  } catch (err) {
    console.error(
      `[webhooks] failed to sync azure-devops work item #${workItemId}'s status:`,
      err instanceof Error ? err.message : err,
    );
    return c.json({ error: "Processing failed" }, 500);
  }
});

const jiraEvent = z.object({
  webhookEvent: z.string(),
  issue: z.object({ key: z.string().min(1).max(100), self: z.string().max(2000) }).optional(),
  changelog: z
    .object({ items: z.array(z.object({ field: z.string().optional(), fieldId: z.string().optional() })).optional() })
    .optional(),
  comment: z
    .object({
      id: z.union([z.string(), z.number()]).optional(),
      body: z.unknown().optional(),
      // Set when the comment is restricted to a Jira role or group.
      visibility: z.unknown().optional(),
      author: z
        .object({
          displayName: z.string().optional(),
          accountType: z.string().optional(),
        })
        .loose()
        .optional(),
    })
    .loose()
    .optional(),
});

// Jira's dynamic webhook for our Atlassian app: an issue changed on a site
// with a destination that syncs. Only a change of status does anything: the
// report follows the issue across the line between to do and done
// (integrations/jira-sync.ts). Each delivery carries a JWT signed with the
// app's client secret. Not recorded: a status is applied as the issue is when
// read, so one handled twice changes nothing.
export const jiraWebhook = new Hono<AppEnv>().post("/jira", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.jira;
  if (!settings) {
    console.error(
      "[webhooks] Jira isn't set up (JIRA_CLIENT_ID, JIRA_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const ok = await verifyJiraWebhookJwt(c.req.header("authorization"), {
    secret: settings.clientSecret,
    audience: settings.clientId,
  });
  if (!ok) return c.json({ error: "Invalid signature" }, 401);

  let payload: z.infer<typeof jiraEvent>;
  try {
    const parsed = jiraEvent.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
    payload = parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  if (payload.webhookEvent === "comment_created") {
    const commentId = payload.comment?.id;
    const isBot = payload.comment?.author?.accountType === "app";
    // A comment Jira shows only to a role or group is not for the whole Team.
    const restricted = payload.comment?.visibility != null;
    const body = extractJiraCommentText(payload.comment?.body);
    if (!payload.issue || commentId === undefined || !body || isBot || restricted) return c.json({ received: true });
    try {
      await pullCommentFromJira(deps, {
        issue: payload.issue,
        externalCommentId: String(commentId),
        body,
        authorName: payload.comment?.author?.displayName ?? "Jira user",
      });
      return c.json({ received: true });
    } catch (err) {
      console.error(`[webhooks] failed to sync jira comment from ${JSON.stringify(payload.issue.key)}:`, err);
      return c.json({ error: "Processing failed" }, 500);
    }
  }
  const statusChanged = (payload.changelog?.items ?? []).some((i) => i.fieldId === "status" || i.field === "status");
  if (payload.webhookEvent !== "jira:issue_updated" || !statusChanged || !payload.issue)
    return c.json({ received: true });
  try {
    const moved = await pullStatusFromJira(deps, payload.issue);
    // After the answer, as for GitHub: Jira gives up on a slow webhook.
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "jira"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "jira" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
    return c.json({ received: true });
  } catch (err) {
    console.error(`[webhooks] failed to sync jira issue status from ${JSON.stringify(payload.issue.key)}:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
});

const gitlabEvent = z.object({
  object_kind: z.string().optional(),
  project: z.object({ id: z.number().int() }).loose(),
  object_attributes: z
    .object({ action: z.string().optional(), iid: z.number().int().optional(), url: z.string().optional() })
    .loose()
    .optional(),
});

// A GitLab project webhook Tellfix made for a destination (integrations/gitlab.ts),
// one per project, at /webhooks/gitlab/<connection id>. Each event carries the
// secret token the hook was made with in X-Gitlab-Token; it is worked out
// again from the connection and the project the event is about, so a hook
// can only speak for its own project. An issue closed or reopened moves the
// report it was filed for (integrations/gitlab-sync.ts). GitLab turns a hook
// off after it fails four times in a row, so an event that changes nothing is
// still answered 200; one for a connection that's gone is a 404, which ends a
// hook nobody removed.
export const gitlabWebhook = new Hono<AppEnv>().post("/gitlab/:connectionId", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.gitlab;
  if (!settings) {
    console.error("[webhooks] GitLab isn't set up (INTEGRATIONS_ENCRYPTION_KEY) - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const conn = await requireModule(c.get("store"), "integrations").getConnection(c.req.param("connectionId"));
  if (conn?.provider !== "gitlab") return c.json({ error: "Not found" }, 404);
  const raw = await c.req.text();
  let payload: z.infer<typeof gitlabEvent>;
  try {
    const parsed = gitlabEvent.safeParse(JSON.parse(raw));
    if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
    payload = parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const expected = await gitlabHookSecret(settings, conn.id, payload.project.id);
  if (!(await verifyGitlabToken(c.req.header("x-gitlab-token"), expected))) {
    return c.json({ error: "Invalid token" }, 401);
  }

  // Issue events aren't recorded: a close or reopen is applied as the issue
  // is when it is read, so one handled twice changes nothing.
  const event = c.req.header("x-gitlab-event");
  const isIssue = event === "Issue Hook" || event === "Confidential Issue Hook";
  const action = payload.object_attributes?.action;
  const iid = payload.object_attributes?.iid;
  if (!isIssue || (action !== "close" && action !== "reopen") || iid === undefined) return c.json({ received: true });
  const issueUrl = payload.object_attributes?.url ?? `${payload.project.id}#${iid}`;
  try {
    const moved = await pullStatusFromGitlab(deps, { connection: conn, projectId: payload.project.id, iid });
    // After the answer: GitLab wants one within ten seconds.
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "gitlab"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "gitlab" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
    return c.json({ received: true });
  } catch (err) {
    console.error(
      `[webhooks] failed to sync gitlab issue status from ${JSON.stringify(issueUrl)}:`,
      err instanceof Error ? err.message : err,
    );
    return c.json({ error: "Processing failed" }, 500);
  }
});

// A ClickUp destination's webhook: the path names the connection and the
// project, whose ClickUp destination keeps the webhook's id and its sealed
// secret, which signs the body (`X-Signature`). A task Tellfix filed
// changing status moves its report to the side the task is on now
// (integrations/clickup-sync.ts). A deleted task leaves its report as it is:
// deleting a task isn't finishing it. Nothing is recorded: a move is applied
// as the task is when it is read, so one handled twice changes nothing.
export const clickupWebhook = new Hono<AppEnv>().post("/clickup/:connectionId/:projectId", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.clickup;
  if (!settings) {
    console.error("[webhooks] ClickUp isn't set up (CLICKUP_CLIENT_ID, CLICKUP_CLIENT_SECRET) - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const raw = await c.req.text();
  const connectionId = c.req.param("connectionId");
  const projectId = c.req.param("projectId");
  const integrations = requireModule(c.get("store"), "integrations");
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "clickup" && t.connection.id === connectionId,
  );
  const config = target?.destination.provider === "clickup" ? target.destination.config : null;
  // Removed or moved: its webhook was removed with it, or will be.
  if (!target || !config?.webhook) return c.json({ error: "Unknown webhook" }, 404);
  let secret: string;
  try {
    secret = await openWebhookSecret(settings, target.connection, projectId, config.webhook);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // 500 so ClickUp sends it again once the key is put back.
    reportUnreadableToken(target.connection, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  // Another webhook's event: an older one for this project, not yet gone,
  // signs with its own secret. Taken and dropped, so ClickUp doesn't count
  // it as a failed delivery; nothing in it is acted on.
  const webhookId = (payload as { webhook_id?: unknown } | null)?.webhook_id;
  if (webhookId !== config.webhook.id) return c.json({ received: true });
  if (!(await verifyClickupSignature(raw, c.req.header("x-signature"), secret))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  const event = clickupTaskEvent(payload);
  // One Tellfix doesn't act on.
  if (!event || event.kind !== "status") return c.json({ received: true });
  try {
    const moved = await pullStatusFromClickup(deps, {
      connectionId,
      taskUrl: clickupTaskUrl(event.taskId, clickupAppUrlOf(settings)),
    });
    // After the answer: ClickUp gives up on a slow webhook.
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "clickup"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "clickup" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
  } catch (err) {
    console.error(`[webhooks] failed to sync clickup task ${event.taskId}'s status:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  return c.json({ received: true });
});

// A Trello card's webhook, one per card Tellfix filed with status sync on.
// The path names the connection; Trello signs the body and this address with
// our OAuth 2.0 client's secret (`X-Trello-Webhook`). Trello checks the
// address with a HEAD request before it makes a webhook, which has to answer
// 200. A card that moved list, or was archived or brought back, moves its
// report to the side the card is on now (integrations/trello-sync.ts): into
// the done list or the archive resolves it. An
// event for a card that no longer syncs (its destination changed or went,
// sync is off, the connection is gone) is answered 410, which makes Trello
// delete the webhook: Tellfix doesn't keep the ids to delete them itself.
// Nothing is recorded: a move is applied as the card is when it is read, so
// one handled twice changes nothing.
export const trelloWebhook = new Hono<AppEnv>()
  // Hono answers a HEAD with the GET route, without the body.
  .get("/trello/:connectionId", (c) => c.body(null, 200))
  .post("/trello/:connectionId", async (c) => {
    const deps = c.get("deps");
    const settings = deps.integrations.trello;
    if (!settings) {
      console.error("[webhooks] Trello isn't set up (TRELLO_CLIENT_ID, TRELLO_CLIENT_SECRET) - rejecting");
      return c.json({ error: "Webhooks not configured" }, 500);
    }
    const raw = await c.req.text();
    const connectionId = c.req.param("connectionId");
    const callbackUrl = trelloWebhookUrl(deps.options.publicUrl, connectionId);
    if (!(await verifyTrelloSignature(raw, callbackUrl, c.req.header("x-trello-webhook"), settings.clientSecret))) {
      return c.json({ error: "Invalid signature" }, 400);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }
    const conn = await requireModule(c.get("store"), "integrations").getConnection(connectionId);
    // Disconnected: Trello deletes the webhook on a 410.
    if (!conn || conn.provider !== "trello") return c.json({ error: "Unknown webhook" }, 410);
    const event = trelloCardEvent(payload);
    // One Tellfix doesn't act on (a comment, a label), or a card with no link to find it by.
    if (!event?.shortLink) return c.json({ received: true });
    const card = { connectionId, shortLink: event.shortLink };
    try {
      const sync = await cardSync(deps, card);
      if (sync === "stopped") return c.json({ error: "Card no longer syncs" }, 410);
      if (sync === "unknown") {
        // Not one a report names: Trello deletes the webhook of a card
        // that has had time to be recorded.
        return staleCard(event.cardId) ? c.json({ error: "Unknown card" }, 410) : c.json({ received: true });
      }
      // Sync is off for now: keep the webhook for when it comes back on.
      if (sync === "paused") return c.json({ received: true });
      const moved = await pullStatusFromTrello(deps, card);
      // After the answer: Trello gives up on a webhook slower than 30 seconds.
      if (moved) {
        runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "trello"));
        runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "trello" }));
        runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
      }
    } catch (err) {
      console.error(`[webhooks] failed to sync trello card ${event.shortLink}'s status:`, err);
      return c.json({ error: "Processing failed" }, 500);
    }
    return c.json({ received: true });
  });

// An Asana destination's webhook, on its project: the path names the
// connection, the project, and the webhook's key, and the project's Asana
// destination keeps the webhook's sealed secret, which signs the body
// (`X-Hook-Signature`, hex HMAC-SHA256). Making the webhook starts with a
// handshake: Asana POSTs an `X-Hook-Secret` header, which goes back in the
// answer. A task Tellfix filed being marked complete or incomplete moves its
// report to the side the task is on now (integrations/asana-sync.ts).
// Heartbeats (no events) are answered 200. Asana deletes a webhook after 24
// hours of failed deliveries, or on a 410: the answer for one whose
// destination changed or went, or whose connection is gone. A webhook that
// is still being saved has its key's time to tell it apart. Nothing is
// recorded: a change is applied as the task is when it is read, so one
// handled twice changes nothing.
export const asanaWebhook = new Hono<AppEnv>().post("/asana/:connectionId/:projectId/:key", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.asana;
  if (!settings) {
    console.error(
      "[webhooks] Asana isn't set up (ASANA_CLIENT_ID, ASANA_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const { connectionId, projectId, key } = c.req.param();
  const integrations = requireModule(c.get("store"), "integrations");
  const handshake = c.req.header("x-hook-secret");
  if (handshake !== undefined) {
    // Only for a webhook one of our connections is making: the secret comes
    // back to the call that makes it, which keeps it.
    const conn = await integrations.getConnection(connectionId);
    if (!conn || conn.provider !== "asana" || staleWebhookKey(key)) return c.json({ error: "Unknown webhook" }, 404);
    c.header("X-Hook-Secret", handshake);
    return c.body(null, 200);
  }
  const raw = await c.req.text();
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "asana",
  );
  const config = target?.destination.provider === "asana" ? target.destination.config : null;
  if (!target || !config?.webhook || target.connection.id !== connectionId || config.webhook.key !== key) {
    // One whose destination is still being saved is kept; any other
    // (replaced, or its destination changed or went) Asana deletes.
    return staleWebhookKey(key, config?.webhook?.key)
      ? c.json({ error: "Unknown webhook" }, 410)
      : c.json({ received: true });
  }
  let secret: string;
  try {
    secret = await openAsanaWebhookSecret(settings, target.connection, projectId, config.webhook);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // 500 so Asana sends it again once the key is put back.
    reportUnreadableToken(target.connection, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  if (!(await verifyAsanaSignature(raw, c.req.header("x-hook-signature"), secret))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const taskIds = asanaCompletedTasks(payload);
  if (taskIds.length === 0) return c.json({ received: true });
  const appUrl = asanaAppUrlOf(settings);
  const candidates = taskIds.map((taskId) => ({
    taskId,
    url: asanaTaskUrl(config.workspace.id, taskId, appUrl),
  }));
  let deliveries: DeliveryRecord[];
  try {
    deliveries = await integrations.findSentDeliveries(
      "asana",
      candidates.map((candidate) => candidate.url),
    );
  } catch (err) {
    console.error("[webhooks] failed to look up asana deliveries:", err);
    return c.json({ error: "Processing failed" }, 500);
  }
  const byUrl = new Map<string, DeliveryRecord>();
  for (const delivery of deliveries) {
    if (delivery.externalUrl && !byUrl.has(delivery.externalUrl)) byUrl.set(delivery.externalUrl, delivery);
  }
  const matched = candidates.flatMap(({ taskId, url }) => {
    const delivery = byUrl.get(url);
    return delivery ? [{ taskId, delivery }] : [];
  });
  // Bounded concurrency + 4s answer budget: Asana gives up on slow webhooks.
  const outcome = await runWebhookSyncBatch(c, deps, {
    provider: "asana",
    items: matched,
    label: ({ taskId }) => `asana task ${taskId}`,
    pull: ({ delivery }) => pullStatusFromAsana(deps, { connectionId, delivery }),
  });
  if (outcome === "failed") return c.json({ error: "Processing failed" }, 500);
  return c.json({ received: true });
});

// A Zendesk destination's webhook, called by the trigger Tellfix made with it
// whenever a ticket tagged for the project changes status. The path names
// the connection and the project, whose Zendesk destination keeps the
// webhook's id and its sealed signing secret, which signs the timestamp and
// the body (`X-Zendesk-Webhook-Signature`); a timestamp more than ten
// minutes off is refused, so a captured call can't be replayed later. A
// ticket Tellfix filed for this project moves its report to the side the
// ticket is on now (integrations/zendesk-sync.ts): solved or closed resolves
// it. Nothing is recorded: a move is applied as the ticket is when it is
// read, so one handled twice changes nothing.
export const zendeskWebhook = new Hono<AppEnv>().post("/zendesk/:connectionId/:projectId", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.zendesk;
  if (!settings) {
    console.error("[webhooks] Zendesk isn't set up (ZENDESK_CLIENT_ID, ZENDESK_CLIENT_SECRET) - rejecting");
    return c.json({ error: "Webhooks not configured" }, 500);
  }
  const raw = await c.req.text();
  const { connectionId, projectId } = c.req.param();
  const integrations = requireModule(c.get("store"), "integrations");
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "zendesk" && t.connection.id === connectionId,
  );
  const config = target?.destination.provider === "zendesk" ? target.destination.config : null;
  // Removed or moved: its webhook was removed with it, or will be.
  if (!target || !config?.webhook) return c.json({ error: "Unknown webhook" }, 404);
  // Another webhook's call (Zendesk names the webhook in a header): an older
  // one for this project, not yet gone, signs with its own secret. Taken and
  // dropped, so Zendesk doesn't count it as a failed delivery; nothing in it
  // is acted on.
  const webhookId = c.req.header("x-zendesk-webhook-id");
  if (webhookId !== undefined && webhookId !== config.webhook.id) return c.json({ received: true });
  let secret: string;
  try {
    secret = await openZendeskSecret(settings, target.connection, projectId, config.webhook);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    // 500 so Zendesk sends it again once the key is put back.
    reportUnreadableToken(target.connection, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  const signature = c.req.header("x-zendesk-webhook-signature");
  const timestamp = c.req.header("x-zendesk-webhook-signature-timestamp");
  if (!(await verifyZendeskSignature(raw, signature, timestamp, secret))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const event = zendeskTicketEvent(payload);
  if (!event) return c.json({ received: true });
  try {
    const moved = await pullStatusFromZendesk(deps, {
      connection: target.connection,
      projectId,
      ticketId: event.ticketId,
    });
    // After the answer: Zendesk gives up on a webhook slower than 12 seconds.
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "zendesk"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "zendesk" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
  } catch (err) {
    console.error(`[webhooks] failed to sync zendesk ticket ${event.ticketId}'s status:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  return c.json({ received: true });
});

// Our Intercom app's webhook: one address for every workspace the app is
// installed in, set on the app in the Developer Hub, and signed with the
// app's client secret (`X-Hub-Signature`, hex HMAC-SHA1). Intercom sends no
// signed timestamp, so a notification whose own `created_at` is over an hour
// old is dropped; one replayed sooner only moves the report to where the
// conversation already is. A conversation Tellfix filed being closed or
// reopened (or the customer replying, which reopens it) moves its report to
// the side the conversation is on now (integrations/intercom-sync.ts). The
// `ping` Intercom sends when the address is saved, and any other topic, is
// taken and dropped. Nothing is recorded: a move is applied as the
// conversation is when it is read, so one handled twice changes nothing.
export const intercomWebhook = new Hono<AppEnv>()
  // Intercom may check the address before it saves it.
  .get("/intercom", (c) => c.body(null, 200))
  .post("/intercom", async (c) => {
    const deps = c.get("deps");
    const settings = deps.integrations.intercom;
    if (!settings) {
      console.error("[webhooks] Intercom isn't set up (INTERCOM_CLIENT_ID, INTERCOM_CLIENT_SECRET) - rejecting");
      return c.json({ error: "Webhooks not configured" }, 500);
    }
    const raw = await c.req.text();
    if (!(await verifyIntercomSignature(raw, c.req.header("x-hub-signature"), settings.clientSecret))) {
      return c.json({ error: "Invalid signature" }, 400);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }
    const event = intercomConversationEvent(payload);
    if (!event) return c.json({ received: true });
    try {
      const moved = await pullStatusFromIntercom(deps, event);
      // After the answer: Intercom gives up on a webhook slower than 5 seconds.
      if (moved) {
        runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "intercom"));
        runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "intercom" }));
        runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
      }
    } catch (err) {
      console.error(`[webhooks] failed to sync intercom conversation ${event.conversationId}'s status:`, err);
      return c.json({ error: "Processing failed" }, 500);
    }
    return c.json({ received: true });
  });

// A Basecamp destination's webhook, on its project: the path names the
// connection, the project, and the webhook's key. Basecamp signs nothing, so
// the key is what proves the event came through that webhook: 32 random
// bytes made for it, of which the destination keeps only the SHA-256. A key
// the project's Basecamp destination doesn't keep (a replaced webhook, a
// destination changed or gone, a guess) is answered 404; Basecamp retries a
// few times, then turns that webhook off. An event only says which to-do to
// look at: a to-do Tellfix filed being completed or uncompleted moves its
// report to the side the to-do is on now, read back from Basecamp
// (integrations/basecamp-sync.ts): the payload itself is never trusted. The
// report is found by the to-do's id, among this destination's. Other events
// are answered 200 and change nothing. Nothing is recorded: a change is
// applied as the to-do is when it is read, so one handled twice changes
// nothing. A paused destination still syncs.
export const basecampWebhook = new Hono<AppEnv>().post("/basecamp/:connectionId/:projectId/:key", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.basecamp;
  if (!settings) {
    console.error(
      "[webhooks] Basecamp isn't set up (BASECAMP_CLIENT_ID, BASECAMP_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 503);
  }
  const { connectionId, projectId, key } = c.req.param();
  const integrations = requireModule(c.get("store"), "integrations");
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "basecamp",
  );
  const config = target?.destination.provider === "basecamp" ? target.destination.config : null;
  if (!target || !config || target.connection.id !== connectionId || !webhookKeyMatches(key, config.webhook?.keyHash)) {
    return c.json({ error: "Unknown webhook" }, 404);
  }
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const event = basecampTodoEvent(payload);
  if (!event) return c.json({ received: true });
  try {
    const moved = await pullStatusFromBasecamp(deps, {
      connectionId,
      destinationId: target.destination.id,
      todoId: event.todoId,
    });
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "basecamp"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "basecamp" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
  } catch (err) {
    console.error(`[webhooks] failed to sync Basecamp to-do ${event.todoId}'s status:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  return c.json({ received: true });
});

// A Wrike destination's webhooks, one on each folder it files into: the
// path names the connection, the project, and a key made for the
// destination's webhooks, and their secret is made from those
// (integrations/wrike.ts). Every request is signed with it
// (`X-Hook-Signature`, HMAC-SHA256 of the raw body, checked in constant
// time); one that isn't is refused. Making a webhook starts with Wrike's
// handshake, before the destination that names it is saved: a challenge in
// `X-Hook-Secret`, answered with HMAC-SHA256(secret, challenge) in ours, for
// a new key of a Wrike connection. After that, a key the project's Wrike
// destination doesn't keep is answered 410 once it is past being saved,
// which has Wrike suspend that webhook; one still being saved is answered
// 200. Events are an array; each TaskStatusChanged names a task, found by its
// id among this destination's deliveries and read back from Wrike before its
// report moves (integrations/wrike-sync.ts): the payload itself is never
// trusted. Wrike suspends a webhook after three failed deliveries or any 4xx
// but 408 and 429, so anything Tellfix can't use is answered 200; saving the
// destination again (or connecting again) turns a suspended one back on. A
// paused destination still syncs.
export const wrikeWebhook = new Hono<AppEnv>().post("/wrike/:connectionId/:projectId/:key", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.wrike;
  if (!settings) {
    console.error(
      "[webhooks] Wrike isn't set up (WRIKE_CLIENT_ID, WRIKE_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 503);
  }
  const { connectionId, projectId, key } = c.req.param();
  if (key.length > 200) return c.json({ error: "Unknown webhook" }, 404);
  const raw = await c.req.text();
  const secret = wrikeWebhookSecret(settings, connectionId, projectId, key);
  const signature = c.req.header("x-hook-signature");
  const challenge = c.req.header("x-hook-secret");
  // Wrike signs its events; whether it signs the handshake isn't documented,
  // so a handshake may come unsigned. Answering one only proves we hold the
  // secret: the challenge can't be JSON, so the answer can't sign an event.
  if ((challenge === undefined || signature !== undefined) && !(await verifyWrikeSignature(raw, signature, secret))) {
    return c.json({ error: "Invalid signature" }, 401);
  }
  const integrations = requireModule(c.get("store"), "integrations");
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "wrike",
  );
  const config = target?.destination.provider === "wrike" ? target.destination.config : null;
  const kept =
    !!target &&
    !!config?.webhook &&
    target.connection.id === connectionId &&
    wrikeWebhookKeyMatches(key, config.webhook.keyHash);
  if (challenge !== undefined) {
    // Only for a webhook one of our connections is making now, or one a
    // destination keeps (Wrike may check again when it is turned back on).
    const conn = await integrations.getConnection(connectionId);
    if (!conn || conn.provider !== "wrike" || (staleWrikeWebhookKey(key) && !kept))
      return c.json({ error: "Unknown webhook" }, 404);
    const answer = await wrikeHandshakeAnswer(challenge, secret);
    if (!answer) return c.json({ error: "Invalid challenge" }, 400);
    c.header("X-Hook-Secret", answer);
    return c.body(null, 200);
  }
  if (!kept || !target || !config?.webhook) {
    // One whose destination is still being saved is kept; any other
    // (replaced, or its destination changed or went) Wrike suspends.
    return staleWrikeWebhookKey(key) ? c.json({ error: "Unknown webhook" }, 410) : c.json({ received: true });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ received: true });
  }
  const hooks = new Set(config.webhook.hooks.map((h) => h.id));
  const events = wrikeStatusEvents(payload).filter((e) => !e.webhookId || hooks.has(e.webhookId));
  if (events.length === 0) return c.json({ received: true });
  let deliveries: DeliveryRecord[];
  try {
    deliveries = await integrations.findSentDeliveriesByExternalIds(
      "wrike",
      events.map((event) => event.taskId),
      target.destination.id,
    );
  } catch (err) {
    console.error("[webhooks] failed to look up Wrike deliveries:", err);
    return c.json({ error: "Processing failed" }, 500);
  }
  const byExternalId = new Map<string, DeliveryRecord>();
  for (const delivery of deliveries) {
    if (delivery.externalId && !byExternalId.has(delivery.externalId)) byExternalId.set(delivery.externalId, delivery);
  }
  const matched = events.flatMap(({ taskId }) => {
    const delivery = byExternalId.get(taskId);
    return delivery ? [{ taskId, delivery }] : [];
  });
  const outcome = await runWebhookSyncBatch(c, deps, {
    provider: "wrike",
    items: matched,
    label: ({ taskId }) => `Wrike task ${taskId}`,
    pull: ({ delivery }) =>
      pullStatusFromWrike(deps, {
        connectionId,
        destinationId: target.destination.id,
        delivery,
      }),
  });
  if (outcome === "failed") return c.json({ error: "Processing failed" }, 500);
  return c.json({ received: true });
});

// A Teamwork destination's webhooks on its project, one for TASK.COMPLETED
// and one for TASK.REOPENED: the path names the connection, the project and
// the webhooks' key, whose token signs every delivery
// (`X-Projects-Signature`, HMAC-SHA256 of the raw body, checked in constant
// time); one that isn't signed with it is refused. A key the project's
// Teamwork destination doesn't keep is answered 410 once it is past being
// saved (Teamwork drops the event, and turns off a webhook that drops
// three); one still being saved is answered 200. A completed or reopened
// task only says which task to look at: it is found by its id among this
// destination's deliveries and read back from Teamwork before its report
// moves (integrations/teamwork-sync.ts). Only a 200 within 5 seconds counts
// as delivered, so anything Tellfix can't use is answered 200, a slow one is
// answered 200 and finished after, and a change is applied as the task is
// when it is read, so one handled twice changes nothing.
export const teamworkWebhook = new Hono<AppEnv>().post("/teamwork/:connectionId/:projectId/:key", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.teamwork;
  if (!settings) {
    console.error(
      "[webhooks] Teamwork isn't set up (TEAMWORK_CLIENT_ID, TEAMWORK_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 503);
  }
  const { connectionId, projectId, key } = c.req.param();
  if (key.length > 200) return c.json({ error: "Unknown webhook" }, 404);
  const raw = await c.req.text();
  const token = teamworkWebhookToken(settings, connectionId, projectId, key);
  if (!(await verifyTeamworkSignature(raw, c.req.header("x-projects-signature"), token))) {
    return c.json({ error: "Invalid signature" }, 401);
  }
  const integrations = requireModule(c.get("store"), "integrations");
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "teamwork",
  );
  const config = target?.destination.provider === "teamwork" ? target.destination.config : null;
  const kept =
    !!target &&
    !!config?.webhook &&
    target.connection.id === connectionId &&
    teamworkWebhookKeyMatches(key, config.webhook.keyHash);
  if (!kept || !target) {
    // One whose destination is still being saved is kept; any other
    // (replaced, or its destination changed or went) Teamwork turns off.
    return staleTeamworkWebhookKey(key) ? c.json({ error: "Unknown webhook" }, 410) : c.json({ received: true });
  }
  // Nothing can be read until someone connects again.
  if (target.connection.status === "needs_reauth") return c.json({ received: true });
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ received: true });
  }
  const event = teamworkTaskEvent(payload, c.req.header("x-projects-event"));
  if (!event) return c.json({ received: true });
  const work = pullStatusFromTeamwork(deps, {
    connectionId,
    destinationId: target.destination.id,
    taskId: event.taskId,
  }).then(
    (moved) => {
      if (moved) void dispatchStatusMoveEffects(c, deps, "teamwork", moved);
      return true;
    },
    (err: unknown) => {
      console.error(`[webhooks] failed to sync Teamwork task ${event.taskId}'s status:`, err);
      return false;
    },
  );
  // Teamwork counts a delivery as failed when it takes over 5 seconds (a
  // rate-limited read can), so a slow one is answered 200 and finished
  // after; one that fails in time is answered 500, to be sent again.
  const outcome = await answerWithinBudget(c, work);
  if (outcome === "failed") return c.json({ error: "Processing failed" }, 500);
  return c.json({ received: true });
});

/**
 * What a Dodo event asks the store to change. Null for events that are only
 * recorded: not about a subscription, or a status we do not map. Throws for a
 * subscription event without an id, which the route answers with a 500.
 */
function subscriptionChange(
  dodo: DodoSettings,
  type: string,
  data: SubscriptionPayload,
  sentAt: Date,
): SubscriptionChange | null {
  if (!type.startsWith("subscription.")) return null;

  const dodoSubscriptionId = data.subscription_id;
  if (!dodoSubscriptionId) throw new Error("subscription event without subscription_id");

  const status = STATUS[data.status ?? ""];
  if (!status) {
    console.warn(`[webhooks] ignoring ${JSON.stringify(type)} with unmapped status ${JSON.stringify(data.status)}`);
    return null;
  }

  // Only needed the first time we see this subscription: the checkout we
  // started. `metadata.userId` is the only link back to the Account, since the
  // webhook arrives out-of-band with no session.
  const userId = data.metadata?.userId;
  const productId = data.product_id ?? "";
  const mapped = planForProductId(dodo, productId);
  const create = !userId
    ? { error: `${type} for unknown subscription and no metadata.userId` }
    : !mapped
      ? { error: `${type} references unconfigured product ${productId}` }
      : {
          userId,
          dodoCustomerId: data.customer?.customer_id ?? "",
          dodoProductId: productId,
          plan: mapped.plan,
          period: mapped.period,
        };

  return {
    dodoSubscriptionId,
    status,
    // Without one the stored date is kept (planSubscriptionWrite).
    currentPeriodEnd: data.next_billing_date ? new Date(data.next_billing_date) : null,
    sentAt,
    // A plan change (subscription.plan_changed, or any event after one) names
    // the new product; one we don't sell leaves the stored plan alone.
    product: mapped ? { dodoProductId: productId, plan: mapped.plan, period: mapped.period } : null,
    create,
  };
}

// Notion's one webhook subscription, made in the integration's settings and
// covering every workspace the integration is in. Making it sends
// `{ "verification_token": ... }` once: that is logged, to be pasted back in
// Notion's settings and set as NOTION_WEBHOOK_TOKEN, which then checks every
// event's `X-Notion-Signature` (`sha256=` and the hex HMAC-SHA256 of the
// body). A page Tellfix filed having its properties changed moves its
// report to the side the page is on now, read back from Notion, as events
// carry only ids (integrations/notion-sync.ts). Notion folds changes made
// within about a minute into one event and may send it a few minutes late,
// or again: a change is applied as the page is when it is read, so a late
// or repeated event changes nothing. Every other event is answered 200.
export const notionWebhook = new Hono<AppEnv>().post("/notion", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.notion;
  if (!settings) {
    console.error(
      "[webhooks] Notion isn't set up (NOTION_CLIENT_ID, NOTION_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 503);
  }
  const raw = await c.req.text();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const verification = notionVerificationToken(payload);
  if (verification !== null) {
    // Anyone can send one, so it changes nothing: it is only shown to whoever
    // reads the logs, to paste into Notion, and only while no token is set,
    // so nobody can fill the logs, or offer a token of their own, later.
    if (!settings.webhookToken) {
      console.log(
        `[webhooks] Notion sent a webhook subscription's verification token: ${verification}. Paste it into the subscription's Verify dialog in Notion's integration settings first (Notion takes only the token it sent), then set NOTION_WEBHOOK_TOKEN to it.`,
      );
    }
    return c.json({ received: true });
  }
  if (!settings.webhookToken) {
    console.error("[webhooks] NOTION_WEBHOOK_TOKEN isn't set - rejecting a Notion event");
    return c.json({ error: "Webhooks not configured" }, 503);
  }
  if (!(await verifyNotionSignature(raw, c.req.header("x-notion-signature"), settings.webhookToken))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  const event = notionPropertiesEvent(payload);
  if (!event) return c.json({ received: true });
  try {
    const moved = await pullStatusFromNotion(deps, event);
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "notion"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "notion" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
  } catch (err) {
    console.error(`[webhooks] failed to sync notion page ${event.pageId}'s status:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  return c.json({ received: true });
});

// A monday.com destination's board webhook, on its status column: the path
// names the connection and the project, whose monday destination says which
// board and column count. Making the webhook starts with a challenge: monday
// POSTs `{ "challenge": ... }`, which goes back as it came. Every event after
// it carries a JWT in `Authorization`, signed with our app's signing secret
// (MONDAY_SIGNING_SECRET) and naming the account, which has to be the
// connection's. An item Tellfix filed having its status changed moves its
// report to the side the item is on now, read back from monday
// (integrations/monday-sync.ts). An event for a board, column or connection
// the destination no longer has (one whose webhook couldn't be removed) is
// answered 200 and changes nothing, so monday doesn't retry it. Nothing is
// recorded: a change is applied as the item is when it is read, so one
// handled twice changes nothing.
export const mondayWebhook = new Hono<AppEnv>().post("/monday/:connectionId/:projectId", async (c) => {
  const deps = c.get("deps");
  const settings = deps.integrations.monday;
  if (!settings) {
    console.error(
      "[webhooks] monday.com isn't set up (MONDAY_CLIENT_ID, MONDAY_CLIENT_SECRET, MONDAY_SIGNING_SECRET, INTEGRATIONS_ENCRYPTION_KEY) - rejecting",
    );
    return c.json({ error: "Webhooks not configured" }, 503);
  }
  const { connectionId, projectId } = c.req.param();
  const integrations = requireModule(c.get("store"), "integrations");
  const raw = await c.req.text();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const challenge = mondayChallenge(payload);
  if (challenge !== null) {
    // Only for a webhook one of our monday connections is making.
    const conn = await integrations.getConnection(connectionId);
    if (!conn || conn.provider !== "monday") return c.json({ error: "Unknown webhook" }, 404);
    return c.json({ challenge });
  }
  // Signed for this webhook's address: a token meant for another of ours doesn't count here.
  const claims = await verifyMondayJwt(c.req.header("authorization"), settings.signingSecret, {
    audience: mondayWebhookUrl(deps.options.publicUrl, connectionId, projectId),
  });
  if (!claims) return c.json({ error: "Invalid signature" }, 401);
  const event = mondayStatusEvent(payload);
  if (!event) return c.json({ received: true });
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "monday",
  );
  const config = target?.destination.provider === "monday" ? target.destination.config : null;
  if (
    !target ||
    !config?.status ||
    target.connection.id !== connectionId ||
    // Signed for another account: not this connection's webhook.
    claims.accountId !== target.connection.externalId ||
    config.board.id !== event.boardId ||
    config.status.column.id !== event.columnId
  ) {
    return c.json({ received: true });
  }
  try {
    const moved = await pullStatusFromMonday(deps, {
      connectionId,
      destinationId: target.destination.id,
      itemId: event.itemId,
    });
    if (moved) {
      runInBackground(c, pushStatusEverywhere(deps, moved.from, moved.issue, "monday"));
      runInBackground(c, sendIssueStatusEvents(deps, [moved], { type: "monday" }));
      runInBackground(c, sendResolutionEmailsForMoves(deps, [moved]));
    }
  } catch (err) {
    console.error(`[webhooks] failed to sync monday.com item ${event.itemId}'s status:`, err);
    return c.json({ error: "Processing failed" }, 500);
  }
  return c.json({ received: true });
});
