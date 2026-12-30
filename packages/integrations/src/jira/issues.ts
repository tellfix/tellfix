import {
  errorMessage,
  resolveToken,
  type DeliveryResult,
  type Destination,
  type FetchLike,
  type TokenSource,
} from "../destination.ts";
import { renderTicketAdf, type AdfRenderOptions, type Ticket, type TicketFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import {
  UPLOAD_TIMEOUT_MS,
  JiraApiError,
  idOf,
  isRecord,
  jiraErrorMessage,
  jiraRequest,
  jiraUrl,
  records,
  str,
} from "./client.ts";

/** How one kind of report is filed: its issue type and what goes with it. */
export interface JiraIssueShape {
  issueTypeId: string;
  /** Jira labels can't hold spaces: each run of them becomes a dash. */
  labels?: string[];
  priorityId?: string;
  /** Whether the type has the Environment field: page, browser, viewport
   *  and locale then go there as well. */
  environment?: boolean;
  /** Values for the type's own required fields, as Jira takes them
   *  (`{ id }` for an option), by field id. */
  fields?: Record<string, unknown>;
}

export interface JiraIssuesOptions extends JiraIssueShape {
  /** The site's cloud id, from the grant's accessible resources. */
  cloudId: string;
  /** `https://acme.atlassian.net`, for the link to the issue. */
  siteUrl: string;
  projectId: string;
  token: TokenSource;
  /** How feature requests are filed instead. Absent: like every other report. */
  feature?: JiraIssueShape;
  apiUrl?: string;
  fetch?: FetchLike;
  /** Told about what went wrong after the issue was made (a screenshot that
   *  wouldn't attach): the issue stands, so the delivery doesn't fail. */
  onWarning?: (message: string) => void;
}

/** What is attached, side by side: the order an issue lists them in can vary.
 *  Audio and video stay links to Tellfix: Jira's attachment limits vary per
 *  site. */
const ATTACH = ["crop", "screenshot"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that files one Jira issue per ticket, then attaches its
 * screenshots and links it back to the report. Only the issue itself can
 * fail a delivery: once it exists, a file or the link that won't go is a
 * warning, so a retry never files the report twice.
 */
export function jiraIssues(options: JiraIssuesOptions): Destination {
  return {
    kind: "jira",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      let token: string;
      try {
        token = await resolveToken(options.token);
      } catch (err) {
        const status = err instanceof JiraApiError ? err.status : undefined;
        return { ok: false, ...(status !== undefined && { status }), error: `token: ${errorMessage(err)}` };
      }
      const shape = ticket.kind === "feature" && options.feature ? options.feature : options;
      const call = (
        method: "POST" | "PUT",
        path: string,
        body: unknown,
        extra: Partial<Parameters<typeof jiraRequest>[0]> = {},
      ) =>
        jiraRequest({
          method,
          url: jiraUrl(options.apiUrl, options.cloudId, path),
          token,
          body,
          fetch: options.fetch,
          ...extra,
        });
      const warn = (message: string) => options.onWarning?.(message);

      const files = ATTACH.flatMap((key) => {
        const file = ticket.files?.[key];
        return file ? [{ key, file }] : [];
      });
      const attachedNames: AdfRenderOptions = Object.fromEntries(files.map(({ key, file }) => [key, file.name]));
      const rendered = renderTicketAdf(ticket, attachedNames);

      let res;
      try {
        res = await call("POST", "issue", { fields: issueFields(options.projectId, shape, rendered) });
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
      if (res.status !== 201 && res.status !== 200) {
        return { ok: false, status: res.status, error: jiraErrorMessage(res.status, res.body) };
      }
      const key = isRecord(res.body) ? str(res.body.key) : undefined;
      if (!key) return { ok: false, status: res.status, error: "Jira returned an unexpected issue body" };
      const issuePath = `issue/${encodeURIComponent(key)}`;

      // The files, now that there is an issue to attach them to.
      const settled = await uploadTicketFiles({
        files: ticket.files,
        keys: ATTACH,
        upload: async ({ file, bytes }) => {
          const form = new FormData();
          form.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.contentType }), file.name);
          const up = await call("POST", `${issuePath}/attachments`, form, {
            headers: { "x-atlassian-token": "no-check" },
            timeoutMs: UPLOAD_TIMEOUT_MS,
          });
          if (up.status !== 200) throw new Error(jiraErrorMessage(up.status, up.body));
        },
      });
      const failed: Array<keyof TicketFiles> = [];
      for (const entry of settled) {
        if (!entry.ok) {
          failed.push(entry.key);
          warn(`could not attach ${entry.file.name} to ${key}: ${errorMessage(entry.error)}`);
        }
      }
      // What says "attached" for a file that isn't goes back to its link.
      if (failed.length > 0) {
        const kept = Object.fromEntries(
          Object.entries(attachedNames).filter(([k]) => !failed.includes(k as keyof TicketFiles)),
        );
        const again = renderTicketAdf(ticket, kept);
        const fields = { description: again.description, ...(shape.environment && { environment: again.environment }) };
        try {
          const put = await call("PUT", issuePath, { fields });
          if (put.status !== 204 && put.status !== 200) throw new Error(jiraErrorMessage(put.status, put.body));
        } catch (err) {
          warn(`could not update ${key}'s description after a file didn't attach: ${errorMessage(err)}`);
        }
      }

      // A link back to the report. The same globalId again updates it rather
      // than adding a second one.
      try {
        const link = await call("POST", `${issuePath}/remotelink`, {
          globalId: `tellfix:${ticket.id}`,
          application: { type: "app.tellfix", name: "Tellfix" },
          object: { url: ticket.links.dashboard, title: "Tellfix report" },
        });
        if (link.status !== 200 && link.status !== 201) throw new Error(jiraErrorMessage(link.status, link.body));
      } catch (err) {
        warn(`could not link ${key} back to Tellfix: ${errorMessage(err)}`);
      }

      return { ok: true, externalId: key, url: `${options.siteUrl.replace(/\/+$/, "")}/browse/${key}` };
    },
  };
}

