import {
  createGithubIssueComment,
  createJiraIssueComment,
  createLinearIssueComment,
  JiraApiError,
  LinearApiError,
  parseGithubIssueUrl,
  parseJiraIssueUrl,
} from "@tellfix/integrations";
import type { CommentSyncErrorCode, CommentSyncProvider, IntegrationProvider } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type {
  ConnectionRecord,
  DeliveryRecord,
  DestinationRecord,
  IssueCommentRecord,
  IssueRecord,
} from "../store/types.ts";
import { jiraAccess } from "./jira.ts";
import { jiraEventTarget, type JiraIssueEvent } from "./jira-sync.ts";
import { linearAccess } from "./linear.ts";
import type { SentItem, SyncTarget } from "./status-sync.ts";
import { PROVIDER_NAME, reportUnreadableToken } from "./tokens.ts";

// Two-way comment sync for GitHub, Linear, and Jira, modeled on status-sync.ts
// and syncs.ts. Destinations opt in via `syncComments: true` (absent means off).
// Outbound comments record their `(provider, destinationId, externalCommentId)`
// in `issue_comment_links` so inbound webhooks for Tellfix-originated comments
// or replayed deliveries never create duplicate rows or echo loops.

const ZERO_WIDTH_SPACE = "\u200B";
// A backtick fence's info string may not contain a backtick (CommonMark), so
// "``` a`b" opens no code block and must not shield the lines after it.
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})/;
const URL_RE = /^https?:\/\/[^\s<>()]+/i;
const EMAIL_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9._%+-]*[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/;
const ALNUM_RE = /[A-Za-z0-9]/;

const TELLFIX_COMMENT_MARKER_END_RE = /\s*<!--\s*tellfix:comment:([a-zA-Z0-9_-]+)\s*-->\s*$/;
const VIA_TELLFIX_HEADER_RE =
  /^(?:\*{1,2}|_{1,2})?([^\n>][^\n]*?)(?:\*{1,2}|_{1,2})?\s+\(via Tellfix\):?[ \t]*(?:\r?\n)+([\s\S]*)$/;

// In-process tracker of outbound comment pushes so an inbound webhook that
// arrives while `POST .../comment` is still in flight (or before
// `recordExternalCommentLink` commits) waits before checking deduplication.
const inFlightPushes = new Map<string, Set<Promise<void>>>();

function pushKey(provider: CommentSyncProvider, destinationId: string, issueId: string): string {
  return `${provider}:${destinationId}:${issueId}`;
}

async function trackInFlightPush(key: string, fn: () => Promise<void>): Promise<void> {
  let set = inFlightPushes.get(key);
  if (!set) {
    set = new Set();
    inFlightPushes.set(key, set);
  }
  const task = fn();
  set.add(task);
  try {
    await task;
  } finally {
    set.delete(task);
    if (set.size === 0) inFlightPushes.delete(key);
  }
}

async function awaitInFlightPushes(key: string): Promise<void> {
  const set = inFlightPushes.get(key);
  if (!set || set.size === 0) return;
  await Promise.allSettled(set);
}

/** Finds the end index (exclusive) of a fenced code block starting at `start`. */
function scanFencedCodeEnd(body: string, start: number, fence: string): number {
  const ch = fence[0] ?? "`";
  const closeRe = new RegExp(`^[ \\t]{0,3}${ch}{${fence.length},}[ \\t]*$`);
  const firstNl = body.indexOf("\n", start);
  if (firstNl === -1) return body.length;
  let lineStart = firstNl + 1;
  while (lineStart < body.length) {
    const nl = body.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? body.length : nl;
    const line = body.slice(lineStart, lineEnd).replace(/\r$/, "");
    if (closeRe.test(line)) {
      return nl === -1 ? body.length : nl + 1;
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return body.length;
}

/** Finds the end index (exclusive) of a backtick inline code span, or -1 if unmatched. */
function scanInlineCodeEnd(body: string, start: number): number {
  let run = 0;
  while (start + run < body.length && body[start + run] === "`") run++;
  let i = start + run;
  while (i < body.length) {
    // Treated as ending at the line: a span may cross a single newline, but a
    // list item or heading on the next line would end it first. Unmatched, the
    // text is scanned for mentions, which errs toward neutralizing.
    if (body[i] === "\n") return -1;
    if (body[i] === "`") {
      let closeRun = 0;
      while (i + closeRun < body.length && body[i + closeRun] === "`") closeRun++;
      if (closeRun === run) return i + closeRun;
      i += closeRun;
      continue;
    }
    i++;
  }
  return -1;
}

/**
 * Neutralizes `@handle` (and `@org/team`) mentions in Markdown by inserting a
 * zero-width space after `@`, so posting a Tellfix comment to GitHub or Linear
 * never pings unrelated external users. Skips fenced code blocks (backticks and
 * tildes), paired inline code spans, URLs, and email addresses.
 */
export function neutralizeMarkdownMentions(body: string): string {
  let out = "";
  let i = 0;
  while (i < body.length) {
    const atLineStart = i === 0 || body[i - 1] === "\n";
    if (atLineStart) {
      const rest = body.slice(i);
      const fenceMatch = FENCE_OPEN_RE.exec(rest);
      if (fenceMatch?.[1]) {
        const end = scanFencedCodeEnd(body, i, fenceMatch[1]);
        out += body.slice(i, end);
        i = end;
        continue;
      }
    }

    // An escaped backtick opens no code span.
    if (body[i] === "\\" && body[i + 1] === "`") {
      out += "\\`";
      i += 2;
      continue;
    }

    if (body[i] === "`") {
      const end = scanInlineCodeEnd(body, i);
      if (end !== -1) {
        out += body.slice(i, end);
        i = end;
        continue;
      }
      // Stray unmatched backtick: treat as plain text so it cannot shield later @mentions.
      out += "`";
      i++;
      continue;
    }

    if (body[i] === "h" || body[i] === "H") {
      const urlMatch = URL_RE.exec(body.slice(i));
      if (urlMatch) {
        out += urlMatch[0];
        i += urlMatch[0].length;
        continue;
      }
    }

    const prev = i > 0 ? (body[i - 1] ?? "") : "";
    if (ALNUM_RE.test(body[i] ?? "") && !ALNUM_RE.test(prev)) {
      const emailMatch = EMAIL_RE.exec(body.slice(i));
      if (emailMatch) {
        out += emailMatch[0];
        i += emailMatch[0].length;
        continue;
      }
    }

    if (body[i] === "@" && !ALNUM_RE.test(prev) && ALNUM_RE.test(body[i + 1] ?? "")) {
      out += `@${ZERO_WIDTH_SPACE}`;
      i++;
      continue;
    }

    out += body[i];
    i++;
  }
  return out;
}

export interface CommentSync {
  provider: CommentSyncProvider;
  available(deps: Deps): boolean;
  post(
    deps: Deps,
    target: SyncTarget,
    item: SentItem,
    comment: { id: string; body: string; authorName: string },
  ): Promise<{ ok: true; externalCommentId: string } | { ok: false; error: string; errorCode?: CommentSyncErrorCode }>;
}

const MAX_SYNC_ERROR_LEN = 500;

/** Sanitizes an outbound sync error string for safe storage and UI display. */
export function sanitizeSyncError(raw: string): string {
  let noControls = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    noControls += code < 0x20 || code === 0x7f ? " " : raw[i];
  }
  const cleaned = noControls
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    .replace(/\b(lin_api_|lin_oauth_|ghp_|ghs_|gho_|ghu_|xox[abp]-)[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Comment sync failed";
  return cleaned.length > MAX_SYNC_ERROR_LEN ? `${cleaned.slice(0, MAX_SYNC_ERROR_LEN - 1)}…` : cleaned;
}

/** The destination a delivery went through, when it belongs to `provider` and
 *  has `syncComments: true` (opt-in; absent means off). */
export function syncingComments(
  provider: IntegrationProvider,
  targets: SyncTarget[],
  destinationId: string,
): SyncTarget | undefined {
  const target = targets.find((t) => t.destination.id === destinationId);
  if (target?.destination.provider !== provider) return undefined;
  const config = target.destination.config;
  if (!("syncComments" in config) || config.syncComments !== true) return undefined;
  return target;
}

function formatMarkdownComment(authorName: string, body: string, commentId: string): string {
  const safeAuthor = neutralizeMarkdownMentions(authorName);
  const safeBody = neutralizeMarkdownMentions(body);
  return `**${safeAuthor}** (via Tellfix):\n\n${safeBody}\n\n<!-- tellfix:comment:${commentId} -->`;
}

export const githubCommentSync: CommentSync = {
  provider: "github",
  available: (deps) => deps.integrations.configured("github"),
  async post(deps, target, { externalUrl }, { id, body, authorName }) {
    const ref = externalUrl ? parseGithubIssueUrl(externalUrl) : null;
    if (!ref) return { ok: false, error: "missing or invalid GitHub issue URL" };
    const installationId = target.connection.externalId;
    const result = await createGithubIssueComment(
      { ...ref, token: () => deps.integrations.githubApp().installationToken(installationId) },
      formatMarkdownComment(authorName, body, id),
    );
    return result.ok ? { ok: true, externalCommentId: result.id } : { ok: false, error: result.error };
  },
};

export const linearCommentSync: CommentSync = {
  provider: "linear",
  available: (deps) => deps.integrations.configured("linear"),
  async post(deps, target, { externalId }, { id, body, authorName }) {
    const settings = deps.integrations.linear;
    const store = deps.store.integrations;
    if (!settings || !store || !externalId) return { ok: false, error: "missing Linear issue id" };
    if (target.destination.provider !== "linear") {
      return { ok: false, error: "Linear connection unavailable" };
    }
    if (target.connection.status === "needs_reauth") {
      return {
        ok: false,
        error: "Linear connection needs reconnection",
        errorCode: "needs_reauth",
      };
    }
    let usedCredentials = target.connection.credentials;
    try {
      const access = await linearAccess(settings, store, target.connection);
      usedCredentials = access.credentials;
      const created = await createLinearIssueComment({
        issueId: externalId,
        body: formatMarkdownComment(authorName, body, id),
        token: async () => access.token,
        apiUrl: settings.apiUrl,
      });
      return { ok: true, externalCommentId: created.id };
    } catch (err) {
      if (err instanceof UnreadableCredentialsError) {
        reportUnreadableToken(target.connection, err);
        return { ok: false, error: "unreadable Linear credentials" };
      }
      if (err instanceof LinearApiError && (err.status === 401 || err.status === 403)) {
        await store.setConnectionStatus(target.connection.id, "needs_reauth", { credentials: usedCredentials });
        return {
          ok: false,
          error: err.message,
          errorCode: "needs_reauth",
        };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
};

export const jiraCommentSync: CommentSync = {
  provider: "jira",
  available: (deps) => deps.integrations.configured("jira"),
  async post(deps, target, { externalUrl }, { body, authorName }) {
    const settings = deps.integrations.jira;
    const store = deps.store.integrations;
    const { destination, connection } = target;
    if (!settings || !store || destination.provider !== "jira") {
      return { ok: false, error: "Jira connection unavailable" };
    }
    if (connection.status === "needs_reauth") {
      return { ok: false, error: "Jira connection needs reconnection", errorCode: "needs_reauth" };
    }
    const ref = externalUrl ? parseJiraIssueUrl(externalUrl) : null;
    if (!ref) return { ok: false, error: "missing or invalid Jira issue URL" };
    try {
      const access = await jiraAccess(settings, store, connection);
      const result = await createJiraIssueComment({
        cloudId: connection.externalId,
        key: ref.key,
        token: access.token,
        body,
        authorName,
        ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
      });
      if (!result.ok) {
        if (result.status === 401) {
          await store.setConnectionStatus(connection.id, "needs_reauth", { credentials: access.credentials });
          return { ok: false, error: result.error, errorCode: "needs_reauth" };
        }
        return { ok: false, error: result.error };
      }
      return { ok: true, externalCommentId: result.id };
    } catch (err) {
      if (err instanceof UnreadableCredentialsError) {
        reportUnreadableToken(connection, err);
        return { ok: false, error: "unreadable Jira credentials" };
      }
      if (err instanceof JiraApiError && err.status === 401) {
        await store.setConnectionStatus(connection.id, "needs_reauth", { credentials: connection.credentials });
        return { ok: false, error: err.message, errorCode: "needs_reauth" };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
};

/** Every tracker with two-way comment sync. */
const COMMENT_SYNCS: readonly CommentSync[] = [githubCommentSync, linearCommentSync, jiraCommentSync];

/**
 * Dispatches a Tellfix comment to every sent delivery of `sync.provider`
 * whose destination has `syncComments: true`, persists per-destination sync
 * state (`pending` -> `synced` or `failed`), and records each created external
 * comment ID for deduplication. Skips destinations already marked `synced`.
 * Never throws: failures are persisted and logged.
 */
export async function pushComment(
  deps: Deps,
  sync: CommentSync,
  issue: IssueRecord,
  comment: IssueCommentRecord,
  authorName: string,
  opts?: { destinationId?: string },
): Promise<void> {
  const integrations = deps.store.integrations;
  const collab = deps.store.collaboration;
  if (!integrations || !collab || !sync.available(deps)) return;
  try {
    const sent = (await integrations.listDeliveries(issue.id)).filter(
      (d): d is DeliveryRecord & { destinationId: string } =>
        d.provider === sync.provider &&
        d.status === "sent" &&
        d.destinationId !== null &&
        (opts?.destinationId === undefined || d.destinationId === opts.destinationId),
    );
    if (sent.length === 0) return;
    const targets = await integrations.deliveryTargets(issue.projectId, { includePaused: true });
    for (const delivery of sent) {
      const target = syncingComments(sync.provider, targets, delivery.destinationId);
      if (!target) continue;
      await trackInFlightPush(pushKey(sync.provider, delivery.destinationId, issue.id), async () => {
        const existingSyncs = (await collab.listCommentSyncs([comment.id])).get(comment.id) ?? [];
        if (existingSyncs.some((s) => s.destinationId === delivery.destinationId && s.status === "synced")) {
          return;
        }
        await collab.recordCommentSync({
          commentId: comment.id,
          destinationId: delivery.destinationId,
          provider: sync.provider,
          status: "pending",
          error: null,
          errorCode: null,
          incrementAttempt: true,
        });
        let result: Awaited<ReturnType<CommentSync["post"]>>;
        try {
          result = await sync.post(deps, target, delivery, { id: comment.id, body: comment.body, authorName });
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        if (!result.ok) {
          const where = delivery.externalUrl ?? delivery.externalId ?? delivery.id;
          const sanitized = sanitizeSyncError(result.error);
          console.error(`[integrations] could not sync comment ${comment.id} to ${where}: ${sanitized}`);
          await collab.recordCommentSync({
            commentId: comment.id,
            destinationId: delivery.destinationId,
            provider: sync.provider,
            status: "failed",
            error: sanitized,
            errorCode: result.errorCode ?? null,
            incrementAttempt: false,
          });
          return;
        }
        await collab.recordExternalCommentLink({
          commentId: comment.id,
          provider: sync.provider,
          destinationId: delivery.destinationId,
          externalCommentId: result.externalCommentId,
        });
        await collab.recordCommentSync({
          commentId: comment.id,
          destinationId: delivery.destinationId,
          provider: sync.provider,
          status: "synced",
          error: null,
          errorCode: null,
          incrementAttempt: false,
        });
      });
    }
  } catch (err) {
    console.error(`[integrations] could not sync comment ${comment.id} to ${PROVIDER_NAME[sync.provider]}:`, err);
  }
}

/**
 * Dispatches a newly created Tellfix comment to every comment-syncing tracker the
 * issue was delivered to. Modeled on `pushStatusEverywhere` in `syncs.ts`. Never throws.
 */
export function pushCommentEverywhere(
  deps: Deps,
  issue: IssueRecord,
  comment: IssueCommentRecord,
  authorName: string,
  except?: IntegrationProvider,
): Promise<unknown> {
  return Promise.all(
    COMMENT_SYNCS.filter((s) => s.provider !== except).map((s) => pushComment(deps, s, issue, comment, authorName)),
  );
}

/**
 * Retries outbound comment sync for a public Tellfix comment across failed/unsynced
 * comment-syncing destinations (or one specific `destinationId`). Already-synced
 * destinations are skipped so trackers never receive duplicate comments.
 */
export function retryCommentSync(
  deps: Deps,
  issue: IssueRecord,
  comment: IssueCommentRecord,
  authorName: string,
  opts?: { destinationId?: string },
): Promise<unknown> {
  return Promise.all(COMMENT_SYNCS.map((s) => pushComment(deps, s, issue, comment, authorName, opts)));
}

/**
 * Normalizes harmless tracker reformatting (Jira ADF single newlines / stripped
 * marks / wiki links, Linear stripped HTML comments / auto-linked URLs / list
 * markers / backslash escapes, and our zero-width mention guards) for echo
 * comparison while keeping the actual text content intact.
 */
function normalizeForEchoComparison(text: string): string {
  return text
    .replace(/\u200B/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]|]+)\|[^\]]+\]/g, "$1")
    .replace(/<(https?:\/\/[^>\s]+)>/gi, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!~>])/g, "$1")
    .replace(/^[ \t]*[*+-][ \t]+/gm, "- ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]([^\s*_](?:[^*_]*[^\s*_])?)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Recognizes a Tellfix-originated outbound comment echoed back by a tracker
 * webhook before `recordExternalCommentLink` finishes (including across workers).
 * Only matches when the entire inbound body is our outbound format, so replies
 * that quote our comment or include the hidden marker are never dropped.
 */
async function matchOutboundEcho(deps: Deps, issueId: string, body: string): Promise<string | null> {
  const collab = deps.store.collaboration;
  if (!collab) return null;
  const prefixed = VIA_TELLFIX_HEADER_RE.exec(body.trim());
  if (!prefixed?.[2]) return null;

  const rest = prefixed[2];
  const markerMatch = TELLFIX_COMMENT_MARKER_END_RE.exec(rest);
  const extractedRaw = (markerMatch ? rest.slice(0, markerMatch.index) : rest).trim();
  if (!extractedRaw) return null;
  const extractedNorm = normalizeForEchoComparison(extractedRaw);

  if (markerMatch?.[1]) {
    const existing = await collab.getComment(markerMatch[1]);
    if (
      existing &&
      existing.issueId === issueId &&
      existing.externalProvider === null &&
      existing.visibility === "public" &&
      normalizeForEchoComparison(existing.body) === extractedNorm
    ) {
      return existing.id;
    }
  }

  const comments = await collab.listComments(issueId, { visibility: "public" });
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (!c || c.externalProvider !== null) continue;
    if (normalizeForEchoComparison(c.body) === extractedNorm) {
      return c.id;
    }
  }
  return null;
}

/**
 * Ingests an inbound tracker comment as a root comment on the linked Tellfix report,
 * when the destination has `syncComments: true`, the event came from the matching
 * connection, and `(provider, destinationId, externalCommentId)` has not already been
 * recorded. Returns the created comment, or null when skipped or deduplicated.
 */
export async function pullComment(
  deps: Deps,
  provider: CommentSyncProvider,
  event: ({ externalId: string; destinationId?: string } | { externalUrls: readonly string[] }) & {
    externalCommentId: string;
    body: string;
    authorName: string;
    from: (conn: ConnectionRecord, destination: DestinationRecord) => boolean;
  },
): Promise<IssueCommentRecord | null> {
  const { store } = deps;
  if (!store.integrations || !store.collaboration) return null;
  const body = event.body.trim();
  if (!body) return null;

  let delivery: DeliveryRecord | null = null;
  if ("externalId" in event) {
    delivery = await store.integrations.findSentDeliveryByExternalId(provider, event.externalId, event.destinationId);
  } else {
    for (const externalUrl of new Set(event.externalUrls)) {
      delivery = await store.integrations.findSentDelivery(provider, externalUrl);
      if (delivery) break;
    }
  }
  const destinationId = delivery?.destinationId;
  if (!delivery || !destinationId) return null;

  const issue = await store.issues.get(delivery.issueId);
  if (!issue) return null;

  const targets = await store.integrations.deliveryTargets(issue.projectId, { includePaused: true });
  const target = syncingComments(provider, targets, destinationId);
  if (!target || !event.from(target.connection, target.destination)) return null;

  // Wait for any in-flight outbound push to finish recording its link before checking dedup.
  await awaitInFlightPushes(pushKey(provider, destinationId, issue.id));

  if (await store.collaboration.hasExternalComment(provider, destinationId, event.externalCommentId)) {
    return null;
  }

  // Distributed echo safeguard: if the webhook hit another worker before the
  // outbound push finished recording its link, recognize our own formatted echo.
  const echoedCommentId = await matchOutboundEcho(deps, issue.id, body);
  if (echoedCommentId) {
    await store.collaboration.recordExternalCommentLink({
      commentId: echoedCommentId,
      provider,
      destinationId,
      externalCommentId: event.externalCommentId,
    });
    return null;
  }

  return store.collaboration.createSyncedComment({
    issueId: issue.id,
    body,
    provider,
    destinationId,
    externalCommentId: event.externalCommentId,
    externalAuthorName: event.authorName.trim() || PROVIDER_NAME[provider],
  });
}

export function pullCommentFromGithub(
  deps: Deps,
  event: {
    installationId: string;
    issueUrl: string;
    externalCommentId: string;
    body: string;
    authorName: string;
  },
): Promise<IssueCommentRecord | null> {
  return pullComment(deps, "github", {
    externalUrls: [event.issueUrl],
    externalCommentId: event.externalCommentId,
    body: event.body,
    authorName: event.authorName,
    from: (conn) => conn.externalId === event.installationId,
  });
}

export function pullCommentFromLinear(
  deps: Deps,
  event: {
    organizationId: string;
    issueId: string;
    externalCommentId: string;
    body: string;
    authorName: string;
  },
): Promise<IssueCommentRecord | null> {
  return pullComment(deps, "linear", {
    externalId: event.issueId,
    externalCommentId: event.externalCommentId,
    body: event.body,
    authorName: event.authorName,
    from: (conn) => conn.externalId === event.organizationId,
  });
}

export async function pullCommentFromJira(
  deps: Deps,
  event: {
    issue: JiraIssueEvent;
    externalCommentId: string;
    body: string;
    authorName: string;
  },
): Promise<IssueCommentRecord | null> {
  const target = await jiraEventTarget(deps, event.issue);
  if (!target) return null;
  return pullComment(deps, "jira", {
    ...target,
    externalCommentId: event.externalCommentId,
    body: event.body,
    authorName: event.authorName,
  });
}
