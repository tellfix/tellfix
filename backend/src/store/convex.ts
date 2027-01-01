import type { IssuePriority, ProjectKey } from "@tellfix/shared";
import type { FunctionReturnType } from "convex/server";

import { api } from "../../convex/_generated/api.js";
import type { ConvexCaller } from "../convex-caller.ts";
import {
  computeAnalyticsFromRows,
  resolveAnalyticsWindow,
  type AnalyticsIssueRow,
  type AnalyticsTagMeta,
} from "../lib/analytics.ts";
import { cursorPriorityRank, noStatusCounts } from "../lib/issue-search.ts";
import { transcriptTitleFrom } from "../lib/serialize.ts";
import { createConvexAuthAdapter } from "./convex-auth.ts";
import { asSealedCredentials } from "./credentials.ts";
import { InvalidAssigneeError } from "./issue-triage.ts";
import { PortalSlugConflictError } from "./portal-slug.ts";
import { TagConflictError } from "./tag-conflict.ts";
import type {
  ApiTokenRecord,
  CommentSyncRecord,
  ConnectionRecord,
  DeliveryRecord,
  DestinationRecord,
  DeviceGrantRecord,
  IssueCommentRecord,
  IssueEventRecord,
  FeatureCommentRecord,
  IssueExportRecord,
  FeatureRecord,
  FeatureRecipientRecord,
  FeatureRequestRecord,
  FeatureVoteRecord,
  IssueFilter,
  IssuePage,
  IssueRecord,
  IssueShareRecord,
  IssueSummaryRecord,
  ProjectRecord,
  ProjectTagRecord,
  ReviewLinkRecord,
  SavedViewRecord,
  FullStore,
  ShopifyShopRecord,
  SimilarityCandidate,
  SubscriptionRecord,
  TeamInviteLinkRecord,
  TeamInviteRecord,
  TeamMemberRecord,
  TeamRecord,
  TriageRuleRecord,
  TrialRecord,
  WaitlistSignupRecord,
} from "./types.ts";

const PRIORITIES_BY_RANK: readonly IssuePriority[] = ["urgent", "high", "medium", "low", "none"];

function toIssueExportRecord(i: IssueRecord): IssueExportRecord {
  return {
    id: i.id,
    projectId: i.projectId,
    createdAt: i.createdAt,
    status: i.status,
    priority: i.priority,
    statusChangedAt: i.statusChangedAt,
    assigneeId: i.assigneeId,
    kind: i.kind,
    text: i.text,
    crash: i.crash,
    consoleErrorCount: Array.isArray(i.metadata.consoleErrors) ? i.metadata.consoleErrors.length : 0,
    metadata: {
      url: i.metadata.url,
      title: i.metadata.title,
      ...(i.metadata.platform !== undefined && { platform: i.metadata.platform }),
      ...(i.metadata.identity !== undefined && { identity: i.metadata.identity }),
      ...(i.metadata.app !== undefined && { app: i.metadata.app }),
      ...(i.metadata.userAgent !== undefined && { userAgent: i.metadata.userAgent }),
      ...(i.metadata.viewport !== undefined && { viewport: i.metadata.viewport }),
    },
  };
}

/** The functions in convex/*.ts also do the cascades Postgres gets
 *  from foreign keys. Convex stores epoch milliseconds. Records leave
 *  here with Dates like every other store. */
