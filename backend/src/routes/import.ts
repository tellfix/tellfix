import type { CapturedMetadata, ImportItem, ImportOutcome, ImportResult, ReportField } from "@tellfix/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { deliverIssue } from "../integrations/dispatch.ts";
import { projectAccess } from "../lib/access.ts";
import { runInBackground } from "../runtime/background.ts";
import { triageError } from "../store/issue-triage.ts";
import type { NewIssue, Store } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// Reports brought over from another tool (BugHerd, Marker.io, a tracker's
// export), into one project: `POST /api/projects/:id/issues/import`. What the
// CLI's `issue import` and the MCP server's `import_issues` send.
//
// Idempotent on (source, original id): an item already imported is skipped,
// so a batch sent twice, or an export imported again with new rows, adds each
// report once. Each item stands alone: one that is wrong fails with its
// reason and the rest still go in.
//
// The files of the original (its screenshot, attachments) stay where they are
// and come along as links. Fetching them here would have the server request
// any address a caller names.

/** The most items one request takes. */
const IMPORT_BATCH_MAX = 100;
/** Max concurrent issue creates per import request so a full batch doesn't
 *  exhaust database connection pools or hit mutation concurrency limits. */
const IMPORT_CREATE_CONCURRENCY = 10;
/** The most bytes one request may send: room for a full batch of long items,
 *  so a body that is mostly not reports is refused before it is read in full. */
export const IMPORT_BODY_MAX = 15 * 1024 * 1024;
/** The most details of its own an item brings (`fields`). */
const FIELDS_MAX = 50;

/** A link a person will open from the dashboard: only the web's. */
const webUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  }, "must be an http(s) link");

/** Blank means not given: exports leave columns empty. */
const blankless = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema.optional());

const itemSchema = z
  .object({
    source: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, "must be a short name like bugherd or markerio"),
    originalId: z.string().trim().min(1).max(200),
    title: blankless(z.string().trim().max(500)),
    text: blankless(z.string().trim().max(20_000)),
    kind: blankless(z.enum(["bug", "feature"])),
    status: blankless(z.enum(["new", "open", "in_progress", "resolved", "closed"])),
    closeReason: blankless(z.enum(["wont_fix", "duplicate", "not_reproducible", "spam"])),
    priority: blankless(z.enum(["none", "low", "medium", "high", "urgent"])),
    pageUrl: blankless(webUrl),
    reporterName: blankless(z.string().trim().max(200)),
    reporterEmail: blankless(z.string().trim().max(320)),
    createdAt: blankless(z.iso.datetime({ offset: true }).or(z.iso.date())),
    screenshotUrl: blankless(webUrl),
    attachmentUrls: z.array(webUrl).max(20).optional(),
    sourceUrl: blankless(webUrl),
    userAgent: blankless(z.string().trim().max(1000)),
    fields: z
      .array(z.object({ label: z.string().trim().min(1).max(100), value: z.string().trim().max(2000) }))
      .max(FIELDS_MAX)
      .optional(),
  })
  .refine((item) => item.title !== undefined || item.text !== undefined, {
    message: "needs a title or a text",
    path: ["text"],
  });

type ParsedItem = z.infer<typeof itemSchema>;

const bodySchema = z.object({
  // Read one by one below, so one bad item doesn't fail the rest.
  items: z.array(z.unknown()).min(1).max(IMPORT_BATCH_MAX),
  deliver: z.boolean().optional(),
});

/** What the report says: the title, then the text, without saying it twice. */
function reportText({ title, text }: ParsedItem): string {
  if (!title) return text ?? "";
  if (!text || text === title || text.startsWith(`${title}\n`)) return text ?? title;
  return `${title}\n\n${text}`;
}

/** The context the widget would have captured, from what the original kept.
 *  What it never knew (the viewport, the console) is left empty. */
