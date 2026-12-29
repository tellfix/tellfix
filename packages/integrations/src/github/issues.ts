import { errorMessage, resolveToken, type Destination, type FetchLike, type TokenSource } from "../destination.ts";
import { renderTicket, type Ticket } from "../ticket.ts";
import { isRecord } from "../json.ts";
import { githubErrorMessage, githubRequest } from "./client.ts";

export interface GithubIssuesOptions {
  owner: string;
  repo: string;
  token: TokenSource;
  labels?: string[];
  /** Labels for feature requests, in place of `labels`. Default: `labels`. */
  featureLabels?: string[];
  fetch?: FetchLike;
  apiUrl?: string;
}

export function githubIssues(options: GithubIssuesOptions): Destination {
  const path = `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/issues`;

  return {
    kind: "github",
    async deliver(ticket: Ticket) {
      const { title, body } = renderTicket(ticket);
      const labels = ticket.kind === "feature" ? (options.featureLabels ?? options.labels) : options.labels;

      let token: string;
      try {
        token = await resolveToken(options.token);
      } catch (err) {
        return { ok: false, error: `token: ${errorMessage(err)}` };
      }

      let res;
      try {
        res = await githubRequest({
          method: "POST",
          path,
          token,
          body: {
            title,
            body,
            ...(labels && labels.length > 0 ? { labels } : {}),
          },
          apiUrl: options.apiUrl,
          fetch: options.fetch,
        });
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }

      if (res.status !== 201) {
        return { ok: false, status: res.status, error: githubErrorMessage(res.status, res.body) };
      }
      const issue = res.body;
      if (!isRecord(issue) || typeof issue.number !== "number" || typeof issue.html_url !== "string") {
        return { ok: false, status: res.status, error: "GitHub returned an unexpected issue body" };
      }
      return { ok: true, externalId: String(issue.number), url: issue.html_url };
    },
  };
}

/** Where a delivered issue should be: open, or closed as done or as not
 *  planned. GitHub keeps no finer reason a Tellfix close reason maps to. */
export type GithubIssueState = { state: "open" } | { state: "closed"; reason: "completed" | "not_planned" };

export interface GithubIssueRef {
  owner: string;
  repo: string;
  number: number;
}

/** `https://github.com/<owner>/<repo>/issues/<number>`, as `deliver` records
 *  it, back into its parts. Null for anything else. */
export function parseGithubIssueUrl(url: string): GithubIssueRef | null {
  const m = /^https:\/\/github\.com\/(?<owner>[A-Za-z0-9_.-]+)\/(?<repo>[A-Za-z0-9_.-]+)\/issues\/(?<number>\d+)$/.exec(
    url,
  );
  const { owner, repo, number } = m?.groups ?? {};
  if (!owner || !repo || !number) return null;
  return { owner, repo, number: Number(number) };
}

type IssueCallOptions = GithubIssueRef & { token: TokenSource; fetch?: FetchLike; apiUrl?: string };
type CallFailure = { ok: false; status?: number; error: string };

/** One call on one issue, answered 200, or why not. */
async function issueCall(
  options: IssueCallOptions,
  method: "GET" | "PATCH",
  body?: unknown,
): Promise<{ ok: true; body: unknown } | CallFailure> {
  let token: string;
  try {
    token = await resolveToken(options.token);
  } catch (err) {
    return { ok: false, error: `token: ${errorMessage(err)}` };
  }
  let res;
  try {
    res = await githubRequest({
      method,
      path: `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/issues/${options.number}`,
      token,
      body,
      apiUrl: options.apiUrl,
      fetch: options.fetch,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: githubErrorMessage(res.status, res.body) };
  return { ok: true, body: res.body };
}

/** Opens or closes one issue. Errors are data, as with `deliver`. */
export async function setGithubIssueState(
  options: IssueCallOptions,
  target: GithubIssueState,
): Promise<{ ok: true } | CallFailure> {
  const res = await issueCall(
    options,
    "PATCH",
    target.state === "open" ? { state: "open" } : { state: "closed", state_reason: target.reason },
  );
  return res.ok ? { ok: true } : res;
}

/** Where one issue is now: open, or closed with GitHub's `state_reason`
 *  (`completed`, `not_planned`, `duplicate`, or null). */
export type GithubIssueNow = { state: "open" } | { state: "closed"; reason: string | null };

/** Reads where one issue is now. Errors are data. */
export async function getGithubIssueState(
  options: IssueCallOptions,
): Promise<{ ok: true; issue: GithubIssueNow } | CallFailure> {
  const res = await issueCall(options, "GET");
  if (!res.ok) return res;
  const { body } = res;
  if (!isRecord(body) || (body.state !== "open" && body.state !== "closed")) {
    return { ok: false, status: 200, error: "GitHub returned an unexpected issue body" };
  }
  if (body.state === "open") return { ok: true, issue: { state: "open" } };
  return {
    ok: true,
    issue: { state: "closed", reason: typeof body.state_reason === "string" ? body.state_reason : null },
  };
}

/** Posts a comment on one issue. Returns the created comment's id. */
export async function createGithubIssueComment(
  options: IssueCallOptions,
  body: string,
): Promise<{ ok: true; id: string } | CallFailure> {
  let token: string;
  try {
    token = await resolveToken(options.token);
  } catch (err) {
    return { ok: false, error: `token: ${errorMessage(err)}` };
  }
  let res;
  try {
    res = await githubRequest({
      method: "POST",
      path: `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/issues/${options.number}/comments`,
      token,
      body: { body },
      apiUrl: options.apiUrl,
      fetch: options.fetch,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 201) return { ok: false, status: res.status, error: githubErrorMessage(res.status, res.body) };
  const id = isRecord(res.body) ? res.body.id : undefined;
  if (typeof id !== "number" && typeof id !== "string") {
    return { ok: false, status: res.status, error: "GitHub returned an unexpected comment body" };
  }
  return { ok: true, id: String(id) };
}