function issueFields(
  projectId: string,
  shape: JiraIssueShape,
  rendered: ReturnType<typeof renderTicketAdf>,
): Record<string, unknown> {
  const labels = jiraLabels(shape.labels ?? []);
  return {
    // The type's own defaults go first: what Tellfix fills wins.
    ...shape.fields,
    project: { id: projectId },
    issuetype: { id: shape.issueTypeId },
    summary: rendered.title,
    description: rendered.description,
    ...(shape.environment && { environment: rendered.environment }),
    ...(labels.length > 0 && { labels }),
    ...(shape.priorityId && { priority: { id: shape.priorityId } }),
  };
}

/** Labels as Jira takes them: trimmed, a run of spaces as a dash, no blanks
 *  and no repeats. */
export function jiraLabels(labels: string[]): string[] {
  return [...new Set(labels.map((l) => l.trim().replace(/\s+/g, "-")).filter(Boolean))];
}

/** Where a delivered issue is: the site, and the issue's key. */
export interface JiraIssueRef {
  siteUrl: string;
  key: string;
}

/** `https://<site>/browse/<KEY-1>`, as `deliver` records it; null for
 *  anything else. */
export function parseJiraIssueUrl(url: string): JiraIssueRef | null {
  const m = /^(https?:\/\/[^/?#]+)\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(url);
  const [, siteUrl, key] = m ?? [];
  return siteUrl && key ? { siteUrl, key } : null;
}

/** Jira's three status categories: to do (`new`), in progress
 *  (`indeterminate`) and `done`. Every status is in one. */
export type JiraStatusCategory = "new" | "indeterminate" | "done";

export interface JiraIssueNow {
  status: string;
  category: JiraStatusCategory;
  /** The resolution's name ("Done", "Won't Do", "Duplicate"...), if it has one. */
  resolution?: string;
}

export interface JiraIssueCall {
  cloudId: string;
  key: string;
  token: TokenSource;
  apiUrl?: string;
  fetch?: FetchLike;
}

type Failed = { ok: false; status?: number; error: string };

/** The issue's status, its category and its resolution, read now. */
export async function getJiraIssueState(call: JiraIssueCall): Promise<{ ok: true; issue: JiraIssueNow } | Failed> {
  try {
    const res = await jiraRequest({
      method: "GET",
      url: jiraUrl(call.apiUrl, call.cloudId, `issue/${encodeURIComponent(call.key)}`, { fields: "status,resolution" }),
      token: call.token,
      fetch: call.fetch,
    });
    if (res.status !== 200) return { ok: false, status: res.status, error: jiraErrorMessage(res.status, res.body) };
    const fields = isRecord(res.body) && isRecord(res.body.fields) ? res.body.fields : {};
    const status = isRecord(fields.status) ? fields.status : {};
    const category = categoryOf(status);
    if (!category) return { ok: false, status: res.status, error: "Jira returned an issue without a status category" };
    const resolution = isRecord(fields.resolution) ? str(fields.resolution.name) : undefined;
    return { ok: true, issue: { status: str(status.name) ?? "", category, ...(resolution && { resolution }) } };
  } catch (err) {
    return { ok: false, status: err instanceof JiraApiError ? err.status : undefined, error: errorMessage(err) };
  }
}

/**
 * Moves the issue to done (`done`) or back to to do or in progress (`open`)
 * with the first transition its workflow offers that gets there. `moved`
 * false: no transition does (the account can't transition issues, or the
 * workflow has no way there), which is not retried. A transition whose
 * screen wants a field Tellfix doesn't fill is refused by Jira: a failure.
 */
export async function transitionJiraIssue(
  call: JiraIssueCall & { to: "done" | "open" },
): Promise<{ ok: true; moved: boolean; status?: string } | Failed> {
  const path = `issue/${encodeURIComponent(call.key)}/transitions`;
  try {
    const list = await jiraRequest({
      method: "GET",
      url: jiraUrl(call.apiUrl, call.cloudId, path),
      token: call.token,
      fetch: call.fetch,
    });
    if (list.status !== 200) return { ok: false, status: list.status, error: jiraErrorMessage(list.status, list.body) };
    const transitions = records(isRecord(list.body) ? list.body.transitions : undefined);
    const wanted = (c: JiraStatusCategory | undefined) =>
      call.to === "done" ? c === "done" : c === "new" || c === "indeterminate";
    // To do before in progress when reopening: a reopened report hasn't been started.
    const ranked = transitions
      .filter((t) => isRecord(t.to) && wanted(categoryOf(t.to)))
      .sort((a, b) => rank(a) - rank(b));
    const pick = ranked[0];
    const id = pick && idOf(pick.id);
    if (!pick || !id) return { ok: true, moved: false };
    const res = await jiraRequest({
      method: "POST",
      url: jiraUrl(call.apiUrl, call.cloudId, path),
      token: call.token,
      body: { transition: { id } },
      fetch: call.fetch,
    });
    if (res.status !== 204 && res.status !== 200)
      return { ok: false, status: res.status, error: jiraErrorMessage(res.status, res.body) };
    const to = isRecord(pick.to) ? str(pick.to.name) : undefined;
    return { ok: true, moved: true, ...(to && { status: to }) };
  } catch (err) {
    return { ok: false, status: err instanceof JiraApiError ? err.status : undefined, error: errorMessage(err) };
  }
}

function rank(t: Record<string, unknown>): number {
  return isRecord(t.to) && categoryOf(t.to) === "new" ? 0 : 1;
}

/** A status's category key. Jira's own keys are `new`, `indeterminate` and
 *  `done`; the ids 2, 4 and 3 stand in when a key is missing. */
function categoryOf(status: Record<string, unknown>): JiraStatusCategory | undefined {
  const cat = isRecord(status.statusCategory) ? status.statusCategory : undefined;
  if (!cat) return undefined;
  const key = str(cat.key)?.toLowerCase();
  if (key === "new" || key === "indeterminate" || key === "done") return key;
  const id = idOf(cat.id);
  return id === "2" ? "new" : id === "4" ? "indeterminate" : id === "3" ? "done" : undefined;
}

/** Builds a minimal Atlassian Document Format (ADF) comment body. */
function commentAdf(body: string, authorName?: string): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  if (authorName) {
    content.push({
      type: "paragraph",
      content: [
        { type: "text", text: authorName, marks: [{ type: "strong" }] },
        { type: "text", text: " (via Tellfix):" },
      ],
    });
  }
  const paragraphs = body.split(/\r?\n\r?\n/);
  for (const para of paragraphs) {
    const lines = para.split(/\r?\n/);
    const nodes: Record<string, unknown>[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) nodes.push({ type: "hardBreak" });
      const line = lines[i] ?? "";
      if (line.length > 0) nodes.push({ type: "text", text: line });
    }
    if (nodes.length > 0) content.push({ type: "paragraph", content: nodes });
  }
  if (content.length === 0) {
    content.push({ type: "paragraph", content: [{ type: "text", text: body }] });
  }
  return { version: 1, type: "doc", content };
}

