import type { IntegrationProvider } from "@tellfix/shared";

import { computeAnalyticsFromRows, resolveAnalyticsWindow, type AnalyticsIssueRow } from "../lib/analytics.ts";
import { cursorPriorityRank, issueFilter, noStatusCounts, priorityRank } from "../lib/issue-search.ts";
import { transcriptTitleFrom } from "../lib/serialize.ts";
import { PortalSlugConflictError } from "./portal-slug.ts";
import { TagConflictError } from "./tag-conflict.ts";
import type {
  CommentSyncRecord,
  FeatureCommentRecord,
  FeatureRecord,
  FeatureRecipientRecord,
  FeatureRequestRecord,
  FeatureVoteRecord,
  IdempotencyKey,
  IssueCommentRecord,
  IssueCursor,
  IssueExportRecord,
  IssueFilter,
  IssuePage,
  IssueRecord,
  IssueShareRecord,
  IssueSummaryRecord,
  ProjectRecord,
  ProjectTagRecord,
  SavedViewRecord,
  SimilarityCandidate,
  Store,
} from "./types.ts";

function toIssueExportRecord(i: IssueRecord): IssueExportRecord {
  return {
    id: i.id,
    projectId: i.projectId,
    createdAt: new Date(i.createdAt),
    status: i.status,
    priority: i.priority,
    statusChangedAt: i.statusChangedAt ? new Date(i.statusChangedAt) : null,
    assigneeId: i.assigneeId,
    kind: i.kind,
    text: i.text,
    crash: i.crash ? structuredClone(i.crash) : null,
    consoleErrorCount: Array.isArray(i.metadata.consoleErrors) ? i.metadata.consoleErrors.length : 0,
    metadata: {
      url: i.metadata.url,
      title: i.metadata.title,
      ...(i.metadata.platform !== undefined && { platform: i.metadata.platform }),
      ...(i.metadata.identity !== undefined && { identity: structuredClone(i.metadata.identity) }),
      ...(i.metadata.app !== undefined && { app: structuredClone(i.metadata.app) }),
      ...(i.metadata.userAgent !== undefined && { userAgent: i.metadata.userAgent }),
      ...(i.metadata.viewport !== undefined && { viewport: structuredClone(i.metadata.viewport) }),
    },
  };
}

/**
 * A store of only the core, kept in memory: the reference for what the core
 * means, and a backend with no database at all (reports are gone on restart).
 * Passes the core of `describeStoreConformance()`. Records go in and out as
 * copies, so a caller changing one changes nothing stored.
 */
