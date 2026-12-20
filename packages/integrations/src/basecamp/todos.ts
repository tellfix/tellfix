import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { seg, UPLOAD_TIMEOUT_MS } from "../http.ts";
import { isRecord, str } from "../json.ts";
import { renderTicketBasecamp, type Ticket } from "../ticket.ts";
import { BASECAMP_APP_URL, basecampErrorMessage, basecampRequest, idOf } from "./client.ts";

export interface BasecampTodosOptions {
  token: string;
  accountId: string;
  projectId: string;
  /** The to-do list new to-dos go in. */
  todolistId: string;
  /** The to-do list feature requests go in instead. Absent: `todolistId`. */
  featureTodolistId?: string;
  apiUrl?: string;
  /** Where links to to-dos point. https://3.basecamp.com by default. */
  appUrl?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * A destination that makes one Basecamp to-do per report: its title the
 * report's, its description the report in Basecamp's rich text. Basecamp
 * takes a file into an account first (`POST /attachments.json`) and hands
 * back an `attachable_sgid`, which a `<bc-attachment>` in the description
 * puts in place, once. So the screenshot (the crop, when there is one) is
 * uploaded before the to-do is made; if it won't upload, or Basecamp won't
 * take the to-do with it, the description links the public copy instead.
 */
export function basecampTodos(options: BasecampTodosOptions): Destination {
  return {
    kind: "basecamp",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const sgid = await uploadImage(options, ticket);
        const list = ticket.kind === "feature" ? (options.featureTodolistId ?? options.todolistId) : options.todolistId;
        const create = (imageSgid?: string) => {
          const rich = renderTicketBasecamp(ticket, imageSgid ? { imageSgid } : {});
          return basecampRequest({
            ...via(options),
            method: "POST",
            path: `/todolists/${seg(list)}/todos.json`,
            body: { content: rich.title, description: rich.body },
          });
        };
        let res = await create(sgid);
        // An attachment Basecamp won't put in (not finished, or used): the link instead.
        if (sgid && (res.status === 422 || res.status === 400)) res = await create();
        if (res.status !== 201 && res.status !== 200) {
          return { ok: false, status: res.status, error: basecampErrorMessage(res.status, res.body) };
        }
        const id = isRecord(res.body) ? idOf(res.body.id) : undefined;
        if (!id) return { ok: false, status: res.status, error: "Basecamp returned an unexpected to-do body" };
        return {
          ok: true,
          externalId: id,
          url: basecampTodoUrl(options.accountId, options.projectId, id, options.appUrl),
        };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** Uploads the image the description shows (the crop, else the
 *  screenshot): its `attachable_sgid`, or nothing when it won't go up. */
async function uploadImage(options: BasecampTodosOptions, ticket: Ticket): Promise<string | undefined> {
  const file = ticket.links.crop || ticket.files?.crop ? ticket.files?.crop : ticket.files?.screenshot;
  if (!file) return undefined;
  try {
    const bytes = await file.load();
    const res = await basecampRequest({
      ...via(options),
      method: "POST",
      path: `/attachments.json?name=${encodeURIComponent(file.name)}`,
      body: bytes,
      contentType: file.contentType,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    if (res.status !== 201 && res.status !== 200) {
      console.error(
        `[integrations] Basecamp would not take ${file.name}: ${basecampErrorMessage(res.status, res.body)}`,
      );
      return undefined;
    }
    return isRecord(res.body) ? str(res.body.attachable_sgid) || undefined : undefined;
  } catch (err) {
    console.error(`[integrations] Basecamp would not take ${file.name}:`, errorMessage(err));
    return undefined;
  }
}

/** Where a to-do is opened:
 *  `https://3.basecamp.com/<account>/buckets/<project>/todos/<to-do>`, the
 *  form Basecamp's own `app_url` takes. */
export function basecampTodoUrl(
  accountId: string,
  projectId: string,
  todoId: string,
  appUrl = BASECAMP_APP_URL,
): string {
  return `${appUrl}/${seg(accountId)}/buckets/${seg(projectId)}/todos/${seg(todoId)}`;
}

/** The account, project and to-do in a link `basecampTodoUrl` made; null
 *  for anything else. */
export function parseBasecampTodoUrl(url: string): { accountId: string; projectId: string; todoId: string } | null {
  const [, accountId, projectId, todoId] = /\/(\d+)\/buckets\/(\d+)\/todos\/(\d+)$/.exec(url) ?? [];
  return accountId && projectId && todoId ? { accountId, projectId, todoId } : null;
}

export interface BasecampTodoRef {
  accountId: string;
  todoId: string;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export type BasecampResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** Whether the to-do is completed now. `status` is Basecamp's on failure. */
export async function getBasecampTodo(ref: BasecampTodoRef): Promise<BasecampResult<{ completed: boolean }>> {
  let res;
  try {
    res = await basecampRequest({ ...via(ref), method: "GET", path: `/todos/${seg(ref.todoId)}.json` });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: basecampErrorMessage(res.status, res.body) };
  if (!isRecord(res.body) || typeof res.body.completed !== "boolean") {
    return { ok: false, status: res.status, error: "Basecamp returned an unexpected to-do body" };
  }
  // A trashed or archived to-do is out of play: treated as unreadable.
  const status = str(res.body.status);
  if (status && status !== "active") return { ok: false, status: 404, error: `The to-do is ${status} in Basecamp` };
  return { ok: true, completed: res.body.completed };
}

/** Completes the to-do (`POST …/completion.json`), or uncompletes it (`DELETE`). */
export async function setBasecampTodoCompleted(
  ref: BasecampTodoRef,
  completed: boolean,
): Promise<BasecampResult<object>> {
  let res;
  try {
    res = await basecampRequest({
      ...via(ref),
      method: completed ? "POST" : "DELETE",
      path: `/todos/${seg(ref.todoId)}/completion.json`,
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 204 && res.status !== 200)
    return { ok: false, status: res.status, error: basecampErrorMessage(res.status, res.body) };
  return { ok: true };
}

function via(ref: {
  token: string;
  accountId: string;
  apiUrl?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}) {
  return {
    token: ref.token,
    accountId: ref.accountId,
    ...(ref.apiUrl && { apiUrl: ref.apiUrl }),
    ...(ref.fetch && { fetch: ref.fetch }),
    ...(ref.sleep && { sleep: ref.sleep }),
  };
}
