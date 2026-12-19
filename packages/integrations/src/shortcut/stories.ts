import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { renderTicket, type Ticket, type TicketFiles, type UploadedFiles } from "../ticket.ts";
import {
  SHORTCUT_APP_URL,
  UPLOAD_TIMEOUT_MS,
  arrayOf,
  int,
  shortcutErrorMessage,
  shortcutRequest,
  str,
} from "./client.ts";

export interface ShortcutStoriesOptions {
  token: string;
  /** The workspace's URL slug: story links are made from it. */
  workspaceSlug: string;
  /** Where new stories start. Its workflow is the story's. */
  workflowStateId: number;
  /** The team every story is given. */
  groupId?: string;
  /** Label names; Shortcut makes one that doesn't exist yet. */
  labels?: string[];
  apiUrl?: string;
  /** Where links to stories point. https://app.shortcut.com by default. */
  appUrl?: string;
  fetch?: FetchLike;
}

/** Uploaded in this order, so every story lists its files the same way. */
const UPLOADS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that makes one Shortcut story per report: a bug, or a feature
 * for a feature request. The files are uploaded to Shortcut first and the
 * story is made with them, its description showing Shortcut's copies, so no
 * public link to a file is left in the story. A file that won't upload falls
 * back to its link.
 */
export function shortcutStories(options: ShortcutStoriesOptions): Destination {
  return {
    kind: "shortcut",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const files = await upload(options, ticket);
        if (!files.ok) return files;
        const { title, body } = renderTicket(ticket, files.urls);
        const labels = (options.labels ?? []).map((l) => l.trim()).filter(Boolean);
        const res = await shortcutRequest({
          method: "POST",
          path: "/api/v3/stories",
          token: options.token,
          body: {
            name: title,
            description: body,
            story_type: ticket.kind === "feature" ? "feature" : "bug",
            workflow_state_id: options.workflowStateId,
            ...(options.groupId && { group_id: options.groupId }),
            ...(labels.length > 0 && { labels: labels.map((name) => ({ name })) }),
            ...(files.ids.length > 0 && { file_ids: files.ids }),
          },
          apiUrl: options.apiUrl,
          fetch: options.fetch,
        });
        if (res.status !== 201 && res.status !== 200) {
          return { ok: false, status: res.status, error: shortcutErrorMessage(res.status, res.body) };
        }
        const id = isRecord(res.body) ? int(res.body.id) : undefined;
        if (id === undefined)
          return { ok: false, status: res.status, error: "Shortcut returned an unexpected story body" };
        return { ok: true, externalId: String(id), url: shortcutStoryUrl(options.workspaceSlug, id, options.appUrl) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/**
 * The ticket's files, uploaded in one request: their ids for the story, and
 * their links for its description. A failed upload leaves the public links,
 * unless it failed because the token was rejected: then the story would be
 * too, so that is the result.
 */
async function upload(
  options: ShortcutStoriesOptions,
  ticket: Ticket,
): Promise<{ ok: true; ids: number[]; urls: UploadedFiles } | { ok: false; status: number; error: string }> {
  const none = { ok: true as const, ids: [], urls: {} };
  const wanted = UPLOADS.flatMap((key) => {
    const file = ticket.files?.[key];
    return file ? [{ key, file }] : [];
  });
  if (wanted.length === 0) return none;
  try {
    const form = new FormData();
    const loaded = await Promise.all(wanted.map(async (w) => ({ ...w, bytes: await w.file.load() })));
    loaded.forEach(({ file, bytes }, i) => {
      form.append(`file${i}`, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.contentType }), file.name);
    });
    const res = await shortcutRequest({
      method: "POST",
      path: "/api/v3/files",
      token: options.token,
      body: form,
      apiUrl: options.apiUrl,
      timeoutMs: UPLOAD_TIMEOUT_MS,
      fetch: options.fetch,
    });
    if (res.status === 401) return { ok: false, status: 401, error: shortcutErrorMessage(401, res.body) };
    if (res.status !== 201 && res.status !== 200) return none;
    const uploaded = arrayOf(res.body);
    const ids: number[] = [];
    const urls: UploadedFiles = {};
    // By order only when every file came back: Shortcut answers in the order sent.
    const inOrder = uploaded.length === loaded.length;
    loaded.forEach(({ key, file }, i) => {
      const match =
        uploaded.find((u) => u.name === file.name || u.filename === file.name) ?? (inOrder ? uploaded[i] : undefined);
      const id = int(match?.id);
      const url = str(match?.url);
      if (id === undefined || !url || ids.includes(id)) return;
      ids.push(id);
      urls[key] = url;
    });
    return { ok: true, ids, urls };
  } catch {
    return none;
  }
}

/** Where a story is opened: `https://app.shortcut.com/<workspace>/story/<id>`.
 *  Shortcut redirects it to the story's full link. */
export function shortcutStoryUrl(workspaceSlug: string, storyId: number, appUrl = SHORTCUT_APP_URL): string {
  return `${appUrl}/${encodeURIComponent(workspaceSlug)}/story/${storyId}`;
}

/** The story id in a link `shortcutStoryUrl` made; null for anything else. */
export function parseShortcutStoryUrl(url: string): number | null {
  const match = /\/story\/(\d+)$/.exec(url);
  const id = match ? Number(match[1]) : Number.NaN;
  return Number.isSafeInteger(id) ? id : null;
}

/** Where a story is now, as far as sync cares. */
export interface ShortcutStoryNow {
  id: number;
  /** In a state of type done. */
  completed: boolean;
  workflowId: number;
  workflowStateId: number;
}

export interface ShortcutStoryRef {
  storyId: number;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** The story as it is now. `status` is Shortcut's on failure. */
export async function getShortcutStory(
  ref: ShortcutStoryRef,
): Promise<{ ok: true; story: ShortcutStoryNow } | { ok: false; status?: number; error: string }> {
  let res;
  try {
    res = await shortcutRequest({ method: "GET", path: `/api/v3/stories/${ref.storyId}`, ...ref });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: shortcutErrorMessage(res.status, res.body) };
  const b = res.body;
  const workflowId = isRecord(b) ? int(b.workflow_id) : undefined;
  const workflowStateId = isRecord(b) ? int(b.workflow_state_id) : undefined;
  if (!isRecord(b) || workflowId === undefined || workflowStateId === undefined) {
    return { ok: false, status: res.status, error: "Shortcut returned an unexpected story body" };
  }
  return { ok: true, story: { id: ref.storyId, completed: b.completed === true, workflowId, workflowStateId } };
}

/** Moves the story to a workflow state. */
export async function setShortcutStoryState(
  ref: ShortcutStoryRef,
  workflowStateId: number,
): Promise<{ ok: true } | { ok: false; status?: number; error: string }> {
  let res;
  try {
    res = await shortcutRequest({
      method: "PUT",
      path: `/api/v3/stories/${ref.storyId}`,
      body: { workflow_state_id: workflowStateId },
      ...ref,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: shortcutErrorMessage(res.status, res.body) };
  return { ok: true };
}