export function createMemoryStore(): Store {
  // Newest first, as the lists return them.
  const projects: ProjectRecord[] = [];
  const issues: IssueRecord[] = [];
  const shares: IssueShareRecord[] = [];
  const projectTags: ProjectTagRecord[] = [];
  const issueTagLinks: Array<{ issueId: string; tagId: string; createdAt: Date }> = [];
  const issueComments: IssueCommentRecord[] = [];
  const issueCommentLinks: Array<{
    commentId: string | null;
    issueId: string;
    provider: IntegrationProvider;
    destinationId: string;
    externalCommentId: string;
    createdAt: Date;
  }> = [];
  const issueCommentSyncs: CommentSyncRecord[] = [];
  const savedViews: SavedViewRecord[] = [];
  const features: FeatureRecord[] = [];
  const featureVotes: FeatureVoteRecord[] = [];
  const featureComments: FeatureCommentRecord[] = [];
  // Idempotency keys: "<projectId> <key>" to the issue and when it was used.
  const keys = new Map<string, { issueId: string; at: Date }>();
  // Unsubscribed reporter emails: "<projectId> <lowercased-email>".
  const unsubscribes = new Set<string>();
  const unsubKey = (projectId: string, email: string) => `${projectId} ${email.trim().toLowerCase()}`;
  const keyOf = (projectId: string, key: string) => `${projectId} ${key}`;
  const earlier = (projectId: string, once: IdempotencyKey) => {
    const used = keys.get(keyOf(projectId, once.key));
    return used && used.at >= once.since && issues.some((i) => i.id === used.issueId) ? used.issueId : null;
  };
  function memoryFilter(filter?: IssueFilter) {
    const matches = issueFilter(filter);
    return (row: IssueRecord) =>
      (filter?.since === undefined || row.createdAt.getTime() >= filter.since) && matches(row);
  }
  // the project's issues that match the filter, as counted
  const matchingIssues = (projectId: string, filter?: IssueFilter) => {
    if (filter?.filter === "failed_delivery") return [];
    const matches = memoryFilter(filter);
    return issues.filter((i) => {
      if (i.projectId !== projectId || !matches(i)) return false;
      if (filter?.tagId !== undefined && !issueTagLinks.some((l) => l.issueId === i.id && l.tagId === filter.tagId)) {
        return false;
      }
      if (
        filter?.unresolved &&
        !issueComments.some((c) => c.issueId === i.id && c.parentCommentId === null && c.resolvedAt === null)
      ) {
        return false;
      }
      return true;
    });
  };
  const pageIssues = (projectId: string, { limit, sort, after, ...filter }: IssueFilter & IssuePage = {}) => {
    const matched = matchingIssues(projectId, filter);
    const ordered = sort === "priority" ? [...matched].sort(priorityFirst) : matched;
    const paged = after
      ? ordered.filter((i) => (sort === "priority" ? priorityFirst(after, i) < 0 : newerFirst(after, i) < 0))
      : ordered;
    return paged.slice(0, limit);
  };

  return {
    projects: {
      async listForTeams(teamIds, sinceByTeam) {
        return projects
          .filter((p) => teamIds.includes(p.teamId))
          .map((p) => {
            const own = matchingIssues(p.id, { since: sinceByTeam?.get(p.teamId) });
            return {
              ...copyProject(p),
              issueCount: own.length,
              featureRequestCount: own.filter((i) => i.kind === "feature").length,
            };
          });
      },
      async create(input) {
        // The key is how ingest finds the project, so it names one only.
        if (projects.some((p) => p.key === input.key)) throw new Error("project key already in use");
        const normalizedSlug = input.portalSlug ? input.portalSlug.trim().toLowerCase() : null;
        if (normalizedSlug && projects.some((p) => p.portalSlug === normalizedSlug)) {
          throw new PortalSlugConflictError(normalizedSlug);
        }
        const row: ProjectRecord = {
          ...input,
          allowedOrigins: [...input.allowedOrigins],
          allowedApps: [...(input.allowedApps ?? [])],
          widgetTargeting: input.widgetTargeting ? structuredClone(input.widgetTargeting) : null,
          sentryOrg: null,
          aiKey: null,
          emailCapture: input.emailCapture ?? "off",
          nameCapture: input.nameCapture ?? false,
          widgetFormFields: input.widgetFormFields ? structuredClone(input.widgetFormFields) : [],
          widgetLocale: "en",
          widgetCopy: {},
          widgetColor: null,
          widgetLauncherStyle: "circle",
          widgetLauncherLabel: null,
          widgetLogoKey: null,
          sendReceiptEmail: input.sendReceiptEmail ?? false,
          sendResolutionEmail: input.sendResolutionEmail ?? false,
          replyToEmail: input.replyToEmail ?? null,
          showFixedNotice: input.showFixedNotice ?? false,
          resolutionMessage: input.resolutionMessage ?? null,
          teamAlertEmails: [...(input.teamAlertEmails ?? [])],
          portalEnabled: input.portalEnabled ?? false,
          portalSlug: normalizedSlug,
          portalShowDeclined: input.portalShowDeclined ?? false,
          portalAllowSubmissions: input.portalAllowSubmissions ?? false,
          portalAllowComments: input.portalAllowComments ?? false,
          id: crypto.randomUUID(),
          createdAt: new Date(),
        };
        projects.unshift(row);
        return copyProject(row);
      },
      async get(id) {
        return maybe(
          projects.find((p) => p.id === id),
          copyProject,
        );
      },
      async getByKey(key) {
        return maybe(
          projects.find((p) => p.key === key),
          copyProject,
        );
      },
      async getByPortalSlug(slug) {
        const normalized = slug.trim().toLowerCase();
        if (!normalized) return null;
        return maybe(
          projects.find((p) => p.portalSlug === normalized),
          copyProject,
        );
      },
      async update(id, patch) {
        const row = projects.find((p) => p.id === id);
        if (!row) return null;
        const normalizedSlug =
          patch.portalSlug === undefined ? undefined : patch.portalSlug ? patch.portalSlug.trim().toLowerCase() : null;
        if (normalizedSlug && projects.some((p) => p.id !== id && p.portalSlug === normalizedSlug)) {
          throw new PortalSlugConflictError(normalizedSlug);
        }
        if (patch.name !== undefined) row.name = patch.name;
        if (patch.allowedOrigins !== undefined) row.allowedOrigins = [...patch.allowedOrigins];
        if (patch.allowedApps !== undefined) row.allowedApps = [...patch.allowedApps];
        if (patch.widgetTargeting !== undefined) {
          row.widgetTargeting = patch.widgetTargeting ? structuredClone(patch.widgetTargeting) : null;
        }
        if (patch.sentryOrg !== undefined) row.sentryOrg = patch.sentryOrg;
        if (patch.aiKey !== undefined) row.aiKey = patch.aiKey;
        if (patch.emailCapture !== undefined) row.emailCapture = patch.emailCapture;
        if (patch.widgetBrand !== undefined) row.widgetBrand = patch.widgetBrand;
        if (patch.widgetLocale !== undefined) row.widgetLocale = patch.widgetLocale;
        if (patch.widgetCopy !== undefined) row.widgetCopy = { ...patch.widgetCopy };
        if (patch.widgetColor !== undefined) row.widgetColor = patch.widgetColor;
        if (patch.widgetLauncherStyle !== undefined) row.widgetLauncherStyle = patch.widgetLauncherStyle;
        if (patch.widgetLauncherLabel !== undefined) row.widgetLauncherLabel = patch.widgetLauncherLabel;
        if (patch.widgetLogoKey !== undefined) row.widgetLogoKey = patch.widgetLogoKey;
        if (patch.nameCapture !== undefined) row.nameCapture = patch.nameCapture;
        if (patch.widgetFormFields !== undefined) row.widgetFormFields = structuredClone(patch.widgetFormFields);
        if (patch.sendReceiptEmail !== undefined) row.sendReceiptEmail = patch.sendReceiptEmail;
        if (patch.sendResolutionEmail !== undefined) row.sendResolutionEmail = patch.sendResolutionEmail;
        if (patch.replyToEmail !== undefined) row.replyToEmail = patch.replyToEmail;
        if (patch.showFixedNotice !== undefined) row.showFixedNotice = patch.showFixedNotice;
        if (patch.resolutionMessage !== undefined) row.resolutionMessage = patch.resolutionMessage;
        if (patch.teamAlertEmails !== undefined) row.teamAlertEmails = [...patch.teamAlertEmails];
        if (patch.portalEnabled !== undefined) row.portalEnabled = patch.portalEnabled;
        if (normalizedSlug !== undefined) row.portalSlug = normalizedSlug;
        if (patch.portalShowDeclined !== undefined) row.portalShowDeclined = patch.portalShowDeclined;
        if (patch.portalAllowSubmissions !== undefined) row.portalAllowSubmissions = patch.portalAllowSubmissions;
        if (patch.portalAllowComments !== undefined) row.portalAllowComments = patch.portalAllowComments;
        return copyProject(row);
      },
      async isEmailUnsubscribed(projectId, email) {
        return unsubscribes.has(unsubKey(projectId, email));
      },
      async listUnsubscribedEmails(projectId, emails) {
        const result = new Set<string>();
        for (const email of emails) {
          const normalized = email.trim().toLowerCase();
          if (unsubscribes.has(unsubKey(projectId, normalized))) result.add(normalized);
        }
        return result;
      },
      async unsubscribeEmail(projectId, email) {
        unsubscribes.add(unsubKey(projectId, email));
      },
      async recordInstallSignal(id, signal) {
        const row = projects.find((p) => p.id === id);
        if (!row) return;
        if (signal.outcome === "ok") {
          row.installOkOrigin = signal.origin;
          row.installOkAt = new Date(signal.seenAt);
        } else {
          row.installBlockedOrigin = signal.origin;
          row.installBlockedAt = new Date(signal.seenAt);
        }
      },
      async delete(id) {
        const deletedIssueIds = new Set(issues.filter((i) => i.projectId === id).map((i) => i.id));
        const deletedTagIds = new Set(projectTags.filter((t) => t.projectId === id).map((t) => t.id));
        remove(projects, (p) => p.id === id);
        remove(issues, (i) => i.projectId === id);
        remove(projectTags, (t) => t.projectId === id);
        remove(issueTagLinks, (l) => deletedIssueIds.has(l.issueId) || deletedTagIds.has(l.tagId));
        const deletedCommentIds = new Set(issueComments.filter((c) => deletedIssueIds.has(c.issueId)).map((c) => c.id));
        remove(issueComments, (c) => deletedIssueIds.has(c.issueId));
        remove(issueCommentLinks, (l) => deletedIssueIds.has(l.issueId));
        remove(issueCommentSyncs, (s) => deletedCommentIds.has(s.commentId));
        remove(savedViews, (v) => v.projectId === id);
        remove(shares, (s) => deletedIssueIds.has(s.issueId));
        remove(featureVotes, (v) => v.projectId === id);
        remove(featureComments, (c) => c.projectId === id);
        remove(features, (f) => f.projectId === id);
        for (const k of keys.keys()) if (k.startsWith(`${id} `)) keys.delete(k);
        for (const k of unsubscribes) if (k.startsWith(`${id} `)) unsubscribes.delete(k);
      },
    },

    issues: {
      async listForProject(projectId, opts = {}) {
        return pageIssues(projectId, opts).map(copyIssue);
      },
      async listSummariesForProject(projectId, opts = {}) {
        return pageIssues(projectId, opts).map(
          (i): IssueSummaryRecord => ({
            id: i.id,
            projectId: i.projectId,
            createdAt: new Date(i.createdAt),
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
            crash: i.crash ? structuredClone(i.crash) : null,
            consoleErrorCount: i.metadata.consoleErrors.length,
            metadata: {
              url: i.metadata.url,
              title: i.metadata.title,
              ...(i.metadata.platform !== undefined && { platform: i.metadata.platform }),
              ...(i.metadata.identity !== undefined && { identity: structuredClone(i.metadata.identity) }),
              ...(i.metadata.fields !== undefined && { fields: structuredClone(i.metadata.fields) }),
              ...(i.metadata.app !== undefined && { app: structuredClone(i.metadata.app) }),
              ...(i.metadata.device !== undefined && { device: structuredClone(i.metadata.device) }),
              ...(i.metadata.forAgent === true && { forAgent: true }),
            },
          }),
        );
      },
      async listExportRows(projectId, opts = {}) {
        return pageIssues(projectId, opts).map(toIssueExportRecord);
      },
      async listFeatureRequests(projectId, { featureId, since, limit, after }) {
        return pageIssues(projectId, { featureId, since, limit, after }).map(
          (i): FeatureRequestRecord => ({
            id: i.id,
            createdAt: new Date(i.createdAt),
            importance: i.importance,
            text: i.text,
            audioTranscript: i.audioTranscript,
            videoTranscript: i.videoTranscript,
            hasAudio: i.audioKey !== null,
            metadata: {
              ...(i.metadata.identity !== undefined && { identity: structuredClone(i.metadata.identity) }),
              ...(i.metadata.fields !== undefined && { fields: structuredClone(i.metadata.fields) }),
            },
          }),
        );
      },
      async listFeatureRecipients(projectId, featureId) {
        const recipients: FeatureRecipientRecord[] = [];
        for (const issue of pageIssues(projectId, { featureId })) {
          const email = issue.metadata.identity?.email;
          if (typeof email === "string") {
            recipients.push({ id: issue.id, email });
          }
        }
        return recipients;
      },
      async listSimilarityCandidates(projectId, { status, kind, limit, since } = {}) {
        const matches = memoryFilter({ status, kind, since });
        return issues
          .filter((i) => i.projectId === projectId && i.duplicateOf === null && matches(i))
          .slice(0, limit)
          .map(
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
                consoleErrors: [...i.metadata.consoleErrors],
              },
              embedding: i.embedding ? [...i.embedding] : null,
            }),
          );
      },
      async countByStatus(projectId, filter) {
        const counts = noStatusCounts();
        for (const row of matchingIssues(projectId, filter)) counts[row.status] += 1;
        return counts;
      },
      async getAnalytics(projectId, query) {
        const window = resolveAnalyticsWindow(query.range, query.now ?? new Date(), query.since);
        const minMs = Math.min(window.previousStart.getTime(), window.windowStart.getTime());
        const maxMs = window.windowEnd.getTime();
        const tagIdsByIssue = new Map<string, string[]>();
        for (const link of issueTagLinks) {
          let list = tagIdsByIssue.get(link.issueId);
          if (!list) {
            list = [];
            tagIdsByIssue.set(link.issueId, list);
          }
          list.push(link.tagId);
        }
        const rows: AnalyticsIssueRow[] = [];
        for (const issue of issues) {
          if (issue.projectId !== projectId) continue;
          const createdAt = issue.createdAt.getTime();
          if (createdAt < minMs || createdAt > maxMs) continue;
          if (query.kind !== undefined && issue.kind !== query.kind) continue;
          rows.push({
            id: issue.id,
            createdAt,
            status: issue.status,
            priority: issue.priority,
            kind: issue.kind,
            statusChangedAt: issue.statusChangedAt ? issue.statusChangedAt.getTime() : null,
            assigneeId: issue.assigneeId,
            url: issue.metadata.url,
            platform: issue.metadata.platform ?? null,
            source: issue.metadata.source ?? null,
            tagIds: tagIdsByIssue.get(issue.id) ?? [],
          });
        }
        const tags = projectTags
          .filter((t) => t.projectId === projectId)
          .map((t) => ({ id: t.id, name: t.name, slug: t.slug }));
        return computeAnalyticsFromRows(rows, tags, window, query.kind ?? null);
      },
      async countForProject(projectId, filter) {
        return matchingIssues(projectId, filter).length;
      },
      async mergedCounts(projectId, ids, since) {
        const counts = new Map<string, number>();
        if (ids.length === 0) return counts;
        const wanted = new Set(ids);
        for (const row of issues) {
          if (
            (since === undefined || row.createdAt.getTime() >= since) &&
            row.projectId === projectId &&
            row.duplicateOf &&
            wanted.has(row.duplicateOf)
          ) {
            counts.set(row.duplicateOf, (counts.get(row.duplicateOf) ?? 0) + 1);
          }
        }
        return counts;
      },
      async get(id) {
        return maybe(
          issues.find((i) => i.id === id),
          copyIssue,
        );
      },
      async getMany(ids) {
        if (ids.length === 0) return [];
        const wanted = new Set(ids);
        return issues.filter((i) => wanted.has(i.id)).map(copyIssue);
      },
      async getExportRowsByIds(ids) {
        if (ids.length === 0) return [];
        const wanted = new Set(ids);
        return issues.filter((i) => wanted.has(i.id)).map(toIssueExportRecord);
      },
      async findByIdempotencyKey(projectId, once) {
        return earlier(projectId, once);
      },
      async findImported(projectId, source, importId) {
        return maybe(
          issues.find((i) => i.projectId === projectId && i.importSource === source && i.importId === importId),
          copyIssue,
        );
      },
      async findImportedMany(projectId, refs) {
        if (refs.length === 0) return [];
        const wanted = new Set(refs.map((r) => JSON.stringify([r.source, r.importId])));
        const found: Array<{ source: string; importId: string; id: string }> = [];
        for (const i of issues) {
          if (i.projectId !== projectId || i.importSource === null || i.importId === null) continue;
          if (wanted.has(JSON.stringify([i.importSource, i.importId]))) {
            found.push({ source: i.importSource, importId: i.importId, id: i.id });
          }
        }
        return found;
      },
      async create({ createdAt, status, priority, closeReason, assigneeId, importSource, importId, ...input }, once) {
        if (!projects.some((p) => p.id === input.projectId)) throw new Error(`no project ${input.projectId}`);
        if (issues.some((i) => i.id === input.id)) throw new Error(`issue ${input.id} already exists`);
        if (
          importSource != null &&
          issues.some(
            (i) => i.projectId === input.projectId && i.importSource === importSource && i.importId === importId,
          )
        ) {
          throw new Error(`issue ${importSource}:${importId} already imported`);
        }
        if (once) {
          const existing = earlier(input.projectId, once);
          if (existing) return existing;
          keys.set(keyOf(input.projectId, once.key), { issueId: input.id, at: new Date() });
        }
        const row: IssueRecord = {
          eventsKey: null,
          crashKey: null,
          crash: null,
          attachments: null,
          ...structuredClone(input),
          createdAt: createdAt ?? new Date(),
          status: status ?? "new",
          priority: priority ?? "none",
          closeReason: closeReason ?? null,
          importSource: importSource ?? null,
          importId: importId ?? null,
          statusChangedAt: null,
          duplicateOf: null,
          assigneeId: assigneeId ?? null,
          embedding: null,
          featureId: null,
          audioTranscript: null,
          videoTranscript: null,
          receiptEmailSentAt: null,
          resolutionEmailSentAt: null,
        };
        // Kept newest first, wherever an imported createdAt puts it; the id
        // settles a tie, as in every store.
        const at = issues.findIndex((i) => newerFirst(row, i) < 0);
        issues.splice(at === -1 ? issues.length : at, 0, row);
        return row.id;
      },
      async setTranscript(id, kind, outcome) {
        const row = issues.find((i) => i.id === id);
        if (!row) return;
        const text = outcome.status === "done" ? outcome.text : undefined;
        if (kind === "audio") {
          row.audioTranscriptStatus = outcome.status;
          if (text !== undefined) row.audioTranscript = text;
        } else {
          row.videoTranscriptStatus = outcome.status;
          if (text !== undefined) row.videoTranscript = text;
        }
      },
      async setCropKey(id, cropKey) {
        const row = issues.find((i) => i.id === id);
        if (!row) return false;
        row.cropKey = cropKey;
        return true;
      },
      async claimResolutionEmail(ids, at) {
        const wanted = new Set(ids);
        const rows = issues.filter((issue) => wanted.has(issue.id));
        if (rows.length === 0 || rows.length !== wanted.size || rows.some((row) => row.resolutionEmailSentAt))
          return false;
        for (const row of rows) row.resolutionEmailSentAt = new Date(at);
        return true;
      },
      async releaseResolutionEmail(ids, at) {
        const wanted = new Set(ids);
        for (const row of issues) {
          if (wanted.has(row.id) && row.resolutionEmailSentAt?.getTime() === at.getTime())
            row.resolutionEmailSentAt = null;
        }
      },
      async markEmailSent(id, kind, at) {
        const row = issues.find((i) => i.id === id);
        if (!row) return;
        if (kind === "receipt") row.receiptEmailSentAt = new Date(at);
        else row.resolutionEmailSentAt = new Date(at);
      },
    },

    shares: {
      async create(input, now) {
        if (!issues.some((i) => i.id === input.issueId)) throw new Error(`no issue ${input.issueId}`);
        if (shares.some((s) => s.tokenHash === input.tokenHash)) throw new Error("share token hash already in use");
        for (const existing of shares) {
          if (existing.issueId === input.issueId && existing.revokedAt === null) {
            existing.revokedAt = new Date(now);
          }
        }
        const row: IssueShareRecord = {
          ...input,
          allowGuestComments: input.allowGuestComments ?? false,
          id: crypto.randomUUID(),
          createdAt: new Date(now),
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          revokedAt: null,
        };
        shares.unshift(row);
        return copyShare(row);
      },
      async getForIssue(issueId) {
        return maybe(
          shares.find((s) => s.issueId === issueId && s.revokedAt === null),
          copyShare,
        );
      },
      async findByTokenHash(tokenHash) {
        return maybe(
          shares.find((s) => s.tokenHash === tokenHash),
          copyShare,
        );
      },
      async resolveByTokenHash(tokenHash) {
        const share = shares.find((s) => s.tokenHash === tokenHash);
        if (!share) return null;
        const issue = issues.find((i) => i.id === share.issueId);
        if (!issue) return null;
        const project = projects.find((p) => p.id === issue.projectId);
        if (!project) return null;
        return {
          share: copyShare(share),
          issue: copyIssue(issue),
          project: copyProject(project),
          owners: [],
        };
      },
      async updateForIssue(issueId, patch) {
        const row = shares.find((s) => s.issueId === issueId && s.revokedAt === null);
        if (!row) return null;
        if (patch.includeReporter !== undefined) row.includeReporter = patch.includeReporter;
        if (patch.allowGuestComments !== undefined) row.allowGuestComments = patch.allowGuestComments;
        if (patch.expiresAt !== undefined) row.expiresAt = patch.expiresAt ? new Date(patch.expiresAt) : null;
        return copyShare(row);
      },
      async revokeForIssue(issueId, at) {
        const row = shares.find((s) => s.issueId === issueId && s.revokedAt === null);
        if (!row) return null;
        row.revokedAt = new Date(at);
        return copyShare(row);
      },
    },

    collaboration: {
      async listTags(projectId) {
        return projectTags
          .filter((t) => t.projectId === projectId)
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          .map(copyTag);
      },
      async createTag(input) {
        if (projectTags.some((t) => t.projectId === input.projectId && t.slug === input.slug)) {
          throw new TagConflictError(input.slug);
        }
        const row: ProjectTagRecord = { ...input, id: crypto.randomUUID(), createdAt: new Date() };
        projectTags.push(row);
        return copyTag(row);
      },
      async updateTag(projectId, tagId, patch) {
        const row = projectTags.find((t) => t.id === tagId && t.projectId === projectId);
        if (!row) return null;
        if (
          patch.slug !== undefined &&
          patch.slug !== row.slug &&
          projectTags.some((t) => t.projectId === projectId && t.slug === patch.slug && t.id !== tagId)
        ) {
          throw new TagConflictError(patch.slug);
        }
        if (patch.name !== undefined) row.name = patch.name;
        if (patch.slug !== undefined) row.slug = patch.slug;
        if (patch.description !== undefined) row.description = patch.description;
        return copyTag(row);
      },
      async deleteTag(projectId, tagId) {
        const idx = projectTags.findIndex((t) => t.id === tagId && t.projectId === projectId);
        if (idx === -1) return false;
        projectTags.splice(idx, 1);
        remove(issueTagLinks, (l) => l.tagId === tagId);
        return true;
      },
      async tagsForIssues(issueIds) {
        const map = new Map<string, ProjectTagRecord[]>();
        const wanted = new Set(issueIds);
        for (const link of issueTagLinks) {
          if (!wanted.has(link.issueId)) continue;
          const tag = projectTags.find((t) => t.id === link.tagId);
          if (!tag) continue;
          const list = map.get(link.issueId);
          if (list) list.push(copyTag(tag));
          else map.set(link.issueId, [copyTag(tag)]);
        }
        for (const list of map.values()) {
          list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        }
        return map;
      },
      async setIssueTags(issueId, tagIds) {
        const unique = [...new Set(tagIds)];
        remove(issueTagLinks, (l) => l.issueId === issueId);
        const now = new Date();
        for (const tagId of unique) {
          if (projectTags.some((t) => t.id === tagId)) {
            issueTagLinks.push({ issueId, tagId, createdAt: now });
          }
        }
        return unique
          .map((id) => projectTags.find((t) => t.id === id))
          .filter((t): t is ProjectTagRecord => t !== undefined)
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          .map(copyTag);
      },
      async bulkSetIssueTags(issueIds, tagIds) {
        const uniqueIssues = [...new Set(issueIds)];
        if (uniqueIssues.length === 0) return;
        const uniqueTags = [...new Set(tagIds)].filter((tagId) => projectTags.some((t) => t.id === tagId));
        const issueSet = new Set(uniqueIssues);
        remove(issueTagLinks, (l) => issueSet.has(l.issueId));
        const now = new Date();
        for (const issueId of uniqueIssues) {
          for (const tagId of uniqueTags) {
            issueTagLinks.push({ issueId, tagId, createdAt: now });
          }
        }
      },
      async bulkUpdateIssueTags(issueIds, { addTagIds = [], removeTagIds = [] }) {
        const toRemove = new Set(removeTagIds);
        const now = new Date();
        for (const issueId of new Set(issueIds)) {
          if (toRemove.size > 0) {
            remove(issueTagLinks, (l) => l.issueId === issueId && toRemove.has(l.tagId));
          }
          for (const tagId of new Set(addTagIds)) {
            if (
              projectTags.some((t) => t.id === tagId) &&
              !issueTagLinks.some((l) => l.issueId === issueId && l.tagId === tagId)
            ) {
              issueTagLinks.push({ issueId, tagId, createdAt: now });
            }
          }
        }
      },
      async listComments(issueId, opts) {
        return issueComments
          .filter((c) => c.issueId === issueId && (!opts?.visibility || c.visibility === opts.visibility))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
          .map(copyComment);
      },
      async getComment(id) {
        return maybe(
          issueComments.find((c) => c.id === id),
          copyComment,
        );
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
        let effectiveVisibility = visibility;
        if (parentCommentId !== null) {
          const parent = issueComments.find((c) => c.id === parentCommentId);
          if (!parent || parent.issueId !== issueId) throw new Error("Parent comment not found");
          if (parent.parentCommentId !== null) throw new Error("Replies cannot be nested more than one level");
          effectiveVisibility = parent.visibility;
        }
        const now = new Date();
        const row: IssueCommentRecord = {
          id: crypto.randomUUID(),
          issueId,
          authorId,
          guestName,
          guestEmail,
          parentCommentId,
          visibility: effectiveVisibility,
          body,
          mentionedUserIds: [...new Set(mentionedUserIds)],
          resolvedAt: null,
          resolvedBy: null,
          externalProvider: null,
          externalDestinationId: null,
          externalCommentId: null,
          externalAuthorName: null,
          createdAt: now,
          updatedAt: now,
        };
        issueComments.push(row);
        return copyComment(row);
      },
      async createSyncedComment({ issueId, body, provider, destinationId, externalCommentId, externalAuthorName }) {
        if (
          issueCommentLinks.some(
            (l) =>
              l.provider === provider && l.destinationId === destinationId && l.externalCommentId === externalCommentId,
          )
        ) {
          return null;
        }
        const now = new Date();
        const row: IssueCommentRecord = {
          id: crypto.randomUUID(),
          issueId,
          authorId: null,
          guestName: null,
          guestEmail: null,
          parentCommentId: null,
          visibility: "internal",
          body,
          mentionedUserIds: [],
          resolvedAt: null,
          resolvedBy: null,
          externalProvider: provider,
          externalDestinationId: destinationId,
          externalCommentId,
          externalAuthorName,
          createdAt: now,
          updatedAt: now,
        };
        issueComments.push(row);
        issueCommentLinks.push({
          commentId: row.id,
          issueId,
          provider,
          destinationId,
          externalCommentId,
          createdAt: now,
        });
        return copyComment(row);
      },
      async recordExternalCommentLink({ commentId, provider, destinationId, externalCommentId }) {
        if (
          issueCommentLinks.some(
            (l) =>
              l.provider === provider && l.destinationId === destinationId && l.externalCommentId === externalCommentId,
          )
        ) {
          return false;
        }
        const issueId = issueComments.find((c) => c.id === commentId)?.issueId ?? "";
        issueCommentLinks.push({
          commentId,
          issueId,
          provider,
          destinationId,
          externalCommentId,
          createdAt: new Date(),
        });
        return true;
      },
      async hasExternalComment(provider, destinationId, externalCommentId) {
        return issueCommentLinks.some(
          (l) =>
            l.provider === provider && l.destinationId === destinationId && l.externalCommentId === externalCommentId,
        );
      },
      async claimCommentSync({ commentId, destinationId, provider, staleBefore }) {
        const linked = issueCommentLinks.some((l) => l.commentId === commentId && l.destinationId === destinationId);
        const existing = issueCommentSyncs.find((s) => s.commentId === commentId && s.destinationId === destinationId);
        const updatedAt = new Date();
        if (linked) {
          const synced = { status: "synced" as const, error: null, errorCode: null, updatedAt };
          if (existing) Object.assign(existing, synced);
          else issueCommentSyncs.push({ commentId, destinationId, provider, attempts: 1, ...synced });
          return false;
        }
        const pending = { status: "pending" as const, error: null, errorCode: null, updatedAt };
        if (!existing) {
          issueCommentSyncs.push({ commentId, destinationId, provider, attempts: 1, ...pending });
          return true;
        }
        if (existing.status === "synced") return false;
        if (existing.status === "pending" && existing.updatedAt >= staleBefore) return false;
        Object.assign(existing, pending, { attempts: existing.attempts + 1 });
        return true;
      },
      async finishCommentSync({ commentId, destinationId, status, error, errorCode = null }) {
        const existing = issueCommentSyncs.find((s) => s.commentId === commentId && s.destinationId === destinationId);
        if (existing) Object.assign(existing, { status, error, errorCode, updatedAt: new Date() });
      },
      async listCommentSyncs(commentIds) {
        const wanted = new Set(commentIds);
        const out = new Map<string, CommentSyncRecord[]>();
        for (const row of issueCommentSyncs) {
          if (!wanted.has(row.commentId)) continue;
          const list = out.get(row.commentId) ?? [];
          list.push({ ...row, updatedAt: new Date(row.updatedAt) });
          out.set(row.commentId, list);
        }
        for (const list of out.values()) {
          list.sort((a, b) => a.destinationId.localeCompare(b.destinationId));
        }
        return out;
      },
      async updateComment(id, body, mentionedUserIds) {
        const row = issueComments.find((c) => c.id === id);
        if (!row) return null;
        row.body = body;
        row.mentionedUserIds = [...new Set(mentionedUserIds)];
        row.updatedAt = new Date();
        return copyComment(row);
      },
      async deleteComment(id) {
        const idx = issueComments.findIndex((c) => c.id === id);
        if (idx === -1) return false;
        issueComments.splice(idx, 1);
        const removedIds = new Set([id]);
        for (const c of issueComments) {
          if (c.parentCommentId === id) removedIds.add(c.id);
        }
        remove(issueComments, (c) => c.parentCommentId === id);
        // Preserve tombstones so webhook redeliveries never recreate deleted comments.
        for (const l of issueCommentLinks) {
          if (l.commentId !== null && removedIds.has(l.commentId)) l.commentId = null;
        }
        remove(issueCommentSyncs, (s) => removedIds.has(s.commentId));
        return true;
      },
      async setCommentResolved(id, resolved, actorId) {
        const row = issueComments.find((c) => c.id === id);
        if (!row) return null;
        if (row.parentCommentId !== null) throw new Error("Only root comment threads can be resolved");
        row.resolvedAt = resolved ? new Date() : null;
        row.resolvedBy = resolved ? actorId : null;
        return copyComment(row);
      },
      async unresolvedThreadCounts(issueIds) {
        const map = new Map<string, number>();
        const wanted = new Set(issueIds);
        for (const c of issueComments) {
          if (wanted.has(c.issueId) && c.parentCommentId === null && c.resolvedAt === null) {
            map.set(c.issueId, (map.get(c.issueId) ?? 0) + 1);
          }
        }
        return map;
      },
      async listSavedViews({ projectId, userId, teamIds }) {
        const allowedTeams = new Set(teamIds ?? []);
        return savedViews
          .filter((v) => {
            if (v.projectId !== projectId) return false;
            if (projectId !== null) {
              return v.visibility === "team" || (v.visibility === "personal" && v.createdBy === userId);
            }
            if (v.visibility === "personal") return v.createdBy === userId;
            return v.teamId !== null && allowedTeams.has(v.teamId);
          })
          .sort(
            (a, b) =>
              Number(b.pinned) - Number(a.pinned) ||
              a.name.localeCompare(b.name) ||
              a.createdAt.getTime() - b.createdAt.getTime() ||
              a.id.localeCompare(b.id),
          )
          .map(copySavedView);
      },
      async getSavedView(id) {
        const row = savedViews.find((v) => v.id === id);
        return row ? copySavedView(row) : null;
      },
      async countSavedViews({ projectId, userId, teamId }) {
        return savedViews.filter((v) => {
          if (v.projectId !== projectId) return false;
          if (projectId !== null) {
            return v.visibility === "team" || (v.visibility === "personal" && v.createdBy === userId);
          }
          if (v.visibility === "personal") return v.createdBy === userId;
          return teamId !== null && v.teamId === teamId;
        }).length;
      },
      async createSavedView(input) {
        const now = new Date();
        const row: SavedViewRecord = {
          ...input,
          filters: structuredClone(input.filters),
          id: crypto.randomUUID(),
          createdAt: now,
          updatedAt: now,
        };
        savedViews.push(row);
        return copySavedView(row);
      },
      async updateSavedView(id, patch) {
        const row = savedViews.find((v) => v.id === id);
        if (!row) return null;
        if (patch.name !== undefined) row.name = patch.name;
        if (patch.visibility !== undefined) row.visibility = patch.visibility;
        if (patch.teamId !== undefined) row.teamId = patch.teamId;
        if (patch.pinned !== undefined) row.pinned = patch.pinned;
        if (patch.filters !== undefined) row.filters = structuredClone(patch.filters);
        row.updatedAt = new Date();
        return copySavedView(row);
      },
      async deleteSavedView(id) {
        const idx = savedViews.findIndex((v) => v.id === id);
        if (idx === -1) return false;
        savedViews.splice(idx, 1);
        return true;
      },
    },

    features: {
      async listForProject(projectId, since) {
        return features
          .filter((f) => f.projectId === projectId)
          .map((f) => ({
            ...copyFeature(f),
            requestCount: matchingIssues(projectId, { featureId: f.id, since }).length,
            voteCount: featureVotes.filter((v) => v.featureId === f.id).length,
          }));
      },
      async listPublicForProject(projectId, voterHash, since) {
        return features
          .filter((f) => f.projectId === projectId && f.isPublic)
          .map((f) => {
            const votes = featureVotes.filter((v) => v.featureId === f.id);
            return {
              ...copyFeature(f),
              requestCount: matchingIssues(projectId, { featureId: f.id, since }).length,
              voteCount: votes.length,
              commentCount: featureComments.filter((c) => c.featureId === f.id).length,
              voted: Boolean(voterHash && votes.some((v) => v.voterHash === voterHash)),
            };
          });
      },
      async get(id) {
        return maybe(
          features.find((f) => f.id === id),
          copyFeature,
        );
      },
      async countVotes(featureId) {
        return featureVotes.filter((v) => v.featureId === featureId).length;
      },
      async hasVoted(featureId, voterHash) {
        return featureVotes.some((v) => v.featureId === featureId && v.voterHash === voterHash);
      },
      async toggleVote({ featureId, projectId, voterHash, voterEmail, action = "toggle" }) {
        if (!features.some((f) => f.id === featureId)) return null;
        const email = voterEmail?.trim().toLowerCase() || null;
        const mine = featureVotes.find((v) => v.featureId === featureId && v.voterHash === voterHash);
        const voted = action === "vote" || (action === "toggle" && !mine);
        if (mine && !voted) {
          remove(featureVotes, (v) => v === mine);
        } else if (mine) {
          mine.voterEmail ??= email;
        } else if (voted) {
          featureVotes.push({
            id: crypto.randomUUID(),
            featureId,
            projectId,
            voterHash,
            voterEmail: email,
            shippedEmailSentAt: null,
            createdAt: new Date(),
          });
        }
        return { voted, voteCount: featureVotes.filter((v) => v.featureId === featureId).length };
      },
      async listEmailVotes(featureId) {
        // pushed as they come, so already oldest first
        return featureVotes.filter((v) => v.featureId === featureId && v.voterEmail !== null).map(copyFeatureVote);
      },
      async claimVoteShippedEmail(ids, at) {
        const uniqueIds = [...new Set(ids)];
        if (uniqueIds.length === 0) return false;
        const rows: FeatureVoteRecord[] = [];
        for (const id of uniqueIds) {
          const row = featureVotes.find((v) => v.id === id);
          if (!row || row.shippedEmailSentAt !== null) return false;
          rows.push(row);
        }
        for (const row of rows) row.shippedEmailSentAt = new Date(at);
        return true;
      },
      async releaseVoteShippedEmail(ids, at) {
        for (const id of new Set(ids)) {
          const row = featureVotes.find((v) => v.id === id);
          if (row && row.shippedEmailSentAt?.getTime() === at.getTime()) {
            row.shippedEmailSentAt = null;
          }
        }
      },
      async create(input) {
        const now = new Date();
        const row: FeatureRecord = {
          id: crypto.randomUUID(),
          projectId: input.projectId,
          title: input.title,
          description: input.description,
          status: input.status ?? "under_review",
          isPublic: input.isPublic ?? false,
          createdAt: now,
          updatedAt: now,
        };
        features.unshift(row);
        return copyFeature(row);
      },
      async update(id, patch) {
        const row = features.find((f) => f.id === id);
        if (!row) return null;
        if (patch.title !== undefined) row.title = patch.title;
        if (patch.description !== undefined) row.description = patch.description;
        if (patch.status !== undefined) row.status = patch.status;
        if (patch.isPublic !== undefined) row.isPublic = patch.isPublic;
        row.updatedAt = new Date();
        return copyFeature(row);
      },
      async delete(id) {
        remove(features, (f) => f.id === id);
        remove(featureVotes, (v) => v.featureId === id);
        remove(featureComments, (c) => c.featureId === id);
        for (const issue of issues) {
          if (issue.featureId === id) issue.featureId = null;
        }
      },
      async merge(fromId, intoId) {
        const into = features.find((f) => f.id === intoId);
        if (!into || !features.some((f) => f.id === fromId)) return;
        for (const issue of issues) {
          if (issue.featureId === fromId) issue.featureId = intoId;
        }
        const voters = new Set(featureVotes.filter((v) => v.featureId === intoId).map((v) => v.voterHash));
        remove(featureVotes, (v) => v.featureId === fromId && voters.has(v.voterHash));
        for (const vote of featureVotes) if (vote.featureId === fromId) vote.featureId = intoId;
        for (const comment of featureComments) if (comment.featureId === fromId) comment.featureId = intoId;
        remove(features, (f) => f.id === fromId);
        into.updatedAt = new Date();
      },
      async attach(issueId, featureId) {
        if (featureId !== null && !features.some((f) => f.id === featureId)) {
          throw new Error("feature not found");
        }
        const issue = issues.find((i) => i.id === issueId);
        if (issue) issue.featureId = featureId;
      },
      async attachMany(issueIds, featureId) {
        if (issueIds.length === 0) return;
        if (featureId !== null && !features.some((f) => f.id === featureId)) {
          throw new Error("feature not found");
        }
        const wanted = new Set(issueIds);
        for (const issue of issues) {
          if (wanted.has(issue.id)) issue.featureId = featureId;
        }
      },
      async listComments(featureId) {
        return featureComments
          .filter((c) => c.featureId === featureId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map(copyFeatureComment);
      },
      async getComment(id) {
        return maybe(
          featureComments.find((c) => c.id === id),
          copyFeatureComment,
        );
      },
      async createComment(input) {
        const now = new Date();
        const row: FeatureCommentRecord = {
          id: crypto.randomUUID(),
          featureId: input.featureId,
          projectId: input.projectId,
          authorId: input.authorId,
          guestName: input.guestName ?? null,
          guestEmail: input.guestEmail ?? null,
          parentCommentId: input.parentCommentId,
          body: input.body,
          createdAt: now,
          updatedAt: now,
        };
        featureComments.push(row);
        return copyFeatureComment(row);
      },
      async deleteComment(id) {
        const idx = featureComments.findIndex((c) => c.id === id);
        if (idx === -1) return false;
        featureComments.splice(idx, 1);
        remove(featureComments, (c) => c.parentCommentId === id);
        return true;
      },
    },
  };
}

