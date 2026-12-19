import type { IssueKind } from "./feedback.ts";
import type { IssueCloseReason, IssuePriority, IssueStatus } from "./issue.ts";

// Bringing reports over from another tool (BugHerd, Marker.io, a tracker's
// export): `POST /api/projects/:id/issues/import`. The CLI's `issue import`
// and the MCP server's `import_issues` both send this.

/** A detail of the original report with no field of its own here, such as a
 *  column of a CSV export. Shown with the report's other details. */
export interface ImportField {
  label: string;
  value: string;
}

/** One report from another tool. `source` and `originalId` say where it came
 *  from, and together are what makes importing it twice add it once. */
export interface ImportItem {
  /** The tool it came from, lower case: `bugherd`, `markerio`, `jira`. */
  source: string;
  /** Its id in that tool. */
  originalId: string;
  /** A title or summary; with `text`, the report reads title then text. */
  title?: string;
  /** What the reporter wrote. A report needs a title, a text or both. */
  text?: string;
  /** Default `bug`. */
  kind?: IssueKind;
  /** Default `new`. `closed` needs a `closeReason`. */
  status?: IssueStatus;
  closeReason?: IssueCloseReason;
  /** Default `none`. */
  priority?: IssuePriority;
  /** The page the report is about. */
  pageUrl?: string;
  reporterName?: string;
  reporterEmail?: string;
  /** When it was reported, ISO 8601. Default: when it is imported. */
  createdAt?: string;
  /** Links to its screenshot and other files, kept as links: the files stay
   *  where they are. */
  screenshotUrl?: string;
  attachmentUrls?: string[];
  /** The report in the tool it came from. */
  sourceUrl?: string;
  /** The browser's user agent, or a browser and OS as the tool wrote them. */
  userAgent?: string;
  /** Everything else the original had. */
  fields?: ImportField[];
}

/** At most 100 items a request: send a longer export in batches. An import
 *  is idempotent, so a batch sent twice adds nothing. */
export interface ImportRequest {
  items: ImportItem[];
  /** Send each new report to the project's trackers, as one from the widget
   *  would be. Default false: an import fills Tellfix, not the tracker. */
  deliver?: boolean;
}

/** What happened to one item, in the order they were sent. `skipped` means a
 *  report with this source and original id is already in the project;
 *  `id` is then that report's. */
export type ImportOutcome =
  | { index: number; source: string; originalId: string; status: "created" | "skipped"; id: string }
  | { index: number; source?: string; originalId?: string; status: "failed"; error: string };

export interface ImportResult {
  created: number;
  skipped: number;
  failed: number;
  results: ImportOutcome[];
}
