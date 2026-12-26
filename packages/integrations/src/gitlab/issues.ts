import {
  errorMessage,
  resolveToken,
  type DeliveryResult,
  type Destination,
  type FetchLike,
  type TokenSource,
} from "../destination.ts";
import { renderTicket, type Ticket, type TicketFile, type TicketFiles, type UploadedFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import { GITLAB_URL, GitlabApiError, gitlabRequest, int, isRecord, projectRef, str } from "./client.ts";

export interface GitlabIssuesOptions {
  /** The project's id. */
  projectId: number;
  /** An access token, or a function that returns a fresh one. A
   *  `GitlabApiError` it throws keeps its status (a 401 for a refresh token
   *  GitLab has stopped taking). */
  token: TokenSource;
  labels?: string[];
  /** Labels for feature requests, in place of `labels`. Default: `labels`. */
  featureLabels?: string[];
  /** Files every issue as confidential: only the project's members with at
   *  least the Planner role, and its author, see it. */
  confidential?: boolean;
  /** Default https://gitlab.com. */
  baseUrl?: string;
  fetch?: FetchLike;
}

/** Uploading a file waits longer than other calls: a screenshot is a few MB. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** The files GitLab keeps its own copy of: the images the body shows. A
 *  voice note or recording stays a link to Tellfix. */
const UPLOADED = ["screenshot", "crop"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * Files one GitLab issue per ticket, with the same Markdown GitHub gets. The
 * screenshot (and the highlighted crop) are uploaded to the project first and
 * shown from there, so on a private project only those who can see the
 * project see them; a file that won't upload falls back to its Tellfix link.
 * GitLab makes any label that doesn't exist yet. `externalId` is the issue's
 * key (`gitlabIssueKey`: server, project id, number), `url` its page.
 */
export function gitlabIssues(options: GitlabIssuesOptions): Destination {
  const baseUrl = options.baseUrl ?? GITLAB_URL;
  const issuesPath = `/projects/${projectRef(options.projectId)}`;
  return {
    kind: "gitlab",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      let token: string;
      try {
        token = await resolveToken(options.token);
      } catch (err) {
        return {
          ok: false,
          ...(err instanceof GitlabApiError && { status: err.status }),
          error: `token: ${errorMessage(err)}`,
        };
      }

      const settled = await uploadTicketFiles({
        files: ticket.files,
        keys: UPLOADED,
        upload: ({ file, bytes }) => upload(options, baseUrl, token, file, bytes),
      });
      const uploaded: UploadedFiles = {};
      for (const entry of settled) {
        if (entry.ok && entry.value) uploaded[entry.key] = entry.value;
      }
      const { title, body } = renderTicket(ticket, uploaded);
      const labels = ticket.kind === "feature" ? (options.featureLabels ?? options.labels) : options.labels;

      let issue: unknown;
      try {
        issue = await gitlabRequest({
          method: "POST",
          baseUrl,
          path: `${issuesPath}/issues`,
          token,
          json: {
            title,
            description: body,
            ...(labels && labels.length > 0 && { labels: labels.join(",") }),
            ...(options.confidential && { confidential: true }),
          },
          fetch: options.fetch,
        });
      } catch (err) {
        return { ok: false, ...(err instanceof GitlabApiError && { status: err.status }), error: errorMessage(err) };
      }
      const iid = isRecord(issue) ? int(issue.iid) : undefined;
      const url = isRecord(issue) ? str(issue.web_url) : undefined;
      if (iid === undefined || !url) return { ok: false, error: "GitLab returned an unexpected issue body" };
      return { ok: true, externalId: gitlabIssueKey(baseUrl, options.projectId, iid), url };
    },
  };
}

/** Uploads one file to the project, and answers the path the issue shows it
 *  from (`/uploads/<hash>/<name>`). Null when it won't upload: not fatal, the
 *  file falls back to its public link. */
async function upload(
  options: GitlabIssuesOptions,
  baseUrl: string,
  token: string,
  file: TicketFile,
  bytes: Uint8Array,
): Promise<string | null> {
  const raw = multipart(file.name, file.contentType, bytes);
  const body = await gitlabRequest({
    method: "POST",
    baseUrl,
    path: `/projects/${projectRef(options.projectId)}/uploads`,
    token,
    raw,
    timeoutMs: UPLOAD_TIMEOUT_MS,
    fetch: options.fetch,
  });
  const url = isRecord(body) ? str(body.url) : undefined;
  // Only a path on the server itself: the body links to it as it is.
  return url?.startsWith("/uploads/") ? url : null;
}

/** A `multipart/form-data` body with one file in the field `file`, built by
 *  hand so it goes through any fetch as plain bytes. */
export function multipart(
  name: string,
  contentType: string,
  bytes: Uint8Array,
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `tellfix-${crypto.randomUUID()}`;
  // A name is ours (screenshot.png), but quotes and line breaks would end the header.
  const safeName = name.replace(/["\r\n\\]/g, "_");
  const head = new TextEncoder().encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${contentType.replace(/[\r\n]/g, "")}\r\n\r\n`,
  );
  const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** One issue: its project (an id, or its full path) and its number there. */
export interface GitlabIssueRef {
  project: number | string;
  iid: number;
}

/**
 * The key a delivery keeps for an issue: the server's host, the project's id
 * and the issue's number (`gitlab.com:7:12`). Unlike its page, it doesn't
 * change when the project or its group is renamed or moved, and it doesn't
 * depend on the address the server calls itself by.
 */
export function gitlabIssueKey(baseUrl: string, projectId: number, iid: number): string {
  return `${new URL(baseUrl).host}:${projectId}:${iid}`;
}

/** A key `gitlabIssueKey` made, back into its project and number; null for
 *  anything else. */
export function parseGitlabIssueKey(key: string): { host: string; project: number; iid: number } | null {
  const m = /^(?<host>.+):(?<project>\d+):(?<iid>\d+)$/.exec(key);
  const { host, project, iid } = m?.groups ?? {};
  if (!host || !project || !iid) return null;
  return { host, project: Number(project), iid: Number(iid) };
}

/** Where an issue is, as GitLab has it: open or closed, nothing finer. */
export type GitlabIssueState = "opened" | "closed";

export interface GitlabIssueCallOptions extends GitlabIssueRef {
  token: TokenSource;
  baseUrl?: string;
  fetch?: FetchLike;
}

function issuePath(ref: GitlabIssueRef): string {
  return `/projects/${projectRef(ref.project)}/issues/${ref.iid}`;
}

/** Reads where one issue is now. Throws `GitlabApiError`. */
export async function getGitlabIssueState(options: GitlabIssueCallOptions): Promise<GitlabIssueState> {
  const body = await gitlabRequest({
    method: "GET",
    baseUrl: options.baseUrl ?? GITLAB_URL,
    path: issuePath(options),
    token: await resolveToken(options.token),
    fetch: options.fetch,
  });
  const state = isRecord(body) ? body.state : undefined;
  if (state !== "opened" && state !== "closed")
    throw new GitlabApiError(502, "GitLab returned an unexpected issue body");
  return state;
}

/** Closes or reopens one issue. Throws `GitlabApiError`. */
export async function setGitlabIssueState(
  options: GitlabIssueCallOptions & { state: GitlabIssueState },
): Promise<void> {
  await gitlabRequest({
    method: "PUT",
    baseUrl: options.baseUrl ?? GITLAB_URL,
    path: issuePath(options),
    token: await resolveToken(options.token),
    json: { state_event: options.state === "closed" ? "close" : "reopen" },
    fetch: options.fetch,
  });
}
