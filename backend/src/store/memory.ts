import { issueFilter } from "../lib/issue-search.ts";
import type { IdempotencyKey, IssueCursor, IssueRecord, IssueShareRecord, ProjectRecord, Store } from "./types.ts";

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
  // Idempotency keys: "<projectId> <key>" to the issue and when it was used.
  const keys = new Map<string, { issueId: string; at: Date }>();
  const keyOf = (projectId: string, key: string) => `${projectId} ${key}`;
  const earlier = (projectId: string, once: IdempotencyKey) => {
    const used = keys.get(keyOf(projectId, once.key));
    return used && used.at >= once.since && issues.some((i) => i.id === used.issueId) ? used.issueId : null;
  };

  return {
    projects: {
      async listForTeams(teamIds) {
        return projects
          .filter((p) => teamIds.includes(p.teamId))
          .map((p) => {
            const own = issues.filter((i) => i.projectId === p.id);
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
        const row: ProjectRecord = {
          ...input,
          allowedOrigins: [...input.allowedOrigins],
          allowedApps: [...(input.allowedApps ?? [])],
          sentryOrg: null,
          aiKey: null,
          id: crypto.randomUUID(),
          createdAt: new Date(),
        };
        projects.unshift(row);
        return copyProject(row);
      },
      async get(id) {
        return maybe(projects.find((p) => p.id === id), copyProject);
      },
      async getByKey(key) {
        return maybe(
          projects.find((p) => p.key === key),
          copyProject,
        );
      },
      async update(id, patch) {
        const row = projects.find((p) => p.id === id);
        if (!row) return null;
        if (patch.name !== undefined) row.name = patch.name;
        if (patch.allowedOrigins !== undefined) row.allowedOrigins = [...patch.allowedOrigins];
        if (patch.allowedApps !== undefined) row.allowedApps = [...patch.allowedApps];
        if (patch.sentryOrg !== undefined) row.sentryOrg = patch.sentryOrg;
        if (patch.aiKey !== undefined) row.aiKey = patch.aiKey;
        return copyProject(row);
      },
      async delete(id) {
        const removedIssueIds = new Set(issues.filter((i) => i.projectId === id).map((i) => i.id));
        remove(projects, (p) => p.id === id);
        remove(issues, (i) => i.projectId === id);
        remove(shares, (s) => removedIssueIds.has(s.issueId));
        for (const k of keys.keys()) if (k.startsWith(`${id} `)) keys.delete(k);
      },
    },

    issues: {
      async listForProject(projectId, { limit, after, ...filter } = {}) {
        const matches = issueFilter(filter);
        return issues
          .filter((i) => i.projectId === projectId && matches(i) && (!after || newerFirst(after, i) < 0))
          .slice(0, limit)
          .map(copyIssue);
      },
      async countForProject(projectId, filter) {
        const matches = issueFilter(filter);
        return issues.filter((i) => i.projectId === projectId && matches(i)).length;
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
      async findByIdempotencyKey(projectId, once) {
        return earlier(projectId, once);
      },
      async findImported(projectId, source, importId) {
        return maybe(
          issues.find((i) => i.projectId === projectId && i.importSource === source && i.importId === importId),
          copyIssue,
        );
      },
      async create({ createdAt, status, priority, closeReason, importSource, importId, ...input }, once) {
        if (!projects.some((p) => p.id === input.projectId)) throw new Error(`no project ${input.projectId}`);
        if (issues.some((i) => i.id === input.id)) throw new Error(`issue ${input.id} already exists`);
        if (
          importSource != null &&
          issues.some((i) => i.projectId === input.projectId && i.importSource === importSource && i.importId === importId)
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
          ...structuredClone(input),
          createdAt: createdAt ?? new Date(),
          status: status ?? "new",
          priority: priority ?? "none",
          closeReason: closeReason ?? null,
          importSource: importSource ?? null,
          importId: importId ?? null,
          statusChangedAt: null,
          duplicateOf: null,
          embedding: null,
          featureId: null,
          audioTranscript: null,
          videoTranscript: null,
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
          id: crypto.randomUUID(),
          createdAt: new Date(),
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
      async updateForIssue(issueId, patch) {
        const row = shares.find((s) => s.issueId === issueId && s.revokedAt === null);
        if (!row) return null;
        if (patch.includeReporter !== undefined) row.includeReporter = patch.includeReporter;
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
  };
}

/** Negative when `a` comes before `b` in a project's list: newest first,
 *  then the higher id. */
function newerFirst(a: IssueCursor, b: IssueCursor): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

function maybe<T>(row: T | undefined, copy: (row: T) => T): T | null {
  return row === undefined ? null : copy(row);
}

function copyProject(row: ProjectRecord): ProjectRecord {
  return { ...row, allowedOrigins: [...row.allowedOrigins], allowedApps: [...row.allowedApps] };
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

function remove<T>(rows: T[], match: (row: T) => boolean): void {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row !== undefined && match(row)) rows.splice(i, 1);
  }
}
