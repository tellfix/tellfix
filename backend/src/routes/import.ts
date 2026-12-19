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
export const IMPORT_BATCH_MAX = 100;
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
export function importedMetadata(item: ParsedItem): CapturedMetadata {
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

/** The report with this (source, id) already in the project, if any. */
async function existing(store: Store, projectId: string, item: ParsedItem): Promise<string | null> {
  return (await store.issues.findImported(projectId, item.source, item.originalId))?.id ?? null;
}

/** Imports one item; never throws. */
async function importOne(store: Store, projectId: string, raw: unknown, index: number): Promise<ImportOutcome> {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) {
    const named = typeof raw === "object" && raw !== null ? (raw as Partial<ImportItem>) : {};
    return {
      index,
      ...(typeof named.source === "string" && { source: named.source }),
      ...(typeof named.originalId === "string" && { originalId: named.originalId }),
      status: "failed",
      error: why(parsed.error),
    };
  }
  const item = parsed.data;
  const named = { index, source: item.source, originalId: item.originalId };
  const status = item.status ?? (item.closeReason ? "closed" : "new");
  const refused = triageError(
    { id: "", status: "new", priority: "none", closeReason: null },
    {
      status,
      ...(item.closeReason && { closeReason: item.closeReason }),
    },
  );
  if (refused) return { ...named, status: "failed", error: refused };

  try {
    const already = await existing(store, projectId, item);
    if (already) return { ...named, status: "skipped", id: already };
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

    // One at a time: a later duplicate of an earlier item in the same batch is
    // then found and skipped.
    const results: ImportOutcome[] = [];
    for (const [index, raw] of parsed.data.items.entries()) {
      results.push(await importOne(deps.store, projectId, raw, index));
    }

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
