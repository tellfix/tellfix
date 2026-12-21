import type { IssueAssignee } from "@tellfix/shared";

import type { IssueRecord, ProjectTagRecord } from "../store/types.ts";
import { issueTitle } from "./serialize.ts";

/** UTF-8 Byte Order Mark so Excel opens UTF-8 CSV files without mojibake. */
export const CSV_BOM = "\uFEFF";

/** Column headers for `GET /api/projects/:id/issues/export.csv`. */
export const CSV_HEADERS = [
  "id",
  "title",
  "text",
  "status",
  "priority",
  "kind",
  "assignee",
  "tags",
  "reporter_name",
  "reporter_email",
  "url",
  "platform",
  "user_agent",
  "viewport",
  "console_error_count",
  "screenshot_url",
  "created_at",
  "status_changed_at",
] as const;

/** Leading characters that spreadsheet apps interpret as formulas or commands. */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/** Characters that require RFC 4180 double-quote wrapping. */
const NEEDS_QUOTING = /[,"\r\n]/;

/**
 * Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, tab, CR) by
 * prefixing with a single quote, then escapes per RFC 4180.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const raw = String(value);
  const safe = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (!NEEDS_QUOTING.test(safe)) return safe;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Formats a single RFC 4180 CSV row terminated with CRLF. */
export function formatCsvRow(cells: readonly (string | number | null | undefined)[]): string {
  return `${cells.map(escapeCsvCell).join(",")}\r\n`;
}

/** Sanitizes a project name and date into a safe ASCII filename for Content-Disposition. */
export function sanitizeCsvFilename(projectName: string, now: Date = new Date()): string {
  const slug = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const date = now.toISOString().slice(0, 10);
  return `${slug || "project"}-issues-${date}.csv`;
}

export interface CsvRowContext {
  assignee?: IssueAssignee;
  tags?: readonly ProjectTagRecord[];
  screenshotUrl?: string;
}

/** Maps a full `IssueRecord` and its resolved relations into the 18 CSV columns. */
export function issueToCsvRow(row: IssueRecord, ctx: CsvRowContext = {}): string {
  const { metadata } = row;
  const assignee = ctx.assignee ? (ctx.assignee.name ?? ctx.assignee.email) : "";
  const tags = ctx.tags?.map((t) => t.name).join(", ") ?? "";
  const viewport = metadata.viewport ? `${metadata.viewport.width}x${metadata.viewport.height}` : "";
  const consoleErrorCount = metadata.consoleErrors?.length ?? 0;

  return formatCsvRow([
    row.id,
    issueTitle(row),
    row.text ?? "",
    row.status,
    row.priority,
    row.kind,
    assignee,
    tags,
    metadata.identity?.name ?? "",
    metadata.identity?.email ?? "",
    metadata.url ?? "",
    metadata.platform ?? "web",
    metadata.userAgent ?? "",
    viewport,
    consoleErrorCount,
    ctx.screenshotUrl ?? "",
    row.createdAt.toISOString(),
    row.statusChangedAt?.toISOString() ?? "",
  ]);
}