export function createConvexStore(convex: ConvexCaller): FullStore {
  async function readIssues(
    projectId: string,
    { limit, sort, after, ...filter }: IssueFilter & IssuePage = {},
    { countOnly = false, unmergedOnly = false } = {},
  ) {
    type Page = FunctionReturnType<typeof api.issues.issuePage>;
    const counts = noStatusCounts();
    let featureCount = 0;
    const rows: IssueRecord[] = [];
    if (limit !== undefined && limit <= 0) return { counts, featureCount, rows };

    async function scan(passFilter: IssueFilter, start: Page["next"]) {
      let position = start;
      do {
        const page: Page = await convex.query(api.issues.issuePage, {
          projectId,
          ...issueFilterArgs(passFilter),
          countOnly,
          unmergedOnly,
          ...position,
          ...(limit !== undefined && { limit: limit - rows.length }),
        });
        for (const status of Object.keys(counts) as (keyof typeof counts)[]) counts[status] += page.counts[status];
        featureCount += page.featureCount;
        rows.push(...page.rows.map(toIssue));
        position = page.next;
        if (limit !== undefined && rows.length >= limit) break;
      } while (position);
    }

    if (!countOnly && sort === "priority") {
      const allowed = filter.priority
        ? new Set(Array.isArray(filter.priority) ? filter.priority : [filter.priority])
        : null;
      const startRank = after ? cursorPriorityRank(after) : 0;
      for (let rank = startRank; rank < PRIORITIES_BY_RANK.length; rank++) {
        const priority = PRIORITIES_BY_RANK[rank];
        if (!priority || (allowed && allowed.size > 0 && !allowed.has(priority))) continue;
        const start: Page["next"] =
          rank === startRank && after
            ? { after: { createdAt: after.createdAt.getTime(), id: after.id }, scan: false }
            : null;
        await scan({ ...filter, priority: [priority] }, start);
        if (limit !== undefined && rows.length >= limit) break;
      }
      return { counts, featureCount, rows };
    }

    const start: Page["next"] = after
      ? { after: { createdAt: after.createdAt.getTime(), id: after.id }, scan: false }
      : null;
    await scan(filter, start);
    return { counts, featureCount, rows };
  }

  async function relatedCounts(
    projectId: string,
    ids: readonly string[],
    relation: "featureId" | "duplicateOf",
    since?: number,
  ) {
    const counts = new Map<string, number>();
    const unique = [...new Set(ids)];
    type Page = FunctionReturnType<typeof api.issues.relatedCounts>;
    let after: Page["after"] = null;
    let offset = 0;
    while (offset < unique.length) {
      const page: Page = await convex.query(api.issues.relatedCounts, {
        projectId,
        relation,
        ids: unique.slice(offset, offset + 128),
        ...(since !== undefined && { since }),
        after,
      });
      for (const [id, n] of page.entries) counts.set(id, (counts.get(id) ?? 0) + n);
      offset += page.completed;
      after = page.after;
    }
    return counts;
  }

  return {
    teams: {
      async create(input) {
        return toTeam(await convex.mutation(api.teams.create, input));
      },
      async get(id) {
        return maybe(await convex.query(api.teams.get, { id }), toTeam);
      },
      async rename(id, name) {
        return maybe(await convex.mutation(api.teams.rename, { id, name }), toTeam);
      },
      async listForUser(userId) {
        const rows = await convex.query(api.teams.listForUser, { userId });
        return rows.map((row) => ({ ...toTeam(row), role: row.role }));
      },
      async membership(teamId, userId) {
        return maybe(await convex.query(api.teams.membership, { teamId, userId }), toTeamMember);
      },
      async members(teamId) {
        const rows = await convex.query(api.teams.members, { teamId });
        return rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt) }));
      },
      async ownersForTeams(teamIds) {
        if (teamIds.length === 0) return [];
        return convex.query(api.teams.ownersForTeams, { teamIds: [...teamIds] });
      },
      async setRole(teamId, userId, role, actorId) {
        return convex.mutation(api.teams.setRole, { teamId, userId, role, ...(actorId !== undefined && { actorId }) });
      },
      async removeMember(teamId, userId, actorId) {
        return convex.mutation(api.teams.removeMember, { teamId, userId, ...(actorId !== undefined && { actorId }) });
      },
      async createInvite({ expiresAt, ...input }) {
        return toInvite(await convex.mutation(api.teams.createInvite, { ...input, expiresAt: expiresAt.getTime() }));
      },
      async getInvite(id) {
        return maybe(await convex.query(api.teams.getInvite, { id }), toInvite);
      },
      async listInvites(teamId) {
        return (await convex.query(api.teams.listInvites, { teamId })).map(toInvite);
      },
      async invitesForEmail(email) {
        return (await convex.query(api.teams.invitesForEmail, { email })).map(toInvite);
      },
      async revokeInvite(teamId, id) {
        await convex.mutation(api.teams.revokeInvite, { teamId, id });
      },
      async acceptInvite(id, userId, now) {
        return convex.mutation(api.teams.acceptInvite, { id, userId, now: now.getTime() });
      },
      async createInviteLink({ expiresAt, ...input }) {
        return toInviteLink(
          await convex.mutation(api.teams.createInviteLink, { ...input, expiresAt: millis(expiresAt) }),
        );
      },
      async findInviteLink(tokenHash) {
        return maybe(await convex.query(api.teams.findInviteLink, { tokenHash }), toInviteLink);
      },
      async listInviteLinks(teamId) {
        return (await convex.query(api.teams.listInviteLinks, { teamId })).map(toInviteLink);
      },
      async revokeInviteLink(teamId, id, at) {
        return maybe(await convex.mutation(api.teams.revokeInviteLink, { teamId, id, at: at.getTime() }), toInviteLink);
      },
      async acceptInviteLink(tokenHash, userId, now) {
        return convex.mutation(api.teams.acceptInviteLink, { tokenHash, userId, now: now.getTime() });
      },
    },

    projects: {
      async listForTeams(teamIds, sinceByTeam) {
        const rows = await convex.query(api.projects.listForTeams, { teamIds });
        return Promise.all(
          rows.map(async (row) => {
            const project = toProject(row);
            const since = sinceByTeam?.get(project.teamId);
            const oldest = row.issueIndex?.cursor === null ? row.issueIndex.oldest : undefined;
            if (since !== undefined && row.issueCount && oldest !== null && (oldest === undefined || oldest < since)) {
              const { counts, featureCount: featureRequestCount } = await readIssues(
                row.id,
                { since },
                { countOnly: true },
              );
              const issueCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
              return { ...project, issueCount, featureRequestCount };
            }
            return { ...project, issueCount: row.issueCount, featureRequestCount: row.featureRequestCount ?? 0 };
          }),
        );
      },
      async create(input) {
        try {
          return toProject(await convex.mutation(api.projects.create, input));
        } catch (err) {
          rethrowPortalSlugConflict(err);
          throw err;
        }
      },
      async get(id) {
        return maybe(await convex.query(api.projects.get, { id }), toProject);
      },
      async getByKey(key) {
        return maybe(await convex.query(api.projects.getByKey, { key }), toProject);
      },
      async getByPortalSlug(slug) {
        return maybe(await convex.query(api.projects.getByPortalSlug, { slug }), toProject);
      },
      async update(id, patch) {
        try {
          return maybe(await convex.mutation(api.projects.update, { id, ...patch }), toProject);
        } catch (err) {
          rethrowPortalSlugConflict(err);
          throw err;
        }
      },
      async isEmailUnsubscribed(projectId, email) {
        return convex.query(api.projects.isEmailUnsubscribed, { projectId, email });
      },
      async listUnsubscribedEmails(projectId, emails) {
        const unique = [...new Set(emails.map((email) => email.trim().toLowerCase()))];
        const result = new Set<string>();
        const CHUNK = 500;
        for (let i = 0; i < unique.length; i += CHUNK) {
          const found = await convex.query(api.projects.listUnsubscribedEmails, {
            projectId,
            emails: unique.slice(i, i + CHUNK),
          });
          for (const email of found) result.add(email);
        }
        return result;
      },
      async unsubscribeEmail(projectId, email) {
        await convex.mutation(api.projects.unsubscribeEmail, { projectId, email });
      },
      async recordInstallSignal(id, signal) {
        await convex.mutation(api.projects.recordInstallSignal, {
          id,
          origin: signal.origin,
          outcome: signal.outcome,
          seenAt: signal.seenAt.getTime(),
        });
      },
      async delete(id) {
        while (!(await convex.mutation(api.projects.remove, { id })).done) {
          // Each mutation deletes a bounded batch until the project row is removed.
        }
      },
    },

    issues: {
      // Every create rewrites its project's row (the report counts), so those
      // for one project at the same time conflict, and Convex gives up on some.
      createConcurrency: 1,
      async listForProject(projectId, options) {
        return (await readIssues(projectId, options)).rows;
      },
      async listSummariesForProject(projectId, options) {
        const { rows } = await readIssues(projectId, options);
        return rows.map(
          (i): IssueSummaryRecord => ({
            id: i.id,
            projectId: i.projectId,
            createdAt: i.createdAt,
            status: i.status,
            priority: i.priority,
            closeReason: i.closeReason,
            duplicateOf: i.duplicateOf,
            assigneeId: i.assigneeId,
            kind: i.kind,
            importance: i.importance,
            featureId: i.featureId,
            text: i.text,
            transcriptTitle: transcriptTitleFrom(i.text, i.audioTranscript, i.videoTranscript),
            screenshotKey: i.screenshotKey,
            cropKey: i.cropKey,
            videoKey: i.videoKey,
            hasSession: i.sessionKey !== null,
            hasAudio: i.audioKey !== null,
            hasCrashFile: i.crashKey !== null,
            crash: i.crash,
            consoleErrorCount: i.metadata.consoleErrors.length,
            metadata: {
              url: i.metadata.url,
              title: i.metadata.title,
              ...(i.metadata.platform !== undefined && { platform: i.metadata.platform }),
              ...(i.metadata.identity !== undefined && { identity: i.metadata.identity }),
              ...(i.metadata.fields !== undefined && { fields: i.metadata.fields }),
              ...(i.metadata.app !== undefined && { app: i.metadata.app }),
              ...(i.metadata.device !== undefined && { device: i.metadata.device }),
              ...(i.metadata.forAgent === true && { forAgent: true }),
            },
          }),
        );
      },
      async listExportRows(projectId, options) {
        const { rows } = await readIssues(projectId, options);
        return rows.map(toIssueExportRecord);
      },
      async listFeatureRequests(projectId, { featureId, since, limit, after }) {
        const { rows } = await readIssues(projectId, { featureId, since, limit, after });
        return rows.map(
          (i): FeatureRequestRecord => ({
            id: i.id,
            createdAt: i.createdAt,
            importance: i.importance,
            text: i.text,
            audioTranscript: i.audioTranscript,
            videoTranscript: i.videoTranscript,
            hasAudio: i.audioKey !== null,
            metadata: {
              ...(i.metadata.identity !== undefined && { identity: i.metadata.identity }),
              ...(i.metadata.fields !== undefined && { fields: i.metadata.fields }),
            },
          }),
        );
      },
      async listFeatureRecipients(projectId, featureId) {
        type Page = FunctionReturnType<typeof api.issues.featureRecipientPage>;
        const rows: FeatureRecipientRecord[] = [];
        let after: Page["after"] = null;
        do {
          const page: Page = await convex.query(api.issues.featureRecipientPage, {
            projectId,
            featureId,
            after,
          });
          rows.push(...page.rows);
          after = page.after;
        } while (after);
        return rows;
      },
      async listSimilarityCandidates(projectId, options) {
        const { rows } = await readIssues(projectId, options, { unmergedOnly: true });
        return rows.map(
          (i): SimilarityCandidate => ({
            id: i.id,
            kind: i.kind,
            text: i.text,
            audioTranscript: i.audioTranscript,
            videoTranscript: i.videoTranscript,
            region: i.region?.selector !== undefined ? { selector: i.region.selector } : null,
            metadata: {
              url: i.metadata.url,
              ...(i.metadata.selector !== undefined && { selector: i.metadata.selector }),
              consoleErrors: i.metadata.consoleErrors,
            },
            embedding: i.embedding,
          }),
        );
      },
      async countForProject(projectId, filter) {
        const { counts } = await readIssues(projectId, filter, { countOnly: true });
        return Object.values(counts).reduce((sum, n) => sum + n, 0);
      },
      async countByStatus(projectId, filter) {
        return (await readIssues(projectId, filter, { countOnly: true })).counts;
      },
      async getAnalytics(projectId, query) {
        const window = resolveAnalyticsWindow(query.range, query.now ?? new Date(), query.since);
        const minCreatedAt = Math.min(window.previousStart.getTime(), window.windowStart.getTime());
        const maxCreatedAt = window.windowEnd.getTime();
        const rows: AnalyticsIssueRow[] = [];
        let projectTags: AnalyticsTagMeta[] = [];
        let after: { createdAt: number; id: string } | undefined;
        let first = true;
        do {
          const page = await convex.query(api.issues.analyticsPage, {
            projectId,
            minCreatedAt,
            maxCreatedAt,
            ...(query.kind !== undefined && { kind: query.kind }),
            ...(after && { after }),
            includeTags: first,
          });
          if (first) {
            projectTags = page.projectTags;
            first = false;
          }
          rows.push(...page.rows);
          after = page.next ?? undefined;
        } while (after);
        return computeAnalyticsFromRows(rows, projectTags, window, query.kind ?? null);
      },
      mergedCounts: (projectId, ids, since) => relatedCounts(projectId, ids, "duplicateOf", since),
      async get(id) {
        return maybe(await convex.query(api.issues.get, { id }), toIssue);
      },
      async getMany(ids) {
        if (ids.length === 0) return [];
        return (await convex.query(api.issues.getMany, { ids: [...ids] })).map(toIssue);
      },
      async getExportRowsByIds(ids) {
        if (ids.length === 0) return [];
        return (await convex.query(api.issues.getMany, { ids: [...new Set(ids)] })).map((doc) =>
          toIssueExportRecord(toIssue(doc)),
        );
      },
      async findImported(projectId, source, importId) {
        return maybe(await convex.query(api.issues.findImported, { projectId, source, importId }), toIssue);
      },
      async findImportedMany(projectId, refs) {
        if (refs.length === 0) return [];
        return convex.query(api.issues.findImportedMany, {
          projectId,
          refs: refs.map(({ source, importId }) => ({ source, importId })),
        });
      },
      async create({ createdAt, ...input }, once) {
        return convex.mutation(api.issues.create, {
          ...input,
          ...(createdAt && { createdAt: createdAt.getTime() }),
          ...(once && { once: { key: once.key, since: once.since.getTime() } }),
        });
      },
      async findByIdempotencyKey(projectId, { key, since }) {
        return convex.query(api.issues.findByIdempotencyKey, { projectId, once: { key, since: since.getTime() } });
      },
      async setTranscript(id, kind, outcome) {
        await convex.mutation(api.issues.setTranscript, {
          id,
          kind,
          status: outcome.status,
          ...(outcome.status === "done" && { text: outcome.text }),
        });
      },
      async setCropKey(id, cropKey) {
        return convex.mutation(api.issues.setCropKey, { id, cropKey });
      },
      async claimResolutionEmail(ids, at) {
        return convex.mutation(api.issues.resolutionEmailClaim, { ids, at: at.getTime(), release: false });
      },
      async releaseResolutionEmail(ids, at) {
        await convex.mutation(api.issues.resolutionEmailClaim, { ids, at: at.getTime(), release: true });
      },
      async markEmailSent(id, kind, at) {
        await convex.mutation(api.issues.markEmailSent, { id, kind, at: at.getTime() });
      },
    },

    retention: {
      async countExpired(before) {
        // A page at a time, so no one call reads more than Convex allows.
        let n = 0;
        for (const projectId of await convex.query(api.issues.projectIds, {})) {
          let cursor: string | null = null;
          do {
            const page: { count: number; cursor: string | null } = await convex.query(api.issues.countExpired, {
              projectId,
              before: before.getTime(),
              cursor,
            });
            n += page.count;
            cursor = page.cursor;
          } while (cursor !== null);
        }
        return n;
      },
      async listExpired(before, limit) {
        return (await convex.query(api.issues.listExpired, { before: before.getTime(), limit })).map(toIssue);
      },
      async deleteIssues(ids) {
        if (ids.length === 0) return 0;
        return convex.mutation(api.issues.removeMany, { ids: [...ids] });
      },
      async countWebhookEvents(before) {
        // A page at a time, as countExpired does.
        let n = 0;
        let cursor: string | null = null;
        do {
          const page: { count: number; cursor: string | null } = await convex.query(api.webhooks.countOld, {
            before: before.getTime(),
            cursor,
          });
          n += page.count;
          cursor = page.cursor;
        } while (cursor !== null);
        return n;
      },
      async deleteWebhookEvents(before, limit) {
        return convex.mutation(api.webhooks.removeOld, { before: before.getTime(), limit });
      },
    },

    triage: {
      async apply(ids, patch, actorId) {
        const rows = await convex.mutation(api.issues.triage, {
          ids: [...ids],
          patch: {
            ...(patch.status !== undefined && { status: patch.status }),
            ...(patch.priority !== undefined && { priority: patch.priority }),
            ...(patch.closeReason !== undefined && { closeReason: patch.closeReason }),
            ...(patch.duplicateOf !== undefined && { duplicateOf: patch.duplicateOf }),
            ...(patch.assigneeId !== undefined && { assigneeId: patch.assigneeId }),
          },
          actorId,
        });
        if (rows === null) throw new InvalidAssigneeError();
        return rows.map(toIssue);
      },
      async listEvents(issueId) {
        return (await convex.query(api.issues.listEvents, { issueId })).map(toIssueEvent);
      },
      async recordEvents(issueId, events, actorId) {
        if (events.length === 0) return;
        await convex.mutation(api.issues.recordEvents, {
          issueId,
          actorId,
          events: events.map((e) => ({
            kind: e.kind,
            from: e.from,
            to: e.to,
            ...(e.ruleName !== undefined && { ruleName: e.ruleName }),
          })),
        });
      },
      async listRules(projectId) {
        return (await convex.query(api.issues.listTriageRules, { projectId })).map(toTriageRule);
      },
      async getRule(projectId, ruleId) {
        return maybe(await convex.query(api.issues.getTriageRule, { projectId, ruleId }), toTriageRule);
      },
      async createRule(input) {
        return toTriageRule(await convex.mutation(api.issues.createTriageRule, input));
      },
      async updateRule(projectId, ruleId, patch) {
        return maybe(await convex.mutation(api.issues.updateTriageRule, { projectId, ruleId, ...patch }), toTriageRule);
      },
      async deleteRule(projectId, ruleId) {
        return convex.mutation(api.issues.deleteTriageRule, { projectId, ruleId });
      },
      async reorderRules(projectId, ruleIds) {
        return (await convex.mutation(api.issues.reorderTriageRules, { projectId, ruleIds: [...ruleIds] })).map(
          toTriageRule,
        );
      },
      async setEmbedding(issueId, embedding) {
        await convex.mutation(api.issues.setEmbedding, { id: issueId, embedding: [...embedding] });
      },
      async deleteIssues(ids) {
        if (ids.length === 0) return 0;
        return convex.mutation(api.issues.removeMany, { ids: [...ids] });
      },
    },

    collaboration: {
      async listTags(projectId) {
        return (await convex.query(api.collaboration.listTags, { projectId })).map(toProjectTag);
      },
      async createTag(input) {
        const result = await convex.mutation(api.collaboration.createTag, input);
        if (result.conflict) throw new TagConflictError(input.slug);
        return toProjectTag(result.tag);
      },
      async updateTag(projectId, tagId, patch) {
        const result = await convex.mutation(api.collaboration.updateTag, { projectId, tagId, ...patch });
        if (result.conflict) throw new TagConflictError(patch.slug ?? tagId);
        return maybe(result.tag, toProjectTag);
      },
      async deleteTag(projectId, tagId) {
        return convex.mutation(api.collaboration.deleteTag, { projectId, tagId });
      },
      async tagsForIssues(issueIds) {
        const rows = await convex.query(api.collaboration.tagsForIssues, { issueIds: [...issueIds] });
        return new Map(rows.map((r) => [r.issueId, r.tags.map(toProjectTag)]));
      },
      async setIssueTags(issueId, tagIds, actorId, opts) {
        return (
          await convex.mutation(api.collaboration.setIssueTags, {
            issueId,
            tagIds: [...tagIds],
            actorId,
            ...(opts?.ruleName !== undefined && { ruleName: opts.ruleName }),
          })
        ).map(toProjectTag);
      },
      async bulkSetIssueTags(issueIds, tagIds, actorId) {
        await convex.mutation(api.collaboration.bulkSetIssueTags, {
          issueIds: [...issueIds],
          tagIds: [...tagIds],
          actorId,
        });
      },
      async bulkUpdateIssueTags(issueIds, { addTagIds, removeTagIds }, actorId) {
        await convex.mutation(api.collaboration.bulkUpdateIssueTags, {
          issueIds: [...issueIds],
          ...(addTagIds && { addTagIds: [...addTagIds] }),
          ...(removeTagIds && { removeTagIds: [...removeTagIds] }),
          actorId,
        });
      },
      async listComments(issueId, opts) {
        return (
          await convex.query(api.collaboration.listComments, {
            issueId,
            ...(opts?.visibility && { visibility: opts.visibility }),
          })
        ).map(toIssueComment);
      },
      async getComment(id) {
        return maybe(await convex.query(api.collaboration.getComment, { id }), toIssueComment);
      },
      async createComment(input) {
        return toIssueComment(
          await convex.mutation(api.collaboration.createComment, {
            issueId: input.issueId,
            authorId: input.authorId,
            guestName: input.guestName ?? null,
            guestEmail: input.guestEmail ?? null,
            parentCommentId: input.parentCommentId,
            visibility: input.visibility ?? "internal",
            body: input.body,
            mentionedUserIds: [...input.mentionedUserIds],
          }),
        );
      },
      async createSyncedComment(input) {
        return maybe(await convex.mutation(api.collaboration.createSyncedComment, input), toIssueComment);
      },
      async recordExternalCommentLink(input) {
        return convex.mutation(api.collaboration.recordExternalCommentLink, input);
      },
      async hasExternalComment(provider, destinationId, externalCommentId) {
        return convex.query(api.collaboration.hasExternalComment, { provider, destinationId, externalCommentId });
      },
      async claimCommentSync({ staleBefore, ...input }) {
        return convex.mutation(api.collaboration.claimCommentSync, { ...input, staleBefore: staleBefore.getTime() });
      },
      async finishCommentSync({ errorCode = null, ...input }) {
        await convex.mutation(api.collaboration.finishCommentSync, { ...input, errorCode });
      },
      async listCommentSyncs(commentIds) {
        const unique = [...new Set(commentIds)];
        const out = new Map<string, CommentSyncRecord[]>();
        if (unique.length === 0) return out;
        const rows = await convex.query(api.collaboration.listCommentSyncs, { commentIds: unique });
        for (const row of rows) {
          const list = out.get(row.commentId) ?? [];
          list.push({ ...row, updatedAt: new Date(row.updatedAt) });
          out.set(row.commentId, list);
        }
        return out;
      },
      async updateComment(id, body, mentionedUserIds) {
        return maybe(
          await convex.mutation(api.collaboration.updateComment, { id, body, mentionedUserIds: [...mentionedUserIds] }),
          toIssueComment,
        );
      },
      async deleteComment(id) {
        return convex.mutation(api.collaboration.deleteComment, { id });
      },
      async setCommentResolved(id, resolved, actorId) {
        return maybe(
          await convex.mutation(api.collaboration.setCommentResolved, { id, resolved, actorId }),
          toIssueComment,
        );
      },
      async unresolvedThreadCounts(issueIds) {
        const rows = await convex.query(api.collaboration.unresolvedThreadCounts, { issueIds: [...issueIds] });
        return new Map(rows.map((r) => [r.issueId, r.count]));
      },
      async listSavedViews({ projectId, userId, teamIds }) {
        const rows = await convex.query(api.collaboration.listSavedViews, {
          projectId,
          userId,
          ...(teamIds && { teamIds: [...teamIds] }),
        });
        return rows.map(toSavedView);
      },
      async getSavedView(id) {
        return maybe(await convex.query(api.collaboration.getSavedView, { id }), toSavedView);
      },
      async countSavedViews(scope) {
        return convex.query(api.collaboration.countSavedViews, scope);
      },
      async createSavedView(input) {
        return toSavedView(await convex.mutation(api.collaboration.createSavedView, input));
      },
      async updateSavedView(id, patch) {
        return maybe(await convex.mutation(api.collaboration.updateSavedView, { id, ...patch }), toSavedView);
      },
      async deleteSavedView(id) {
        return convex.mutation(api.collaboration.deleteSavedView, { id });
      },
    },

    features: {
      async listForProject(projectId, since) {
        const rows = await convex.query(api.features.listForProject, { projectId });
        const counts = await relatedCounts(
          projectId,
          rows.map((row) => row.id),
          "featureId",
          since,
        );
        return rows.map((row) => ({
          ...toFeature(row),
          requestCount: counts.get(row.id) ?? 0,
          voteCount: row.voteCount,
        }));
      },
      async listPublicForProject(projectId, voterHash, since) {
        const rows = await convex.query(api.features.listPublicForProject, { projectId, voterHash: voterHash ?? null });
        const counts = await relatedCounts(
          projectId,
          rows.map((row) => row.id),
          "featureId",
          since,
        );
        return rows.map((row) => ({
          ...toFeature(row),
          requestCount: counts.get(row.id) ?? 0,
          voteCount: row.voteCount,
          commentCount: row.commentCount,
          voted: row.voted,
        }));
      },
      async get(id) {
        return maybe(await convex.query(api.features.get, { id }), toFeature);
      },
      async countVotes(featureId) {
        return convex.query(api.features.countVotes, { featureId });
      },
      async toggleVote(input) {
        return convex.mutation(api.features.toggleVote, input);
      },
      async hasVoted(featureId, voterHash) {
        return convex.query(api.features.hasVoted, { featureId, voterHash });
      },
      async listEmailVotes(featureId) {
        return (await convex.query(api.features.listEmailVotes, { featureId })).map(toFeatureVote);
      },
      async claimVoteShippedEmail(ids, at) {
        return convex.mutation(api.features.claimVoteShippedEmail, { ids, at: at.getTime() });
      },
      async releaseVoteShippedEmail(ids, at) {
        await convex.mutation(api.features.releaseVoteShippedEmail, { ids, at: at.getTime() });
      },
      async create(input) {
        return toFeature(await convex.mutation(api.features.create, input));
      },
      async update(id, patch) {
        return maybe(await convex.mutation(api.features.update, { id, ...patch }), toFeature);
      },
      async delete(id) {
        await convex.mutation(api.features.remove, { id });
      },
      async merge(fromId, intoId) {
        await convex.mutation(api.features.merge, { fromId, intoId });
      },
      async attach(issueId, featureId) {
        await convex.mutation(api.issues.setFeature, { id: issueId, featureId });
      },
      async attachMany(issueIds, featureId) {
        if (issueIds.length === 0) return;
        await convex.mutation(api.issues.setFeatureMany, { ids: [...issueIds], featureId });
      },
      async listComments(featureId) {
        return (await convex.query(api.features.listComments, { featureId })).map(toFeatureComment);
      },
      async getComment(id) {
        return maybe(await convex.query(api.features.getComment, { id }), toFeatureComment);
      },
      async createComment(input) {
        return toFeatureComment(
          await convex.mutation(api.features.createComment, {
            featureId: input.featureId,
            projectId: input.projectId,
            authorId: input.authorId,
            guestName: input.guestName ?? null,
            guestEmail: input.guestEmail ?? null,
            parentCommentId: input.parentCommentId,
            body: input.body,
          }),
        );
      },
      async deleteComment(id) {
        return convex.mutation(api.features.deleteComment, { id });
      },
    },

    integrations: {
      async listConnections(teamId) {
        return (await convex.query(api.integrations.listConnections, { teamId })).map((row) => ({
          ...toConnection(row),
          usedByProjects: row.usedByProjects ?? [],
        }));
      },
      async getConnection(id) {
        return maybe(await convex.query(api.integrations.getConnection, { id }), toConnection);
      },
      async saveConnection(input) {
        return toConnection(await convex.mutation(api.integrations.saveConnection, input));
      },
      async setConnectionStatus(id, status, expected) {
        return convex.mutation(api.integrations.setConnectionStatus, {
          id,
          status,
          ...(expected && { expectedCredentials: expected.credentials }),
        });
      },
      async replaceCredentials(id, expected, next) {
        return convex.mutation(api.integrations.replaceCredentials, { id, expected, next });
      },
      async listConnectionsByProvider(provider) {
        return (await convex.query(api.integrations.listConnectionsByProvider, { provider })).map(toConnection);
      },
      async setConnectionLabel(id, label) {
        await convex.mutation(api.integrations.setConnectionLabel, { id, label });
      },
      async deleteConnection(id) {
        await convex.mutation(api.integrations.deleteConnection, { id });
      },
      async listDestinations(projectId) {
        return (await convex.query(api.integrations.listDestinations, { projectId })).map(toDestination);
      },
      async listDestinationsByConnection(connectionId) {
        return (await convex.query(api.integrations.listDestinationsByConnection, { connectionId })).map(toDestination);
      },
      async saveDestination({ projectId, connectionId, provider, config, enabled }) {
        // Only what is saved: a caller may pass a whole record.
        const input = { projectId, connectionId, provider, config, enabled };
        return toDestination(await convex.mutation(api.integrations.saveDestination, input));
      },
      async deleteDestination(projectId, provider, destinationId) {
        await convex.mutation(api.integrations.deleteDestination, {
          projectId,
          provider,
          ...(destinationId !== undefined && { destinationId }),
        });
      },
      async deliveryTargets(projectId, { includePaused }) {
        const rows = await convex.query(api.integrations.deliveryTargets, { projectId, includePaused });
        return rows.map((row) => ({
          destination: toDestination(row.destination),
          connection: toConnection(row.connection),
        }));
      },
      async listDeliveries(issueId) {
        return (await convex.query(api.integrations.listDeliveries, { issueId })).map(toDelivery);
      },
      async listDeliveriesForIssues(issueIds) {
        if (issueIds.length === 0) return [];
        return (await convex.query(api.integrations.listDeliveriesForIssues, { issueIds: [...issueIds] })).map(
          toDelivery,
        );
      },
      async findSentDelivery(provider, externalUrl) {
        return maybe(await convex.query(api.integrations.findSentDelivery, { provider, externalUrl }), toDelivery);
      },
      async findSentDeliveries(provider, externalUrls) {
        const unique = [...new Set(externalUrls)];
        if (unique.length === 0) return [];
        return (await convex.query(api.integrations.findSentDeliveries, { provider, externalUrls: unique })).map(
          toDelivery,
        );
      },
      async findSentDeliveryByExternalId(provider, externalId, destinationId) {
        return maybe(
          await convex.query(api.integrations.findSentDeliveryByExternalId, {
            provider,
            externalId,
            ...(destinationId !== undefined && { destinationId }),
          }),
          toDelivery,
        );
      },
      async findSentDeliveriesByExternalIds(provider, externalIds, destinationId) {
        const unique = [...new Set(externalIds)];
        if (unique.length === 0) return [];
        return (
          await convex.query(api.integrations.findSentDeliveriesByExternalIds, {
            provider,
            externalIds: unique,
            ...(destinationId !== undefined && { destinationId }),
          })
        ).map(toDelivery);
      },
      async claimDelivery({ now, ...input }) {
        return maybe(
          await convex.mutation(api.integrations.claimDelivery, { ...input, now: now.getTime() }),
          toDelivery,
        );
      },
      async dueDeliveries(now, limit) {
        return convex.query(api.integrations.dueDeliveries, { now: now.getTime(), limit });
      },
      async finishDelivery({ id, attempts }, outcome) {
        const sent = outcome.ok ? outcome : { ...outcome, retryAt: millis(outcome.retryAt ?? null) };
        return maybe(
          await convex.mutation(api.integrations.finishDelivery, { id, attempts, outcome: sent }),
          toDelivery,
        );
      },
      async recordWebhookOutcome(destinationId, outcome, { pauseAfter, now }) {
        const row = await convex.mutation(api.integrations.recordWebhookOutcome, {
          destinationId,
          outcome,
          pauseAfter,
          now: now.getTime(),
        });
        return row && { ...toDestination(row), paused: row.paused };
      },
      async claimFailureAlert(destinationId, now) {
        return convex.mutation(api.integrations.claimFailureAlert, { destinationId, now: now.getTime() });
      },
      async applyConnectionEvent(event) {
        return convex.mutation(api.webhooks.applyConnectionEvent, event);
      },
    },

    billing: {
      async subscriptionFor(userId) {
        return maybe(await convex.query(api.billing.subscriptionFor, { userId }), toSubscription);
      },
      async subscriptionsForUsers(userIds) {
        if (userIds.length === 0) return [];
        return (await convex.query(api.billing.subscriptionsForUsers, { userIds: [...userIds] })).map(toSubscription);
      },
      async countUsageForUser(userId, since, until) {
        const sinceMs = since.getTime();
        const untilMs = until?.getTime();
        if (untilMs !== undefined && untilMs <= sinceMs) return 0;
        const first = await convex.query(api.billing.countUsageForUser, {
          userId,
          since: sinceMs,
          ...(untilMs !== undefined ? { until: untilMs } : {}),
        });
        let total = first.total;
        let pending = first.pending;
        while (pending.length > 0) {
          const page = await convex.query(api.billing.countUsageScanPage, { tasks: pending });
          total += page.count;
          pending = page.pending;
        }
        return total;
      },
      async applySubscriptionEvent({ eventId, eventType, change }) {
        return convex.mutation(api.webhooks.applySubscriptionEvent, {
          eventId,
          eventType,
          change: change && {
            ...change,
            currentPeriodEnd: change.currentPeriodEnd?.getTime() ?? null,
            sentAt: change.sentAt.getTime(),
          },
        });
      },
      async trialsForEmails(emails) {
        if (emails.length === 0) return [];
        return (await convex.query(api.billing.trialsForEmails, { emails: [...emails] })).map(toTrial);
      },
      async ensureTrial(userId, email, startedAt, endsAt) {
        return toTrial(
          await convex.mutation(api.billing.ensureTrial, {
            userId,
            email,
            startedAt: startedAt.getTime(),
            endsAt: endsAt.getTime(),
          }),
        );
      },
      async claimTrialTranscription(email, cap) {
        return convex.mutation(api.billing.claimTrialTranscription, { email, cap });
      },
      async releaseTrialTranscription(email) {
        await convex.mutation(api.billing.releaseTrialTranscription, { email });
      },
      async countProjectsForUser(userId) {
        return convex.query(api.billing.countProjectsForUser, { userId });
      },
      async spendCapFor(userId) {
        return convex.query(api.billing.spendCapFor, { userId });
      },
      async setSpendCap(userId, cents) {
        await convex.mutation(api.billing.setSpendCap, { userId, cents });
      },
      async claimUsageAlert(userId, periodStart, threshold) {
        return convex.mutation(api.billing.claimUsageAlert, {
          userId,
          periodStart: periodStart.getTime(),
          threshold,
        });
      },
    },

    rateLimits: {
      async hit(key, windowMs, now, amount) {
        const { count, resetAt } = await convex.mutation(api.rateLimits.hit, {
          key,
          windowMs,
          now: now.getTime(),
          ...(amount !== undefined && { amount }),
        });
        return { count, resetAt: new Date(resetAt) };
      },
    },

    waitlist: {
      async add(email, source) {
        return maybe(await convex.mutation(api.waitlist.add, { email, source }), toWaitlistSignup);
      },
      async setEmailStatus(id, outcome) {
        await convex.mutation(api.waitlist.setEmailStatus, { id, outcome });
      },
    },

    tokens: {
      async create({ expiresAt, ...input }) {
        return toApiToken(await convex.mutation(api.tokens.create, { ...input, expiresAt: millis(expiresAt) }));
      },
      async find(tokenHash) {
        const row = await convex.query(api.tokens.find, { tokenHash });
        if (row === null) return null;
        const { email, userName, ...token } = row;
        return { ...toApiToken(token), email, userName };
      },
      async touch(id, { lastUsedAt, expiresAt }) {
        await convex.mutation(api.tokens.touch, { id, lastUsedAt: lastUsedAt.getTime(), expiresAt: millis(expiresAt) });
      },
      async listForUser(userId) {
        return (await convex.query(api.tokens.listForUser, { userId })).map(toApiToken);
      },
      async revoke(userId, id) {
        return convex.mutation(api.tokens.revoke, { userId, id });
      },
      async revokeByHash(tokenHash) {
        return convex.mutation(api.tokens.revokeByHash, { tokenHash });
      },
      async createGrant({ expiresAt, ...input }, now) {
        const row = await convex.mutation(api.tokens.createGrant, {
          ...input,
          expiresAt: expiresAt.getTime(),
          now: now.getTime(),
        });
        return maybe(row, toDeviceGrant);
      },
      async grantByUserCode(userCode) {
        return maybe(await convex.query(api.tokens.grantByUserCode, { userCode }), toDeviceGrant);
      },
      async decideGrant(userCode, decision, now) {
        const row = await convex.mutation(api.tokens.decideGrant, { userCode, decision, now: now.getTime() });
        return maybe(row, toDeviceGrant);
      },
      async pollGrant(deviceCodeHash, now) {
        return maybe(
          await convex.mutation(api.tokens.pollGrant, { deviceCodeHash, now: now.getTime() }),
          toDeviceGrant,
        );
      },
      async redeemGrant(deviceCodeHash, { expiresAt, ...token }) {
        const row = await convex.mutation(api.tokens.redeemGrant, {
          deviceCodeHash,
          ...token,
          expiresAt: millis(expiresAt),
        });
        return maybe(row, toApiToken);
      },
    },

    shopify: {
      async get(shop) {
        return maybe(await convex.query(api.shopify.get, { shop }), toShopifyShop);
      },
      async install({ installedAt, ...input }) {
        return toShopifyShop(
          await convex.mutation(api.shopify.install, { ...input, installedAt: installedAt.getTime() }),
        );
      },
      async update(shop, { uninstalledAt, ...patch }) {
        const row = await convex.mutation(api.shopify.update, {
          shop,
          ...patch,
          ...(uninstalledAt !== undefined && { uninstalledAt: millis(uninstalledAt) }),
        });
        return maybe(row, toShopifyShop);
      },
      async delete(shop) {
        await convex.mutation(api.shopify.remove, { shop });
      },
      async listCustomer(projectId, customer) {
        return (await convex.query(api.shopify.listCustomer, { projectId, customer })).map(toIssue);
      },
      async countCustomer(projectId, customer) {
        return convex.query(api.shopify.countCustomer, { projectId, customer });
      },
    },
    reviewLinks: {
      async create({ expiresAt, ...input }) {
        return toReviewLink(await convex.mutation(api.reviewLinks.create, { ...input, expiresAt: millis(expiresAt) }));
      },
      async find(tokenHash) {
        return maybe(await convex.query(api.reviewLinks.find, { tokenHash }), toReviewLink);
      },
      async listForProject(projectId) {
        return (await convex.query(api.reviewLinks.listForProject, { projectId })).map(toReviewLink);
      },
      async revoke(projectId, id, at) {
        return maybe(await convex.mutation(api.reviewLinks.revoke, { projectId, id, at: at.getTime() }), toReviewLink);
      },
      async touch(id, at) {
        await convex.mutation(api.reviewLinks.touch, { id, at: at.getTime() });
      },
      async required(projectId) {
        return convex.query(api.reviewLinks.required, { projectId });
      },
      async setRequired(projectId, required) {
        await convex.mutation(api.reviewLinks.setRequired, { projectId, required });
      },
    },
    shares: {
      async create({ expiresAt, ...input }, now) {
        return toIssueShare(
          await convex.mutation(api.shares.create, {
            ...input,
            allowGuestComments: input.allowGuestComments ?? false,
            expiresAt: millis(expiresAt),
            now: now.getTime(),
          }),
        );
      },
      async getForIssue(issueId) {
        return maybe(await convex.query(api.shares.getForIssue, { issueId }), toIssueShare);
      },
      async findByTokenHash(tokenHash) {
        return maybe(await convex.query(api.shares.findByTokenHash, { tokenHash }), toIssueShare);
      },
      async resolveByTokenHash(tokenHash) {
        const row = await convex.query(api.shares.resolveByTokenHash, { tokenHash });
        if (!row) return null;
        return {
          share: toIssueShare(row.share),
          issue: toIssue(row.issue),
          project: toProject(row.project),
          owners: row.owners.map((owner) => ({
            userId: owner.userId,
            email: owner.email,
            subscription: maybe(owner.subscription, toSubscription),
            trial: maybe(owner.trial, toTrial),
          })),
        };
      },
      async updateForIssue(issueId, patch) {
        const hasExpiresAt = patch.expiresAt !== undefined;
        return maybe(
          await convex.mutation(api.shares.updateForIssue, {
            issueId,
            ...(patch.includeReporter !== undefined && { includeReporter: patch.includeReporter }),
            ...(patch.allowGuestComments !== undefined && { allowGuestComments: patch.allowGuestComments }),
            hasExpiresAt,
            expiresAt: hasExpiresAt ? millis(patch.expiresAt ?? null) : null,
          }),
          toIssueShare,
        );
      },
      async revokeForIssue(issueId, at) {
        return maybe(await convex.mutation(api.shares.revokeForIssue, { issueId, at: at.getTime() }), toIssueShare);
      },
    },

    auth: {
      adapter() {
        return createConvexAuthAdapter(convex);
      },
      async recordAttempt(identifier, { at, since, keep }) {
        return convex.mutation(api.signIn.recordAttempt, {
          identifier,
          at: at.getTime(),
          since: since.getTime(),
          keep,
        });
      },
      async replaceCode({ identifier, token, expires }) {
        await convex.mutation(api.signIn.replaceCode, { identifier, token, expires: expires.getTime() });
      },
      async revokeCodes(identifier) {
        await convex.mutation(api.signIn.revokeCodes, { identifier });
      },
      async forgetAttempts(identifier) {
        await convex.mutation(api.signIn.forgetAttempts, { identifier });
      },
    },
  };
}

