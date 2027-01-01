import type {
  AppInfo,
  CapturedMetadata,
  CrashSummary,
  DeviceInfo,
  Identity,
  IssueKind,
  IssuePriority,
  IssueStatus,
  ReportField,
  ReportPlatform,
} from "@tellfix/shared";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { DB } from "../db/connect.ts";
import { transcriptTitleFrom } from "../lib/serialize.ts";
import {
  accounts,
  apiTokens,
  commentMentions,
  deliveries,
  deviceGrants,
  emailUnsubscribes,
  featureComments,
  features,
  featureVotes,
  ingestKeys,
  integrationConnections,
  issueCommentLinks,
  issueCommentSyncs,
  issueComments,
  issueEvents,
  issues,
  issueShares,
  issueTags,
  projectDestinations,
  projects,
  projectTags,
  reviewLinks,
  savedViews,
  sessions,
  shopifyShops,
  signInAttempts,
  subscriptions,
  teamInviteLinks,
  teamInvites,
  teamMembers,
  teams,
  triageRules,
  trials,
  billingSettings,
  usageAlerts,
  users,
  verificationTokens,
  waitlistSignups,
  webhookEvents,
  rateLimits,
} from "../db/schema/index.ts";
import {
  ANALYTICS_KIND_ORDER,
  ANALYTICS_PRIORITY_ORDER,
  ANALYTICS_STATUS_ORDER,
  buildTimeBuckets,
  computeDeltaPct,
  computeResolutionRate,
  formatBucketLabel,
  resolveAnalyticsWindow,
  sortAndLimitTopPages,
} from "../lib/analytics.ts";
import { cursorPriorityRank, noStatusCounts, priorityRank, searchTerms } from "../lib/issue-search.ts";
import { leaseCutoff, SCHEDULED_RETRIES } from "./delivery-rules.ts";
import { planBulkSetIssueTags, planBulkUpdateIssueTags, planSetIssueTags } from "./issue-tags.ts";
import { InvalidAssigneeError, planTriageWrite } from "./issue-triage.ts";
import { PortalSlugConflictError } from "./portal-slug.ts";
import { planSubscriptionWrite } from "./subscription-write.ts";
import { isUniqueViolation, TagConflictError } from "./tag-conflict.ts";
import { leavesNoOwner, mayManage } from "./team-rules.ts";
import {
  nextWebhookHealth,
  savedWebhookHealth,
  WEBHOOK_FAILURE_ALERT_INTERVAL_MS,
  type WebhookAutoPause,
} from "./webhook-health.ts";
import type {
  CommentSyncRecord,
  DestinationRecord,
  FeatureRecipientRecord,
  FeatureRequestRecord,
  FullStore,
  InviteAcceptance,
  InviteLinkAcceptance,
  IssueContentFilter,
  IssueCursor,
  IssueExportRecord,
  IssueFilter,
  IssueSort,
  IssueSummaryRecord,
  MembershipChange,
  ResolvedShareOwner,
  ShopifyCustomerRef,
  SimilarityCandidate,
  SubscriptionRecord,
  TrialRecord,
} from "./types.ts";

// What a search reads of an issue, as `issueMatches` reads it
// (lib/issue-search.ts), lowercased by Postgres (see IssueFilter.q). Words hold no spaces, so a space between the parts
// keeps a word from matching across two of them.
const issueHaystack = sql`lower(concat_ws(' ',
  ${issues.text}, ${issues.audioTranscript}, ${issues.videoTranscript},
  ${issues.metadata}->>'url', ${issues.metadata}->>'title',
  (select string_agg(e, ' ') from jsonb_array_elements_text(${issues.metadata}->'consoleErrors') as e),
  ${issues.metadata}->'identity'->>'email', ${issues.metadata}->'identity'->>'name',
  ${issues.metadata}->'identity'->>'phone',
  case when jsonb_typeof(${issues.metadata}->'fields') = 'array' then (select string_agg(f->>'value', ' ') from jsonb_array_elements(${issues.metadata}->'fields') as f) end,
  ${issues.crash}->>'exception', ${issues.crash}->>'reason', ${issues.crash}->>'signal',
  ${issues.metadata}->'app'->>'name',
  ${issues.metadata}->'app'->>'id', ${issues.metadata}->'app'->>'version', ${issues.metadata}->'app'->>'build',
  ${issues.metadata}->'device'->>'manufacturer', ${issues.metadata}->'device'->>'model',
  ${issues.metadata}->'device'->>'osVersion'))`;

/** Priority weight matching `issues_project_priority_created_idx` (urgent=4 .. none=0)
 *  so `ORDER BY weight DESC, created_at DESC, id DESC` and `(weight, created_at, id) < (...)`
 *  use a single backward index scan with no sort node. */
const issuePriorityWeight = sql<number>`(case ${issues.priority} when 'urgent' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end)`;

/** Explicit lean column & JSONB projection for CSV export queries (`listExportRows`, `getExportRowsByIds`). */
const issueExportColumns = {
  id: issues.id,
  projectId: issues.projectId,
  createdAt: issues.createdAt,
  status: issues.status,
  priority: issues.priority,
  statusChangedAt: issues.statusChangedAt,
  assigneeId: issues.assigneeId,
  kind: issues.kind,
  text: issues.text,
  crash: issues.crash,
  consoleErrorCount: sql<number>`case when jsonb_typeof(${issues.metadata}->'consoleErrors') = 'array' then jsonb_array_length(${issues.metadata}->'consoleErrors') else 0 end::int`,
  metaUrl: sql<string>`coalesce(${issues.metadata}->>'url', '')`,
  metaTitle: sql<string>`coalesce(${issues.metadata}->>'title', '')`,
  metaPlatform: sql<ReportPlatform | null>`${issues.metadata}->>'platform'`,
  metaIdentity: sql<Identity | null>`${issues.metadata}->'identity'`,
  metaApp: sql<AppInfo | null>`${issues.metadata}->'app'`,
  metaUserAgent: sql<string | null>`${issues.metadata}->>'userAgent'`,
  metaViewport: sql<CapturedMetadata["viewport"] | null>`${issues.metadata}->'viewport'`,
};

function toIssueExportRecord(r: {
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
  metaUrl: string;
  metaTitle: string;
  metaPlatform: ReportPlatform | null;
  metaIdentity: Identity | null;
  metaApp: AppInfo | null;
  metaUserAgent: string | null;
  metaViewport: CapturedMetadata["viewport"] | null;
}): IssueExportRecord {
  return {
    id: r.id,
    projectId: r.projectId,
    createdAt: r.createdAt,
    status: r.status,
    priority: r.priority,
    statusChangedAt: r.statusChangedAt,
    assigneeId: r.assigneeId,
    kind: r.kind,
    text: r.text,
    crash: r.crash,
    consoleErrorCount: r.consoleErrorCount,
    metadata: {
      url: r.metaUrl,
      title: r.metaTitle,
      ...(r.metaPlatform !== null && { platform: r.metaPlatform }),
      ...(r.metaIdentity !== null && { identity: r.metaIdentity }),
      ...(r.metaApp !== null && { app: r.metaApp }),
      ...(r.metaUserAgent !== null && { userAgent: r.metaUserAgent }),
      ...(r.metaViewport !== null && { viewport: r.metaViewport }),
    },
  };
}

function contentFilterWhere(filter?: IssueContentFilter): SQL | undefined {
  switch (filter) {
    case "replay":
      return isNotNull(issues.sessionKey);
    case "video":
      return isNotNull(issues.videoKey);
    case "errors":
      // a case, as `and` may take the length of what isn't an array
      return sql`case when jsonb_typeof(${issues.metadata}->'consoleErrors') = 'array' then jsonb_array_length(${issues.metadata}->'consoleErrors') > 0 else false end`;
    case "crash":
      return and(isNotNull(issues.crash), isNotNull(issues.crashKey));
    case "failed_delivery":
      return sql`exists (select 1 from ${deliveries} where ${deliveries.issueId} = ${issues.id} and ${deliveries.status} = 'failed' and ${deliveries.destinationId} is not null)`;
    default:
      return undefined;
  }
}

function issuesAfter(projectId: string, after: IssueCursor | undefined, sort?: IssueSort): SQL | undefined {
  if (!after) return undefined;
  const cursorTime = sql`coalesce((select i.created_at from ${issues} as i
    where i.id = ${after.id} and i.project_id = ${projectId}), ${after.createdAt.toISOString()}::timestamptz)`;
  if (sort === "priority") {
    const afterWeight = 4 - cursorPriorityRank(after);
    return sql`(${issuePriorityWeight}, ${issues.createdAt}, ${issues.id}) < (${afterWeight}, ${cursorTime}, ${after.id})`;
  }
  return sql`(${issues.createdAt}, ${issues.id}) < (${cursorTime}, ${after.id})`;
}

/** The project's issues that match the filter (Store.issues). */
function issuesWhere(
  projectId: string,
  {
    since,
    status,
    priority,
    filter: contentFilter,
    kind,
    forAgent,
    q,
    duplicateOf,
    featureId,
    assigneeId,
    tagId,
    unresolved,
  }: IssueFilter = {},
): SQL | undefined {
  const words = [...new Set(q === undefined ? [] : searchTerms(q))];
  // Postgres text can't hold a NUL, so no issue has such a word (and the
  // query would fail on it).
  if (words.some((word) => word.includes("\0"))) return sql`false`;
  const priorities = priority ? (Array.isArray(priority) ? [...priority] : [priority]) : [];
  return and(
    eq(issues.projectId, projectId),
    since === undefined ? undefined : gte(issues.createdAt, new Date(since)),
    status?.length ? inArray(issues.status, [...status]) : undefined,
    // by weight, which the index holds
    priorities.length > 0
      ? inArray(
          issuePriorityWeight,
          priorities.map((p) => 4 - priorityRank(p)),
        )
      : undefined,
    contentFilterWhere(contentFilter),
    kind ? eq(issues.kind, kind) : undefined,
    forAgent ? sql`${issues.metadata} @> '{"forAgent":true}'::jsonb` : undefined,
    duplicateOf !== undefined ? eq(issues.duplicateOf, duplicateOf) : undefined,
    featureId !== undefined
      ? featureId === null
        ? isNull(issues.featureId)
        : eq(issues.featureId, featureId)
      : undefined,
    assigneeId !== undefined
      ? assigneeId === null
        ? isNull(issues.assigneeId)
        : eq(issues.assigneeId, assigneeId)
      : undefined,
    tagId !== undefined
      ? sql`exists (select 1 from ${issueTags} where ${issueTags.issueId} = ${issues.id} and ${issueTags.tagId} = ${tagId})`
      : undefined,
    unresolved
      ? sql`exists (select 1 from ${issueComments} where ${issueComments.issueId} = ${issues.id} and ${issueComments.parentCommentId} is null and ${issueComments.resolvedAt} is null)`
      : undefined,
    // The haystack is built once per row, however many words there are.
    // Postgres lowers the words too, so both sides fold case the same way.
    // strpos, not LIKE: a word's % or _ is only itself.
    words.length > 0
      ? sql`(select bool_and(strpos(h.text, lower(w)) > 0)
          from (select ${issueHaystack} as text) as h,
          unnest(array[${sql.join(
            words.map((word) => sql`${word}`),
            sql`, `,
          )}]::text[]) as w)`
      : undefined,
  );
}

/** The project's reports whose identity names this customer: by id, or by
 *  email in any case (ShopifyStore.listCustomer). */
function customerIssuesWhere(projectId: string, customer: ShopifyCustomerRef): SQL | undefined {
  return and(
    eq(issues.projectId, projectId),
    or(
      sql`${issues.metadata}->'identity'->>'id' = ${customer.id}`,
      customer.email ? sql`lower(${issues.metadata}->'identity'->>'email') = lower(${customer.email})` : undefined,
    ),
  );
}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

/** Thrown inside a transaction to roll back an upload whose idempotency key
 *  another one holds. */
class KeyInUseError extends Error {
  constructor() {
    super("idempotency key in use");
    this.name = "KeyInUseError";
  }
}

/** A destination row as the record it is. The columns can't tie `config` to
 *  `provider`; `saveDestination`, the only writer, is typed so they match. */
function toDestination(row: typeof projectDestinations.$inferSelect): DestinationRecord {
  const { autoPausedAt, autoPausedFailures, autoPausedError, ...rest } = row;
  const autoPaused =
    autoPausedAt === null
      ? null
      : { at: autoPausedAt, failures: autoPausedFailures ?? 0, lastError: autoPausedError ?? "" };
  return { ...rest, autoPaused } as DestinationRecord;
}

/** The columns `autoPaused` is kept in. */
function autoPausedColumns(autoPaused: WebhookAutoPause | null) {
  return {
    autoPausedAt: autoPaused?.at ?? null,
    autoPausedFailures: autoPaused?.failures ?? null,
    autoPausedError: autoPaused?.lastError ?? null,
  };
}

/** Record converters, also used by the test harness to read whole tables. */
export const fromPostgres = { destination: toDestination };

/** Deletes issues; activity, deliveries and the rest go with them (foreign
 *  keys cascade). The reports merged into them lose that link, which writes
 *  their rows too, so both are locked first, in id order: two batches deleted
 *  at once, each with reports merged into the other's, would else deadlock. */
async function removeIssues(db: DB, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const targets = [...ids];
  return db.transaction(async (tx) => {
    await tx
      .select({ id: issues.id })
      .from(issues)
      .where(or(inArray(issues.id, targets), inArray(issues.duplicateOf, targets)))
      .orderBy(asc(issues.id))
      .for("update");
    const gone = await tx.delete(issues).where(inArray(issues.id, targets)).returning({ id: issues.id });
    return gone.length;
  });
}

/** The Postgres store: Drizzle over postgres.js. Foreign keys do the cascades
 *  the `Store` contract describes. */
/** How often a rate-limit hit also deletes the windows that have ended:
 *  about one in this many. Keeps `rate_limits` to the keys seen lately
 *  without a scheduled job. */
const PRUNE_RATE_LIMITS_EVERY = 100;

/** Locks the issues a tag write is about to read and rewrite: two people
 *  replacing the tags on the same issues would otherwise leave both sets. In
 *  id order, as `triage.apply` does, so two bulk edits can't deadlock. */
async function lockIssues(tx: Tx, ids: string[]): Promise<void> {
  await tx.select({ id: issues.id }).from(issues).where(inArray(issues.id, ids)).orderBy(asc(issues.id)).for("update");
}

/** Loads and groups existing tags by issue id inside a tag-write transaction. */
async function loadIssueTagsByIssue(
  tx: Tx,
  issueIds: string[],
): Promise<Map<string, Array<typeof projectTags.$inferSelect>>> {
  const rows = await tx
    .select({ issueId: issueTags.issueId, tag: projectTags })
    .from(issueTags)
    .innerJoin(projectTags, eq(projectTags.id, issueTags.tagId))
    .where(inArray(issueTags.issueId, issueIds))
    .orderBy(asc(projectTags.name), asc(projectTags.id));
  const byIssue = new Map<string, Array<typeof projectTags.$inferSelect>>();
  for (const row of rows) {
    const list = byIssue.get(row.issueId);
    if (list) list.push(row.tag);
    else byIssue.set(row.issueId, [row.tag]);
  }
  return byIssue;
}

