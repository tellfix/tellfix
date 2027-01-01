import type {
  CommentSyncState,
  CommentUser,
  DuplicateTarget,
  Issue,
  IssueAssignee,
  IssueComment,
  IssueSummary,
  ProjectTag,
} from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { guestCommentEmail } from "../email/templates/guest-comment.ts";
import { commentMentionEmail } from "../email/templates/mention.ts";
import { reporterReplyEmail } from "../email/templates/reporter-reply.ts";
import type {
  CommentSyncRecord,
  DeliveryRecord,
  IssueCommentRecord,
  IssueRecord,
  IssueSummaryRecord,
  ProjectRecord,
  ProjectTagRecord,
  TeamMemberProfile,
} from "../store/types.ts";
import { isValidEmail, normalizeEmail } from "./email-validation.ts";
import { unsubscribeUrl } from "./lifecycle-emails.ts";
import { checkRateLimit, type RateRule } from "./rate-limit.ts";
import { reportLinks, toDuplicateTarget, toIssues, toIssueSummaries } from "./serialize.ts";
import { mapBounded } from "../storage/types.ts";

/** Normalizes a tag name into a URL-safe project-unique slug. */
export function slugifyTag(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function toProjectTag(row: ProjectTagRecord): ProjectTag {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    slug: row.slug,
    ...(row.description !== null && { description: row.description }),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Longer than any push takes. A sync still `pending` after it was cut off,
 *  such as by a restart, and may be tried again. */
const COMMENT_SYNC_STALE_MS = 2 * 60_000;

export function commentSyncStaleBefore(): Date {
  return new Date(Date.now() - COMMENT_SYNC_STALE_MS);
}

function toCommentSyncState(row: CommentSyncRecord): CommentSyncState {
  const interrupted = row.status === "pending" && row.updatedAt < commentSyncStaleBefore();
  const error = interrupted ? "The sync was interrupted" : row.error;
  return {
    destinationId: row.destinationId,
    provider: row.provider,
    status: interrupted ? "failed" : row.status,
    ...(error !== null && { error }),
    ...(row.errorCode !== null && { errorCode: row.errorCode }),
    attempts: row.attempts,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toIssueComment(
  row: IssueCommentRecord,
  users: ReadonlyMap<string, CommentUser>,
  syncs?: readonly CommentSyncRecord[],
): IssueComment {
  const author = row.authorId ? users.get(row.authorId) : undefined;
  const resolvedByUser = row.resolvedBy ? users.get(row.resolvedBy) : undefined;
  return {
    id: row.id,
    issueId: row.issueId,
    ...(row.authorId && { authorId: row.authorId }),
    ...(author && { author }),
    ...(row.guestName && { guestName: row.guestName }),
    ...(row.guestEmail && { guestEmail: row.guestEmail }),
    ...(row.parentCommentId && { parentCommentId: row.parentCommentId }),
    visibility: row.visibility,
    body: row.body,
    mentionedUserIds: row.mentionedUserIds,
    ...(row.resolvedAt && { resolvedAt: row.resolvedAt.toISOString() }),
    ...(row.resolvedBy && { resolvedBy: row.resolvedBy }),
    ...(resolvedByUser && { resolvedByUser }),
    ...(row.externalProvider && { externalProvider: row.externalProvider }),
    ...(row.externalDestinationId && { externalDestinationId: row.externalDestinationId }),
    ...(row.externalCommentId && { externalCommentId: row.externalCommentId }),
    ...(row.externalAuthorName && { externalAuthorName: row.externalAuthorName }),
    ...(syncs && syncs.length > 0 && { outboundSyncs: syncs.map(toCommentSyncState) }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Resolves mentioned team member IDs from explicit IDs plus `@Name` or `@email`
 *  tokens in `body`. Only valid team members are returned (deduplicated). */
export function resolveMentionedUserIds(
  body: string,
  explicitIds: readonly string[] | undefined,
  members: readonly TeamMemberProfile[],
): string[] {
  const memberById = new Map(members.map((m) => [m.userId, m]));
  const matched = new Set<string>();

  if (explicitIds) {
    for (const id of explicitIds) {
      if (memberById.has(id)) matched.add(id);
    }
  }

  const lowerBody = body.toLowerCase();
  for (const member of members) {
    const emailToken = `@${member.email.toLowerCase()}`;
    if (lowerBody.includes(emailToken)) {
      matched.add(member.userId);
      continue;
    }
    const localPart = member.email.split("@")[0]?.toLowerCase();
    if (localPart && new RegExp(`@${escapeRegex(localPart)}(?!\\.?[a-z0-9_-])`, "i").test(body)) {
      matched.add(member.userId);
      continue;
    }
    const name = member.name?.trim();
    if (name && new RegExp(`@${escapeRegex(name)}(?![a-z0-9])`, "i").test(body)) {
      matched.add(member.userId);
    }
  }

  return [...matched];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A public comment's text as outsiders may read it. The @ list puts a
 *  teammate's email, or the part before its @, in the draft; each becomes
 *  their display name. Done before the comment is stored, so the share page,
 *  the reporter's email and the dashboard all show the same words, and still do
 *  once that teammate has left the Team. */
export function withoutMemberEmails(
  body: string,
  members: readonly Pick<TeamMemberProfile, "email" | "name">[],
): string {
  const names = new Map<string, string>();
  for (const { email, name } of members) {
    const lower = email.toLowerCase();
    const shown = name?.trim();
    const label = shown && !shown.includes("@") ? shown : "teammate";
    names.set(lower, label);
    const local = lower.split("@")[0];
    // two teammates sharing it: naming either could name the wrong one
    if (local) names.set(local, names.has(local) && names.get(local) !== label ? "teammate" : label);
  }
  if (names.size === 0) return body;
  // Longest first, in one pass: `@sam@acme.test` before `@sam`, and a name put
  // in is never itself taken for a handle.
  const handles = [...names.keys()].sort((a, b) => b.length - a.length).map(escapeRegex);
  const pattern = new RegExp(`(?<![\\w.+-])@(${handles.join("|")})(?![.+]?[a-z0-9_-])`, "gi");
  return body.replace(pattern, (whole, handle: string) => `@${names.get(handle.toLowerCase()) ?? whole.slice(1)}`);
}

/** How many issue ids one deliveries read takes: well under Postgres's bind
 *  parameter limit and Convex's per-query argument and read limits, however
 *  long the list asked for. */
const DELIVERY_BATCH = 100;

/** Every delivery of each issue, by issue id (an issue with none maps to an
 *  empty list), read a batch at a time; undefined when the store keeps no
 *  deliveries, so the issues carry no `deliveries` at all. */
export async function deliveriesForIssues(
  store: Deps["store"],
  issueIds: readonly string[],
): Promise<Map<string, DeliveryRecord[]> | undefined> {
  const integrations = store.integrations;
  if (!integrations) return undefined;
  const unique = [...new Set(issueIds)];
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += DELIVERY_BATCH) batches.push(unique.slice(i, i + DELIVERY_BATCH));
  const lists = await Promise.all(batches.map((ids) => integrations.listDeliveriesForIssues(ids)));
  const byIssue = new Map<string, DeliveryRecord[]>(unique.map((id) => [id, []]));
  for (const d of lists.flat()) byIssue.get(d.issueId)?.push(d);
  return byIssue;
}

/** Max concurrent fallback `adapter.getUser` lookups for former team members. */
const USER_LOOKUP_CONCURRENCY = 10;

/** Loads collaboration user profiles for the given IDs, querying current team
 *  members first (concurrently per unique team) and falling back to
 *  bounded-concurrency `store.auth` lookups for former members. */
export async function loadCollaborationUsers(
  store: Deps["store"],
  userIds: Iterable<string | null | undefined>,
  teamIds?: Iterable<string>,
): Promise<Map<string, IssueAssignee>> {
  const map = new Map<string, IssueAssignee>();
  const wanted = new Set<string>();
  for (const id of userIds) if (id) wanted.add(id);
  if (wanted.size === 0) return map;

  const teams = store.teams;
  if (teams && teamIds) {
    const uniqueTeams = [...new Set([...teamIds].filter(Boolean))];
    if (uniqueTeams.length > 0) {
      const memberLists = await Promise.all(uniqueTeams.map((tid) => teams.members(tid)));
      for (const m of memberLists.flat()) {
        if (!wanted.has(m.userId) || map.has(m.userId)) continue;
        map.set(m.userId, {
          id: m.userId,
          email: m.email,
          ...(m.name && { name: m.name }),
          ...(m.image && { image: m.image }),
        });
      }
    }
  }

  const missing = [...wanted].filter((id) => !map.has(id));
  if (missing.length > 0 && store.auth) {
    const adapter = store.auth.adapter();
    if (adapter.getUser) {
      await mapBounded(missing, USER_LOOKUP_CONCURRENCY, async (id) => {
        const user = await adapter.getUser?.(id);
        if (user) {
          map.set(id, {
            id: user.id,
            email: user.email,
            ...(user.name && { name: user.name }),
            ...(user.image && { image: user.image }),
          });
        }
      });
    }
  }

  return map;
}

async function loadRowMeta(
  store: Deps["store"],
  rows: readonly { id: string; assigneeId: string | null }[],
  teamIds?: readonly string[],
) {
  const issueIds = rows.map((r) => r.id);

  const [tagsMap, unresolvedMap, assignees] = await Promise.all([
    store.collaboration ? store.collaboration.tagsForIssues(issueIds) : new Map<string, ProjectTagRecord[]>(),
    store.collaboration ? store.collaboration.unresolvedThreadCounts(issueIds) : new Map<string, number>(),
    loadCollaborationUsers(
      store,
      rows.map((r) => r.assigneeId),
      teamIds,
    ),
  ]);

  return { tagsMap, unresolvedMap, assignees };
}

/** Batch-serializes issues with their normalized tags, unresolved thread counts,
 *  and assignee profiles in O(1) store queries (zero N+1). `duplicateTargets`
 *  also names the report each merged one was merged into (`duplicateTarget`);
 *  `mergedByIssue` gives how many reports were merged into each. */
export async function enrichIssues(
  deps: Deps,
  rows: readonly IssueRecord[],
  opts: {
    deliveriesByIssue?: ReadonlyMap<string, DeliveryRecord[]>;
    sentryOrgByIssue?: ReadonlyMap<string, string | null>;
    limitedHistory?: boolean;
    similarByIssue?: ReadonlyMap<string, number>;
    mergedByIssue?: ReadonlyMap<string, number>;
    duplicateTargets?: (target: IssueRecord) => boolean;
    teamIds?: readonly string[];
  } = {},
): Promise<Issue[]> {
  if (rows.length === 0) return [];
  const { store } = deps;
  const storage = reportLinks(deps, !!opts.limitedHistory);

  const targetIds = opts.duplicateTargets
    ? [...new Set(rows.map((r) => r.duplicateOf).filter((id): id is string => id !== null))]
    : [];

  const [{ tagsMap, unresolvedMap, assignees }, targets] = await Promise.all([
    loadRowMeta(store, rows, opts.teamIds),
    (async () => {
      const map = new Map<string, DuplicateTarget>();
      if (targetIds.length === 0) return map;
      const projectOf = new Map(rows.map((r) => [r.duplicateOf, r.projectId]));
      for (const t of await store.issues.getMany(targetIds)) {
        // A target in another project is never named (it should not exist).
        if (projectOf.get(t.id) === t.projectId && opts.duplicateTargets?.(t)) map.set(t.id, toDuplicateTarget(t));
      }
      return map;
    })(),
  ]);

  const issues = await toIssues(rows, storage, {
    deliveries: opts.deliveriesByIssue,
    sentryOrg: (row) => opts.sentryOrgByIssue?.get(row.id),
    duplicateTarget: (row) => (row.duplicateOf ? targets.get(row.duplicateOf) : undefined),
  });
  return issues.map((issue) => {
    const similarCount = opts.similarByIssue?.get(issue.id);
    const mergedCount = opts.mergedByIssue?.get(issue.id);
    const tags = store.collaboration ? (tagsMap.get(issue.id) ?? []).map(toProjectTag) : undefined;
    const unresolvedThreadCount = store.collaboration ? (unresolvedMap.get(issue.id) ?? 0) : undefined;
    const assignee = issue.assigneeId ? assignees.get(issue.assigneeId) : undefined;
    return {
      ...issue,
      ...(similarCount !== undefined && { similarCount }),
      ...(mergedCount !== undefined && mergedCount > 0 && { mergedCount }),
      ...(assignee && { assignee }),
      ...(tags !== undefined && { tags }),
      ...(unresolvedThreadCount !== undefined && { unresolvedThreadCount }),
    };
  });
}

/** Batch-serializes projected issue summaries with their normalized tags,
 *  unresolved thread counts, assignee profiles, and list counts. */
export async function enrichIssueSummaries(
  deps: Deps,
  rows: readonly IssueSummaryRecord[],
  opts: {
    deliveriesByIssue?: ReadonlyMap<string, DeliveryRecord[]>;
    limitedHistory?: boolean;
    similarByIssue?: ReadonlyMap<string, number>;
    mergedByIssue?: ReadonlyMap<string, number>;
    teamIds?: readonly string[];
  } = {},
): Promise<IssueSummary[]> {
  if (rows.length === 0) return [];
  const { store } = deps;
  const storage = reportLinks(deps, !!opts.limitedHistory);
  const [{ tagsMap, unresolvedMap, assignees }, summaries] = await Promise.all([
    loadRowMeta(store, rows, opts.teamIds),
    toIssueSummaries(rows, storage, { deliveries: opts.deliveriesByIssue }),
  ]);
  return summaries.map((issue) => {
    const similarCount = opts.similarByIssue?.get(issue.id);
    const mergedCount = opts.mergedByIssue?.get(issue.id);
    const tags = store.collaboration ? (tagsMap.get(issue.id) ?? []).map(toProjectTag) : undefined;
    const unresolvedThreadCount = store.collaboration ? (unresolvedMap.get(issue.id) ?? 0) : undefined;
    const assignee = issue.assigneeId ? assignees.get(issue.assigneeId) : undefined;
    return {
      ...issue,
      ...(similarCount !== undefined && { similarCount }),
      ...(mergedCount !== undefined && mergedCount > 0 && { mergedCount }),
      ...(assignee && { assignee }),
      ...(tags !== undefined && { tags }),
      ...(unresolvedThreadCount !== undefined && { unresolvedThreadCount }),
    };
  });
}

/** Sends email alerts to mentioned teammates (excluding the comment author). */
export async function sendMentionEmails(
  deps: Deps,
  input: {
    issue: IssueRecord;
    project: ProjectRecord;
    commentBody: string;
    authorId: string;
    authorName: string;
    mentionedMembers: readonly TeamMemberProfile[];
  },
): Promise<void> {
  const recipients = input.mentionedMembers.filter((m) => m.userId !== input.authorId && m.email);
  if (recipients.length === 0) return;
  const issueTitle = input.issue.text?.trim().slice(0, 80) || input.issue.metadata.title || input.issue.metadata.url;
  const url = `${deps.options.dashboardOrigin.replace(/\/$/, "")}/projects/${input.project.id}/issues/${input.issue.id}`;
  const rendered = commentMentionEmail({
    authorName: input.authorName,
    projectName: input.project.name,
    issueTitle,
    commentBody: input.commentBody,
    url,
  });
  await Promise.allSettled(
    recipients.map((member) =>
      deps.emailer.send({
        to: member.email,
        ...rendered,
        replyTo: deps.options.replyTo,
      }),
    ),
  );
}

/** The address a public reply on this report is emailed to, or null when none
 *  is: the reporter left no valid email, or unsubscribed from the project. The
 *  composer asks this too, so what it promises is what is sent. */
export async function reporterReplyAddress(
  deps: Deps,
  issue: Pick<IssueRecord, "metadata">,
  projectId: string,
): Promise<string | null> {
  const raw = issue.metadata.identity?.email?.trim();
  if (!raw || !isValidEmail(raw)) return null;
  const email = normalizeEmail(raw);
  return (await deps.store.projects.isEmailUnsubscribed(projectId, email)) ? null : email;
}

/** Emails the report's reporter a teammate's public reply, when
 *  `reporterReplyAddress` gives an address. Never throws. */
export async function sendReporterReplyEmail(
  deps: Deps,
  input: {
    issue: IssueRecord;
    project: ProjectRecord;
    commentBody: string;
    authorName: string;
  },
): Promise<void> {
  try {
    const email = await reporterReplyAddress(deps, input.issue, input.project.id);
    if (!email) return;
    const issueTitle =
      input.issue.text?.trim().slice(0, 80) || input.issue.metadata.title || input.issue.metadata.url || "Report";
    const rendered = reporterReplyEmail({
      projectName: input.project.name,
      authorName: input.authorName,
      issueId: input.issue.id,
      issueTitle,
      kind: input.issue.kind,
      commentBody: input.commentBody,
      unsubscribeUrl: unsubscribeUrl(deps.options, input.project.id, email),
    });
    const replyTo = input.project.replyToEmail?.trim() || deps.options.replyTo?.trim() || undefined;
    await deps.emailer.send({
      to: email,
      ...rendered,
      ...(replyTo && { replyTo }),
    });
  } catch (err) {
    console.error(`[email] reporter reply email failed for issue ${input.issue.id}:`, err);
  }
}

/** Caps on guest comment alerts. Anyone holding a share link can post, and one
 *  comment can email every alert address of the project: these keep a link from
 *  filling the Team's inboxes. The comments past a cap are still on the report.
 *  Counted in `deps.hitCounter`, as `RECEIPT_EMAIL_LIMITS` are. */
export const GUEST_COMMENT_EMAIL_LIMITS: { perReport: RateRule; perProject: RateRule } = {
  /** Comments on one report that send an alert. */
  perReport: { max: 3, windowMs: 60 * 60_000 },
  /** Emails from one project, each recipient counted. */
  perProject: { max: 100, windowMs: 60 * 60_000 },
};

/** Notifies the issue's assignee (or project alert emails when unassigned) when
 *  an external guest posts a comment on a shared report, within
 *  `GUEST_COMMENT_EMAIL_LIMITS`. Never throws. */
export async function sendGuestCommentNotification(
  deps: Deps,
  input: {
    issue: IssueRecord;
    project: ProjectRecord;
    guestName: string;
    guestEmail: string | null;
    commentBody: string;
  },
): Promise<void> {
  try {
    const recipients: string[] = [];
    if (input.issue.assigneeId) {
      let assigneeEmail: string | undefined;
      if (deps.store.teams) {
        const members = await deps.store.teams.members(input.project.teamId);
        assigneeEmail = members.find((m) => m.userId === input.issue.assigneeId)?.email;
      }
      if (!assigneeEmail && deps.store.auth) {
        const user = await deps.store.auth.adapter().getUser?.(input.issue.assigneeId);
        assigneeEmail = user?.email;
      }
      if (assigneeEmail && isValidEmail(assigneeEmail)) {
        recipients.push(normalizeEmail(assigneeEmail));
      }
    }
    if (recipients.length === 0) {
      for (const email of input.project.teamAlertEmails) {
        if (isValidEmail(email)) recipients.push(normalizeEmail(email));
      }
    }
    const uniqueRecipients = [...new Set(recipients)];
    if (uniqueRecipients.length === 0) return;

    const now = new Date();
    const report = await checkRateLimit(
      deps.hitCounter,
      `email:guest-comment:report:${input.issue.id}`,
      GUEST_COMMENT_EMAIL_LIMITS.perReport,
      now,
    );
    if (report.limited) return;

    const issueTitle =
      input.issue.text?.trim().slice(0, 80) || input.issue.metadata.title || input.issue.metadata.url || "Report";
    const url = `${deps.options.dashboardOrigin.replace(/\/$/, "")}/projects/${input.project.id}/issues/${input.issue.id}`;
    const rendered = guestCommentEmail({
      guestName: input.guestName,
      guestEmail: input.guestEmail,
      projectName: input.project.name,
      issueTitle,
      commentBody: input.commentBody,
      url,
    });
    const replyTo =
      (input.guestEmail && isValidEmail(input.guestEmail) ? normalizeEmail(input.guestEmail) : undefined) ||
      deps.options.replyTo?.trim() ||
      undefined;
    await Promise.allSettled(
      uniqueRecipients.map(async (to) => {
        const project = await checkRateLimit(
          deps.hitCounter,
          `email:guest-comment:project:${input.project.id}`,
          GUEST_COMMENT_EMAIL_LIMITS.perProject,
          now,
        );
        if (project.limited) return;
        await deps.emailer.send({
          to,
          ...rendered,
          ...(replyTo && { replyTo }),
        });
      }),
    );
  } catch (err) {
    console.error(`[email] guest comment notification failed for issue ${input.issue.id}:`, err);
  }
}