/** The filter's own keys only: Convex rejects an argument it has no
 *  validator for, where the other stores ignore what they don't read. */
function issueFilterArgs({
  since,
  status,
  priority,
  filter,
  kind,
  forAgent,
  q,
  duplicateOf,
  featureId,
  assigneeId,
  tagId,
  unresolved,
}: IssueFilter = {}) {
  return {
    ...(since !== undefined && { since }),
    ...(status && { status: [...status] }),
    ...(priority && { priority: Array.isArray(priority) ? [...priority] : [priority] }),
    ...(filter && { filter }),
    ...(kind && { kind }),
    ...(forAgent && { forAgent }),
    ...(q !== undefined && { q }),
    ...(duplicateOf !== undefined && { duplicateOf }),
    ...(featureId !== undefined && { featureId }),
    ...(assigneeId !== undefined && { assigneeId }),
    ...(tagId !== undefined && { tagId }),
    ...(unresolved && { unresolved }),
  };
}

function maybe<T, R>(row: T | null, convert: (row: T) => R): R | null {
  return row === null ? null : convert(row);
}

function toShopifyShop(
  row: Omit<Stamped<ShopifyShopRecord, "installedAt" | "uninstalledAt">, "credentials"> & {
    credentials: string | null;
  },
): ShopifyShopRecord {
  return {
    ...row,
    credentials: row.credentials === null ? null : asSealedCredentials(row.credentials),
    installedAt: new Date(row.installedAt),
    uninstalledAt: row.uninstalledAt === null ? null : new Date(row.uninstalledAt),
  };
}

