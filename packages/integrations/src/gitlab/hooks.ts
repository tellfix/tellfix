import type { FetchLike } from "../destination.ts";
import { GITLAB_URL, GitlabApiError, gitlabRequest, int, isRecord, projectRef } from "./client.ts";

/**
 * The project webhook that tells Tellfix an issue was closed or reopened.
 * GitLab has no app-wide webhook: each project gets its own, which takes the
 * Maintainer role to make (a 403 otherwise). GitLab sends `token` back in
 * `X-Gitlab-Token` with every event, which is how the receiver knows the
 * event is from the hook it made.
 */
export interface GitlabHookOptions {
  projectId: number;
  /** Where GitLab posts events. */
  url: string;
  /** Sent back in `X-Gitlab-Token`. */
  secretToken: string;
  /** Also events about confidential issues: on when the destination files them. */
  confidentialIssues: boolean;
  token: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

function hookBody(options: GitlabHookOptions) {
  return {
    url: options.url,
    token: options.secretToken,
    // Issue events only. Push events are on unless turned off.
    issues_events: true,
    confidential_issues_events: options.confidentialIssues,
    push_events: false,
    tag_push_events: false,
    merge_requests_events: false,
    note_events: false,
    confidential_note_events: false,
    job_events: false,
    pipeline_events: false,
    wiki_page_events: false,
    releases_events: false,
    enable_ssl_verification: true,
  };
}

/** Makes the hook, and answers its id. Throws `GitlabApiError`. */
export async function createGitlabHook(options: GitlabHookOptions): Promise<number> {
  const body = await gitlabRequest({
    method: "POST",
    baseUrl: options.baseUrl ?? GITLAB_URL,
    path: `/projects/${projectRef(options.projectId)}/hooks`,
    token: options.token,
    json: hookBody(options),
    fetch: options.fetch,
  });
  const id = isRecord(body) ? int(body.id) : undefined;
  if (id === undefined) throw new GitlabApiError(502, "GitLab returned an unexpected hook");
  return id;
}

/** Sets an existing hook to `options` again. Throws `GitlabApiError`: a 404
 *  when someone deleted it in GitLab. */
export async function updateGitlabHook(options: GitlabHookOptions & { hookId: number }): Promise<void> {
  await gitlabRequest({
    method: "PUT",
    baseUrl: options.baseUrl ?? GITLAB_URL,
    path: `/projects/${projectRef(options.projectId)}/hooks/${options.hookId}`,
    token: options.token,
    json: hookBody(options),
    fetch: options.fetch,
  });
}

/** Removes a hook. One already gone counts as removed. Throws `GitlabApiError`. */
export async function deleteGitlabHook(options: {
  projectId: number;
  hookId: number;
  token: string;
  baseUrl?: string;
  fetch?: FetchLike;
}): Promise<void> {
  try {
    await gitlabRequest({
      method: "DELETE",
      baseUrl: options.baseUrl ?? GITLAB_URL,
      path: `/projects/${projectRef(options.projectId)}/hooks/${options.hookId}`,
      token: options.token,
      fetch: options.fetch,
    });
  } catch (err) {
    if (err instanceof GitlabApiError && err.status === 404) return;
    throw err;
  }
}

/** Whether an event's `X-Gitlab-Token` is the one the hook was made with.
 *  Compared in constant time. */
export async function verifyGitlabToken(received: string | undefined, expected: string): Promise<boolean> {
  if (!received || !expected) return false;
  // Equal-length digests, so the comparison takes as long whatever was sent.
  const [a, b] = await Promise.all([digest(received), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
