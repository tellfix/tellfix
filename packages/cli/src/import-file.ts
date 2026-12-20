import type { ImportField, ImportItem, IssueCloseReason, IssueKind, IssuePriority, IssueStatus } from "@tellfix/shared";

// Reading an export from another tool into the items `issue import` sends.
// Pure: text in, items out, so every mapping is tested without a server.
//
// Three shapes are read:
//   - Tellfix's own JSON: `{ "source": "jira", "items": [ImportItem...] }`, or
//     a bare array of items that each name their source.
//   - A CSV export from BugHerd or Marker.io. Columns are matched by name,
//     forgivingly (case, spaces and punctuation don't matter, and each field
//     has several names a tool may use), because both tools let you pick the
//     columns and have renamed them over time. A column we don't map is kept
//     with the report as a detail of its own.
//   - Any other CSV, with `--from csv --source <name>`, matched the same way.

export type ImportFormat = "json" | "bugherd" | "markerio" | "csv";

export const FORMATS: readonly ImportFormat[] = ["json", "bugherd", "markerio", "csv"];

/** One row that can't be sent, and why: 1-based, as a spreadsheet numbers
 *  them, the header being row 1. For JSON, the item's position from 1. */
export interface Problem {
  row: number;
  error: string;
}

export interface ParsedFile {
  format: ImportFormat;
  items: ImportItem[];
  problems: Problem[];
  /** CSV columns kept as details because nothing maps them. */
  unmapped: string[];
}

export class ImportFileError extends Error {
  override name = "ImportFileError";
}

// --- CSV ---

