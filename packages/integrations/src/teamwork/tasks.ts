import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { renderTicketTeamwork, type Ticket, type TicketFile } from "../ticket.ts";
import { UPLOAD_TIMEOUT_MS, idOf, seg, str, teamworkErrorMessage, teamworkRequest, via } from "./client.ts";

export interface TeamworkTasksOptions {
  token: string;
  /** The installation's origin. */
  apiBase: string;
  /** The task list new tasks go in. */
  tasklistId: string;
  /** The task list feature requests go in instead. Absent: `tasklistId`. */
  featureTasklistId?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** A task's page on its site. */
export function teamworkTaskUrl(apiBase: string, taskId: string): string {
  return `${apiBase}/app/tasks/${seg(taskId)}`;
}

/** The task a page of the site `apiBase` shows (`/app/tasks/<id>`, or the
 *  older `/#/tasks/<id>`); undefined for any other link. */
export function teamworkTaskIdOf(url: string, apiBase: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.origin !== apiBase) return undefined;
  const m =
    /^\/app\/tasks\/(\d+)\/?$/.exec(u.pathname) ?? (u.pathname === "/" ? /^#\/tasks\/(\d+)$/.exec(u.hash) : null);
  return idOf(m?.[1]);
}

/**
 * A destination that makes one Teamwork task per report
 * (`POST /projects/api/v3/tasklists/<id>/tasks.json`): its name the
 * report's title, its description the report as HTML
 * (`descriptionContentType: "HTML"`), which links the screenshot. The
 * screenshot (the crop, when there is one) is then attached, the way
 * Teamwork's guide prefers: a presigned upload URL and a reference
 * (`GET /projects/api/v1/pendingfiles/presignedurl.json`), the file PUT
 * there, and the reference attached to the task (`POST /tasks/<id>/files.json`).
 * If any step fails, the link in the description is what the task has.
 * The report links the task's page.
 */
export function teamworkTasks(options: TeamworkTasksOptions): Destination {
  return {
    kind: "teamwork",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const list = ticket.kind === "feature" ? (options.featureTasklistId ?? options.tasklistId) : options.tasklistId;
        const rendered = renderTicketTeamwork(ticket);
        const res = await teamworkRequest({
          ...via(options),
          method: "POST",
          path: `/projects/api/v3/tasklists/${seg(list)}/tasks.json`,
          json: { task: { name: rendered.title, description: rendered.body, descriptionContentType: "HTML" } },
        });
        if (res.status !== 200 && res.status !== 201)
          return { ok: false, status: res.status, error: teamworkErrorMessage(res.status, res.body) };
        const id = isRecord(res.body) && isRecord(res.body.task) ? idOf(res.body.task.id) : undefined;
        if (!id) return { ok: false, status: res.status, error: "Teamwork returned an unexpected task body" };
        await attachImage(options, id, ticket);
        return { ok: true, externalId: id, url: teamworkTaskUrl(options.apiBase, id) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** Attaches the image the description links (the crop, else the
 *  screenshot). Never throws: the description's link is the fallback. */
async function attachImage(options: TeamworkTasksOptions, taskId: string, ticket: Ticket): Promise<void> {
  const cropped = Boolean(ticket.links.crop || ticket.files?.crop);
  const file: TicketFile | undefined = cropped ? ticket.files?.crop : ticket.files?.screenshot;
  if (!file) return;
  try {
    const ref = await uploadPending(options, file);
    const res = await teamworkRequest({
      ...via(options),
      method: "POST",
      path: `/tasks/${seg(taskId)}/files.json`,
      // v1 takes its lists as comma-separated strings, the refs' as the categories'.
      json: {
        task: {
          pendingFileAttachments: ref,
          pendingFileAttachmentsCategoryIds: "0",
          updateFiles: true,
          removeOtherFiles: false,
        },
      },
    });
    if (res.status !== 200 && res.status !== 201) {
      console.error(
        `[integrations] Teamwork would not attach ${file.name}: ${teamworkErrorMessage(res.status, res.body)}`,
      );
    }
  } catch (err) {
    console.error(`[integrations] Teamwork would not take ${file.name}:`, errorMessage(err));
  }
}

/** Uploads a file the way Teamwork's guide prefers, returning the pending
 *  file's reference: a presigned URL for its name and size, then the bytes
 *  PUT there, public-read, as the URL was signed for. Throws on failure. */
export async function uploadPending(
  options: Pick<TeamworkTasksOptions, "token" | "apiBase" | "fetch" | "sleep">,
  file: TicketFile,
): Promise<string> {
  const bytes = await file.load();
  const query = new URLSearchParams({ fileName: file.name, fileSize: String(bytes.byteLength) });
  const res = await teamworkRequest({
    ...via(options),
    method: "GET",
    path: `/projects/api/v1/pendingfiles/presignedurl.json?${query.toString()}`,
  });
  if (res.status !== 200) throw new Error(teamworkErrorMessage(res.status, res.body));
  const ref = isRecord(res.body) ? str(res.body.ref) : undefined;
  const url = isRecord(res.body) ? str(res.body.url) : undefined;
  if (!ref || !url || !/^[A-Za-z0-9_.-]{1,200}$/.test(ref))
    throw new Error("Teamwork returned an unexpected upload body");
  const target = new URL(url);
  // Storage Teamwork names: anywhere over HTTPS, or the site itself (a local fake).
  if (target.protocol !== "https:" && target.origin !== options.apiBase)
    throw new Error("Refusing an upload URL that isn't HTTPS");
  // No token here: the URL is signed for this one file.
  const put = await (options.fetch ?? fetch)(target.toString(), {
    method: "PUT",
    headers: { "x-amz-acl": "public-read", "content-length": String(bytes.byteLength) },
    body: bytes as Uint8Array<ArrayBuffer>,
    redirect: "manual",
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  await put.arrayBuffer().catch(() => undefined);
  if (put.status !== 200 && put.status !== 201 && put.status !== 204)
    throw new Error(`Teamwork's file storage answered HTTP ${put.status}`);
  return ref;
}

export interface TeamworkTaskRef {
  token: string;
  apiBase: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** Where a task is now. */
export interface TeamworkTaskState {
  id: string;
  done: boolean;
  /** When a done task was completed (epoch ms), when Teamwork says. */
  completedAt?: number;
}

export type TeamworkResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** A task by its id (`GET /projects/api/v3/tasks/<id>.json`). Done when its
 *  status is `completed` (or, without a status, it has a completion time).
 *  A deleted task is out of play: answered as a 404. */
export async function getTeamworkTask(
  ref: TeamworkTaskRef,
  taskId: string,
): Promise<TeamworkResult<{ task: TeamworkTaskState }>> {
  let res;
  try {
    res = await teamworkRequest({ ...via(ref), method: "GET", path: `/projects/api/v3/tasks/${seg(taskId)}.json` });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: teamworkErrorMessage(res.status, res.body) };
  const task = isRecord(res.body) && isRecord(res.body.task) ? res.body.task : undefined;
  const id = idOf(task?.id);
  if (!task || !id) return { ok: false, status: res.status, error: "Teamwork returned an unexpected task body" };
  const status = str(task.status);
  if (status === "deleted") return { ok: false, status: 404, error: "The task was deleted in Teamwork" };
  const done = status ? status === "completed" : Boolean(task.completedAt ?? task.completedOn);
  const completedAt = done ? Date.parse(str(task.completedAt) ?? "") : Number.NaN;
  return { ok: true, task: { id, done, ...(Number.isFinite(completedAt) && { completedAt }) } };
}

/** Completes a task or reopens it (`PUT /tasks/<id>/complete.json` or
 *  `uncomplete.json`), unless it is already there, without firing webhooks. */
export async function setTeamworkTaskDone(
  ref: TeamworkTaskRef,
  task: TeamworkTaskState,
  done: boolean,
): Promise<TeamworkResult<object>> {
  if (task.done === done) return { ok: true };
  let res;
  try {
    res = await teamworkRequest({
      ...via(ref),
      method: "PUT",
      path: `/tasks/${seg(task.id)}/${done ? "complete" : "uncomplete"}.json?fireWebhook=false`,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status < 200 || res.status >= 300)
    return { ok: false, status: res.status, error: teamworkErrorMessage(res.status, res.body) };
  return { ok: true };
}