function toProjectKey(key: string): ProjectKey {
  if (!key.startsWith("pk_")) throw new Error(`stored project key "${key}" is malformed`);
  return key as ProjectKey;
}

type Stamped<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] extends Date ? number : number | null };

/** The Team a project or connection belongs to. Rows from before Teams have
 *  none until convex/migrations.ts has run. */
function teamOf(row: { id: string; teamId?: string }): string {
  if (row.teamId === undefined) {
    throw new Error(`row ${row.id} has no team: run \`npx convex run migrations:teams\``);
  }
  return row.teamId;
}

function toTeam(row: Stamped<TeamRecord, "createdAt">): TeamRecord {
  return { id: row.id, name: row.name, createdAt: new Date(row.createdAt) };
}

function toTeamMember(row: Stamped<TeamMemberRecord, "createdAt">): TeamMemberRecord {
  return { ...row, createdAt: new Date(row.createdAt) };
}

function toInvite(row: Stamped<TeamInviteRecord, "createdAt" | "expiresAt">): TeamInviteRecord {
  return { ...row, expiresAt: new Date(row.expiresAt), createdAt: new Date(row.createdAt) };
}

function toInviteLink(
  row: Stamped<TeamInviteLinkRecord, "createdAt" | "expiresAt" | "revokedAt">,
): TeamInviteLinkRecord {
  return {
    ...row,
    expiresAt: row.expiresAt == null ? null : new Date(row.expiresAt),
    revokedAt: row.revokedAt == null ? null : new Date(row.revokedAt),
    createdAt: new Date(row.createdAt),
  };
}

