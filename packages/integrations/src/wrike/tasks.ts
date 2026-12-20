import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { renderTicketWrike, type Ticket, type TicketFile } from "../ticket.ts";
import { wrike, type WrikeCustomStatus, type WrikeWorkflow } from "./catalog.ts";
import { UPLOAD_TIMEOUT_MS, dataOf, idOf, seg, str, wrikeErrorMessage, wrikeRequest } from "./client.ts";

export interface WrikeTasksOptions {
  token: string;
  /** `https://<host>/api/v4`. */
  apiBase: string;
  /** The folder or project new tasks go in. */
  folderId: string;
  /** The folder or project feature requests go in instead. Absent: `folderId`. */
  featureFolderId?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * A destination that makes one Wrike task per report
 * (`POST /folders/<id>/tasks`): its title the report's, its description the
 * report in Wrike's HTML, which links the screenshot. The screenshot (the
 * crop, when there is one) is then attached to the task
 * (`POST /tasks/<id>/attachments`, the file as the body); if Wrike won't
 * take the file, it is asked to fetch the public copy (`url`); if that
 * fails too, the link in the description is what the task has. The report
 * links the task's permalink.
 */
export function wrikeTasks(options: WrikeTasksOptions): Destination {
  return {
    kind: "wrike",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const folder = ticket.kind === "feature" ? (options.featureFolderId ?? options.folderId) : options.folderId;
        const rendered = renderTicketWrike(ticket);
        const res = await wrikeRequest({
          ...via(options),
          method: "POST",
          path: `/folders/${seg(folder)}/tasks`,
          form: { title: rendered.title, description: rendered.body },
        });
        if (res.status !== 200 && res.status !== 201)
          return { ok: false, status: res.status, error: wrikeErrorMessage(res.status, res.body) };
        const task = dataOf(res.body)[0];
        const id = idOf(task?.id);
        if (!task || !id) return { ok: false, status: res.status, error: "Wrike returned an unexpected task body" };
        await attachImage(options, id, ticket);
        const permalink = str(task.permalink);
        return { ok: true, externalId: id, ...(permalink && /^https?:\/\//.test(permalink) && { url: permalink }) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** Attaches the image the description links (the crop, else the
 *  screenshot): the file itself, else Wrike fetching the public copy. Never
 *  throws: the description's link is the fallback. */
async function attachImage(options: WrikeTasksOptions, taskId: string, ticket: Ticket): Promise<void> {
  const cropped = Boolean(ticket.links.crop || ticket.files?.crop);
  const file: TicketFile | undefined = cropped ? ticket.files?.crop : ticket.files?.screenshot;
  const publicUrl = cropped ? ticket.links.crop : ticket.links.screenshot;
  const path = `/tasks/${seg(taskId)}/attachments`;
  if (file) {
    try {
      const bytes = await file.load();
      const res = await wrikeRequest({
        ...via(options),
        method: "POST",
        path,
        file: { bytes, name: file.name, contentType: file.contentType },
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      if (res.status === 200 || res.status === 201) return;
      console.error(`[integrations] Wrike would not take ${file.name}: ${wrikeErrorMessage(res.status, res.body)}`);
    } catch (err) {
      console.error(`[integrations] Wrike would not take ${file.name}:`, errorMessage(err));
    }
  }
  if (!publicUrl || !/^https?:\/\//.test(publicUrl)) return;
  try {
    const res = await wrikeRequest({
      ...via(options),
      method: "POST",
      path,
      form: { url: publicUrl },
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    if (res.status !== 200 && res.status !== 201) {
      console.error(`[integrations] Wrike would not fetch the screenshot: ${wrikeErrorMessage(res.status, res.body)}`);
    }
  } catch (err) {
    console.error("[integrations] Wrike would not fetch the screenshot:", errorMessage(err));
  }
}

export interface WrikeTaskRef {
  token: string;
  apiBase: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** Where a task is now. */
export interface WrikeTaskState {
  id: string;
  permalink?: string;
  /** Its status's group: Active, Completed, Deferred or Cancelled. */
  status: string;
  customStatusId?: string;
}

export type WrikeResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** Completed and Cancelled are done; Active and Deferred aren't. */
export function wrikeDone(status: string): boolean {
  return status === "Completed" || status === "Cancelled";
}

/** A task by its id (`GET /tasks/<id>`). A task in the recycle bin is out
 *  of play: answered as a 404. */
export async function getWrikeTask(ref: WrikeTaskRef, taskId: string): Promise<WrikeResult<{ task: WrikeTaskState }>> {
  return readTask(ref, `/tasks/${seg(taskId)}`);
}

/** The task a permalink opens (`GET /tasks?permalink=…`, an exact match):
 *  how a report's link is turned back into a task. */
export async function getWrikeTaskByPermalink(
  ref: WrikeTaskRef,
  permalink: string,
): Promise<WrikeResult<{ task: WrikeTaskState }>> {
  return readTask(ref, `/tasks?permalink=${encodeURIComponent(permalink)}`);
}

async function readTask(ref: WrikeTaskRef, path: string): Promise<WrikeResult<{ task: WrikeTaskState }>> {
  let res;
  try {
    res = await wrikeRequest({ ...via(ref), method: "GET", path });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: wrikeErrorMessage(res.status, res.body) };
  const row = dataOf(res.body)[0];
  if (!row) return { ok: false, status: 404, error: "The task isn't in Wrike any more" };
  const id = idOf(row.id);
  const status = str(row.status);
  if (!id || !status) return { ok: false, status: res.status, error: "Wrike returned an unexpected task body" };
  if (str(row.scope)?.startsWith("Rb")) return { ok: false, status: 404, error: "The task is in Wrike's recycle bin" };
  const permalink = str(row.permalink);
  const customStatusId = idOf(row.customStatusId);
  return { ok: true, task: { id, status, ...(permalink && { permalink }), ...(customStatusId && { customStatusId }) } };
}

/**
 * The status to give a task to move it to done (`Completed`) or back
 * (`Active`) in its own workflow: the workflow its custom status is in, that
 * workflow's standard status of the group (else its first shown one).
 * Undefined when the task's workflow isn't among `workflows`; the legacy
 * `status` is set then.
 */
export function wrikeStatusFor(
  workflows: readonly WrikeWorkflow[],
  customStatusId: string | undefined,
  done: boolean,
): WrikeCustomStatus | undefined {
  if (!customStatusId) return undefined;
  const workflow = workflows.find((w) => w.statuses.some((s) => s.id === customStatusId));
  if (!workflow) return undefined;
  const group = done ? "Completed" : "Active";
  const shown = workflow.statuses.filter((s) => s.group === group && !s.hidden);
  return shown.find((s) => s.standard) ?? shown[0];
}

/**
 * Moves a task to done or back, unless it is already there: in its own
 * workflow when it has one (a custom status of the Completed or Active
 * group), else with the legacy `status`. Reopening never picks Deferred.
 * `spaceId` is where the space's own workflows are looked up.
 */
export async function setWrikeTaskDone(
  ref: WrikeTaskRef,
  task: WrikeTaskState,
  done: boolean,
  spaceId: string,
): Promise<WrikeResult<object>> {
  if (wrikeDone(task.status) === done) return { ok: true };
  let form: Record<string, string>;
  try {
    const workflows = task.customStatusId ? await wrike({ ...via(ref) }).workflows(spaceId) : [];
    const target = wrikeStatusFor(workflows, task.customStatusId, done);
    form = target ? { customStatus: target.id } : { status: done ? "Completed" : "Active" };
  } catch (err) {
    const status =
      typeof err === "object" && err && "status" in err && typeof err.status === "number" ? err.status : undefined;
    return { ok: false, ...(status !== undefined && { status }), error: errorMessage(err) };
  }
  let res;
  try {
    res = await wrikeRequest({ ...via(ref), method: "PUT", path: `/tasks/${seg(task.id)}`, form });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: wrikeErrorMessage(res.status, res.body) };
  return { ok: true };
}

function via(ref: { token: string; apiBase: string; fetch?: FetchLike; sleep?: (ms: number) => Promise<void> }) {
  return {
    token: ref.token,
    apiBase: ref.apiBase,
    ...(ref.fetch && { fetch: ref.fetch }),
    ...(ref.sleep && { sleep: ref.sleep }),
  };
}
