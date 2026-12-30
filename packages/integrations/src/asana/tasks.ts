import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { renderTicket, renderTicketAsana, type Ticket, type TicketFiles, type UploadedFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import { ASANA_APP_URL, UPLOAD_TIMEOUT_MS, asanaErrorMessage, asanaRequest, dataOf, seg, str } from "./client.ts";

export interface AsanaTasksOptions {
  token: string;
  /** Where links to tasks point: the workspace is part of a task's link. */
  workspaceId: string;
  projectId: string;
  /** The section new tasks go in. Absent: the project's first. */
  sectionId?: string;
  /** The section feature requests go in instead. Absent: `sectionId`. */
  featureSectionId?: string;
  apiUrl?: string;
  /** Where links to tasks point. https://app.asana.com by default. */
  appUrl?: string;
  fetch?: FetchLike;
}

/** What goes up. Files upload side by side and attach as each one lands, so
 *  the order a task lists them in can vary. */
const UPLOADS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that makes one Asana task per report in a project, its
 * description in Asana's rich text (`html_notes`), or in plain `notes` if
 * Asana won't take that. Asana attaches files to a task that exists, so the
 * task is made first with the public links; then the files are uploaded
 * and the description is written again to show the screenshot (or the
 * crop) inline and link Asana's copies of the rest. A file that won't
 * upload keeps its public link; a section that won't take the task leaves
 * it in the project's first.
 */
export function asanaTasks(options: AsanaTasksOptions): Destination {
  return {
    kind: "asana",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const rich = renderTicketAsana(ticket);
        const create = (notes: { html_notes: string } | { notes: string }) =>
          asanaRequest({
            method: "POST",
            path: "/tasks?opt_fields=gid",
            token: options.token,
            body: { name: rich.title, projects: [options.projectId], ...notes },
            apiUrl: options.apiUrl,
            fetch: options.fetch,
          });
        let plain = false;
        let res = await create({ html_notes: rich.body });
        if (res.status === 400) {
          // Rich text Asana won't parse: the same report as plain text.
          plain = true;
          res = await create({ notes: renderTicket(ticket).body });
        }
        if (res.status !== 201 && res.status !== 200)
          return { ok: false, status: res.status, error: asanaErrorMessage(res.status, res.body) };
        const data = dataOf(res.body);
        const id = isRecord(data) ? str(data.gid) : undefined;
        if (!id) return { ok: false, status: res.status, error: "Asana returned an unexpected task body" };

        const section = ticket.kind === "feature" ? (options.featureSectionId ?? options.sectionId) : options.sectionId;
        if (section) await addToSection(options, section, id);

        const { uploaded, imageGid } = await attach(options, id, ticket);
        if (Object.keys(uploaded).length > 0) await rewrite(options, id, ticket, plain, uploaded, imageGid);
        return { ok: true, externalId: id, url: asanaTaskUrl(options.workspaceId, id, options.appUrl) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** Puts the task in a section. The task is filed either way. */
async function addToSection(options: AsanaTasksOptions, sectionId: string, taskId: string): Promise<void> {
  try {
    const res = await asanaRequest({
      method: "POST",
      path: `/sections/${seg(sectionId)}/addTask`,
      token: options.token,
      body: { task: taskId },
      apiUrl: options.apiUrl,
      fetch: options.fetch,
    });
    if (res.status !== 200 && res.status !== 201) {
      console.error(
        `[integrations] Asana would not put task ${taskId} in section ${sectionId}: ${asanaErrorMessage(res.status, res.body)}`,
      );
    }
  } catch (err) {
    console.error(`[integrations] Asana would not put task ${taskId} in section ${sectionId}:`, errorMessage(err));
  }
}

/** Uploads the ticket's files to the task, one request each: the links to
 *  Asana's copies of those that went up, and the gid of the image the
 *  description shows (the crop, else the screenshot). */
async function attach(
  options: AsanaTasksOptions,
  taskId: string,
  ticket: Ticket,
): Promise<{ uploaded: UploadedFiles; imageGid?: string }> {
  const settled = await uploadTicketFiles({
    files: ticket.files,
    keys: UPLOADS,
    upload: async ({ file, bytes }) => {
      const form = new FormData();
      form.append("parent", taskId);
      form.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.contentType }), file.name);
      const res = await asanaRequest({
        method: "POST",
        path: "/attachments?opt_fields=gid,permanent_url",
        token: options.token,
        body: form,
        apiUrl: options.apiUrl,
        timeoutMs: UPLOAD_TIMEOUT_MS,
        fetch: options.fetch,
      });
      const data = dataOf(res.body);
      if ((res.status !== 200 && res.status !== 201) || !isRecord(data)) return null;
      return { gid: str(data.gid), url: str(data.permanent_url) };
    },
  });
  const uploaded: UploadedFiles = {};
  const gids: Partial<Record<keyof TicketFiles, string>> = {};
  for (const entry of settled) {
    if (!entry.ok || !entry.value) continue;
    if (entry.value.gid) gids[entry.key] = entry.value.gid;
    if (entry.value.url) uploaded[entry.key] = entry.value.url;
  }
  // The image the description shows is the crop when there is one.
  const imageGid = ticket.links.crop || ticket.files?.crop ? gids.crop : gids.screenshot;
  return { uploaded, ...(imageGid && { imageGid }) };
}

/** Writes the description again with Asana's copies of the files. The task
 *  is filed either way: a failure here leaves the public links. */
async function rewrite(
  options: AsanaTasksOptions,
  taskId: string,
  ticket: Ticket,
  plain: boolean,
  uploaded: UploadedFiles,
  imageGid: string | undefined,
): Promise<void> {
  const put = (body: object) =>
    asanaRequest({
      method: "PUT",
      path: `/tasks/${seg(taskId)}?opt_fields=gid`,
      token: options.token,
      body,
      apiUrl: options.apiUrl,
      fetch: options.fetch,
    });
  try {
    if (plain) {
      await put({ notes: renderTicket(ticket, uploaded).body });
      return;
    }
    const res = await put({ html_notes: renderTicketAsana(ticket, { uploaded, ...(imageGid && { imageGid }) }).body });
    // An inline image Asana won't take: links only.
    if (res.status === 400 && imageGid) await put({ html_notes: renderTicketAsana(ticket, { uploaded }).body });
  } catch {
    // Keeps the public links.
  }
}

/** Where a task is opened: `https://app.asana.com/1/<workspace>/task/<task>`,
 *  the form Asana's own `permalink_url` takes. */
export function asanaTaskUrl(workspaceId: string, taskId: string, appUrl = ASANA_APP_URL): string {
  return `${appUrl}/1/${encodeURIComponent(workspaceId)}/task/${encodeURIComponent(taskId)}`;
}

/** The task gid in a link `asanaTaskUrl` made; null for anything else. */
export function parseAsanaTaskUrl(url: string): string | null {
  const match = /\/task\/(\d+)$/.exec(url);
  return match?.[1] ?? null;
}

export interface AsanaTaskRef {
  taskId: string;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

export type AsanaResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** Whether the task is completed now. `status` is Asana's on failure. */
export async function getAsanaTask(ref: AsanaTaskRef): Promise<AsanaResult<{ completed: boolean }>> {
  let res;
  try {
    res = await asanaRequest({ method: "GET", path: `/tasks/${seg(ref.taskId)}?opt_fields=completed`, ...via(ref) });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: asanaErrorMessage(res.status, res.body) };
  const data = dataOf(res.body);
  if (!isRecord(data) || typeof data.completed !== "boolean") {
    return { ok: false, status: res.status, error: "Asana returned an unexpected task body" };
  }
  return { ok: true, completed: data.completed };
}

/** Marks the task complete, or not. */
export async function setAsanaTaskCompleted(ref: AsanaTaskRef, completed: boolean): Promise<AsanaResult<object>> {
  let res;
  try {
    res = await asanaRequest({
      method: "PUT",
      path: `/tasks/${seg(ref.taskId)}?opt_fields=completed`,
      body: { completed },
      ...via(ref),
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: asanaErrorMessage(res.status, res.body) };
  return { ok: true };
}

function via(ref: AsanaTaskRef) {
  return { token: ref.token, apiUrl: ref.apiUrl, fetch: ref.fetch };
}