function toProject(
  row: Stamped<
    Omit<
      ProjectRecord,
      | "key"
      | "teamId"
      | "allowedApps"
      | "sentryOrg"
      | "aiKey"
      | "emailCapture"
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
      | "installOkAt"
      | "installBlockedAt"
    >,
    "createdAt"
  > & {
    key: string;
    teamId?: string;
    allowedApps?: string[];
    sentryOrg?: string | null;
    aiKey?: string | null;
    emailCapture?: ProjectRecord["emailCapture"];
    nameCapture?: boolean;
    widgetFormFields?: ProjectRecord["widgetFormFields"];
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
    installOkAt?: number | null;
    installBlockedAt?: number | null;
  },
): ProjectRecord {
  return {
    id: row.id,
    teamId: teamOf(row),
    name: row.name,
    key: toProjectKey(row.key),
    allowedOrigins: row.allowedOrigins,
    allowedApps: row.allowedApps ?? [],
    widgetTargeting: row.widgetTargeting ?? null,
    sentryOrg: row.sentryOrg ?? null,
    aiKey: row.aiKey ? asSealedCredentials(row.aiKey) : null,
    emailCapture: row.emailCapture ?? "off",
    nameCapture: row.nameCapture ?? false,
    widgetFormFields: row.widgetFormFields ?? [],
    widgetBrand: row.widgetBrand ?? null,
    widgetLocale: row.widgetLocale ?? "en",
    widgetCopy: row.widgetCopy ?? {},
    widgetColor: row.widgetColor ?? null,
    widgetLauncherStyle: row.widgetLauncherStyle ?? "circle",
    widgetLauncherLabel: row.widgetLauncherLabel ?? null,
    widgetLogoKey: row.widgetLogoKey ?? null,
    sendReceiptEmail: row.sendReceiptEmail ?? false,
    sendResolutionEmail: row.sendResolutionEmail ?? false,
    replyToEmail: row.replyToEmail ?? null,
    showFixedNotice: row.showFixedNotice ?? false,
    resolutionMessage: row.resolutionMessage ?? null,
    teamAlertEmails: row.teamAlertEmails ?? [],
    portalEnabled: row.portalEnabled ?? false,
    portalSlug: row.portalSlug ?? null,
    portalShowDeclined: row.portalShowDeclined ?? false,
    portalAllowSubmissions: row.portalAllowSubmissions ?? false,
    portalAllowComments: row.portalAllowComments ?? false,
    installOkOrigin: row.installOkOrigin ?? null,
    installOkAt: row.installOkAt == null ? null : new Date(row.installOkAt),
    installBlockedOrigin: row.installBlockedOrigin ?? null,
    installBlockedAt: row.installBlockedAt == null ? null : new Date(row.installBlockedAt),
    createdAt: new Date(row.createdAt),
  };
}