function importedMetadata(item: ParsedItem): CapturedMetadata {
  const links: ReportField[] = [
    ...(item.sourceUrl ? [{ label: `In ${item.source}`, value: item.sourceUrl, type: "url" as const }] : []),
    ...(item.screenshotUrl ? [{ label: "Screenshot", value: item.screenshotUrl, type: "url" as const }] : []),
    ...(item.attachmentUrls ?? []).map((value, i, all) => ({
      label: all.length > 1 ? `Attachment ${i + 1}` : "Attachment",
      value,
      type: "url" as const,
    })),
  ];
  const fields = [...links, ...(item.fields ?? []).filter((field) => field.value !== "")];
  const identity = {
    ...(item.reporterName && { name: item.reporterName }),
    ...(item.reporterEmail && { email: item.reporterEmail }),
  };
  return {
    url: item.pageUrl ?? "",
    title: "",
    viewport: { width: 0, height: 0 },
    devicePixelRatio: 1,
    userAgent: item.userAgent ?? "",
    language: "",
    timezone: "",
    consoleErrors: [],
    ...(Object.keys(identity).length > 0 && { identity }),
    ...(fields.length > 0 && { fields }),
  };
}

/** Why an item can't go in, from zod's account of it. */
function why(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ");
}

/** Normalized key for deduplicating (source, originalId) pairs within a batch. */
function importKey(source: string, importId: string): string {
  return JSON.stringify([source, importId]);
}

/** The report with this (source, id) already in the project, if any. */
async function existing(store: Store, projectId: string, item: ParsedItem): Promise<string | null> {
  return (await store.issues.findImported(projectId, item.source, item.originalId))?.id ?? null;
}

interface ValidEntry {
  index: number;
  item: ParsedItem;
  status: NonNullable<NewIssue["status"]>;
}

/** Validates one raw item; returns either a failed outcome or a parsed entry. */
function validateItem(
  raw: unknown,
  index: number,
): { ok: true; entry: ValidEntry } | { ok: false; outcome: ImportOutcome } {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) {
    const named = typeof raw === "object" && raw !== null ? (raw as Partial<ImportItem>) : {};
    return {
      ok: false,
      outcome: {
        index,
        ...(typeof named.source === "string" && { source: named.source }),
        ...(typeof named.originalId === "string" && { originalId: named.originalId }),
        status: "failed",
        error: why(parsed.error),
      },
    };
  }
  const item = parsed.data;
  const status = item.status ?? (item.closeReason ? "closed" : "new");
  const refused = triageError(
    { id: "", status: "new", priority: "none", closeReason: null },
    {
      status,
      ...(item.closeReason && { closeReason: item.closeReason }),
    },
  );
  if (refused) {
    return {
      ok: false,
      outcome: { index, source: item.source, originalId: item.originalId, status: "failed", error: refused },
    };
  }
  return { ok: true, entry: { index, item, status } };
}

/** Creates one validated item (falling back to findImported on a concurrent
 *  insert race); never throws. */
async function createEntry(
  store: Store,
  projectId: string,
  { index, item, status }: ValidEntry,
): Promise<ImportOutcome> {
  const named = { index, source: item.source, originalId: item.originalId };
  try {
    const id = crypto.randomUUID();
    const issue: NewIssue = {
      id,
      projectId,
      kind: item.kind ?? "bug",
      importance: null,
      text: reportText(item),
      screenshotKey: null,
      cropKey: null,
      videoKey: null,
      videoMime: null,
      videoTranscriptStatus: null,
      sessionKey: null,
      audioKey: null,
      audioMime: null,
      audioTranscriptStatus: null,
      region: null,
      metadata: importedMetadata(item),
      status,
      priority: item.priority ?? "none",
      closeReason: item.closeReason ?? null,
      importSource: item.source,
      importId: item.originalId,
      ...(item.createdAt && { createdAt: new Date(item.createdAt) }),
    };
    try {
      await store.issues.create(issue);
    } catch (error) {
      // Another import of the same item got there first: the store refused
      // the second copy, and this one is a skip like any other.
      const raced = await existing(store, projectId, item);
      if (raced) return { ...named, status: "skipped", id: raced };
      throw error;
    }
    return { ...named, status: "created", id };
  } catch (error) {
    console.error(`[import] ${item.source}:${item.originalId} failed:`, error);
    return { ...named, status: "failed", error: "Could not save this report; try again" };
  }
}

/** Imports all occurrences of one (source, originalId) key in batch order.
 *  Once one occurrence succeeds (or hits a concurrent race), any later in-batch
 *  duplicates are skipped with its stored id. If an occurrence fails with a
 *  transient storage error, later duplicates still run instead of being skipped
 *  without an id. */