/** Posts a comment on a Jira issue. Returns the created comment's id. */
export async function createJiraIssueComment(
  call: JiraIssueCall & { body: string; authorName?: string },
): Promise<{ ok: true; id: string } | Failed> {
  try {
    const res = await jiraRequest({
      method: "POST",
      url: jiraUrl(call.apiUrl, call.cloudId, `issue/${encodeURIComponent(call.key)}/comment`),
      token: call.token,
      body: { body: commentAdf(call.body, call.authorName) },
      fetch: call.fetch,
    });
    if (res.status !== 201 && res.status !== 200) {
      return { ok: false, status: res.status, error: jiraErrorMessage(res.status, res.body) };
    }
    const id = isRecord(res.body) ? idOf(res.body.id) : undefined;
    if (!id) return { ok: false, status: res.status, error: "Jira returned an unexpected comment body" };
    return { ok: true, id };
  } catch (err) {
    return { ok: false, status: err instanceof JiraApiError ? err.status : undefined, error: errorMessage(err) };
  }
}

/** Extracts plain text from a Jira webhook comment body (plain string or ADF document). */
export function extractJiraCommentText(body: unknown): string {
  if (typeof body === "string") return body.trim();
  if (!isRecord(body)) return "";
  const chunks: string[] = [];
  const walk = (node: unknown) => {
    if (!isRecord(node)) return;
    if (node.type === "text" && typeof node.text === "string") {
      chunks.push(node.text);
      return;
    }
    if (node.type === "hardBreak") {
      chunks.push("\n");
      return;
    }
    if (node.type === "mention" && isRecord(node.attrs) && typeof node.attrs.text === "string") {
      chunks.push(node.attrs.text);
      return;
    }
    if (node.type === "inlineCard" && isRecord(node.attrs) && typeof node.attrs.url === "string") {
      chunks.push(node.attrs.url);
      return;
    }
    if (Array.isArray(node.content)) {
      const isBlock = node.type === "paragraph" || node.type === "heading" || node.type === "listItem";
      if (isBlock && chunks.length > 0 && !chunks[chunks.length - 1]?.endsWith("\n")) {
        chunks.push("\n");
      }
      for (const child of node.content) walk(child);
    }
  };
  walk(body);
  return chunks.join("").trim();
}