export function createPostgresStore(db: DB): FullStore {
  /** A project's requests and votes for each feature, each counted by itself:
   *  joining both to the features at once would read requests times votes. */
  function featureCounts(projectId: string, since?: number) {
    const requests = db
      .select({ featureId: issues.featureId, n: count().as("requests_n") })
      .from(issues)
      .where(
        and(
          eq(issues.projectId, projectId),
          isNotNull(issues.featureId),
          since === undefined ? undefined : gte(issues.createdAt, new Date(since)),
        ),
      )
      .groupBy(issues.featureId)
      .as("feature_requests");
    const votes = db
      .select({ featureId: featureVotes.featureId, n: count().as("votes_n") })
      .from(featureVotes)
      .where(eq(featureVotes.projectId, projectId))
      .groupBy(featureVotes.featureId)
      .as("votes_by_feature");
    const comments = db
      .select({ featureId: featureComments.featureId, n: count().as("comments_n") })
      .from(featureComments)
      .where(eq(featureComments.projectId, projectId))
      .groupBy(featureComments.featureId)
      .as("comments_by_feature");
    return {
      requests,
      votes,
      comments,
      requestCount: sql<number>`coalesce(${requests.n}, 0)`.mapWith(Number),
      voteCount: sql<number>`coalesce(${votes.n}, 0)`.mapWith(Number),
      commentCount: sql<number>`coalesce(${comments.n}, 0)`.mapWith(Number),
    };
  }

  // Locks this email's sign-in row for the rest of the transaction, creating
  // it first. Code requests and attempts for one email take turns on it.
  async function lockSignIn(tx: Tx, identifier: string): Promise<Date[]> {
    await tx.insert(signInAttempts).values({ identifier, attemptedAt: [] }).onConflictDoNothing();
    const [row] = await tx
      .select({ attemptedAt: signInAttempts.attemptedAt })
      .from(signInAttempts)
      .where(eq(signInAttempts.identifier, identifier))
      .for("update");
    return row?.attemptedAt ?? [];
  }

  // Records the event id; false when it was already recorded.
  async function claimEvent(tx: Tx, id: string, type: string): Promise<boolean> {
    const claimed = await tx
      .insert(webhookEvents)
      .values({ id, type })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    return claimed.length > 0;
  }

  // Locks the Team's row for the rest of the transaction, so changes to its
  // members take turns. Always taken before a row of its invites or links:
  // the other order can deadlock with a removal.
  async function lockTeam(tx: Tx, teamId: string): Promise<void> {
    await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for("update");
  }

  // Deletes the invite this person's address still has to the Team. Left
  // behind, it would let them back in after a removal, in its role.
  async function dropInvite(tx: Tx, teamId: string, userId: string): Promise<void> {
    const [user] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
    if (!user) return;
    await tx
      .delete(teamInvites)
      .where(and(eq(teamInvites.teamId, teamId), eq(teamInvites.email, user.email.trim().toLowerCase())));
  }

  // Locks the Team, and returns the member being changed, the member
  // making the change ("gone" when no longer in the Team; null when none was
  // named) and how many Owners there are.
  async function lockMembership(tx: Tx, teamId: string, userId: string, actorId: string | undefined) {
    await lockTeam(tx, teamId);
    const rows = await tx.select().from(teamMembers).where(eq(teamMembers.teamId, teamId));
    return {
      member: rows.find((r) => r.userId === userId) ?? null,
      actor: actorId === undefined ? null : (rows.find((r) => r.userId === actorId) ?? ("gone" as const)),
      owners: rows.filter((r) => r.role === "owner").length,
    };
  }

  return {
    teams: {
      async create({ name, ownerId }) {
        return db.transaction(async (tx) => {
          const [team] = await tx.insert(teams).values({ name }).returning();
          if (!team) throw new Error("team insert returned no row");
          await tx.insert(teamMembers).values({ teamId: team.id, userId: ownerId, role: "owner" });
          return team;
        });
      },
      async get(id) {
        const [row] = await db.select().from(teams).where(eq(teams.id, id)).limit(1);
        return row ?? null;
      },
      async rename(id, name) {
        const [row] = await db.update(teams).set({ name }).where(eq(teams.id, id)).returning();
        return row ?? null;
      },
      async listForUser(userId) {
        const rows = await db
          .select({ team: teams, role: teamMembers.role })
          .from(teamMembers)
          .innerJoin(teams, eq(teams.id, teamMembers.teamId))
          .where(eq(teamMembers.userId, userId))
          .orderBy(asc(teams.createdAt));
        return rows.map((r) => ({ ...r.team, role: r.role }));
      },
      async membership(teamId, userId) {
        const [row] = await db
          .select()
          .from(teamMembers)
          .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
          .limit(1);
        return row ?? null;
      },
      async members(teamId) {
        const rows = await db
          .select({ member: teamMembers, email: users.email, name: users.name, image: users.image })
          .from(teamMembers)
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(eq(teamMembers.teamId, teamId))
          .orderBy(asc(teamMembers.createdAt));
        return rows.map((r) => ({ ...r.member, email: r.email, name: r.name, image: r.image }));
      },
      async ownersForTeams(teamIds) {
        const unique = [...new Set(teamIds)];
        if (unique.length === 0) return [];
        return db
          .select({ teamId: teamMembers.teamId, userId: teamMembers.userId, email: users.email })
          .from(teamMembers)
          .innerJoin(users, eq(users.id, teamMembers.userId))
          .where(and(inArray(teamMembers.teamId, unique), eq(teamMembers.role, "owner")));
      },
      async setRole(teamId, userId, role, actorId) {
        return db.transaction(async (tx): Promise<MembershipChange> => {
          const { member, actor, owners } = await lockMembership(tx, teamId, userId, actorId);
          if (!member) return "not_found";
          if (actor === "gone" || (actor && !mayManage(actor.role, member.role, role))) return "forbidden";
          if (leavesNoOwner(owners, member.role, role)) return "last_owner";
          await tx
            .update(teamMembers)
            .set({ role })
            .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
          return "done";
        });
      },
      async removeMember(teamId, userId, actorId) {
        return db.transaction(async (tx): Promise<MembershipChange> => {
          const { member, actor, owners } = await lockMembership(tx, teamId, userId, actorId);
          if (!member) return "not_found";
          if (actor === "gone" || (actor && !mayManage(actor.role, member.role))) return "forbidden";
          if (leavesNoOwner(owners, member.role, null)) return "last_owner";
          await tx.delete(teamMembers).where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
          await dropInvite(tx, teamId, userId);
          // Someone put out must not walk back in with a link they saw.
          if (actorId !== undefined) {
            await tx
              .update(teamInviteLinks)
              .set({ revokedAt: new Date() })
              .where(and(eq(teamInviteLinks.teamId, teamId), isNull(teamInviteLinks.revokedAt)));
          }
          const teamProjectIds = tx.select({ id: projects.id }).from(projects).where(eq(projects.teamId, teamId));
          await tx
            .update(issues)
            .set({ assigneeId: null })
            .where(and(eq(issues.assigneeId, userId), inArray(issues.projectId, teamProjectIds)));
          return "done";
        });
      },

      async createInvite(input) {
        // A fresh id on replace, so a link sent before stops working.
        const [row] = await db
          .insert(teamInvites)
          .values(input)
          .onConflictDoUpdate({
            target: [teamInvites.teamId, teamInvites.email],
            set: {
              id: crypto.randomUUID(),
              role: input.role,
              invitedBy: input.invitedBy,
              expiresAt: input.expiresAt,
              createdAt: new Date(),
            },
          })
          .returning();
        if (!row) throw new Error("invite upsert returned no row");
        return row;
      },
      async getInvite(id) {
        const [row] = await db.select().from(teamInvites).where(eq(teamInvites.id, id)).limit(1);
        return row ?? null;
      },
      async listInvites(teamId) {
        return db.select().from(teamInvites).where(eq(teamInvites.teamId, teamId)).orderBy(desc(teamInvites.createdAt));
      },
      async invitesForEmail(email) {
        return db.select().from(teamInvites).where(eq(teamInvites.email, email)).orderBy(desc(teamInvites.createdAt));
      },
      async revokeInvite(teamId, id) {
        await db.delete(teamInvites).where(and(eq(teamInvites.teamId, teamId), eq(teamInvites.id, id)));
      },
      async acceptInvite(id, userId, now) {
        return db.transaction(async (tx): Promise<InviteAcceptance> => {
          const [found] = await tx
            .select({ teamId: teamInvites.teamId })
            .from(teamInvites)
            .where(eq(teamInvites.id, id));
          if (!found) return { status: "not_found" };
          await lockTeam(tx, found.teamId);
          // Of two accepts at once, the second waits here and then finds the
          // invite gone.
          const [invite] = await tx.select().from(teamInvites).where(eq(teamInvites.id, id)).for("update");
          if (!invite) return { status: "not_found" };
          if (invite.expiresAt <= now) return { status: "expired" };
          await tx.delete(teamInvites).where(eq(teamInvites.id, id));
          await tx
            .insert(teamMembers)
            .values({ teamId: invite.teamId, userId, role: invite.role })
            .onConflictDoNothing();
          return { status: "accepted", teamId: invite.teamId };
        });
      },
      async createInviteLink(input) {
        const [row] = await db.insert(teamInviteLinks).values(input).returning();
        if (!row) throw new Error("team invite link insert returned no row");
        return row;
      },
      async findInviteLink(tokenHash) {
        const [row] = await db.select().from(teamInviteLinks).where(eq(teamInviteLinks.tokenHash, tokenHash)).limit(1);
        return row ?? null;
      },
      async listInviteLinks(teamId) {
        return db
          .select()
          .from(teamInviteLinks)
          .where(eq(teamInviteLinks.teamId, teamId))
          .orderBy(desc(teamInviteLinks.createdAt), desc(teamInviteLinks.id));
      },
      async revokeInviteLink(teamId, id, at) {
        const mine = and(eq(teamInviteLinks.id, id), eq(teamInviteLinks.teamId, teamId));
        const [revoked] = await db
          .update(teamInviteLinks)
          .set({ revokedAt: at })
          .where(and(mine, isNull(teamInviteLinks.revokedAt)))
          .returning();
        if (revoked) return revoked;
        const [row] = await db.select().from(teamInviteLinks).where(mine).limit(1);
        return row ?? null;
      },
      async acceptInviteLink(tokenHash, userId, now) {
        return db.transaction(async (tx): Promise<InviteLinkAcceptance> => {
          const [found] = await tx
            .select({ teamId: teamInviteLinks.teamId })
            .from(teamInviteLinks)
            .where(eq(teamInviteLinks.tokenHash, tokenHash));
          if (!found) return { status: "not_found" };
          await lockTeam(tx, found.teamId);
          const [link] = await tx
            .select()
            .from(teamInviteLinks)
            .where(eq(teamInviteLinks.tokenHash, tokenHash))
            .for("update");
          if (!link) return { status: "not_found" };
          if (link.revokedAt !== null) return { status: "revoked" };
          if (link.expiresAt !== null && link.expiresAt <= now) return { status: "expired" };
          const [existing] = await tx
            .select({ userId: teamMembers.userId })
            .from(teamMembers)
            .where(and(eq(teamMembers.teamId, link.teamId), eq(teamMembers.userId, userId)))
            .limit(1);
          if (existing) return { status: "accepted", teamId: link.teamId, alreadyMember: true };
          if (link.maxUses !== null && link.useCount >= link.maxUses) return { status: "exhausted" };
          await tx
            .update(teamInviteLinks)
            .set({ useCount: sql`${teamInviteLinks.useCount} + 1` })
            .where(eq(teamInviteLinks.id, link.id));
          await tx.insert(teamMembers).values({ teamId: link.teamId, userId, role: link.role }).onConflictDoNothing();
          await dropInvite(tx, link.teamId, userId);
          return { status: "accepted", teamId: link.teamId, alreadyMember: false };
        });
      },
    },

    projects: {
      async listForTeams(teamIds, sinceByTeam) {
        if (teamIds.length === 0) return [];
        // Keep empty projects in the outer join. Group teams sharing a cutoff.
        const groups = new Map<number | undefined, string[]>();
        for (const id of teamIds) {
          const since = sinceByTeam?.get(id);
          const ids = groups.get(since) ?? [];
          ids.push(id);
          groups.set(since, ids);
        }
        const visible = sinceByTeam?.size
          ? or(
              ...Array.from(groups, ([since, ids]) =>
                and(
                  inArray(projects.teamId, ids),
                  since === undefined ? undefined : gte(issues.createdAt, new Date(since)),
                ),
              ),
            )
          : undefined;
        const rows = await db
          .select({
            project: projects,
            issueCount: count(issues.id),
            featureRequestCount: sql<number>`count(*) filter (where ${issues.kind} = 'feature')`.mapWith(Number),
          })
          .from(projects)
          .leftJoin(issues, and(eq(issues.projectId, projects.id), visible))
          .where(inArray(projects.teamId, teamIds))
          .groupBy(projects.id)
          .orderBy(desc(projects.createdAt));
        return rows.map((r) => ({
          ...r.project,
          issueCount: r.issueCount,
          featureRequestCount: r.featureRequestCount,
        }));
      },
      async create(input) {
        const normalizedSlug = input.portalSlug ? input.portalSlug.trim().toLowerCase() : null;
        try {
          const [row] = await db
            .insert(projects)
            .values({
              ...input,
              ...(input.portalSlug !== undefined && { portalSlug: normalizedSlug }),
            })
            .returning();
          if (!row) throw new Error("project insert returned no row");
          return row;
        } catch (err) {
          if (normalizedSlug && isUniqueViolation(err)) {
            throw new PortalSlugConflictError(normalizedSlug, { cause: err });
          }
          throw err;
        }
      },
      async get(id) {
        const [row] = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
        return row ?? null;
      },
      async getByKey(key) {
        const [row] = await db.select().from(projects).where(eq(projects.key, key)).limit(1);
        return row ?? null;
      },
      async getByPortalSlug(slug) {
        const normalized = slug.trim().toLowerCase();
        if (!normalized) return null;
        const [row] = await db.select().from(projects).where(eq(projects.portalSlug, normalized)).limit(1);
        return row ?? null;
      },
      async update(id, patch) {
        const normalizedSlug =
          patch.portalSlug === undefined ? undefined : patch.portalSlug ? patch.portalSlug.trim().toLowerCase() : null;
        try {
          const [row] = await db
            .update(projects)
            .set({
              ...(patch.name !== undefined && { name: patch.name }),
              ...(patch.allowedOrigins !== undefined && { allowedOrigins: patch.allowedOrigins }),
              ...(patch.allowedApps !== undefined && { allowedApps: patch.allowedApps }),
              ...(patch.widgetTargeting !== undefined && { widgetTargeting: patch.widgetTargeting }),
              ...(patch.sentryOrg !== undefined && { sentryOrg: patch.sentryOrg }),
              ...(patch.aiKey !== undefined && { aiKey: patch.aiKey }),
              ...(patch.emailCapture !== undefined && { emailCapture: patch.emailCapture }),
              ...(patch.widgetBrand !== undefined && { widgetBrand: patch.widgetBrand }),
              ...(patch.widgetLocale !== undefined && { widgetLocale: patch.widgetLocale }),
              ...(patch.widgetCopy !== undefined && { widgetCopy: patch.widgetCopy }),
              ...(patch.widgetColor !== undefined && { widgetColor: patch.widgetColor }),
              ...(patch.widgetLauncherStyle !== undefined && { widgetLauncherStyle: patch.widgetLauncherStyle }),
              ...(patch.widgetLauncherLabel !== undefined && { widgetLauncherLabel: patch.widgetLauncherLabel }),
              ...(patch.widgetLogoKey !== undefined && { widgetLogoKey: patch.widgetLogoKey }),
              ...(patch.nameCapture !== undefined && { nameCapture: patch.nameCapture }),
              ...(patch.widgetFormFields !== undefined && { widgetFormFields: patch.widgetFormFields }),
              ...(patch.sendReceiptEmail !== undefined && { sendReceiptEmail: patch.sendReceiptEmail }),
              ...(patch.sendResolutionEmail !== undefined && { sendResolutionEmail: patch.sendResolutionEmail }),
              ...(patch.replyToEmail !== undefined && { replyToEmail: patch.replyToEmail }),
              ...(patch.showFixedNotice !== undefined && { showFixedNotice: patch.showFixedNotice }),
              ...(patch.resolutionMessage !== undefined && { resolutionMessage: patch.resolutionMessage }),
              ...(patch.teamAlertEmails !== undefined && { teamAlertEmails: patch.teamAlertEmails }),
              ...(patch.portalEnabled !== undefined && { portalEnabled: patch.portalEnabled }),
              ...(normalizedSlug !== undefined && { portalSlug: normalizedSlug }),
              ...(patch.portalShowDeclined !== undefined && { portalShowDeclined: patch.portalShowDeclined }),
              ...(patch.portalAllowSubmissions !== undefined && {
                portalAllowSubmissions: patch.portalAllowSubmissions,
              }),
              ...(patch.portalAllowComments !== undefined && { portalAllowComments: patch.portalAllowComments }),
            })
            .where(eq(projects.id, id))
            .returning();
          return row ?? null;
        } catch (err) {
          if (normalizedSlug && isUniqueViolation(err)) {
            throw new PortalSlugConflictError(normalizedSlug, { cause: err });
          }
          throw err;
        }
      },
      async isEmailUnsubscribed(projectId, email) {
        const [row] = await db
          .select({ email: emailUnsubscribes.email })
          .from(emailUnsubscribes)
          .where(
            and(eq(emailUnsubscribes.projectId, projectId), eq(emailUnsubscribes.email, email.trim().toLowerCase())),
          )
          .limit(1);
        return row !== undefined;
      },
      async listUnsubscribedEmails(projectId, emails) {
        const normalized = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
        const result = new Set<string>();
        if (normalized.length === 0) return result;
        const CHUNK = 500;
        for (let i = 0; i < normalized.length; i += CHUNK) {
          const rows = await db
            .select({ email: emailUnsubscribes.email })
            .from(emailUnsubscribes)
            .where(
              and(
                eq(emailUnsubscribes.projectId, projectId),
                inArray(emailUnsubscribes.email, normalized.slice(i, i + CHUNK)),
              ),
            );
          for (const row of rows) result.add(row.email);
        }
        return result;
      },
      async unsubscribeEmail(projectId, email) {
        await db
          .insert(emailUnsubscribes)
          .values({ projectId, email: email.trim().toLowerCase() })
          .onConflictDoNothing();
      },
      async recordInstallSignal(id, signal) {
        await db
          .update(projects)
          .set(
            signal.outcome === "ok"
              ? { installOkOrigin: signal.origin, installOkAt: signal.seenAt }
              : { installBlockedOrigin: signal.origin, installBlockedAt: signal.seenAt },
          )
          .where(eq(projects.id, id));
      },
      async delete(id) {
        await db.delete(projects).where(eq(projects.id, id));
      },
    },

    issues: {
      async listForProject(projectId, { limit, sort, after, ...filter } = {}) {
        // Postgres keeps microseconds and a Date only milliseconds, so the
        // page starts at the issue's own time while it is still there.
        const start = issuesAfter(projectId, after, sort);
        const orderBy =
          sort === "priority"
            ? [desc(issuePriorityWeight), desc(issues.createdAt), desc(issues.id)]
            : [desc(issues.createdAt), desc(issues.id)];
        const rows = db
          .select()
          .from(issues)
          .where(and(issuesWhere(projectId, filter), start))
          // the id settles a tie, so a page is the same on every read
          .orderBy(...orderBy);
        return limit === undefined ? rows : rows.limit(limit);
      },
      async listSummariesForProject(projectId, { limit, sort, after, ...filter } = {}) {
        const start = issuesAfter(projectId, after, sort);
        const orderBy =
          sort === "priority"
            ? [desc(issuePriorityWeight), desc(issues.createdAt), desc(issues.id)]
            : [desc(issues.createdAt), desc(issues.id)];
        const query = db
          .select({
            id: issues.id,
            projectId: issues.projectId,
            createdAt: issues.createdAt,
            status: issues.status,
            priority: issues.priority,
            closeReason: issues.closeReason,
            duplicateOf: issues.duplicateOf,
            assigneeId: issues.assigneeId,
            kind: issues.kind,
            importance: issues.importance,
            featureId: issues.featureId,
            text: issues.text,
            transcriptTitleRaw: sql<
              string | null
            >`case when nullif(btrim(${issues.text}, ' ' || chr(9) || chr(10) || chr(13)), '') is null then left(coalesce(nullif(btrim(${issues.audioTranscript}, ' ' || chr(9) || chr(10) || chr(13)), ''), nullif(btrim(${issues.videoTranscript}, ' ' || chr(9) || chr(10) || chr(13)), '')), 300) else null end`,
            screenshotKey: issues.screenshotKey,
            cropKey: issues.cropKey,
            videoKey: issues.videoKey,
            hasSession: sql<boolean>`${issues.sessionKey} is not null`,
            hasAudio: sql<boolean>`${issues.audioKey} is not null`,
            hasCrashFile: sql<boolean>`${issues.crashKey} is not null`,
            crash: issues.crash,
            consoleErrorCount: sql<number>`case when jsonb_typeof(${issues.metadata}->'consoleErrors') = 'array' then jsonb_array_length(${issues.metadata}->'consoleErrors') else 0 end::int`,
            metaUrl: sql<string>`coalesce(${issues.metadata}->>'url', '')`,
            metaTitle: sql<string>`coalesce(${issues.metadata}->>'title', '')`,
            metaPlatform: sql<ReportPlatform | null>`${issues.metadata}->>'platform'`,
            metaIdentity: sql<Identity | null>`${issues.metadata}->'identity'`,
            metaFields: sql<ReportField[] | null>`${issues.metadata}->'fields'`,
            metaApp: sql<AppInfo | null>`${issues.metadata}->'app'`,
            metaDevice: sql<DeviceInfo | null>`${issues.metadata}->'device'`,
            metaForAgent: sql<
              boolean | null
            >`case when ${issues.metadata}->>'forAgent' = 'true' then true else null end`,
          })
          .from(issues)
          .where(and(issuesWhere(projectId, filter), start))
          .orderBy(...orderBy);
        const rows = await (limit === undefined ? query : query.limit(limit));
        return rows.map(
          (r): IssueSummaryRecord => ({
            id: r.id,
            projectId: r.projectId,
            createdAt: r.createdAt,
            status: r.status,
            priority: r.priority,
            closeReason: r.closeReason,
            duplicateOf: r.duplicateOf,
            assigneeId: r.assigneeId,
            kind: r.kind,
            importance: r.importance,
            featureId: r.featureId,
            text: r.text,
            transcriptTitle: transcriptTitleFrom(r.text, r.transcriptTitleRaw, null),
            screenshotKey: r.screenshotKey,
            cropKey: r.cropKey,
            videoKey: r.videoKey,
            hasSession: r.hasSession,
            hasAudio: r.hasAudio,
            hasCrashFile: r.hasCrashFile,
            crash: r.crash,
            consoleErrorCount: r.consoleErrorCount,
            metadata: {
              url: r.metaUrl,
              title: r.metaTitle,
              ...(r.metaPlatform !== null && { platform: r.metaPlatform }),
              ...(r.metaIdentity !== null && { identity: r.metaIdentity }),
              ...(r.metaFields !== null && { fields: r.metaFields }),
              ...(r.metaApp !== null && { app: r.metaApp }),
              ...(r.metaDevice !== null && { device: r.metaDevice }),
              ...(r.metaForAgent === true && { forAgent: true }),
            },
          }),
        );
      },
      async listExportRows(projectId, { limit, sort, after, ...filter } = {}) {
        const start = issuesAfter(projectId, after, sort);
        const orderBy =
          sort === "priority"
            ? [desc(issuePriorityWeight), desc(issues.createdAt), desc(issues.id)]
            : [desc(issues.createdAt), desc(issues.id)];
        const query = db
          .select(issueExportColumns)
          .from(issues)
          .where(and(issuesWhere(projectId, filter), start))
          .orderBy(...orderBy);
        const rows = await (limit === undefined ? query : query.limit(limit));
        return rows.map(toIssueExportRecord);
      },
      async listFeatureRequests(projectId, { featureId, since, limit, after }) {
        const start = issuesAfter(projectId, after);
        const query = db
          .select({
            id: issues.id,
            createdAt: issues.createdAt,
            importance: issues.importance,
            text: issues.text,
            audioTranscript: issues.audioTranscript,
            videoTranscript: issues.videoTranscript,
            hasAudio: sql<boolean>`${issues.audioKey} is not null`,
            metaIdentity: sql<Identity | null>`${issues.metadata}->'identity'`,
            metaFields: sql<ReportField[] | null>`${issues.metadata}->'fields'`,
          })
          .from(issues)
          .where(and(issuesWhere(projectId, { featureId, since }), start))
          .orderBy(desc(issues.createdAt), desc(issues.id));
        const rows = await (limit === undefined ? query : query.limit(limit));
        return rows.map(
          (r): FeatureRequestRecord => ({
            id: r.id,
            createdAt: r.createdAt,
            importance: r.importance,
            text: r.text,
            audioTranscript: r.audioTranscript,
            videoTranscript: r.videoTranscript,
            hasAudio: r.hasAudio,
            metadata: {
              ...(r.metaIdentity !== null && { identity: r.metaIdentity }),
              ...(r.metaFields !== null && { fields: r.metaFields }),
            },
          }),
        );
      },
      async listFeatureRecipients(projectId, featureId): Promise<FeatureRecipientRecord[]> {
        return db
          .select({
            id: issues.id,
            email: sql<string>`${issues.metadata}->'identity'->>'email'`,
          })
          .from(issues)
          .where(
            and(
              eq(issues.projectId, projectId),
              eq(issues.featureId, featureId),
              sql`${issues.metadata}->'identity'->>'email' is not null`,
            ),
          )
          .orderBy(desc(issues.createdAt), desc(issues.id));
      },
      async listSimilarityCandidates(projectId, { status, kind, limit, since } = {}) {
        const query = db
          .select({
            id: issues.id,
            kind: issues.kind,
            text: issues.text,
            audioTranscript: issues.audioTranscript,
            videoTranscript: issues.videoTranscript,
            embedding: issues.embedding,
            regionSelector: sql<string | null>`${issues.region}->>'selector'`,
            metaUrl: sql<string>`coalesce(${issues.metadata}->>'url', '')`,
            metaSelector: sql<string | null>`${issues.metadata}->>'selector'`,
            metaConsoleErrors: sql<
              string[]
            >`case when jsonb_typeof(${issues.metadata}->'consoleErrors') = 'array' then ${issues.metadata}->'consoleErrors' else '[]'::jsonb end`,
          })
          .from(issues)
          .where(and(issuesWhere(projectId, { status, kind, since }), isNull(issues.duplicateOf)))
          .orderBy(desc(issues.createdAt), desc(issues.id));
        const rows = await (limit === undefined ? query : query.limit(limit));
        return rows.map(
          (r): SimilarityCandidate => ({
            id: r.id,
            kind: r.kind,
            text: r.text,
            audioTranscript: r.audioTranscript,
            videoTranscript: r.videoTranscript,
            region: r.regionSelector !== null ? { selector: r.regionSelector } : null,
            metadata: {
              url: r.metaUrl,
              ...(r.metaSelector !== null && { selector: r.metaSelector }),
              consoleErrors: r.metaConsoleErrors,
            },
            embedding: r.embedding,
          }),
        );
      },
      async countForProject(projectId, filter) {
        const [row] = await db.select({ n: count() }).from(issues).where(issuesWhere(projectId, filter));
        return row?.n ?? 0;
      },
      async countByStatus(projectId, filter) {
        const rows = await db
          .select({ status: issues.status, n: count() })
          .from(issues)
          .where(issuesWhere(projectId, filter))
          .groupBy(issues.status);
        const counts = noStatusCounts();
        for (const { status, n } of rows) counts[status] += n;
        return counts;
      },
      async getAnalytics(projectId, query) {
        const window = resolveAnalyticsWindow(query.range, query.now ?? new Date(), query.since);
        const hasPrevWindow = window.previousEnd.getTime() > window.previousStart.getTime();
        const kindCond = query.kind !== undefined ? [eq(issues.kind, query.kind)] : [];
        const curWhere = and(
          eq(issues.projectId, projectId),
          gte(issues.createdAt, window.windowStart),
          lte(issues.createdAt, window.windowEnd),
          ...kindCond,
        );
        const prevWhere = and(
          eq(issues.projectId, projectId),
          gte(issues.createdAt, window.previousStart),
          lt(issues.createdAt, window.previousEnd),
          ...kindCond,
        );

        const truncUnit =
          window.granularity === "day"
            ? sql.raw("'day'")
            : window.granularity === "week"
              ? sql.raw("'week'")
              : sql.raw("'month'");
        const createdBucketExpr = sql<string>`to_char(date_trunc(${truncUnit}, ${issues.createdAt} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"00:00:00.000"Z"')`;
        const resolvedBucketExpr = sql<string>`to_char(date_trunc(${truncUnit}, ${issues.statusChangedAt} AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"00:00:00.000"Z"')`;
        const platformExpr = sql<string>`coalesce(nullif(${issues.metadata}->>'platform', ''), 'web')`;
        const sourceExpr = sql<string>`coalesce(nullif(${issues.metadata}->>'source', ''), 'widget')`;
        // Without its query and fragment, so one page is one row here, not one per visit.
        const urlExpr = sql<
          string | null
        >`nullif(split_part(split_part(${issues.metadata}->>'url', '#', 1), '?', 1), '')`;

        const kpiSelect = {
          total: count(),
          requiringAction: sql<number>`count(*) filter (where ${issues.status} in ('new', 'open', 'in_progress'))::int`,
          resolvedCount: sql<number>`count(*) filter (where ${issues.status} in ('resolved', 'closed'))::int`,
          medianMs: sql<
            string | null
          >`percentile_cont(0.5) within group (order by extract(epoch from (${issues.statusChangedAt} - ${issues.createdAt})) * 1000) filter (where ${issues.status} in ('resolved', 'closed') and ${issues.statusChangedAt} is not null and ${issues.statusChangedAt} >= ${issues.createdAt})`,
        };

        const [
          curKpiRows,
          prevKpiRows,
          createdSeriesRows,
          resolvedSeriesRows,
          statusRows,
          priorityRows,
          kindRows,
          assigneeRows,
          tagRows,
          platformRows,
          urlRows,
        ] = await Promise.all([
          db.select(kpiSelect).from(issues).where(curWhere),
          hasPrevWindow ? db.select(kpiSelect).from(issues).where(prevWhere) : Promise.resolve([]),
          db.select({ bucket: createdBucketExpr, n: count() }).from(issues).where(curWhere).groupBy(createdBucketExpr),
          db
            .select({ bucket: resolvedBucketExpr, n: count() })
            .from(issues)
            .where(
              and(
                curWhere,
                inArray(issues.status, ["resolved", "closed"]),
                isNotNull(issues.statusChangedAt),
                gte(issues.statusChangedAt, window.windowStart),
                lte(issues.statusChangedAt, window.windowEnd),
              ),
            )
            .groupBy(resolvedBucketExpr),
          db.select({ status: issues.status, n: count() }).from(issues).where(curWhere).groupBy(issues.status),
          db.select({ priority: issues.priority, n: count() }).from(issues).where(curWhere).groupBy(issues.priority),
          db.select({ kind: issues.kind, n: count() }).from(issues).where(curWhere).groupBy(issues.kind),
          db
            .select({ assigneeId: issues.assigneeId, n: count() })
            .from(issues)
            .where(curWhere)
            .groupBy(issues.assigneeId),
          db
            .select({ tagId: projectTags.id, name: projectTags.name, slug: projectTags.slug, n: count() })
            .from(issueTags)
            .innerJoin(projectTags, eq(projectTags.id, issueTags.tagId))
            .innerJoin(issues, eq(issues.id, issueTags.issueId))
            .where(curWhere)
            .groupBy(projectTags.id, projectTags.name, projectTags.slug),
          db
            .select({ platform: platformExpr, source: sourceExpr, n: count() })
            .from(issues)
            .where(curWhere)
            .groupBy(platformExpr, sourceExpr),
          db
            .select({ url: urlExpr, n: count() })
            .from(issues)
            .where(and(curWhere, isNotNull(urlExpr)))
            .groupBy(urlExpr),
        ]);

        const cur = curKpiRows[0];
        const prev = prevKpiRows[0];
        const curTotal = cur?.total ?? 0;
        const prevTotal = hasPrevWindow ? (prev?.total ?? 0) : 0;
        const curRequiring = cur?.requiringAction ?? 0;
        const prevRequiring = hasPrevWindow ? (prev?.requiringAction ?? 0) : 0;
        const curResolved = cur?.resolvedCount ?? 0;
        const prevResolved = hasPrevWindow ? (prev?.resolvedCount ?? 0) : 0;
        const curMedian = cur?.medianMs != null ? Math.round(Number(cur.medianMs)) : null;
        const prevMedian = hasPrevWindow && prev?.medianMs != null ? Math.round(Number(prev.medianMs)) : null;
        const curRate = computeResolutionRate(curResolved, curTotal);
        const prevRate = hasPrevWindow ? computeResolutionRate(prevResolved, prevTotal) : null;

        const createdByBucket = new Map(createdSeriesRows.map((r) => [r.bucket, r.n]));
        const resolvedByBucket = new Map(resolvedSeriesRows.map((r) => [r.bucket, r.n]));
        const buckets = buildTimeBuckets(window.windowStart, window.windowEnd, window.granularity);
        const series = buckets.map((bucketStartMs) => {
          const iso = new Date(bucketStartMs).toISOString();
          return {
            bucketStart: iso,
            label: formatBucketLabel(bucketStartMs, window.granularity),
            created: createdByBucket.get(iso) ?? 0,
            resolved: resolvedByBucket.get(iso) ?? 0,
          };
        });

        const statusMap = new Map(statusRows.map((r) => [r.status, r.n]));
        const priorityMap = new Map(priorityRows.map((r) => [r.priority, r.n]));
        const kindMap = new Map(kindRows.map((r) => [r.kind, r.n]));
        const urlMap = new Map<string, number>();
        for (const row of urlRows) {
          if (row.url) urlMap.set(row.url, row.n);
        }

        return {
          range: window.range,
          kind: query.kind ?? null,
          granularity: window.granularity,
          windowStart: window.windowStart.toISOString(),
          windowEnd: window.windowEnd.toISOString(),
          clampedByRetention: window.clampedByRetention,
          retentionSince: window.retentionSince,
          kpis: {
            totalFeedback: {
              value: curTotal,
              previous: prevTotal,
              deltaPct: hasPrevWindow ? computeDeltaPct(curTotal, prevTotal) : null,
            },
            requiringAction: {
              value: curRequiring,
              previous: prevRequiring,
              deltaPct: hasPrevWindow ? computeDeltaPct(curRequiring, prevRequiring) : null,
            },
            medianResolutionMs: {
              value: curMedian,
              previous: prevMedian,
              deltaPct: hasPrevWindow ? computeDeltaPct(curMedian, prevMedian) : null,
            },
            resolutionRate: {
              value: curRate,
              previous: prevRate,
              deltaPct: hasPrevWindow ? computeDeltaPct(curRate, prevRate) : null,
            },
          },
          series,
          breakdowns: {
            byStatus: ANALYTICS_STATUS_ORDER.map((status) => ({ status, count: statusMap.get(status) ?? 0 })),
            byPriority: ANALYTICS_PRIORITY_ORDER.map((priority) => ({
              priority,
              count: priorityMap.get(priority) ?? 0,
            })),
            byKind: ANALYTICS_KIND_ORDER.map((k) => ({ kind: k, count: kindMap.get(k) ?? 0 })),
            byAssignee: assigneeRows
              .filter((r) => r.n > 0)
              .map((r) => ({ assigneeId: r.assigneeId, name: null, email: null, count: r.n }))
              .sort((a, b) => b.count - a.count || (a.assigneeId ?? "").localeCompare(b.assigneeId ?? "")),
            byTag: tagRows
              .filter((r) => r.n > 0)
              .map((r) => ({ tagId: r.tagId, name: r.name, slug: r.slug, count: r.n }))
              .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
            byPlatform: platformRows
              .filter((r) => r.n > 0)
              .map((r) => ({ platform: r.platform, source: r.source, count: r.n }))
              .sort(
                (a, b) => b.count - a.count || a.platform.localeCompare(b.platform) || a.source.localeCompare(b.source),
              ),
            topPages: sortAndLimitTopPages(urlMap),
          },
        };
      },
      async mergedCounts(projectId, ids, since) {
        const counts = new Map<string, number>();
        if (ids.length === 0) return counts;
        const unique = [...new Set(ids)];
        const rows = await db
          .select({ parentId: issues.duplicateOf, n: count() })
          .from(issues)
          .where(and(issuesWhere(projectId, { since }), inArray(issues.duplicateOf, unique)))
          .groupBy(issues.duplicateOf);
        for (const row of rows) {
          if (row.parentId && row.n > 0) counts.set(row.parentId, row.n);
        }
        return counts;
      },
      async get(id) {
        const [row] = await db.select().from(issues).where(eq(issues.id, id)).limit(1);
        return row ?? null;
      },
      async getMany(ids) {
        if (ids.length === 0) return [];
        return db
          .select()
          .from(issues)
          .where(inArray(issues.id, [...new Set(ids)]));
      },
      async getExportRowsByIds(ids) {
        if (ids.length === 0) return [];
        const rows = await db
          .select(issueExportColumns)
          .from(issues)
          .where(inArray(issues.id, [...new Set(ids)]));
        return rows.map(toIssueExportRecord);
      },
      async findImported(projectId, source, importId) {
        const [row] = await db
          .select()
          .from(issues)
          .where(and(eq(issues.projectId, projectId), eq(issues.importSource, source), eq(issues.importId, importId)))
          .limit(1);
        return row ?? null;
      },
      async findImportedMany(projectId, refs) {
        if (refs.length === 0) return [];
        const bySource = new Map<string, Set<string>>();
        for (const { source, importId } of refs) {
          let ids = bySource.get(source);
          if (!ids) {
            ids = new Set();
            bySource.set(source, ids);
          }
          ids.add(importId);
        }
        const perSource = [...bySource.entries()].map(([source, ids]) =>
          and(eq(issues.importSource, source), inArray(issues.importId, [...ids])),
        );
        const rows = await db
          .select({ id: issues.id, source: issues.importSource, importId: issues.importId })
          .from(issues)
          .where(and(eq(issues.projectId, projectId), perSource.length === 1 ? perSource[0] : or(...perSource)));
        return rows.flatMap((row) =>
          row.source !== null && row.importId !== null
            ? [{ id: row.id, source: row.source, importId: row.importId }]
            : [],
        );
      },
      async findByIdempotencyKey(projectId, once) {
        const [row] = await db
          .select({ issueId: ingestKeys.issueId })
          .from(ingestKeys)
          .where(
            and(
              eq(ingestKeys.projectId, projectId),
              eq(ingestKeys.key, once.key),
              gte(ingestKeys.createdAt, once.since),
            ),
          )
          .limit(1);
        return row?.issueId ?? null;
      },
      async create(input, once) {
        // A second import of the same (source, id) breaks the unique index.
        if (!once) {
          await db.insert(issues).values(input);
          return input.id;
        }
        const { key, since } = once;
        try {
          return await db.transaction(async (tx) => {
            await tx.insert(issues).values(input);
            // Claims the key, or takes it over from a use older than `since`.
            // A second upload with the key waits here on the first one's row
            // until it commits, then finds the key in use.
            const [claimed] = await tx
              .insert(ingestKeys)
              .values({ projectId: input.projectId, key, issueId: input.id })
              .onConflictDoUpdate({
                target: [ingestKeys.projectId, ingestKeys.key],
                set: { issueId: input.id, createdAt: sql`now()` },
                setWhere: lt(ingestKeys.createdAt, since),
              })
              .returning({ issueId: ingestKeys.issueId });
            // In use: undo this issue, and answer with the first.
            if (!claimed) throw new KeyInUseError();
            return input.id;
          });
        } catch (err) {
          if (!(err instanceof KeyInUseError)) throw err;
          const [used] = await db
            .select({ issueId: ingestKeys.issueId })
            .from(ingestKeys)
            .where(and(eq(ingestKeys.projectId, input.projectId), eq(ingestKeys.key, key)));
          if (!used) throw new Error("idempotency key in use, then gone", { cause: err });
          return used.issueId;
        }
      },
      async setTranscript(id, kind, outcome) {
        const text = outcome.status === "done" ? outcome.text : undefined;
        await db
          .update(issues)
          .set(
            kind === "audio"
              ? { audioTranscriptStatus: outcome.status, ...(text !== undefined && { audioTranscript: text }) }
              : { videoTranscriptStatus: outcome.status, ...(text !== undefined && { videoTranscript: text }) },
          )
          .where(eq(issues.id, id));
      },
      async setCropKey(id, cropKey) {
        const [row] = await db.update(issues).set({ cropKey }).where(eq(issues.id, id)).returning({ id: issues.id });
        return row !== undefined;
      },
      async claimResolutionEmail(ids, at) {
        if (ids.length === 0) return false;
        return db.transaction(async (tx) => {
          // Lock overlapping groups in the same order before testing any timestamp.
          const rows = await tx
            .select({ sent: issues.resolutionEmailSentAt })
            .from(issues)
            .where(inArray(issues.id, ids))
            .orderBy(asc(issues.id))
            .for("update");
          if (rows.length !== new Set(ids).size || rows.some((row) => row.sent)) return false;
          await tx.update(issues).set({ resolutionEmailSentAt: at }).where(inArray(issues.id, ids));
          return true;
        });
      },
      async releaseResolutionEmail(ids, at) {
        await db
          .update(issues)
          .set({ resolutionEmailSentAt: null })
          .where(and(inArray(issues.id, ids), eq(issues.resolutionEmailSentAt, at)));
      },
      async markEmailSent(id, kind, at) {
        await db
          .update(issues)
          .set(kind === "receipt" ? { receiptEmailSentAt: at } : { resolutionEmailSentAt: at })
          .where(eq(issues.id, id));
      },
    },

    triage: {
      async apply(ids, patch, actorId) {
        if (ids.length === 0) return [];
        return db.transaction(async (tx) => {
          // Removal deletes the membership before clearing assignments. Lock
          // in the same order, so a concurrent removal either wins here or
          // clears our assignment after this transaction commits.
          const assignee = patch.assigneeId;
          const targets = [...new Set(ids)];
          const assignable =
            typeof assignee === "string"
              ? await tx
                  .select({ id: issues.id })
                  .from(issues)
                  .innerJoin(projects, eq(projects.id, issues.projectId))
                  .innerJoin(
                    teamMembers,
                    and(eq(teamMembers.teamId, projects.teamId), eq(teamMembers.userId, assignee)),
                  )
                  .where(inArray(issues.id, targets))
                  .orderBy(asc(teamMembers.teamId))
                  .for("key share", { of: teamMembers })
              : null;
          // Locked, in id order so two bulk edits can't deadlock, and so two
          // people triaging at once log a true from → to.
          const rows = await tx
            .select()
            .from(issues)
            .where(inArray(issues.id, targets))
            .orderBy(asc(issues.id))
            .for("update");
          if (assignable) {
            const allowed = new Set(assignable.map((row) => row.id));
            if (rows.some((row) => !allowed.has(row.id))) throw new InvalidAssigneeError();
          }
          const now = new Date();
          const writes: Array<{
            current: (typeof rows)[number];
            write: NonNullable<ReturnType<typeof planTriageWrite>>;
          }> = [];
          const out: typeof rows = [];
          for (const current of rows) {
            const write = planTriageWrite(current, patch, now);
            if (!write) {
              out.push(current);
              continue;
            }
            writes.push({ current, write });
            out.push({
              ...current,
              status: write.values.status,
              priority: write.values.priority,
              closeReason: write.values.closeReason,
              duplicateOf: write.values.duplicateOf,
              assigneeId: write.values.assigneeId,
              statusChangedAt: write.values.statusChangedAt ?? current.statusChangedAt,
            });
          }
          if (writes.length === 0) return out;
          const updatedRows = await tx.execute<{ id: string }>(sql`
            update ${issues} as i
            set
              status = v.status,
              priority = v.priority,
              close_reason = v.close_reason,
              duplicate_of = v.duplicate_of,
              assignee_id = v.assignee_id,
              status_changed_at = v.status_changed_at
            from unnest(
              array[${sql.join(
                writes.map(({ current }) => sql`${current.id}`),
                sql`, `,
              )}]::text[],
              array[${sql.join(
                writes.map(({ write }) => sql`${write.values.status}`),
                sql`, `,
              )}]::text[],
              array[${sql.join(
                writes.map(({ write }) => sql`${write.values.priority}`),
                sql`, `,
              )}]::text[],
              array[${sql.join(
                writes.map(({ write }) => sql`${write.values.closeReason}`),
                sql`, `,
              )}]::text[],
              array[${sql.join(
                writes.map(({ write }) => sql`${write.values.duplicateOf}`),
                sql`, `,
              )}]::text[],
              array[${sql.join(
                writes.map(({ write }) => sql`${write.values.assigneeId}`),
                sql`, `,
              )}]::text[],
              array[${sql.join(
                writes.map(({ current, write }) => {
                  const at = write.values.statusChangedAt ?? current.statusChangedAt;
                  return sql`${at ? at.toISOString() : null}`;
                }),
                sql`, `,
              )}]::timestamptz[]
            ) as v(id, status, priority, close_reason, duplicate_of, assignee_id, status_changed_at)
            where i.id = v.id
            returning i.id
          `);
          const updatedIds = new Set(updatedRows.map((r) => r.id));
          for (const { current } of writes) {
            if (!updatedIds.has(current.id)) throw new Error(`issue ${current.id} vanished mid-triage`);
          }
          const allEvents = writes.flatMap(({ current, write }) =>
            write.events.map((e) => ({ ...e, issueId: current.id, actorId })),
          );
          if (allEvents.length > 0) {
            await tx.insert(issueEvents).values(allEvents);
          }
          return out;
        });
      },
      async listEvents(issueId) {
        return db
          .select()
          .from(issueEvents)
          .where(eq(issueEvents.issueId, issueId))
          .orderBy(asc(issueEvents.createdAt));
      },
      async recordEvents(issueId, events, actorId) {
        if (events.length === 0) return;
        await db.insert(issueEvents).values(
          events.map((e) => ({
            issueId,
            actorId,
            kind: e.kind,
            from: e.from,
            to: e.to,
            ruleName: e.ruleName ?? null,
          })),
        );
      },
      async listRules(projectId) {
        return db
          .select()
          .from(triageRules)
          .where(eq(triageRules.projectId, projectId))
          .orderBy(asc(triageRules.position), asc(triageRules.createdAt), asc(triageRules.id));
      },
      async getRule(projectId, ruleId) {
        const [row] = await db
          .select()
          .from(triageRules)
          .where(and(eq(triageRules.projectId, projectId), eq(triageRules.id, ruleId)))
          .limit(1);
        return row ?? null;
      },
      async createRule(input) {
        return db.transaction(async (tx) => {
          const [maxRow] = await tx
            .select({ maxPos: sql<number>`coalesce(max(${triageRules.position}), -1)::int` })
            .from(triageRules)
            .where(eq(triageRules.projectId, input.projectId));
          const position = (maxRow?.maxPos ?? -1) + 1;
          const [row] = await tx
            .insert(triageRules)
            .values({
              projectId: input.projectId,
              name: input.name,
              enabled: input.enabled,
              position,
              conditions: input.conditions,
              actions: input.actions,
              delivery: input.delivery,
              stopOnMatch: input.stopOnMatch,
            })
            .returning();
          if (!row) throw new Error("triage rule insert returned no row");
          return row;
        });
      },
      async updateRule(projectId, ruleId, patch) {
        const [row] = await db
          .update(triageRules)
          .set({
            ...(patch.name !== undefined && { name: patch.name }),
            ...(patch.enabled !== undefined && { enabled: patch.enabled }),
            ...(patch.conditions !== undefined && { conditions: patch.conditions }),
            ...(patch.actions !== undefined && { actions: patch.actions }),
            ...(patch.delivery !== undefined && { delivery: patch.delivery }),
            ...(patch.stopOnMatch !== undefined && { stopOnMatch: patch.stopOnMatch }),
            updatedAt: new Date(),
          })
          .where(and(eq(triageRules.projectId, projectId), eq(triageRules.id, ruleId)))
          .returning();
        return row ?? null;
      },
      async deleteRule(projectId, ruleId) {
        const deleted = await db
          .delete(triageRules)
          .where(and(eq(triageRules.projectId, projectId), eq(triageRules.id, ruleId)))
          .returning({ id: triageRules.id });
        return deleted.length > 0;
      },
      async reorderRules(projectId, ruleIds) {
        return db.transaction(async (tx) => {
          const now = new Date();
          for (const [i, id] of ruleIds.entries()) {
            await tx
              .update(triageRules)
              .set({ position: i, updatedAt: now })
              .where(and(eq(triageRules.projectId, projectId), eq(triageRules.id, id)));
          }
          return tx
            .select()
            .from(triageRules)
            .where(eq(triageRules.projectId, projectId))
            .orderBy(asc(triageRules.position), asc(triageRules.createdAt), asc(triageRules.id));
        });
      },
      async setEmbedding(issueId, embedding) {
        await db
          .update(issues)
          .set({ embedding: [...embedding] })
          .where(eq(issues.id, issueId));
      },
      async deleteIssues(ids) {
        return removeIssues(db, ids);
      },
    },

    collaboration: {
      async listTags(projectId) {
        return db
          .select()
          .from(projectTags)
          .where(eq(projectTags.projectId, projectId))
          .orderBy(asc(projectTags.name), asc(projectTags.id));
      },
      async createTag(input) {
        try {
          const [row] = await db.insert(projectTags).values(input).returning();
          if (!row) throw new Error("project tag insert returned no row");
          return row;
        } catch (err) {
          if (isUniqueViolation(err)) throw new TagConflictError(input.slug, { cause: err });
          throw err;
        }
      },
      async updateTag(projectId, tagId, patch) {
        try {
          const [row] = await db
            .update(projectTags)
            .set(patch)
            .where(and(eq(projectTags.id, tagId), eq(projectTags.projectId, projectId)))
            .returning();
          return row ?? null;
        } catch (err) {
          if (isUniqueViolation(err)) throw new TagConflictError(patch.slug ?? tagId, { cause: err });
          throw err;
        }
      },
      async deleteTag(projectId, tagId) {
        const deleted = await db
          .delete(projectTags)
          .where(and(eq(projectTags.id, tagId), eq(projectTags.projectId, projectId)))
          .returning({ id: projectTags.id });
        return deleted.length > 0;
      },
      async tagsForIssues(issueIds) {
        const map = new Map<string, Array<typeof projectTags.$inferSelect>>();
        const unique = [...new Set(issueIds)];
        if (unique.length === 0) return map;
        const rows = await db
          .select({ issueId: issueTags.issueId, tag: projectTags })
          .from(issueTags)
          .innerJoin(projectTags, eq(projectTags.id, issueTags.tagId))
          .where(inArray(issueTags.issueId, unique))
          .orderBy(asc(projectTags.name), asc(projectTags.id));
        for (const { issueId, tag } of rows) {
          const list = map.get(issueId);
          if (list) list.push(tag);
          else map.set(issueId, [tag]);
        }
        return map;
      },
      async setIssueTags(issueId, tagIds, actorId, opts) {
        return db.transaction(async (tx) => {
          const unique = [...new Set(tagIds)];
          await lockIssues(tx, [issueId]);
          const beforeRows = await tx
            .select({ tag: projectTags })
            .from(issueTags)
            .innerJoin(projectTags, eq(projectTags.id, issueTags.tagId))
            .where(eq(issueTags.issueId, issueId))
            .orderBy(asc(projectTags.name), asc(projectTags.id));
          const beforeTags = beforeRows.map((r) => r.tag);
          const tagsById = new Map(beforeTags.map((t) => [t.id, t]));
          const missingIds = unique.filter((id) => !tagsById.has(id));
          if (missingIds.length > 0) {
            const loaded = await tx.select().from(projectTags).where(inArray(projectTags.id, missingIds));
            for (const tag of loaded) tagsById.set(tag.id, tag);
          }
          const plan = planSetIssueTags({ issueId, beforeTags, tagIds: unique, tagsById, actorId });
          if (!plan.changed) return plan.afterTags;

          await tx.delete(issueTags).where(eq(issueTags.issueId, issueId));
          if (plan.inserts.length > 0) {
            await tx.insert(issueTags).values(plan.inserts).onConflictDoNothing();
          }
          if (plan.event) {
            await tx.insert(issueEvents).values({
              ...plan.event,
              ruleName: opts?.ruleName ?? null,
            });
          }
          return plan.afterTags;
        });
      },
      async bulkSetIssueTags(issueIds, tagIds, actorId) {
        const uniqueIssues = [...new Set(issueIds)];
        if (uniqueIssues.length === 0) return;
        const uniqueTags = [...new Set(tagIds)];
        await db.transaction(async (tx) => {
          await lockIssues(tx, uniqueIssues);
          const byIssue = await loadIssueTagsByIssue(tx, uniqueIssues);
          const targetTags =
            uniqueTags.length > 0
              ? await tx
                  .select()
                  .from(projectTags)
                  .where(inArray(projectTags.id, uniqueTags))
                  .orderBy(asc(projectTags.name), asc(projectTags.id))
              : [];
          const plan = planBulkSetIssueTags({
            issueIds: uniqueIssues,
            beforeByIssue: byIssue,
            targetTags,
            actorId,
          });
          if (plan.changedIssueIds.length === 0) return;
          await tx.delete(issueTags).where(inArray(issueTags.issueId, plan.changedIssueIds));
          if (plan.inserts.length > 0) {
            await tx.insert(issueTags).values(plan.inserts).onConflictDoNothing();
          }
          await tx.insert(issueEvents).values(plan.events);
        });
      },
      async bulkUpdateIssueTags(issueIds, { addTagIds = [], removeTagIds = [] }, actorId) {
        const uniqueIssues = [...new Set(issueIds)];
        const toAdd = [...new Set(addTagIds)];
        const toRemove = new Set(removeTagIds);
        if (uniqueIssues.length === 0 || (toAdd.length === 0 && toRemove.size === 0)) return;
        await db.transaction(async (tx) => {
          await lockIssues(tx, uniqueIssues);
          const byIssue = await loadIssueTagsByIssue(tx, uniqueIssues);
          const addedTags =
            toAdd.length > 0 ? await tx.select().from(projectTags).where(inArray(projectTags.id, toAdd)) : [];
          const addedById = new Map(addedTags.map((t) => [t.id, t]));
          const plan = planBulkUpdateIssueTags({
            issueIds: uniqueIssues,
            beforeByIssue: byIssue,
            addTagIds: toAdd,
            removeTagIds: [...toRemove],
            addedById,
            actorId,
          });
          if (plan.removes.length > 0) {
            const removeIssueIds = [...new Set(plan.removes.map((r) => r.issueId))];
            const removeTagIds = [...new Set(plan.removes.map((r) => r.tagId))];
            await tx
              .delete(issueTags)
              .where(and(inArray(issueTags.issueId, removeIssueIds), inArray(issueTags.tagId, removeTagIds)));
          }
          if (plan.inserts.length > 0) {
            await tx.insert(issueTags).values(plan.inserts).onConflictDoNothing();
          }
          if (plan.events.length > 0) {
            await tx.insert(issueEvents).values(plan.events);
          }
        });
      },
      async listComments(issueId, opts) {
        const where = opts?.visibility
          ? and(eq(issueComments.issueId, issueId), eq(issueComments.visibility, opts.visibility))
          : eq(issueComments.issueId, issueId);
        const rows = await db
          .select()
          .from(issueComments)
          .where(where)
          .orderBy(asc(issueComments.createdAt), asc(issueComments.id));
        if (rows.length === 0) return [];
        const mentions = await db
          .select()
          .from(commentMentions)
          .where(
            inArray(
              commentMentions.commentId,
              rows.map((r) => r.id),
            ),
          );
        const mentionMap = new Map<string, string[]>();
        for (const m of mentions) {
          const list = mentionMap.get(m.commentId);
          if (list) list.push(m.mentionedUserId);
          else mentionMap.set(m.commentId, [m.mentionedUserId]);
        }
        return rows.map((r) => ({ ...r, mentionedUserIds: mentionMap.get(r.id) ?? [] }));
      },
      async getComment(id) {
        const [row] = await db.select().from(issueComments).where(eq(issueComments.id, id)).limit(1);
        if (!row) return null;
        const mentions = await db
          .select({ mentionedUserId: commentMentions.mentionedUserId })
          .from(commentMentions)
          .where(eq(commentMentions.commentId, id));
        return { ...row, mentionedUserIds: mentions.map((m) => m.mentionedUserId) };
      },
      async createComment({
        issueId,
        authorId,
        guestName = null,
        guestEmail = null,
        parentCommentId,
        visibility = "internal",
        body,
        mentionedUserIds,
      }) {
        return db.transaction(async (tx) => {
          let effectiveVisibility = visibility;
          if (parentCommentId !== null) {
            const [parent] = await tx
              .select()
              .from(issueComments)
              .where(eq(issueComments.id, parentCommentId))
              .limit(1);
            if (!parent || parent.issueId !== issueId) {
              throw new Error("Parent comment not found");
            }
            if (parent.parentCommentId !== null) {
              throw new Error("Replies cannot be nested more than one level");
            }
            effectiveVisibility = parent.visibility;
          }
          const now = new Date();
          const [row] = await tx
            .insert(issueComments)
            .values({
              issueId,
              authorId,
              guestName,
              guestEmail,
              parentCommentId,
              visibility: effectiveVisibility,
              body,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          if (!row) throw new Error("comment insert returned no row");
          const uniqueMentions = [...new Set(mentionedUserIds)];
          if (uniqueMentions.length > 0) {
            await tx
              .insert(commentMentions)
              .values(uniqueMentions.map((mentionedUserId) => ({ commentId: row.id, mentionedUserId })))
              .onConflictDoNothing();
          }
          return { ...row, mentionedUserIds: uniqueMentions };
        });
      },
      async createSyncedComment({ issueId, body, provider, destinationId, externalCommentId, externalAuthorName }) {
        return db.transaction(async (tx) => {
          const [existing] = await tx
            .select({ commentId: issueCommentLinks.commentId })
            .from(issueCommentLinks)
            .where(
              and(
                eq(issueCommentLinks.provider, provider),
                eq(issueCommentLinks.destinationId, destinationId),
                eq(issueCommentLinks.externalCommentId, externalCommentId),
              ),
            )
            .limit(1);
          if (existing) return null;
          const now = new Date();
          const [row] = await tx
            .insert(issueComments)
            .values({
              issueId,
              authorId: null,
              parentCommentId: null,
              body,
              externalProvider: provider,
              externalDestinationId: destinationId,
              externalCommentId,
              externalAuthorName,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          if (!row) throw new Error("synced comment insert returned no row");
          const inserted = await tx
            .insert(issueCommentLinks)
            .values({ commentId: row.id, provider, destinationId, externalCommentId, createdAt: now })
            .onConflictDoNothing()
            .returning({ commentId: issueCommentLinks.commentId });
          if (inserted.length === 0) {
            await tx.delete(issueComments).where(eq(issueComments.id, row.id));
            return null;
          }
          return { ...row, mentionedUserIds: [] };
        });
      },
      async recordExternalCommentLink({ commentId, provider, destinationId, externalCommentId }) {
        const inserted = await db
          .insert(issueCommentLinks)
          .values({ commentId, provider, destinationId, externalCommentId, createdAt: new Date() })
          .onConflictDoNothing()
          .returning({ commentId: issueCommentLinks.commentId });
        return inserted.length > 0;
      },
      async hasExternalComment(provider, destinationId, externalCommentId) {
        const [existing] = await db
          .select({ externalCommentId: issueCommentLinks.externalCommentId })
          .from(issueCommentLinks)
          .where(
            and(
              eq(issueCommentLinks.provider, provider),
              eq(issueCommentLinks.destinationId, destinationId),
              eq(issueCommentLinks.externalCommentId, externalCommentId),
            ),
          )
          .limit(1);
        return Boolean(existing);
      },
      async claimCommentSync({ commentId, destinationId, provider, staleBefore }) {
        const updatedAt = new Date();
        const key = { commentId, destinationId, provider };
        const target = [issueCommentSyncs.commentId, issueCommentSyncs.destinationId];
        const [link] = await db
          .select({ commentId: issueCommentLinks.commentId })
          .from(issueCommentLinks)
          .where(and(eq(issueCommentLinks.commentId, commentId), eq(issueCommentLinks.destinationId, destinationId)))
          .limit(1);
        if (link) {
          const synced = { status: "synced" as const, error: null, errorCode: null, updatedAt };
          await db
            .insert(issueCommentSyncs)
            .values({ ...key, ...synced })
            .onConflictDoUpdate({ target, set: synced });
          return false;
        }
        // One statement, so of two claims at once only one gets a row back.
        const pending = { status: "pending" as const, error: null, errorCode: null, updatedAt };
        const claimed = await db
          .insert(issueCommentSyncs)
          .values({ ...key, ...pending })
          .onConflictDoUpdate({
            target,
            set: { ...pending, attempts: sql`${issueCommentSyncs.attempts} + 1` },
            setWhere: or(
              eq(issueCommentSyncs.status, "failed"),
              and(eq(issueCommentSyncs.status, "pending"), lt(issueCommentSyncs.updatedAt, staleBefore)),
            ),
          })
          .returning({ commentId: issueCommentSyncs.commentId });
        return claimed.length > 0;
      },
      async finishCommentSync({ commentId, destinationId, status, error, errorCode = null }) {
        await db
          .update(issueCommentSyncs)
          .set({ status, error, errorCode, updatedAt: new Date() })
          .where(and(eq(issueCommentSyncs.commentId, commentId), eq(issueCommentSyncs.destinationId, destinationId)));
      },
      async listCommentSyncs(commentIds) {
        const unique = [...new Set(commentIds)];
        const out = new Map<string, CommentSyncRecord[]>();
        if (unique.length === 0) return out;
        const rows = await db
          .select()
          .from(issueCommentSyncs)
          .where(inArray(issueCommentSyncs.commentId, unique))
          .orderBy(asc(issueCommentSyncs.destinationId));
        for (const row of rows) {
          const list = out.get(row.commentId) ?? [];
          list.push(row);
          out.set(row.commentId, list);
        }
        return out;
      },
      async updateComment(id, body, mentionedUserIds) {
        return db.transaction(async (tx) => {
          const [row] = await tx
            .update(issueComments)
            .set({ body, updatedAt: new Date() })
            .where(eq(issueComments.id, id))
            .returning();
          if (!row) return null;
          await tx.delete(commentMentions).where(eq(commentMentions.commentId, id));
          const uniqueMentions = [...new Set(mentionedUserIds)];
          if (uniqueMentions.length > 0) {
            await tx
              .insert(commentMentions)
              .values(uniqueMentions.map((mentionedUserId) => ({ commentId: id, mentionedUserId })))
              .onConflictDoNothing();
          }
          return { ...row, mentionedUserIds: uniqueMentions };
        });
      },
      async deleteComment(id) {
        const deleted = await db
          .delete(issueComments)
          .where(eq(issueComments.id, id))
          .returning({ id: issueComments.id });
        return deleted.length > 0;
      },
      async setCommentResolved(id, resolved, actorId) {
        return db.transaction(async (tx) => {
          const [existing] = await tx.select().from(issueComments).where(eq(issueComments.id, id)).limit(1);
          if (!existing) return null;
          if (existing.parentCommentId !== null) {
            throw new Error("Only root comment threads can be resolved");
          }
          const [row] = await tx
            .update(issueComments)
            .set({
              resolvedAt: resolved ? new Date() : null,
              resolvedBy: resolved ? actorId : null,
            })
            .where(eq(issueComments.id, id))
            .returning();
          if (!row) return null;
          const mentions = await tx
            .select({ mentionedUserId: commentMentions.mentionedUserId })
            .from(commentMentions)
            .where(eq(commentMentions.commentId, id));
          return { ...row, mentionedUserIds: mentions.map((m) => m.mentionedUserId) };
        });
      },
      async unresolvedThreadCounts(issueIds) {
        const map = new Map<string, number>();
        const unique = [...new Set(issueIds)];
        if (unique.length === 0) return map;
        const rows = await db
          .select({ issueId: issueComments.issueId, n: count(issueComments.id) })
          .from(issueComments)
          .where(
            and(
              inArray(issueComments.issueId, unique),
              isNull(issueComments.parentCommentId),
              isNull(issueComments.resolvedAt),
            ),
          )
          .groupBy(issueComments.issueId);
        for (const r of rows) {
          if (r.n > 0) map.set(r.issueId, r.n);
        }
        return map;
      },
      async listSavedViews({ projectId, userId, teamIds }) {
        if (projectId !== null) {
          return db
            .select()
            .from(savedViews)
            .where(
              and(
                eq(savedViews.projectId, projectId),
                or(
                  eq(savedViews.visibility, "team"),
                  and(eq(savedViews.visibility, "personal"), eq(savedViews.createdBy, userId)),
                ),
              ),
            )
            .orderBy(desc(savedViews.pinned), asc(savedViews.name), asc(savedViews.createdAt), asc(savedViews.id));
        }
        const allowedTeams = teamIds ? [...new Set(teamIds)] : [];
        const visibilityClause =
          allowedTeams.length > 0
            ? or(
                and(eq(savedViews.visibility, "personal"), eq(savedViews.createdBy, userId)),
                and(eq(savedViews.visibility, "team"), inArray(savedViews.teamId, allowedTeams)),
              )
            : and(eq(savedViews.visibility, "personal"), eq(savedViews.createdBy, userId));
        return db
          .select()
          .from(savedViews)
          .where(and(isNull(savedViews.projectId), visibilityClause))
          .orderBy(desc(savedViews.pinned), asc(savedViews.name), asc(savedViews.createdAt), asc(savedViews.id));
      },
      async getSavedView(id) {
        const [row] = await db.select().from(savedViews).where(eq(savedViews.id, id)).limit(1);
        return row ?? null;
      },
      async countSavedViews({ projectId, userId, teamId }) {
        if (projectId !== null) {
          const [row] = await db
            .select({ n: count(savedViews.id) })
            .from(savedViews)
            .where(
              and(
                eq(savedViews.projectId, projectId),
                or(
                  eq(savedViews.visibility, "team"),
                  and(eq(savedViews.visibility, "personal"), eq(savedViews.createdBy, userId)),
                ),
              ),
            );
          return row?.n ?? 0;
        }
        const visibilityClause = teamId
          ? or(
              and(eq(savedViews.visibility, "personal"), eq(savedViews.createdBy, userId)),
              and(eq(savedViews.visibility, "team"), eq(savedViews.teamId, teamId)),
            )
          : and(eq(savedViews.visibility, "personal"), eq(savedViews.createdBy, userId));
        const [row] = await db
          .select({ n: count(savedViews.id) })
          .from(savedViews)
          .where(and(isNull(savedViews.projectId), visibilityClause));
        return row?.n ?? 0;
      },
      async createSavedView(input) {
        const [row] = await db.insert(savedViews).values(input).returning();
        if (!row) throw new Error("saved view insert returned no row");
        return row;
      },
      async updateSavedView(id, patch) {
        const [row] = await db
          .update(savedViews)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(savedViews.id, id))
          .returning();
        return row ?? null;
      },
      async deleteSavedView(id) {
        const deleted = await db.delete(savedViews).where(eq(savedViews.id, id)).returning({ id: savedViews.id });
        return deleted.length > 0;
      },
    },

    features: {
      async listForProject(projectId, since) {
        const { requests, votes, requestCount, voteCount } = featureCounts(projectId, since);
        const rows = await db
          .select({ feature: features, requestCount, voteCount })
          .from(features)
          .leftJoin(requests, eq(requests.featureId, features.id))
          .leftJoin(votes, eq(votes.featureId, features.id))
          .where(eq(features.projectId, projectId))
          .orderBy(desc(features.createdAt));
        return rows.map((r) => ({ ...r.feature, requestCount: r.requestCount, voteCount: r.voteCount }));
      },
      async listPublicForProject(projectId, voterHash, since) {
        const { requests, votes, comments, requestCount, voteCount, commentCount } = featureCounts(projectId, since);
        const mine = db
          .select({ id: featureVotes.id })
          .from(featureVotes)
          .where(and(eq(featureVotes.featureId, features.id), eq(featureVotes.voterHash, voterHash ?? "")));
        const rows = await db
          .select({ feature: features, requestCount, voteCount, commentCount, voted: sql<boolean>`${exists(mine)}` })
          .from(features)
          .leftJoin(requests, eq(requests.featureId, features.id))
          .leftJoin(votes, eq(votes.featureId, features.id))
          .leftJoin(comments, eq(comments.featureId, features.id))
          .where(and(eq(features.projectId, projectId), eq(features.isPublic, true)))
          .orderBy(desc(features.createdAt));
        return rows.map((r) => ({
          ...r.feature,
          requestCount: r.requestCount,
          voteCount: r.voteCount,
          commentCount: r.commentCount,
          voted: r.voted,
        }));
      },
      async get(id) {
        const [row] = await db.select().from(features).where(eq(features.id, id)).limit(1);
        return row ?? null;
      },
      async countVotes(featureId) {
        const [row] = await db
          .select({ count: count(featureVotes.id) })
          .from(featureVotes)
          .where(eq(featureVotes.featureId, featureId));
        return row?.count ?? 0;
      },
      async hasVoted(featureId, voterHash) {
        const [row] = await db
          .select({ id: featureVotes.id })
          .from(featureVotes)
          .where(and(eq(featureVotes.featureId, featureId), eq(featureVotes.voterHash, voterHash)))
          .limit(1);
        return row !== undefined;
      },
      async toggleVote({ featureId, projectId, voterHash, voterEmail, action = "toggle" }) {
        return db.transaction(async (tx) => {
          // Held until the vote is in, so the feature can't be deleted or merged
          // away meanwhile (merge locks it before it moves the votes).
          const [feature] = await tx
            .select({ id: features.id })
            .from(features)
            .where(eq(features.id, featureId))
            .for("key share");
          if (!feature) return null;
          const removed =
            action === "vote"
              ? []
              : await tx
                  .delete(featureVotes)
                  .where(and(eq(featureVotes.featureId, featureId), eq(featureVotes.voterHash, voterHash)))
                  .returning({ id: featureVotes.id });
          const voted = action === "vote" || (action === "toggle" && removed.length === 0);
          if (voted) {
            await tx
              .insert(featureVotes)
              .values({ featureId, projectId, voterHash, voterEmail: voterEmail?.trim().toLowerCase() || null })
              .onConflictDoUpdate({
                target: [featureVotes.featureId, featureVotes.voterHash],
                set: { voterEmail: sql`coalesce(${featureVotes.voterEmail}, excluded.voter_email)` },
              });
          }
          const [counted] = await tx
            .select({ count: count(featureVotes.id) })
            .from(featureVotes)
            .where(eq(featureVotes.featureId, featureId));
          return { voted, voteCount: counted?.count ?? 0 };
        });
      },
      async listEmailVotes(featureId) {
        return db
          .select()
          .from(featureVotes)
          .where(and(eq(featureVotes.featureId, featureId), isNotNull(featureVotes.voterEmail)))
          .orderBy(asc(featureVotes.createdAt), asc(featureVotes.id));
      },
      async claimVoteShippedEmail(ids, at) {
        const uniqueIds = [...new Set(ids)];
        if (uniqueIds.length === 0) return false;
        return db.transaction(async (tx) => {
          // Locked in one order, as claimResolutionEmail locks its reports.
          const rows = await tx
            .select({ sent: featureVotes.shippedEmailSentAt })
            .from(featureVotes)
            .where(inArray(featureVotes.id, uniqueIds))
            .orderBy(asc(featureVotes.id))
            .for("update");
          if (rows.length !== uniqueIds.length || rows.some((row) => row.sent)) return false;
          await tx.update(featureVotes).set({ shippedEmailSentAt: at }).where(inArray(featureVotes.id, uniqueIds));
          return true;
        });
      },
      async releaseVoteShippedEmail(ids, at) {
        const uniqueIds = [...new Set(ids)];
        if (uniqueIds.length === 0) return;
        await db
          .update(featureVotes)
          .set({ shippedEmailSentAt: null })
          .where(and(inArray(featureVotes.id, uniqueIds), eq(featureVotes.shippedEmailSentAt, at)));
      },
      async create(input) {
        const [row] = await db.insert(features).values(input).returning();
        if (!row) throw new Error("feature insert returned no row");
        return row;
      },
      async update(id, patch) {
        const [row] = await db
          .update(features)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(features.id, id))
          .returning();
        return row ?? null;
      },
      async delete(id) {
        // The foreign key sends its requests back to waiting and cascades votes.
        await db.delete(features).where(eq(features.id, id));
      },
      async merge(fromId, intoId) {
        await db.transaction(async (tx) => {
          await tx.update(issues).set({ featureId: intoId }).where(eq(issues.featureId, fromId));
          // Votes arriving on either feature from here on wait for the merge, so
          // none lands on the one about to go.
          const both = await tx
            .select({ id: features.id })
            .from(features)
            .where(inArray(features.id, [fromId, intoId]))
            .orderBy(asc(features.id))
            .for("update");
          if (both.length < 2) return;
          // Whoever voted for both keeps their vote on the target. What stays
          // behind goes with the feature.
          await tx.execute(sql`
            insert into ${featureVotes} (id, feature_id, project_id, voter_hash, voter_email, shipped_email_sent_at, created_at)
            select gen_random_uuid()::text, ${intoId}, project_id, voter_hash, voter_email, shipped_email_sent_at, created_at
            from ${featureVotes} where feature_id = ${fromId}
            on conflict (feature_id, voter_hash) do nothing`);
          await tx.update(featureComments).set({ featureId: intoId }).where(eq(featureComments.featureId, fromId));
          await tx.delete(features).where(eq(features.id, fromId));
          await tx.update(features).set({ updatedAt: new Date() }).where(eq(features.id, intoId));
        });
      },
      async attach(issueId, featureId) {
        await db.update(issues).set({ featureId }).where(eq(issues.id, issueId));
      },
      async attachMany(issueIds, featureId) {
        if (issueIds.length === 0) return;
        await db
          .update(issues)
          .set({ featureId })
          .where(inArray(issues.id, [...new Set(issueIds)]));
      },
      async listComments(featureId) {
        return db
          .select()
          .from(featureComments)
          .where(eq(featureComments.featureId, featureId))
          .orderBy(asc(featureComments.createdAt), asc(featureComments.id));
      },
      async getComment(id) {
        const [row] = await db.select().from(featureComments).where(eq(featureComments.id, id)).limit(1);
        return row ?? null;
      },
      async createComment(input) {
        const [row] = await db
          .insert(featureComments)
          .values({
            featureId: input.featureId,
            projectId: input.projectId,
            authorId: input.authorId,
            guestName: input.guestName ?? null,
            guestEmail: input.guestEmail ?? null,
            parentCommentId: input.parentCommentId,
            body: input.body,
          })
          .returning();
        if (!row) throw new Error("feature comment insert returned no row");
        return row;
      },
      async deleteComment(id) {
        const deleted = await db
          .delete(featureComments)
          .where(eq(featureComments.id, id))
          .returning({ id: featureComments.id });
        return deleted.length > 0;
      },
    },

    integrations: {
      async listConnections(teamId) {
        const rows = await db
          .select()
          .from(integrationConnections)
          .where(eq(integrationConnections.teamId, teamId))
          .orderBy(desc(integrationConnections.createdAt));
        if (rows.length === 0) return [];
        const usage = await db
          .select({
            connectionId: projectDestinations.connectionId,
            projectId: projects.id,
            projectName: projects.name,
          })
          .from(projectDestinations)
          .innerJoin(projects, eq(projects.id, projectDestinations.projectId))
          .where(
            inArray(
              projectDestinations.connectionId,
              rows.map((r) => r.id),
            ),
          )
          .orderBy(asc(projects.name), asc(projects.id));
        const byConnection = new Map<string, Array<{ id: string; name: string }>>();
        for (const row of usage) {
          const list = byConnection.get(row.connectionId) ?? [];
          if (!list.some((p) => p.id === row.projectId)) {
            list.push({ id: row.projectId, name: row.projectName });
          }
          byConnection.set(row.connectionId, list);
        }
        return rows.map((row) => ({ ...row, usedByProjects: byConnection.get(row.id) ?? [] }));
      },
      async getConnection(id) {
        const [row] = await db.select().from(integrationConnections).where(eq(integrationConnections.id, id)).limit(1);
        return row ?? null;
      },
      async saveConnection(input) {
        const [row] = await db
          .insert(integrationConnections)
          .values({ ...input, status: "active" })
          .onConflictDoUpdate({
            target: [integrationConnections.teamId, integrationConnections.provider, integrationConnections.externalId],
            set: { label: input.label, auth: input.auth, credentials: input.credentials, status: "active" },
          })
          .returning();
        if (!row) throw new Error("connection upsert returned no row");
        return row;
      },
      async setConnectionStatus(id, status, expected) {
        const holds =
          expected === undefined
            ? undefined
            : expected.credentials === null
              ? isNull(integrationConnections.credentials)
              : eq(integrationConnections.credentials, expected.credentials);
        const rows = await db
          .update(integrationConnections)
          .set({ status })
          .where(and(eq(integrationConnections.id, id), holds))
          .returning({ id: integrationConnections.id });
        return rows.length > 0;
      },
      async replaceCredentials(id, expected, next) {
        const holds =
          expected === null
            ? isNull(integrationConnections.credentials)
            : eq(integrationConnections.credentials, expected);
        const rows = await db
          .update(integrationConnections)
          .set({ credentials: next })
          .where(and(eq(integrationConnections.id, id), holds))
          .returning({ id: integrationConnections.id });
        return rows.length > 0;
      },
      async listConnectionsByProvider(provider) {
        return db
          .select()
          .from(integrationConnections)
          .where(eq(integrationConnections.provider, provider))
          .orderBy(asc(integrationConnections.createdAt));
      },
      async setConnectionLabel(id, label) {
        await db.update(integrationConnections).set({ label }).where(eq(integrationConnections.id, id));
      },
      async deleteConnection(id) {
        await db.delete(integrationConnections).where(eq(integrationConnections.id, id));
      },

      async listDestinations(projectId) {
        const rows = await db.select().from(projectDestinations).where(eq(projectDestinations.projectId, projectId));
        return rows.map(toDestination);
      },
      async listDestinationsByConnection(connectionId) {
        const rows = await db
          .select()
          .from(projectDestinations)
          .where(eq(projectDestinations.connectionId, connectionId));
        return rows.map(toDestination);
      },
      async saveDestination(input) {
        // Each matches one of the table's two partial unique indexes: a
        // webhook is one per (project, endpoint), the rest one per provider.
        const webhook = input.provider === "webhook";
        const conflict = webhook
          ? {
              target: [projectDestinations.projectId, projectDestinations.connectionId],
              targetWhere: sql`${projectDestinations.provider} = 'webhook'`,
            }
          : {
              target: [projectDestinations.projectId, projectDestinations.provider],
              targetWhere: sql`${projectDestinations.provider} <> 'webhook'`,
            };
        return db.transaction(async (tx) => {
          // Locked, so a failure counted meanwhile isn't lost or undone.
          const [before] = await tx
            .select()
            .from(projectDestinations)
            .where(
              and(
                eq(projectDestinations.projectId, input.projectId),
                webhook
                  ? and(
                      eq(projectDestinations.provider, "webhook"),
                      eq(projectDestinations.connectionId, input.connectionId),
                    )
                  : eq(projectDestinations.provider, input.provider),
              ),
            )
            .for("update");
          const health = savedWebhookHealth(before ? toDestination(before) : null, input.enabled);
          const values = {
            connectionId: input.connectionId,
            config: input.config,
            enabled: input.enabled,
            failureStreak: health.failureStreak,
            ...autoPausedColumns(health.autoPaused),
            updatedAt: new Date(),
          };
          const [row] = await tx
            .insert(projectDestinations)
            .values({ projectId: input.projectId, provider: input.provider, ...values })
            .onConflictDoUpdate({ ...conflict, set: values })
            .returning();
          if (!row) throw new Error("destination upsert returned no row");
          return toDestination(row);
        });
      },
      async deleteDestination(projectId, provider, destinationId) {
        await db
          .delete(projectDestinations)
          .where(
            and(
              eq(projectDestinations.projectId, projectId),
              eq(projectDestinations.provider, provider),
              destinationId === undefined ? undefined : eq(projectDestinations.id, destinationId),
            ),
          );
      },
      async deliveryTargets(projectId, { includePaused }) {
        const rows = await db
          .select({ destination: projectDestinations, connection: integrationConnections })
          .from(projectDestinations)
          .innerJoin(integrationConnections, eq(integrationConnections.id, projectDestinations.connectionId))
          .where(
            includePaused
              ? eq(projectDestinations.projectId, projectId)
              : and(eq(projectDestinations.projectId, projectId), eq(projectDestinations.enabled, true)),
          );
        return rows.map(({ destination, connection }) => ({ destination: toDestination(destination), connection }));
      },

      async listDeliveries(issueId) {
        return db.select().from(deliveries).where(eq(deliveries.issueId, issueId));
      },
      async listDeliveriesForIssues(issueIds) {
        if (issueIds.length === 0) return [];
        return db
          .select()
          .from(deliveries)
          .where(inArray(deliveries.issueId, [...issueIds]));
      },
      async findSentDelivery(provider, externalUrl) {
        const [row] = await db
          .select()
          .from(deliveries)
          .where(
            and(
              eq(deliveries.provider, provider),
              eq(deliveries.externalUrl, externalUrl),
              eq(deliveries.status, "sent"),
            ),
          )
          .limit(1);
        return row ?? null;
      },
      async findSentDeliveries(provider, externalUrls) {
        const unique = [...new Set(externalUrls)];
        if (unique.length === 0) return [];
        return db
          .select()
          .from(deliveries)
          .where(
            and(
              eq(deliveries.provider, provider),
              inArray(deliveries.externalUrl, unique),
              eq(deliveries.status, "sent"),
            ),
          );
      },
      async findSentDeliveryByExternalId(provider, externalId, destinationId) {
        const [row] = await db
          .select()
          .from(deliveries)
          .where(
            and(
              eq(deliveries.provider, provider),
              eq(deliveries.externalId, externalId),
              eq(deliveries.status, "sent"),
              destinationId === undefined ? undefined : eq(deliveries.destinationId, destinationId),
            ),
          )
          .limit(1);
        return row ?? null;
      },
      async findSentDeliveriesByExternalIds(provider, externalIds, destinationId) {
        const unique = [...new Set(externalIds)];
        if (unique.length === 0) return [];
        return db
          .select()
          .from(deliveries)
          .where(
            and(
              eq(deliveries.provider, provider),
              inArray(deliveries.externalId, unique),
              eq(deliveries.status, "sent"),
              destinationId === undefined ? undefined : eq(deliveries.destinationId, destinationId),
            ),
          );
      },
      async claimDelivery({ issueId, destinationId, provider, retry, scheduled, now }) {
        // The WHERE of both is mayReclaimDelivery (store/delivery-rules.ts),
        // checked against the row as it is when the claim takes it.
        const stale = and(eq(deliveries.status, "pending"), lte(deliveries.updatedAt, leaseCutoff(now)));
        if (scheduled) {
          // Never inserts: the job only retries a delivery that was started.
          const [row] = await db
            .update(deliveries)
            .set({
              status: "pending",
              error: null,
              attempts: sql`${deliveries.attempts} + 1`,
              autoAttempts: sql`${deliveries.autoAttempts} + 1`,
              nextAttemptAt: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(deliveries.issueId, issueId),
                eq(deliveries.destinationId, destinationId),
                or(and(eq(deliveries.status, "failed"), lte(deliveries.nextAttemptAt, now)), stale),
              ),
            )
            .returning();
          return row ?? null;
        }
        const claim = db
          .insert(deliveries)
          .values({ issueId, destinationId, provider, status: "pending", attempts: 1, updatedAt: now });
        const [row] = retry
          ? await claim
              .onConflictDoUpdate({
                target: [deliveries.issueId, deliveries.destinationId],
                set: {
                  status: "pending",
                  error: null,
                  attempts: sql`${deliveries.attempts} + 1`,
                  autoAttempts: 0,
                  nextAttemptAt: null,
                  updatedAt: now,
                },
                setWhere: or(eq(deliveries.status, "failed"), stale),
              })
              .returning()
          : await claim.onConflictDoNothing().returning();
        return row ?? null;
      },
      async dueDeliveries(now, limit) {
        const rows = await db
          .select({ issueId: deliveries.issueId, destinationId: projectDestinations.id })
          .from(deliveries)
          .innerJoin(projectDestinations, eq(projectDestinations.id, deliveries.destinationId))
          .where(
            and(
              eq(projectDestinations.enabled, true),
              or(
                and(eq(deliveries.status, "failed"), lte(deliveries.nextAttemptAt, now)),
                and(
                  eq(deliveries.status, "pending"),
                  lte(deliveries.updatedAt, leaseCutoff(now)),
                  lt(deliveries.autoAttempts, SCHEDULED_RETRIES),
                ),
              ),
            ),
          )
          .orderBy(asc(sql`coalesce(${deliveries.nextAttemptAt}, ${deliveries.updatedAt})`))
          .limit(limit);
        return rows;
      },
      async finishDelivery(claim, outcome) {
        const [row] = await db
          .update(deliveries)
          .set({
            status: outcome.ok ? "sent" : "failed",
            ...(outcome.ok && { externalId: outcome.externalId, externalUrl: outcome.url ?? null }),
            error: outcome.ok ? null : outcome.error,
            nextAttemptAt: outcome.ok ? null : (outcome.retryAt ?? null),
            updatedAt: new Date(),
          })
          .where(
            and(eq(deliveries.id, claim.id), eq(deliveries.status, "pending"), eq(deliveries.attempts, claim.attempts)),
          )
          .returning();
        return row ?? null;
      },

      async recordWebhookOutcome(destinationId, outcome, { pauseAfter, now }) {
        return db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(projectDestinations)
            .where(eq(projectDestinations.id, destinationId))
            .for("update");
          if (!row) return null;
          const before = toDestination(row);
          const { paused, ...health } = nextWebhookHealth(before, outcome, { pauseAfter, now });
          // Only a pause changes more than the count: most sends change nothing.
          if (!paused && health.failureStreak === before.failureStreak) return { ...before, paused };
          const [updated] = await tx
            .update(projectDestinations)
            .set({
              enabled: health.enabled,
              failureStreak: health.failureStreak,
              ...autoPausedColumns(health.autoPaused),
              // Pausing is a change a person sees; a count is not.
              ...(paused && { updatedAt: now }),
            })
            .where(eq(projectDestinations.id, destinationId))
            .returning();
          return updated ? { ...toDestination(updated), paused } : null;
        });
      },
      async claimFailureAlert(destinationId, now) {
        const since = new Date(now.getTime() - WEBHOOK_FAILURE_ALERT_INTERVAL_MS);
        const rows = await db
          .update(projectDestinations)
          .set({ failureAlertAt: now })
          .where(
            and(
              eq(projectDestinations.id, destinationId),
              or(isNull(projectDestinations.failureAlertAt), lte(projectDestinations.failureAlertAt, since)),
            ),
          )
          .returning({ id: projectDestinations.id });
        return rows.length > 0;
      },

      async applyConnectionEvent({ eventId, eventType, provider, removedExternalId }) {
        const applied = await db.transaction(async (tx) => {
          if (!(await claimEvent(tx, eventId, eventType))) return false;
          if (removedExternalId !== null) {
            await tx
              .delete(integrationConnections)
              .where(
                and(
                  eq(integrationConnections.provider, provider),
                  eq(integrationConnections.externalId, removedExternalId),
                ),
              );
          }
          return true;
        });
        return applied ? "applied" : "duplicate";
      },
    },

    billing: {
      async subscriptionFor(userId) {
        const [row] = await db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).limit(1);
        return row ?? null;
      },
      async subscriptionsForUsers(userIds) {
        const unique = [...new Set(userIds)];
        if (unique.length === 0) return [];
        return db.select().from(subscriptions).where(inArray(subscriptions.userId, unique));
      },
      async countUsageForUser(userId, since, until) {
        const conditions = [
          eq(teamMembers.userId, userId),
          eq(teamMembers.role, "owner"),
          isNull(issues.importSource),
          gte(issues.createdAt, since),
        ];
        if (until) conditions.push(lt(issues.createdAt, until));
        const [row] = await db
          .select({ count: count() })
          .from(issues)
          .innerJoin(projects, eq(issues.projectId, projects.id))
          .innerJoin(teamMembers, eq(projects.teamId, teamMembers.teamId))
          .where(and(...conditions));
        return row?.count ?? 0;
      },
      async applySubscriptionEvent({ eventId, eventType, change }) {
        const applied = await db.transaction(async (tx) => {
          if (!(await claimEvent(tx, eventId, eventType))) return false;
          if (!change) return true;

          // Events for one Account take turns, even before it has a row for
          // FOR UPDATE to lock: two first events would otherwise both insert.
          const userId = "userId" in change.create ? change.create.userId : null;
          if (userId !== null) {
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`subscription:${userId}`}, 0))`);
          }
          // The row this subscription has, else the Account's row (one per
          // Account), locked so two events for it take turns.
          const [bySubscription] = await tx
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.dodoSubscriptionId, change.dodoSubscriptionId))
            .for("update");
          const [byUser] =
            bySubscription || userId === null
              ? []
              : await tx.select().from(subscriptions).where(eq(subscriptions.userId, userId)).for("update");
          const existing = bySubscription ?? byUser ?? null;
          const write = planSubscriptionWrite(existing, change);

          if (write.kind === "update" && existing) {
            await tx
              .update(subscriptions)
              .set({ ...write.values, updatedAt: new Date() })
              .where(eq(subscriptions.id, existing.id));
          } else if (write.kind === "create") {
            const v = write.values;
            const incoming = sql`excluded.status`;
            const sameSubscription = sql`${subscriptions.dodoSubscriptionId} = excluded.dodo_subscription_id`;
            const notOlder = or(
              isNull(subscriptions.lastEventAt),
              sql`${subscriptions.lastEventAt} <= excluded.last_event_at`,
            );
            const replaceable = or(
              // A payment takes the place of an unpaid other subscription.
              and(sql`${incoming} = 'active'`, ne(subscriptions.status, "active"), sql`not ${sameSubscription}`),
              and(
                notOlder,
                or(
                  sameSubscription,
                  and(
                    sql`${incoming} not in ('cancelled', 'expired')`,
                    or(ne(subscriptions.status, "active"), sql`${incoming} = 'active'`),
                  ),
                ),
              ),
            );
            await tx
              .insert(subscriptions)
              .values(v)
              // The Account's row, which the rule said this subscription takes
              // the place of. Only an event with a userId gets here, so the
              // Account's lock is held and the row is the one the rule saw.
              // The rule is restated in the statement anyway, against the row
              // as the statement finds it, so the write stays safe without the
              // lock: nothing older than it, no ending of a subscription that
              // isn't its own, no unpaid subscription in place of an active
              // one (planSubscriptionWrite).
              .onConflictDoUpdate({
                target: subscriptions.userId,
                setWhere: replaceable,
                set: {
                  dodoSubscriptionId: v.dodoSubscriptionId,
                  dodoCustomerId: v.dodoCustomerId,
                  dodoProductId: v.dodoProductId,
                  plan: v.plan,
                  period: v.period,
                  status: v.status,
                  currentPeriodEnd: v.currentPeriodEnd,
                  lastEventAt: v.lastEventAt,
                  updatedAt: new Date(),
                },
              });
          }
          return true;
        });
        return applied ? "applied" : "duplicate";
      },
      async trialsForEmails(emails) {
        const keys = [...new Set(emails.map((e) => e.toLowerCase()))];
        if (keys.length === 0) return [];
        return db.select().from(trials).where(inArray(trials.email, keys));
      },
      async ensureTrial(userId, email, startedAt, endsAt) {
        const key = email.toLowerCase();
        const [inserted] = await db
          .insert(trials)
          .values({ email: key, userId, startedAt, endsAt })
          .onConflictDoNothing({ target: trials.email })
          .returning();
        if (inserted) return inserted;
        const [existing] = await db.select().from(trials).where(eq(trials.email, key)).limit(1);
        if (!existing) throw new Error(`Trial record missing for ${key}`);
        return existing;
      },
      async claimTrialTranscription(email, cap) {
        const claimed = await db
          .update(trials)
          .set({ transcriptionsUsed: sql`${trials.transcriptionsUsed} + 1` })
          .where(and(eq(trials.email, email.toLowerCase()), lt(trials.transcriptionsUsed, cap)))
          .returning({ id: trials.id });
        return claimed.length > 0;
      },
      async releaseTrialTranscription(email) {
        await db
          .update(trials)
          .set({ transcriptionsUsed: sql`${trials.transcriptionsUsed} - 1` })
          .where(and(eq(trials.email, email.toLowerCase()), gt(trials.transcriptionsUsed, 0)));
      },
      async countProjectsForUser(userId) {
        const [row] = await db
          .select({ count: count() })
          .from(projects)
          .innerJoin(teamMembers, eq(projects.teamId, teamMembers.teamId))
          .where(and(eq(teamMembers.userId, userId), eq(teamMembers.role, "owner")));
        return row?.count ?? 0;
      },
      async spendCapFor(userId) {
        const [row] = await db
          .select({ cents: billingSettings.spendCapCents })
          .from(billingSettings)
          .where(eq(billingSettings.userId, userId))
          .limit(1);
        return row?.cents ?? null;
      },
      async setSpendCap(userId, cents) {
        await db
          .insert(billingSettings)
          .values({ userId, spendCapCents: cents })
          .onConflictDoUpdate({
            target: billingSettings.userId,
            set: { spendCapCents: cents, updatedAt: new Date() },
          });
      },
      async claimUsageAlert(userId, periodStart, threshold) {
        const inserted = await db
          .insert(usageAlerts)
          .values({ userId, periodStart, threshold })
          .onConflictDoNothing()
          .returning({ userId: usageAlerts.userId });
        return inserted.length > 0;
      },
    },

    waitlist: {
      async add(email, source) {
        const [row] = await db
          .insert(waitlistSignups)
          .values({ email, source })
          .onConflictDoNothing({ target: waitlistSignups.email })
          .returning();
        return row ?? null;
      },
      async setEmailStatus(id, outcome) {
        await db
          .update(waitlistSignups)
          .set(
            outcome.status === "sent" ? { emailStatus: "sent" } : { emailStatus: "failed", emailError: outcome.error },
          )
          .where(eq(waitlistSignups.id, id));
      },
    },

    retention: {
      async countExpired(before) {
        const [row] = await db.select({ n: count() }).from(issues).where(lt(issues.createdAt, before));
        return row?.n ?? 0;
      },
      async listExpired(before, limit) {
        // Each project's oldest issues through its (project, created) index,
        // rather than a scan of every issue for the few that are old.
        const found = await db.execute<{ id: string }>(sql`
          select old.id from ${projects} as p
          cross join lateral (
            select i.id from ${issues} as i
            where i.project_id = p.id and i.created_at < ${before.toISOString()}::timestamptz
            order by i.created_at
            limit ${limit}
          ) as old
          limit ${limit}`);
        const ids = Array.from(found, (r) => r.id);
        if (ids.length === 0) return [];
        return db.select().from(issues).where(inArray(issues.id, ids));
      },
      async deleteIssues(ids) {
        return removeIssues(db, ids);
      },
      async countWebhookEvents(before) {
        const [row] = await db.select({ n: count() }).from(webhookEvents).where(lt(webhookEvents.receivedAt, before));
        return row?.n ?? 0;
      },
      async deleteWebhookEvents(before, limit) {
        const batch = db
          .select({ id: webhookEvents.id })
          .from(webhookEvents)
          .where(lt(webhookEvents.receivedAt, before))
          .limit(limit);
        const gone = await db
          .delete(webhookEvents)
          .where(inArray(webhookEvents.id, batch))
          .returning({ id: webhookEvents.id });
        return gone.length;
      },
    },

    tokens: {
      async create(input) {
        const [row] = await db.insert(apiTokens).values(input).returning();
        if (!row) throw new Error("token insert returned no row");
        return row;
      },
      async find(tokenHash) {
        const [row] = await db
          .select({ token: apiTokens, email: users.email, userName: users.name })
          .from(apiTokens)
          .innerJoin(users, eq(users.id, apiTokens.userId))
          .where(eq(apiTokens.tokenHash, tokenHash))
          .limit(1);
        return row ? { ...row.token, email: row.email, userName: row.userName } : null;
      },
      async touch(id, use) {
        await db.update(apiTokens).set(use).where(eq(apiTokens.id, id));
      },
      async listForUser(userId) {
        return db.select().from(apiTokens).where(eq(apiTokens.userId, userId)).orderBy(desc(apiTokens.createdAt));
      },
      async revoke(userId, id) {
        const gone = await db
          .delete(apiTokens)
          .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
          .returning({ id: apiTokens.id });
        return gone.length > 0;
      },
      async revokeByHash(tokenHash) {
        const gone = await db
          .delete(apiTokens)
          .where(eq(apiTokens.tokenHash, tokenHash))
          .returning({ id: apiTokens.id });
        return gone.length > 0;
      },

      async createGrant(input, now) {
        return db.transaction(async (tx) => {
          await tx.delete(deviceGrants).where(lte(deviceGrants.expiresAt, now));
          const [row] = await tx.insert(deviceGrants).values(input).onConflictDoNothing().returning();
          return row ?? null;
        });
      },
      async grantByUserCode(userCode) {
        const [row] = await db.select().from(deviceGrants).where(eq(deviceGrants.userCode, userCode)).limit(1);
        return row ?? null;
      },
      async decideGrant(userCode, decision, now) {
        const [row] = await db
          .update(deviceGrants)
          .set(decision.status === "approved" ? { status: "approved", userId: decision.userId } : { status: "denied" })
          .where(
            and(
              eq(deviceGrants.userCode, userCode),
              eq(deviceGrants.status, "pending"),
              gt(deviceGrants.expiresAt, now),
            ),
          )
          .returning();
        return row ?? null;
      },
      async pollGrant(deviceCodeHash, now) {
        return db.transaction(async (tx) => {
          // Polls arriving together wait here for one another.
          const [before] = await tx
            .select()
            .from(deviceGrants)
            .where(eq(deviceGrants.deviceCodeHash, deviceCodeHash))
            .for("update");
          if (!before) return null;
          await tx.update(deviceGrants).set({ lastPolledAt: now }).where(eq(deviceGrants.id, before.id));
          return before;
        });
      },
      async redeemGrant(deviceCodeHash, token) {
        return db.transaction(async (tx) => {
          const [grant] = await tx
            .delete(deviceGrants)
            .where(and(eq(deviceGrants.deviceCodeHash, deviceCodeHash), eq(deviceGrants.status, "approved")))
            .returning();
          if (!grant?.userId) return null;
          const [row] = await tx
            .insert(apiTokens)
            .values({ ...token, kind: "cli", userId: grant.userId })
            .returning();
          if (!row) throw new Error("token insert returned no row");
          return row;
        });
      },
    },

    reviewLinks: {
      async create(input) {
        const [row] = await db.insert(reviewLinks).values(input).returning();
        if (!row) throw new Error("review link insert returned no row");
        return row;
      },
      async find(tokenHash) {
        const [row] = await db.select().from(reviewLinks).where(eq(reviewLinks.tokenHash, tokenHash)).limit(1);
        return row ?? null;
      },
      async listForProject(projectId) {
        return db
          .select()
          .from(reviewLinks)
          .where(eq(reviewLinks.projectId, projectId))
          .orderBy(desc(reviewLinks.createdAt), desc(reviewLinks.id));
      },
      async revoke(projectId, id, at) {
        const mine = and(eq(reviewLinks.id, id), eq(reviewLinks.projectId, projectId));
        const [revoked] = await db
          .update(reviewLinks)
          .set({ revokedAt: at })
          .where(and(mine, isNull(reviewLinks.revokedAt)))
          .returning();
        if (revoked) return revoked;
        // Already revoked, or not this project's.
        const [row] = await db.select().from(reviewLinks).where(mine).limit(1);
        return row ?? null;
      },
      async touch(id, at) {
        await db.update(reviewLinks).set({ lastUsedAt: at }).where(eq(reviewLinks.id, id));
      },
      async required(projectId) {
        const [row] = await db
          .select({ only: projects.reviewLinksOnly })
          .from(projects)
          .where(eq(projects.id, projectId))
          .limit(1);
        return row?.only ?? false;
      },
      async setRequired(projectId, required) {
        await db.update(projects).set({ reviewLinksOnly: required }).where(eq(projects.id, projectId));
      },
    },

    shares: {
      async create(input, now) {
        return db.transaction(async (tx) => {
          // Lock the report, so two links made at once for it take turns: the
          // second revokes the first instead of both staying live (the
          // partial unique index on active links backs this up).
          await tx.select({ id: issues.id }).from(issues).where(eq(issues.id, input.issueId)).for("update");
          await tx
            .update(issueShares)
            .set({ revokedAt: now })
            .where(and(eq(issueShares.issueId, input.issueId), isNull(issueShares.revokedAt)));
          const [row] = await tx
            .insert(issueShares)
            .values({ ...input, allowGuestComments: input.allowGuestComments ?? false, createdAt: now })
            .returning();
          if (!row) throw new Error("issue share insert returned no row");
          return row;
        });
      },
      async getForIssue(issueId) {
        const [row] = await db
          .select()
          .from(issueShares)
          .where(and(eq(issueShares.issueId, issueId), isNull(issueShares.revokedAt)))
          .orderBy(desc(issueShares.createdAt), desc(issueShares.id))
          .limit(1);
        return row ?? null;
      },
      async findByTokenHash(tokenHash) {
        const [row] = await db.select().from(issueShares).where(eq(issueShares.tokenHash, tokenHash)).limit(1);
        return row ?? null;
      },
      async resolveByTokenHash(tokenHash) {
        type JsonSubscription = Omit<
          SubscriptionRecord,
          "currentPeriodEnd" | "lastEventAt" | "createdAt" | "updatedAt"
        > & {
          currentPeriodEnd: string | null;
          lastEventAt: string | null;
          createdAt: string;
          updatedAt: string;
        };
        type JsonTrial = Omit<TrialRecord, "startedAt" | "endsAt"> & {
          startedAt: string;
          endsAt: string;
        };
        type JsonOwner = {
          userId: string;
          email: string;
          subscription: JsonSubscription | null;
          trial: JsonTrial | null;
        };

        const [row] = await db
          .select({
            share: issueShares,
            issue: issues,
            project: projects,
            owners: sql<JsonOwner[]>`coalesce((
              select json_agg(json_build_object(
                'userId', ${teamMembers.userId},
                'email', ${users.email},
                'subscription', case when ${subscriptions.id} is null then null else json_build_object(
                  'id', ${subscriptions.id},
                  'userId', ${subscriptions.userId},
                  'dodoSubscriptionId', ${subscriptions.dodoSubscriptionId},
                  'dodoCustomerId', ${subscriptions.dodoCustomerId},
                  'dodoProductId', ${subscriptions.dodoProductId},
                  'plan', ${subscriptions.plan},
                  'period', ${subscriptions.period},
                  'status', ${subscriptions.status},
                  'currentPeriodEnd', ${subscriptions.currentPeriodEnd},
                  'lastEventAt', ${subscriptions.lastEventAt},
                  'createdAt', ${subscriptions.createdAt},
                  'updatedAt', ${subscriptions.updatedAt}
                ) end,
                'trial', case when ${trials.id} is null then null else json_build_object(
                  'id', ${trials.id},
                  'email', ${trials.email},
                  'userId', ${trials.userId},
                  'startedAt', ${trials.startedAt},
                  'endsAt', ${trials.endsAt},
                  'transcriptionsUsed', ${trials.transcriptionsUsed}
                ) end
              ))
              from ${teamMembers}
              inner join ${users} on ${users.id} = ${teamMembers.userId}
              left join ${subscriptions} on ${subscriptions.userId} = ${teamMembers.userId}
              left join ${trials} on ${trials.email} = lower(${users.email})
              where ${teamMembers.teamId} = ${projects.teamId}
                and ${teamMembers.role} = 'owner'
            ), '[]'::json)`,
          })
          .from(issueShares)
          .innerJoin(issues, eq(issues.id, issueShares.issueId))
          .innerJoin(projects, eq(projects.id, issues.projectId))
          .where(eq(issueShares.tokenHash, tokenHash))
          .limit(1);

        if (!row) return null;
        const rawOwners = typeof row.owners === "string" ? (JSON.parse(row.owners) as JsonOwner[]) : row.owners;
        const owners: ResolvedShareOwner[] = rawOwners.map((owner) => ({
          userId: owner.userId,
          email: owner.email,
          subscription: owner.subscription
            ? {
                ...owner.subscription,
                currentPeriodEnd:
                  owner.subscription.currentPeriodEnd === null ? null : new Date(owner.subscription.currentPeriodEnd),
                lastEventAt: owner.subscription.lastEventAt === null ? null : new Date(owner.subscription.lastEventAt),
                createdAt: new Date(owner.subscription.createdAt),
                updatedAt: new Date(owner.subscription.updatedAt),
              }
            : null,
          trial: owner.trial
            ? {
                ...owner.trial,
                startedAt: new Date(owner.trial.startedAt),
                endsAt: new Date(owner.trial.endsAt),
              }
            : null,
        }));
        return {
          share: row.share,
          issue: row.issue,
          project: row.project,
          owners,
        };
      },
      async updateForIssue(issueId, patch) {
        const set: { includeReporter?: boolean; allowGuestComments?: boolean; expiresAt?: Date | null } = {};
        if (patch.includeReporter !== undefined) set.includeReporter = patch.includeReporter;
        if (patch.allowGuestComments !== undefined) set.allowGuestComments = patch.allowGuestComments;
        if (patch.expiresAt !== undefined) set.expiresAt = patch.expiresAt;
        if (Object.keys(set).length === 0) {
          const [row] = await db
            .select()
            .from(issueShares)
            .where(and(eq(issueShares.issueId, issueId), isNull(issueShares.revokedAt)))
            .orderBy(desc(issueShares.createdAt), desc(issueShares.id))
            .limit(1);
          return row ?? null;
        }
        const [row] = await db
          .update(issueShares)
          .set(set)
          .where(and(eq(issueShares.issueId, issueId), isNull(issueShares.revokedAt)))
          .returning();
        return row ?? null;
      },
      async revokeForIssue(issueId, at) {
        const [row] = await db
          .update(issueShares)
          .set({ revokedAt: at })
          .where(and(eq(issueShares.issueId, issueId), isNull(issueShares.revokedAt)))
          .returning();
        return row ?? null;
      },
    },

    auth: {
      adapter() {
        return DrizzleAdapter(db, {
          usersTable: users,
          accountsTable: accounts,
          sessionsTable: sessions,
          verificationTokensTable: verificationTokens,
        });
      },
      async recordAttempt(identifier, { at, since, keep }) {
        return db.transaction(async (tx) => {
          const [pending] = await tx
            .select({ identifier: verificationTokens.identifier })
            .from(verificationTokens)
            .where(and(eq(verificationTokens.identifier, identifier), gt(verificationTokens.expires, at)))
            .limit(1);
          if (!pending) return 0;
          // Attempts arriving together wait here for one another, so each
          // counts the ones before it.
          const recent = (await lockSignIn(tx, identifier)).filter((time) => time >= since);
          await tx
            .update(signInAttempts)
            .set({ attemptedAt: [...recent, at].slice(-keep) })
            .where(eq(signInAttempts.identifier, identifier));
          return recent.length + 1;
        });
      },
      async replaceCode({ identifier, token, expires }) {
        await db.transaction(async (tx) => {
          await lockSignIn(tx, identifier);
          await tx.delete(verificationTokens).where(eq(verificationTokens.identifier, identifier));
          await tx.insert(verificationTokens).values({ identifier, token, expires });
        });
      },
      async revokeCodes(identifier) {
        await db.delete(verificationTokens).where(eq(verificationTokens.identifier, identifier));
      },
      async forgetAttempts(identifier) {
        await db.delete(signInAttempts).where(eq(signInAttempts.identifier, identifier));
      },
    },

    shopify: {
      async get(shop) {
        const [row] = await db.select().from(shopifyShops).where(eq(shopifyShops.shop, shop)).limit(1);
        return row ?? null;
      },
      async install({ shop, credentials, scopes, installedAt }) {
        const [row] = await db
          .insert(shopifyShops)
          .values({ shop, credentials, scopes, installedAt })
          .onConflictDoUpdate({
            target: shopifyShops.shop,
            set: { credentials, scopes, installedAt, uninstalledAt: null },
          })
          .returning();
        if (!row) throw new Error("shop upsert returned no row");
        return row;
      },
      async update(shop, patch) {
        const [row] =
          Object.keys(patch).length === 0
            ? await db.select().from(shopifyShops).where(eq(shopifyShops.shop, shop)).limit(1)
            : await db.update(shopifyShops).set(patch).where(eq(shopifyShops.shop, shop)).returning();
        return row ?? null;
      },
      async delete(shop) {
        await db.delete(shopifyShops).where(eq(shopifyShops.shop, shop));
      },
      async listCustomer(projectId, customer) {
        return db.select().from(issues).where(customerIssuesWhere(projectId, customer));
      },
      async countCustomer(projectId, customer) {
        const [row] = await db.select({ n: count() }).from(issues).where(customerIssuesWhere(projectId, customer));
        return row?.n ?? 0;
      },
    },

    rateLimits: {
      // One upsert: the row is created, bumped, or restarted when its window
      // has ended, atomically, so hits arriving together are each counted.
      async hit(key, windowMs, now, amount = 1) {
        const n = Math.max(1, Math.floor(amount));
        const ended = sql`${rateLimits.resetAt} <= ${now.toISOString()}::timestamptz`;
        const [row] = await db
          .insert(rateLimits)
          .values({ key, count: n, resetAt: new Date(now.getTime() + windowMs) })
          .onConflictDoUpdate({
            target: rateLimits.key,
            set: {
              count: sql`case when ${ended} then excluded.count else ${rateLimits.count} + excluded.count end`,
              resetAt: sql`case when ${ended} then excluded.reset_at else ${rateLimits.resetAt} end`,
            },
          })
          .returning({ count: rateLimits.count, resetAt: rateLimits.resetAt });
        if (Math.random() * PRUNE_RATE_LIMITS_EVERY < 1) {
          await db.delete(rateLimits).where(lt(rateLimits.resetAt, now));
        }
        if (!row) throw new Error(`rate_limits: the upsert for ${key} returned no row`);
        return { count: row.count, resetAt: row.resetAt };
      },
    },
  };
}
