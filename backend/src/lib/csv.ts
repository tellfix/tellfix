import type { IssueAssignee } from "@tellfix/shared";

import type { IssueExportMetadata, IssueExportRecord, ProjectTagRecord } from "../store/types.ts";
import { issueTitle } from "./serialize.ts";

/** UTF-8 Byte Order Mark so Excel opens UTF-8 CSV files without mojibake. */
export const CSV_BOM = "\uFEFF";

/** Column headers for `GET /api/projects/:id/issues/export.csv`. */
export const CSV_HEADERS = [
  "id",
  "project",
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
  "report_url",
  "created_at",
  "status_changed_at",
] as const;

/** How a cell a spreadsheet app may run as a formula starts: full-width signs
 *  count as the plain ones, and leading spaces may be trimmed. */
const FORMULA_PREFIX = /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/;

/** Characters that require RFC 4180 double-quote wrapping. */
const NEEDS_QUOTING = /[,"\r\n]/;

/**
 * Neutralizes what a spreadsheet would run as a formula by prefixing it with
 * a single quote, then escapes per RFC 4180.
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

/** The download's name, from the project's and the day: in full for a browser
 *  that reads `filename*`, and in ASCII for one that doesn't. */
export function csvDisposition(projectName: string, now: Date = new Date()): string {
  const name = (notAllowed: RegExp) =>
    projectName.normalize("NFC").toLowerCase().split(notAllowed).filter(Boolean).join("-");
  const date = now.toISOString().slice(0, 10);
  const file = (slug: string) => `${[...slug].slice(0, 60).join("") || "project"}-issues-${date}.csv`;
  const ascii = file(name(/[^a-z0-9]+/));
  const full = file(name(/[^\p{L}\p{M}\p{N}]+/u));
  return `attachment; filename="${ascii}"${full === ascii ? "" : `; filename*=UTF-8''${encodeURIComponent(full)}`}`;
}

export interface CsvRowContext {
  projectName: string;
  /** The report's page in the dashboard: unlike a file's own link it doesn't
   *  expire, and it asks who is opening it. */
  reportUrl: string;
  assignee?: IssueAssignee;
  tags?: readonly ProjectTagRecord[];
}

/** Structural input satisfied by both `IssueExportRecord` and `IssueRecord`. */
export type CsvIssueRow = Omit<IssueExportRecord, "consoleErrorCount" | "metadata"> & {
  consoleErrorCount?: number;
  metadata: IssueExportMetadata & { consoleErrors?: readonly string[] };
};

/** Maps an `IssueExportRecord` (or full `IssueRecord`) and its resolved relations into the CSV columns. */
export function issueToCsvRow(row: CsvIssueRow, ctx: CsvRowContext): string {
  const { metadata } = row;
  const assignee = ctx.assignee ? (ctx.assignee.name ?? ctx.assignee.email) : "";
  const tags = ctx.tags?.map((t) => t.name).join(", ") ?? "";
  const viewport = metadata.viewport ? `${metadata.viewport.width}x${metadata.viewport.height}` : "";
  const consoleErrorCount = row.consoleErrorCount ?? metadata.consoleErrors?.length ?? 0;

  return formatCsvRow([
    row.id,
    ctx.projectName,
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
    ctx.reportUrl,
    row.createdAt.toISOString(),
    row.statusChangedAt?.toISOString() ?? "",
  ]);
}