// Issues stored before feature requests or triage lack those fields. They
// read as bugs, and as "open": the same backfill the Postgres migrations did.
// Those stored before imports read as not imported.
type IssueDoc = Omit<
  Stamped<IssueRecord, "createdAt">,
  | "kind"
  | "importance"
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
    Pick<IssueRecord, "kind" | "importance" | "featureId" | "status" | "priority" | "importSource" | "importId">
  > & {
    duplicateOf?: string | null;
    assigneeId?: string | null;
    embedding?: number[] | null;
    closeReason?: IssueRecord["closeReason"];
    statusChangedAt?: number | null;
    eventsKey?: string | null;
    crashKey?: string | null;
    crash?: IssueRecord["crash"];
    attachments?: IssueRecord["attachments"];
    receiptEmailSentAt?: number | null;
    resolutionEmailSentAt?: number | null;
  };

function toIssue({
  status,
  priority,
  closeReason,
  statusChangedAt,
  duplicateOf,
  assigneeId,
  embedding,
  importSource,
  importId,
  receiptEmailSentAt,
  resolutionEmailSentAt,
  ...row
}: IssueDoc): IssueRecord {
  return {
    ...row,
    duplicateOf: duplicateOf ?? null,
    assigneeId: assigneeId ?? null,
    embedding: embedding ?? null,
    importSource: importSource ?? null,
    importId: importId ?? null,
    createdAt: new Date(row.createdAt),
    kind: row.kind ?? "bug",
    importance: row.importance ?? null,
    featureId: row.featureId ?? null,
    eventsKey: row.eventsKey ?? null,
    crashKey: row.crashKey ?? null,
    crash: row.crash ?? null,
    attachments: row.attachments ?? null,
    status: status ?? "open",
    priority: priority ?? "none",
    closeReason: closeReason ?? null,
    statusChangedAt: statusChangedAt == null ? null : new Date(statusChangedAt),
    receiptEmailSentAt: receiptEmailSentAt == null ? null : new Date(receiptEmailSentAt),
    resolutionEmailSentAt: resolutionEmailSentAt == null ? null : new Date(resolutionEmailSentAt),
  };
}

