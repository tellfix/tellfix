import type { IssueAssignee } from "@tellfix/shared";
import type { Context } from "hono";

import type {
  IssueCursor,
  IssueExportRecord,
  IssueFilter,
  ProjectRecord,
  ProjectTagRecord,
  Store,
} from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { CSV_BOM, CSV_HEADERS, formatCsvRow, issueToCsvRow } from "./csv.ts";
import { priorityRank } from "./issue-search.ts";

/** Reports read, and sent, at a time. */
const BATCH_SIZE = 100;

type Batches = AsyncGenerator<IssueExportRecord[], void, undefined>;

/** The reports the filter matches, in the list's order, a batch at a time. */
export async function* exportMatching(
  store: Store,
  projectId: string,
  filter: IssueFilter & { sort?: "newest" | "priority" },
): Batches {
  const byPriority = filter.sort === "priority";
  // A report whose priority drops while this reads comes round again.
  const sent = new Set<string>();
  let after: IssueCursor | undefined;
  for (;;) {
    const page = await store.issues.listExportRows(projectId, {
      ...filter,
      limit: BATCH_SIZE,
      ...(after && { after }),
    });
    const last = page.at(-1);
    if (!last) return;
    yield byPriority ? page.filter((row) => !sent.has(row.id)) : page;
    if (page.length < BATCH_SIZE) return;
    if (byPriority) for (const row of page) sent.add(row.id);
    after = {
      createdAt: last.createdAt,
      id: last.id,
      ...(byPriority && { priorityRank: priorityRank(last.priority) }),
    };
  }
}

/** These reports, in this order, leaving out any that isn't the project's or
 *  that its plan's history hides. */
export async function* exportById(
  store: Store,
  projectId: string,
  ids: readonly string[],
  since: number | undefined,
): Batches {
  const wanted = [...new Set(ids)];
  for (let i = 0; i < wanted.length; i += BATCH_SIZE) {
    const batch = wanted.slice(i, i + BATCH_SIZE);
    const found = new Map((await store.issues.getExportRowsByIds(batch)).map((row) => [row.id, row]));
    yield batch.flatMap((id) => {
      const row = found.get(id);
      return row && row.projectId === projectId && (since === undefined || row.createdAt.getTime() >= since)
        ? [row]
        : [];
    });
  }
}

/** Turns batches of a project's reports into CSV rows. */
async function* toCsv(c: Context<AppEnv>, project: ProjectRecord, batches: Batches): AsyncGenerator<string> {
  const { store, options } = c.get("deps");
  const people = new Map<string, IssueAssignee | undefined>();
  const know = (id: string, user: { email: string; name?: string | null } | null | undefined) =>
    people.set(id, user ? { id, email: user.email, ...(user.name && { name: user.name }) } : undefined);
  for (const member of (await store.teams?.members(project.teamId)) ?? []) know(member.userId, member);

  let head = `${CSV_BOM}${formatCsvRow(CSV_HEADERS)}`;
  for await (const rows of batches) {
    if (rows.length === 0) continue;
    // someone who has left the team since
    const strangers = new Set(rows.flatMap((r) => (r.assigneeId && !people.has(r.assigneeId) ? [r.assigneeId] : [])));
    const [tags] = await Promise.all([
      store.collaboration?.tagsForIssues(rows.map((r) => r.id)) ?? new Map<string, ProjectTagRecord[]>(),
      ...[...strangers].map(async (id) => know(id, await store.auth?.adapter().getUser?.(id))),
    ]);
    yield head +
      rows
        .map((row) =>
          issueToCsvRow(row, {
            projectName: project.name,
            reportUrl: `${options.dashboardOrigin}/projects/${encodeURIComponent(project.id)}/issues/${encodeURIComponent(row.id)}`,
            assignee: row.assigneeId ? people.get(row.assigneeId) : undefined,
            tags: tags.get(row.id),
          }),
        )
        .join("");
    head = "";
  }
}

/**
 * The file, read from the store only as fast as it is downloaded, and no
 * further once the download is given up. The first rows are read before this
 * returns, so a store that is down is an error, not half a file. Returns null
 * when no rows match.
 */
export async function streamExport(
  c: Context<AppEnv>,
  project: ProjectRecord,
  batches: Batches,
): Promise<ReadableStream<Uint8Array> | null> {
  const encoder = new TextEncoder();
  const csv = toCsv(c, project, batches);
  let next: IteratorResult<string> | null = await csv.next();
  if (next.done) return null;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = next ?? (await csv.next());
        next = null;
        if (chunk.done) controller.close();
        else controller.enqueue(encoder.encode(chunk.value));
      },
      async cancel() {
        await csv.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}
