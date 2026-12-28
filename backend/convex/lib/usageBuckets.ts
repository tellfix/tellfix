import type { Doc } from "../_generated/dataModel";
import type { DatabaseWriter } from "../_generated/server";

export const DAY_MS = 86_400_000;

export type UsageIndex = NonNullable<Doc<"projects">["usageIndex"]>;
export type UsageCursor = { createdAt: number; id: string };

export function utcDayStart(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

export function emptyUsageIndex(): UsageIndex {
  return { cursor: null, cutoff: 0 };
}

export function formatUsageCursor(pos: UsageCursor): string {
  return JSON.stringify({ createdAt: pos.createdAt, id: pos.id });
}

export function parseUsageCursor(cursor: string): UsageCursor {
  return JSON.parse(cursor) as UsageCursor;
}

/** Whether an issue at `(createdAt, id)` is already represented in `usageBuckets`
 *  for a project with `usageIndex`. New projects (`cursor === null`) count every
 *  non-imported issue; projects mid-backfill count issues at or after `cutoff`
 *  plus any issue at or before the backfill cursor. */
export function isCountedByUsageIndex(usageIndex: UsageIndex | undefined, createdAt: number, id: string): boolean {
  if (!usageIndex) return false;
  if (usageIndex.cursor === null) return true;
  if (createdAt >= usageIndex.cutoff) return true;
  const pos = parseUsageCursor(usageIndex.cursor);
  return createdAt < pos.createdAt || (createdAt === pos.createdAt && id <= pos.id);
}

export async function adjustUsageBucketByDay(
  db: DatabaseWriter,
  projectId: string,
  dayStart: number,
  delta: number,
): Promise<void> {
  if (delta === 0) return;
  const existing = await db
    .query("usageBuckets")
    .withIndex("by_project_day", (q) => q.eq("projectId", projectId).eq("dayStart", dayStart))
    .unique();
  if (existing) {
    const next = existing.count + delta;
    if (next <= 0) await db.delete("usageBuckets", existing._id);
    else await db.patch("usageBuckets", existing._id, { count: next });
  } else if (delta > 0) {
    await db.insert("usageBuckets", { projectId, dayStart, count: delta });
  }
}

export async function adjustUsageBucket(
  db: DatabaseWriter,
  projectId: string,
  createdAt: number,
  delta: number,
): Promise<void> {
  await adjustUsageBucketByDay(db, projectId, utcDayStart(createdAt), delta);
}

export async function deleteUsageBuckets(db: DatabaseWriter, projectId: string): Promise<void> {
  const buckets = await db
    .query("usageBuckets")
    .withIndex("by_project_day", (q) => q.eq("projectId", projectId))
    .collect();
  for (const bucket of buckets) await db.delete("usageBuckets", bucket._id);
}