/** Negative when `a` comes before `b` in a project's list: newest first,
 *  then the higher id. */
function newerFirst(a: IssueCursor, b: IssueCursor): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Negative when `a` comes before `b` in priority order: urgent..none, then newest, then higher id. */
function priorityFirst(a: IssueCursor, b: IssueCursor): number {
  const rankA = a.priority !== undefined ? priorityRank(a.priority) : cursorPriorityRank(a);
  const rankB = b.priority !== undefined ? priorityRank(b.priority) : cursorPriorityRank(b);
  return rankA - rankB || newerFirst(a, b);
}

function maybe<T>(row: T | undefined, copy: (row: T) => T): T | null {
  return row === undefined ? null : copy(row);
}

function copyProject(row: ProjectRecord): ProjectRecord {
  return {
    ...row,
    allowedOrigins: [...row.allowedOrigins],
    allowedApps: [...row.allowedApps],
    widgetTargeting: row.widgetTargeting ? structuredClone(row.widgetTargeting) : null,
    teamAlertEmails: [...row.teamAlertEmails],
    ...(row.widgetFormFields !== undefined && { widgetFormFields: structuredClone(row.widgetFormFields) }),
    ...(row.widgetCopy !== undefined && { widgetCopy: { ...row.widgetCopy } }),
  };
}