function toProjectTag(row: Stamped<ProjectTagRecord, "createdAt">): ProjectTagRecord {
  return { ...row, createdAt: new Date(row.createdAt) };
}

function toIssueComment(
  row: Stamped<
    Omit<IssueCommentRecord, "visibility" | "guestName" | "guestEmail">,
    "createdAt" | "updatedAt" | "resolvedAt"
  > & {
    visibility?: IssueCommentRecord["visibility"];
    guestName?: string | null;
    guestEmail?: string | null;
  },
): IssueCommentRecord {
  return {
    ...row,
    visibility: row.visibility ?? "internal",
    guestName: row.guestName ?? null,
    guestEmail: row.guestEmail ?? null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
    resolvedAt: row.resolvedAt == null ? null : new Date(row.resolvedAt),
  };
}

function toIssueEvent(row: Stamped<IssueEventRecord, "createdAt">): IssueEventRecord {
  return { ...row, createdAt: new Date(row.createdAt) };
}

function toTriageRule(row: Stamped<TriageRuleRecord, "createdAt" | "updatedAt">): TriageRuleRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function toFeature(
  row: Omit<Stamped<FeatureRecord, "createdAt" | "updatedAt">, "isPublic"> & {
    isPublic?: boolean;
    voteCount?: number;
    commentCount?: number;
  },
): FeatureRecord {
  const { voteCount, commentCount, ...rest } = row;
  void voteCount;
  void commentCount;
  return {
    ...rest,
    isPublic: rest.isPublic ?? false,
    createdAt: new Date(rest.createdAt),
    updatedAt: new Date(rest.updatedAt),
  };
}