async function importGroup(
  store: Store,
  projectId: string,
  group: readonly ValidEntry[],
  results: ImportOutcome[],
): Promise<void> {
  let storedId: string | null = null;
  for (const entry of group) {
    if (storedId !== null) {
      results[entry.index] = {
        index: entry.index,
        source: entry.item.source,
        originalId: entry.item.originalId,
        status: "skipped",
        id: storedId,
      };
      continue;
    }
    const outcome = await createEntry(store, projectId, entry);
    results[entry.index] = outcome;
    if (outcome.status === "created" || outcome.status === "skipped") {
      storedId = outcome.id;
    }
  }
}

interface ValidGroup {
  source: string;
  importId: string;
  entries: ValidEntry[];
}

/** Looks up existing imported items in one batch, skips those already present,
 *  and creates the remaining groups with bounded concurrency. */
async function importValidatedGroups(
  store: Store,
  projectId: string,
  groups: Map<string, ValidGroup>,
  results: ImportOutcome[],
): Promise<void> {
  if (groups.size === 0) return;

  const refs = [...groups.values()].map(({ source, importId }) => ({ source, importId }));
  let matches: Array<{ source: string; importId: string; id: string }>;
  try {
    matches = await store.issues.findImportedMany(projectId, refs);
  } catch (error) {
    console.error("[import] lookup failed:", error);
    for (const { entries } of groups.values()) {
      for (const entry of entries) {
        results[entry.index] = {
          index: entry.index,
          source: entry.item.source,
          originalId: entry.item.originalId,
          status: "failed",
          error: "Could not save this report; try again",
        };
      }
    }
    return;
  }

  const existingByKey = new Map(matches.map((m) => [importKey(m.source, m.importId), m.id]));
  const toCreate: ValidEntry[][] = [];
  for (const [key, { entries }] of groups) {
    const already = existingByKey.get(key);
    if (already !== undefined) {
      for (const entry of entries) {
        results[entry.index] = {
          index: entry.index,
          source: entry.item.source,
          originalId: entry.item.originalId,
          status: "skipped",
          id: already,
        };
      }
    } else {
      toCreate.push(entries);
    }
  }

  let next = 0;
  const workerCount = Math.min(IMPORT_CREATE_CONCURRENCY, toCreate.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (next < toCreate.length) {
        const group = toCreate[next++];
        if (!group) break;
        await importGroup(store, projectId, group, results);
      }
    }),
  );
}

export const importRoute = new Hono<AppEnv>().post(
  "/:id/issues/import",
  bodyLimit({
    maxSize: IMPORT_BODY_MAX,
    onError: (c) =>
      c.json(
        { error: `Send at most ${IMPORT_BODY_MAX / 1024 / 1024} MB at once: split the import into smaller batches` },
        413,
      ),
  }),
  async (c) => {
    // Bulk-creating reports, and maybe filing them all in a tracker, is a team
    // admin's call, as setting the project up is.
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = bodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: `Send { items: [...] } with 1 to ${IMPORT_BATCH_MAX} items`, issues: parsed.error.issues },
        400,
      );
    }
    const deps = c.get("deps");
    const projectId = access.project.id;

    // Pre-allocate results so every outcome stays at its original index.
    const results = Array.from<ImportOutcome>({ length: parsed.data.items.length });
    const groups = new Map<string, ValidGroup>();
    for (const [index, raw] of parsed.data.items.entries()) {
      const checked = validateItem(raw, index);
      if (!checked.ok) {
        results[index] = checked.outcome;
        continue;
      }
      const { source, originalId } = checked.entry.item;
      const key = importKey(source, originalId);
      let group = groups.get(key);
      if (!group) {
        group = { source, importId: originalId, entries: [] };
        groups.set(key, group);
      }
      group.entries.push(checked.entry);
    }

    await importValidatedGroups(deps.store, projectId, groups, results);

    const created = results.flatMap((r) => (r.status === "created" ? [r.id] : []));
    if (parsed.data.deliver && deps.store.integrations && created.length > 0) {
      // One after another, so a tracker isn't sent a hundred at once.
      runInBackground(
        c,
        (async () => {
          for (const id of created) await deliverIssue(deps, id);
        })().catch((err: unknown) => console.error("[import] delivery failed:", err)),
      );
    }

    const result: ImportResult = {
      created: created.length,
      skipped: results.filter((r) => r.status === "skipped").length,
      failed: results.filter((r) => r.status === "failed").length,
      results,
    };
    return c.json(result);
  },
);