function copyIssue(row: IssueRecord): IssueRecord {
  return structuredClone(row);
}

function copyShare(row: IssueShareRecord): IssueShareRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    expiresAt: row.expiresAt ? new Date(row.expiresAt) : null,
    revokedAt: row.revokedAt ? new Date(row.revokedAt) : null,
  };
}

function copyTag(row: ProjectTagRecord): ProjectTagRecord {
  return { ...row, createdAt: new Date(row.createdAt) };
}

function copyComment(row: IssueCommentRecord): IssueCommentRecord {
  return {
    ...row,
    mentionedUserIds: [...row.mentionedUserIds],
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt) : null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function copySavedView(row: SavedViewRecord): SavedViewRecord {
  return {
    ...row,
    filters: structuredClone(row.filters),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function copyFeature(row: FeatureRecord): FeatureRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function copyFeatureVote(row: FeatureVoteRecord): FeatureVoteRecord {
  return {
    ...row,
    shippedEmailSentAt: row.shippedEmailSentAt ? new Date(row.shippedEmailSentAt) : null,
    createdAt: new Date(row.createdAt),
  };
}

function copyFeatureComment(row: FeatureCommentRecord): FeatureCommentRecord {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function remove<T>(rows: T[], match: (row: T) => boolean): void {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row !== undefined && match(row)) rows.splice(i, 1);
  }
}