function toFeatureVote(
  row: Omit<Stamped<FeatureVoteRecord, "createdAt" | "shippedEmailSentAt">, "shippedEmailSentAt"> & {
    shippedEmailSentAt?: number | null;
  },
): FeatureVoteRecord {
  return {
    ...row,
    shippedEmailSentAt: row.shippedEmailSentAt == null ? null : new Date(row.shippedEmailSentAt),
    createdAt: new Date(row.createdAt),
  };
}

function toFeatureComment(row: Stamped<FeatureCommentRecord, "createdAt" | "updatedAt">): FeatureCommentRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function rethrowPortalSlugConflict(err: unknown): void {
  const data = (err as { data?: { code?: unknown; slug?: unknown } } | null)?.data;
  if (data?.code === "portal_slug_taken" && typeof data.slug === "string") {
    throw new PortalSlugConflictError(data.slug, { cause: err });
  }
}

// Connections from before Azure DevOps have no auth, status or credentials:
// they are GitHub App installs, active, with nothing stored.
type ConnectionDoc = Stamped<Omit<ConnectionRecord, "teamId" | "auth" | "status" | "credentials">, "createdAt"> &
  Partial<Pick<ConnectionRecord, "auth" | "status">> & {
    teamId?: string;
    ownerId?: string;
    credentials?: string | null;
  };

function toConnection(row: ConnectionDoc): ConnectionRecord {
  return {
    id: row.id,
    teamId: teamOf(row),
    provider: row.provider,
    externalId: row.externalId,
    label: row.label,
    auth: row.auth ?? "app",
    status: row.status ?? "active",
    credentials: row.credentials ? asSealedCredentials(row.credentials) : null,
    createdAt: new Date(row.createdAt),
  };
}

type DestinationDoc = Stamped<
  Omit<DestinationRecord, "provider" | "config" | "failureStreak" | "autoPaused" | "failureAlertAt">,
  "createdAt" | "updatedAt"
> & {
  provider: DestinationRecord["provider"];
  config: DestinationRecord["config"];
  // Absent on destinations from before them.
  failureStreak?: number;
  autoPaused?: { at: number; failures: number; lastError: string } | null;
  failureAlertAt?: number | null;
};

/** The validators can't tie `config` to `provider`; `saveDestination`, the
 *  only writer, is typed so they match. */
function toDestination(row: DestinationDoc): DestinationRecord {
  const { autoPaused, failureAlertAt, ...rest } = row;
  return {
    ...rest,
    failureStreak: row.failureStreak ?? 0,
    autoPaused: autoPaused ? { ...autoPaused, at: new Date(autoPaused.at) } : null,
    failureAlertAt: failureAlertAt == null ? null : new Date(failureAlertAt),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  } as DestinationRecord;
}

type DeliveryDoc = Stamped<Omit<DeliveryRecord, "nextAttemptAt" | "autoAttempts">, "createdAt" | "updatedAt"> & {
  // Absent on deliveries from before the retry schedule.
  nextAttemptAt?: number | null;
  autoAttempts?: number;
};

function toDelivery(row: DeliveryDoc): DeliveryRecord {
  return {
    ...row,
    nextAttemptAt: date(row.nextAttemptAt ?? null),
    autoAttempts: row.autoAttempts ?? 0,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function toSubscription(
  row: Stamped<SubscriptionRecord, "createdAt" | "updatedAt" | "currentPeriodEnd" | "lastEventAt">,
): SubscriptionRecord {
  return {
    ...row,
    currentPeriodEnd: row.currentPeriodEnd === null ? null : new Date(row.currentPeriodEnd),
    lastEventAt: row.lastEventAt === null ? null : new Date(row.lastEventAt),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function toTrial(row: Stamped<TrialRecord, "startedAt" | "endsAt">): TrialRecord {
  return {
    ...row,
    startedAt: new Date(row.startedAt),
    endsAt: new Date(row.endsAt),
  };
}

const millis = (date: Date | null) => (date === null ? null : date.getTime());
const date = (time: number | null) => (time === null ? null : new Date(time));

function toReviewLink(
  row: Stamped<ReviewLinkRecord, "createdAt" | "expiresAt" | "revokedAt" | "lastUsedAt">,
): ReviewLinkRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    expiresAt: date(row.expiresAt),
    revokedAt: date(row.revokedAt),
    lastUsedAt: date(row.lastUsedAt),
  };
}

function toIssueShare(
  row: Stamped<Omit<IssueShareRecord, "allowGuestComments">, "createdAt" | "expiresAt" | "revokedAt"> & {
    allowGuestComments?: boolean;
  },
): IssueShareRecord {
  return {
    ...row,
    allowGuestComments: row.allowGuestComments ?? false,
    createdAt: new Date(row.createdAt),
    expiresAt: date(row.expiresAt),
    revokedAt: date(row.revokedAt),
  };
}

function toSavedView(
  row: Stamped<Omit<SavedViewRecord, "filters">, "createdAt" | "updatedAt"> & { filters: unknown },
): SavedViewRecord {
  return {
    ...row,
    filters: (row.filters ?? {}) as SavedViewRecord["filters"],
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function toApiToken(row: Stamped<ApiTokenRecord, "createdAt" | "lastUsedAt" | "expiresAt">): ApiTokenRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    lastUsedAt: date(row.lastUsedAt),
    expiresAt: date(row.expiresAt),
  };
}

function toDeviceGrant(row: Stamped<DeviceGrantRecord, "createdAt" | "expiresAt" | "lastPolledAt">): DeviceGrantRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    expiresAt: new Date(row.expiresAt),
    lastPolledAt: date(row.lastPolledAt),
  };
}

function toWaitlistSignup(row: Stamped<WaitlistSignupRecord, "createdAt">): WaitlistSignupRecord {
  return { ...row, createdAt: new Date(row.createdAt) };
}

/** Record converters, also used by the test harness to read whole tables. */
export const fromConvex = {
  connection: toConnection,
  destination: toDestination,
  waitlistSignup: toWaitlistSignup,
};
