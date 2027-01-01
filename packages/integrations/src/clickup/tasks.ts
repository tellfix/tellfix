import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { renderTicket, type Ticket, type TicketFiles, type UploadedFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import { isDoneStatus } from "./catalog.ts";
import { CLICKUP_APP_URL, UPLOAD_TIMEOUT_MS, clickupErrorMessage, clickupRequest, idOf, seg, str } from "./client.ts";

export interface ClickupTasksOptions {
  token: string;
  listId: string;
  /** The status new tasks start in. Absent: the list's first. */
  status?: string;
  /** Tag names put on every task. */
  tags?: string[];
  apiUrl?: string;
  /** Where links to tasks point. https://app.clickup.com by default. */
  appUrl?: string;
  fetch?: FetchLike;
}

/** What goes up. Files upload side by side and attach as each one lands, so
 *  the order a task lists them in can vary. */
const UPLOADS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that makes one ClickUp task per report in a list, its
 * description in Markdown. ClickUp attaches files to a task that exists, so
 * the task is made first with the public links; then the files are
 * uploaded as attachments, and the description is rewritten to show
 * ClickUp's copies. A file that won't upload keeps its public link.
 */
export function clickupTasks(options: ClickupTasksOptions): Destination {
  return {
    kind: "clickup",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const { title, body } = renderTicket(ticket);
        const tags = [...new Set((options.tags ?? []).map((t) => t.trim()).filter(Boolean))];
        const res = await clickupRequest({
          method: "POST",
          path: `/api/v2/list/${seg(options.listId)}/task`,
          token: options.token,
          body: {
            name: title,
            // ClickUp's field for a Markdown description; it wins over `description`.
            markdown_content: body,
            ...(options.status && { status: options.status }),
            ...(tags.length > 0 && { tags }),
          },
          apiUrl: options.apiUrl,
          fetch: options.fetch,
        });
        if (res.status !== 200 && res.status !== 201) {
          return { ok: false, status: res.status, error: clickupErrorMessage(res.status, res.body) };
        }
        const id = isRecord(res.body) ? idOf(res.body.id) : undefined;
        if (!id) return { ok: false, status: res.status, error: "ClickUp returned an unexpected task body" };
        const uploaded = await attach(options, id, ticket);
        if (Object.keys(uploaded).length > 0) {
          // The task is filed either way: a failure here leaves the public links.
          await clickupRequest({
            method: "PUT",
            path: `/api/v2/task/${seg(id)}`,
            token: options.token,
            body: { markdown_content: renderTicket(ticket, uploaded).body },
            apiUrl: options.apiUrl,
            fetch: options.fetch,
          }).catch(() => undefined);
        }
        return { ok: true, externalId: id, url: clickupTaskUrl(id, options.appUrl) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** Uploads the ticket's files to the task, one request each; the links to
 *  ClickUp's copies of those that went up. */
async function attach(options: ClickupTasksOptions, taskId: string, ticket: Ticket): Promise<UploadedFiles> {
  const settled = await uploadTicketFiles({
    files: ticket.files,
    keys: UPLOADS,
    upload: async ({ file, bytes }) => {
      const form = new FormData();
      form.append("attachment", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.contentType }), file.name);
      const res = await clickupRequest({
        method: "POST",
        path: `/api/v2/task/${seg(taskId)}/attachment`,
        token: options.token,
        body: form,
        apiUrl: options.apiUrl,
        timeoutMs: UPLOAD_TIMEOUT_MS,
        fetch: options.fetch,
      });
      return res.status === 200 || res.status === 201
        ? isRecord(res.body)
          ? str(res.body.url)
          : undefined
        : undefined;
    },
  });
  const urls: UploadedFiles = {};
  for (const entry of settled) {
    if (entry.ok && entry.value) urls[entry.key] = entry.value;
  }
  return urls;
}

/** Where a task is opened: `https://app.clickup.com/t/<id>`. */
export function clickupTaskUrl(taskId: string, appUrl = CLICKUP_APP_URL): string {
  return `${appUrl}/t/${encodeURIComponent(taskId)}`;
}

/** The task id in a link `clickupTaskUrl` made; null for anything else. */
export function parseClickupTaskUrl(url: string): string | null {
  const match = /\/t\/([A-Za-z0-9]+)$/.exec(url);
  return match?.[1] ?? null;
}

/** Where a task is now, as far as sync cares. */
export interface ClickupTaskNow {
  id: string;
  /** Its status's name. */
  status: string;
  /** In a status of type closed or done. */
  done: boolean;
  /** The list it is in now: a task can be moved to another. */
  listId: string;
}

export interface ClickupTaskRef {
  taskId: string;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** The task as it is now. `status` is ClickUp's on failure. */
export async function getClickupTask(
  ref: ClickupTaskRef,
): Promise<{ ok: true; task: ClickupTaskNow } | { ok: false; status?: number; error: string }> {
  let res;
  try {
    res = await clickupRequest({ method: "GET", path: `/api/v2/task/${seg(ref.taskId)}`, ...ref });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: clickupErrorMessage(res.status, res.body) };
  const b = res.body;
  const status = isRecord(b) && isRecord(b.status) ? b.status : null;
  const name = str(status?.status);
  const listId = isRecord(b) && isRecord(b.list) ? idOf(b.list.id) : undefined;
  if (!status || !name || !listId)
    return { ok: false, status: res.status, error: "ClickUp returned an unexpected task body" };
  return { ok: true, task: { id: ref.taskId, status: name, done: isDoneStatus(str(status.type)), listId } };
}

/** Moves the task to a status of its list, by name. */
export async function setClickupTaskStatus(
  ref: ClickupTaskRef,
  status: string,
): Promise<{ ok: true } | { ok: false; status?: number; error: string }> {
  let res;
  try {
    res = await clickupRequest({ method: "PUT", path: `/api/v2/task/${seg(ref.taskId)}`, body: { status }, ...ref });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: clickupErrorMessage(res.status, res.body) };
  return { ok: true };
}
