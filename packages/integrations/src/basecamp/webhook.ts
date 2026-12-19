import { isRecord } from "../github/client.ts";
import { idOf, str } from "./client.ts";

// Basecamp's webhooks (https://github.com/basecamp/bc3-api/blob/master/sections/webhooks.md).
// One is made on a project with the recording types it is for; Basecamp then
// POSTs each event as JSON to its HTTPS payload URL: `kind` (such as
// `todo_completed`) and the `recording` it is about, with its `bucket` (the
// project). Only a 2xx counts as delivered; Basecamp retries up to ten
// times, further apart each time, then turns the webhook off. It follows no
// redirects, and signs nothing: Tellfix gives each webhook an address no one
// can guess, and reads the to-do back from Basecamp before it changes a
// report, so an event says only which to-do to look at.

/** What a destination's webhook is made for: to-dos. */
export const BASECAMP_WEBHOOK_TYPES = ["Todo"] as const;

/** The kinds of event that move a report. */
const KINDS = new Set(["todo_completed", "todo_uncompleted"]);

/** The to-do an event says was completed or uncompleted, and its project;
 *  null for anything else. */
export function basecampTodoEvent(payload: unknown): { todoId: string; projectId: string } | null {
  if (!isRecord(payload) || !KINDS.has(str(payload.kind) ?? "")) return null;
  const recording = isRecord(payload.recording) ? payload.recording : null;
  if (str(recording?.type) !== "Todo") return null;
  const todoId = idOf(recording?.id);
  const projectId = isRecord(recording?.bucket) ? idOf(recording.bucket.id) : undefined;
  return todoId && projectId ? { todoId, projectId } : null;
}