/** The rows of a CSV file (RFC 4180): quoted fields may hold commas, quotes
 *  doubled, and line breaks. A byte-order mark and blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((cell) => cell !== "")) rows.push(row);
    row = [];
  };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      field += ch;
    }
  }
  if (quoted) throw new ImportFileError("The CSV file ends inside a quoted field: is it cut short?");
  if (field !== "" || row.length > 0) endRow();
  return rows;
}

/** A header as it is matched: `Reporter E-mail` is `reporteremail`. */
function key(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

type Target =
  | "id"
  | "title"
  | "text"
  | "kind"
  | "status"
  | "priority"
  | "pageUrl"
  | "reporterName"
  | "reporterEmail"
  | "createdAt"
  | "screenshotUrl"
  | "attachmentUrls"
  | "sourceUrl"
  | "browser"
  | "os";

/** The names a column may have, by what it holds. First match wins, so a
 *  more specific name is listed before a vaguer one. */
const COMMON: Record<Target, readonly string[]> = {
  id: ["id", "taskid", "issueid", "localtaskid", "ticketid", "key", "number", "tasknumber"],
  title: ["title", "summary", "subject", "name", "issuetitle", "tasktitle"],
  text: ["description", "text", "body", "details", "comment", "feedback", "taskdescription", "issuedescription"],
  kind: ["type", "issuetype", "kind", "category", "tasktype"],
  status: ["status", "state", "column", "stage", "taskstatus", "issuestatus"],
  priority: ["priority", "severity", "importance", "prioritylevel"],
  pageUrl: ["pageurl", "url", "websiteurl", "siteurl", "page", "pagelink", "website", "pageaddress"],
  reporterName: [
    "reportername",
    "requestername",
    "requester",
    "reporter",
    "reportedby",
    "createdby",
    "author",
    "submittedby",
    "username",
  ],
  reporterEmail: ["reporteremail", "requesteremail", "email", "authoremail", "useremail", "createdbyemail"],
  createdAt: ["createdat", "created", "datecreated", "createddate", "reportedat", "submittedat", "date", "createdon"],
  screenshotUrl: ["screenshot", "screenshoturl", "screenshotlink", "image", "imageurl"],
  attachmentUrls: ["attachments", "attachment", "attachmenturls", "files", "fileurls"],
  sourceUrl: [
    "issueurl",
    "taskurl",
    "link",
    "permalink",
    "bugherdurl",
    "markerurl",
    "markeriourl",
    "adminurl",
    "viewurl",
  ],
  browser: ["browser", "browsername", "useragent", "browserversion"],
  os: ["os", "operatingsystem", "platform"],
};

/** Where each tool's names differ from the common ones. BugHerd calls a
 *  report a task and its reporter the requester; its "Site" is a project
 *  name, not a page, so it stays a detail. Marker.io calls the page the
 *  website URL and links each issue in its dashboard. */
const BY_TOOL: Record<"bugherd" | "markerio", Partial<Record<Target, readonly string[]>>> = {
  bugherd: {
    id: ["localtaskid", "taskid", "id"],
    sourceUrl: ["bugherdurl", "taskurl", "adminurl", "link"],
  },
  markerio: {
    id: ["issueid", "markerid", "id", "key"],
    sourceUrl: ["issueurl", "markerurl", "markeriourl", "link"],
  },
};

/** Which column holds what, by its index. */
function mapColumns(headers: readonly string[], format: ImportFormat): Map<Target, number> {
  const keys = headers.map(key);
  const taken = new Set<number>();
  const map = new Map<Target, number>();
  const tool = format === "bugherd" || format === "markerio" ? BY_TOOL[format] : {};
  for (const target of Object.keys(COMMON) as Target[]) {
    for (const name of tool[target] ?? COMMON[target]) {
      const at = keys.findIndex((k, i) => k === name && !taken.has(i));
      if (at !== -1) {
        map.set(target, at);
        taken.add(at);
        break;
      }
    }
  }
  return map;
}

/** Whose export a CSV is, from its columns: null when it can't tell. */
export function detectCsv(headers: readonly string[]): "bugherd" | "markerio" | null {
  const keys = new Set(headers.map(key));
  const bugherd = ["localtaskid", "requester", "requesteremail", "bugherdurl", "site"].filter((k) =>
    keys.has(k),
  ).length;
  const marker = ["issueid", "websiteurl", "reportername", "markerurl", "markeriourl", "issueurl"].filter((k) =>
    keys.has(k),
  ).length;
  if (bugherd > marker) return "bugherd";
  if (marker > bugherd) return "markerio";
  return null;
}

// --- mapping values ---

const STATUS_WORDS: ReadonlyArray<[IssueStatus, IssueCloseReason | null, readonly string[]]> = [
  ["new", null, ["new", "backlog", "feedback", "triage", "inbox", "untriaged", "unassigned", "pending"]],
  ["open", null, ["open", "todo", "reopened", "accepted", "confirmed", "assigned", "ready"]],
  ["in_progress", null, ["inprogress", "doing", "started", "inreview", "review", "qa", "testing", "working"]],
  [
    "resolved",
    null,
    ["done", "resolved", "fixed", "complete", "completed", "closed", "archived", "shipped", "released", "verified"],
  ],
  ["closed", "wont_fix", ["wontfix", "wontdo", "rejected", "declined", "invalid"]],
  ["closed", "duplicate", ["duplicate", "dupe"]],
  ["closed", "not_reproducible", ["notreproducible", "cannotreproduce", "cantreproduce", "worksforme"]],
  ["closed", "spam", ["spam"]],
];

/** A status as one of ours. A tool's "done" or "closed" is a finished task,
 *  so it is `resolved`; ours `closed` means it won't be acted on. Null when
 *  the word means nothing to us. */
export function statusFrom(word: string): { status: IssueStatus; closeReason?: IssueCloseReason } | null {
  const k = key(word);
  if (k === "") return null;
  for (const [status, closeReason, words] of STATUS_WORDS) {
    if (words.includes(k)) return closeReason ? { status, closeReason } : { status };
  }
  return null;
}

const PRIORITY_WORDS: ReadonlyArray<[IssuePriority, readonly string[]]> = [
  ["urgent", ["urgent", "critical", "blocker", "highest", "p0", "showstopper", "emergency"]],
  ["high", ["high", "major", "important", "p1"]],
  ["medium", ["medium", "normal", "moderate", "p2", "average"]],
  ["low", ["low", "minor", "trivial", "lowest", "p3", "p4", "cosmetic"]],
  ["none", ["none", "notset", "nopriority", "unset", "0"]],
];

export function priorityFrom(word: string): IssuePriority | null {
  const k = key(word);
  if (k === "") return null;
  return PRIORITY_WORDS.find(([, words]) => words.includes(k))?.[0] ?? null;
}

const FEATURE_WORDS = [
  "feature",
  "featurerequest",
  "suggestion",
  "improvement",
  "idea",
  "enhancement",
  "request",
  "wish",
];

export function kindFrom(word: string): IssueKind {
  return FEATURE_WORDS.includes(key(word)) ? "feature" : "bug";
}

/** A date as ISO 8601. One with no zone is taken as UTC, which is how both
 *  tools export; null when it can't be read, rather than a guess at
 *  whether 03/04 is March or April. */
export function dateFrom(value: string): string | null {
  const v = value.trim();
  if (v === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const zoneless = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(v);
  const at = Date.parse(
    zoneless ? `${v.replace(" ", "T")}${v.length > 10 ? "Z" : ""}` : v.replace(" UTC", "Z").replace(" ", "T"),
  );
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/** Every web link in a cell: one, or several separated by commas, spaces
 *  or lines. */
export function linksIn(value: string): string[] {
  return value.match(/https?:\/\/[^\s,;"'<>]+/gi) ?? [];
}

function isWebLink(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim());
}

// --- CSV rows to items ---

function csvItems(rows: string[][], format: Exclude<ImportFormat, "json">, source: string): ParsedFile {
  const [headers, ...body] = rows;
  if (!headers) throw new ImportFileError("The CSV file is empty.");
  const columns = mapColumns(headers, format);
  if (!columns.has("id")) {
    throw new ImportFileError(
      `No id column: an import needs each report's id in ${format === "csv" ? "the other tool" : format} to add it once. Columns: ${headers.join(", ")}`,
    );
  }
  if (!columns.has("title") && !columns.has("text")) {
    throw new ImportFileError(`No title or description column. Columns: ${headers.join(", ")}`);
  }
  const mapped = new Set(columns.values());
  const unmapped = headers.flatMap((header, i) => (mapped.has(i) || header.trim() === "" ? [] : [header.trim()]));

  const items: ImportItem[] = [];
  const problems: Problem[] = [];
  body.forEach((cells, index) => {
    const row = index + 2;
    const cell = (target: Target) => {
      const at = columns.get(target);
      return at === undefined ? "" : (cells[at] ?? "").trim();
    };
    const originalId = cell("id");
    if (originalId === "") {
      problems.push({ row, error: "no id" });
      return;
    }
    const title = cell("title");
    const text = cell("text");
    if (title === "" && text === "") {
      problems.push({ row, error: `${originalId}: no title or description` });
      return;
    }
    const fields: ImportField[] = [];
    const keep = (label: string, value: string) => {
      if (value !== "") fields.push({ label, value });
    };

    const status = statusFrom(cell("status"));
    if (!status) keep(`Status in ${source}`, cell("status"));
    const priority = priorityFrom(cell("priority"));
    if (!priority) keep(`Priority in ${source}`, cell("priority"));
    const createdAt = dateFrom(cell("createdAt"));
    if (!createdAt) keep("Reported", cell("createdAt"));

    const page = cell("pageUrl");
    const pageUrl = isWebLink(page) ? page : undefined;
    if (!pageUrl) keep("Page", page);
    const source_ = cell("sourceUrl");
    const sourceUrl = isWebLink(source_) ? source_ : undefined;
    if (!sourceUrl) keep(`In ${source}`, source_);
    const [screenshotUrl, ...moreShots] = linksIn(cell("screenshotUrl"));
    const attachmentUrls = [...moreShots, ...linksIn(cell("attachmentUrls"))];
    const reporterEmail = cell("reporterEmail");

    const browser = cell("browser");
    const os = cell("os");
    const userAgent = [browser, os && !browser.includes(os) ? `on ${os}` : ""].filter(Boolean).join(" ");
    const type = cell("kind");
    if (type !== "") keep("Type", type);

    // Every column nothing above reads, as its header names it.
    headers.forEach((header, i) => {
      if (!mapped.has(i) && header.trim() !== "") keep(header.trim(), (cells[i] ?? "").trim());
    });

    items.push({
      source,
      originalId,
      ...(title && { title }),
      ...(text && { text }),
      kind: kindFrom(type),
      ...status,
      ...(priority && { priority }),
      ...(pageUrl && { pageUrl }),
      ...(cell("reporterName") && { reporterName: cell("reporterName") }),
      ...(reporterEmail && { reporterEmail }),
      ...(createdAt && { createdAt }),
      ...(screenshotUrl && { screenshotUrl }),
      ...(attachmentUrls.length > 0 && { attachmentUrls }),
      ...(sourceUrl && { sourceUrl }),
      ...(userAgent && { userAgent }),
      ...(fields.length > 0 && { fields }),
    });
  });
  return { format, items, problems, unmapped };
}

// --- JSON ---

function jsonItems(text: string, fallbackSource: string | undefined): ParsedFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ImportFileError(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const top =
    typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  const list = Array.isArray(data) ? data : top?.items;
  if (!Array.isArray(list)) {
    throw new ImportFileError('Expected { "source": "...", "items": [ ... ] } or an array of items.');
  }
  const source = typeof top?.source === "string" ? top.source : fallbackSource;
  const items: ImportItem[] = [];
  const problems: Problem[] = [];
  list.forEach((entry, index) => {
    const row = index + 1;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      problems.push({ row, error: "not an object" });
      return;
    }
    const item = entry as Partial<ImportItem> & { id?: unknown };
    const itemSource = typeof item.source === "string" && item.source !== "" ? item.source : source;
    // `id` is read as the original id too: it is what most exports call it.
    const rawId = item.originalId ?? item.id;
    const originalId = typeof rawId === "number" ? String(rawId) : rawId;
    if (!itemSource) {
      problems.push({ row, error: 'no source: give one per item, at the top ("source"), or with --source' });
      return;
    }
    if (typeof originalId !== "string" || originalId.trim() === "") {
      problems.push({ row, error: "no originalId" });
      return;
    }
    const { id: _id, ...rest } = item;
    // The server checks the rest, item by item.
    items.push({ ...rest, source: itemSource, originalId });
  });
  return { format: "json", items, problems, unmapped: [] };
}

/** Reads an export. `from` is the format asked for; without it a `.json`
 *  file is ours and a CSV says whose it is by its columns. `source` names the
 *  tool for a generic CSV or JSON without one. */
export function parseImportFile(
  name: string,
  text: string,
  opts: { from?: ImportFormat; source?: string } = {},
): ParsedFile {
  const looksJson = /\.json$/i.test(name) || /^\s*[[{]/.test(text);
  const format = opts.from ?? (looksJson ? "json" : undefined);
  if (format === "json") return jsonItems(text, opts.source);

  const rows = parseCsv(text);
  const [headers] = rows;
  if (!headers) throw new ImportFileError("The file is empty.");
  const csvFormat = format ?? detectCsv(headers);
  if (!csvFormat) {
    throw new ImportFileError(
      "Can't tell whose export this CSV is: pass --from bugherd, --from markerio, or --from csv --source <name>.",
    );
  }
  if (csvFormat === "csv" && !opts.source) {
    throw new ImportFileError("A CSV from another tool needs --source <name>, such as --source jira.");
  }
  const source = csvFormat === "csv" ? (opts.source ?? "csv") : (opts.source ?? csvFormat);
  return csvItems(rows, csvFormat, source.toLowerCase());
}
