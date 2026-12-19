import { fromHex, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import { idOf, str } from "./client.ts";

// Teamwork's webhooks (https://apidocs.teamwork.com/guides/teamwork/setting-up-webhooks).
// A version 2 webhook made with a `token` signs every delivery: the
// `X-Projects-Signature` header is the HMAC-SHA256 of the raw body, keyed
// with the token, as lowercase hex. `X-Projects-Event` names the event
// (TASK.COMPLETED, TASK.REOPENED, …). A JSON body names the thing the event
// is about by its kind (`{ "task": { "id": … }, "eventCreator": … }`);
// Teamwork publishes no sample for task events, so the task's id is also
// read from a top-level `id`, as its delete events send it. Only a 200
// within 5 seconds counts as delivered; a failed delivery is tried again
// once an hour, three times, then dropped, and a webhook that drops three
// events is turned off.

async function hmac(secret: string, data: string | Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = typeof data === "string" ? utf8(data) : Uint8Array.from(data);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
}

/** Whether `header` is the HMAC-SHA256 of the raw body keyed with `token`,
 *  as hex. Compared in constant time. */
export async function verifyTeamworkSignature(rawBody: string | Uint8Array, header: string | undefined, token: string): Promise<boolean> {
  if (!header || !token) return false;
  const value = header.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(value)) return false;
  const given = fromHex(value.toLowerCase());
  const want = await hmac(token, rawBody);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= (want[i] ?? 0) ^ (given[i] ?? 0);
  return diff === 0;
}

/** The signature Teamwork sends for a body: how the fake and the tests sign. */
export async function teamworkSign(token: string, data: string | Uint8Array): Promise<string> {
  return [...(await hmac(token, data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The task events status sync listens for. */
const TASK_EVENTS = new Set(["TASK.COMPLETED", "TASK.REOPENED"]);

/** The task a delivery is about, when it is a completed or reopened task:
 *  the event from `X-Projects-Event` (or the body's `event`), the id from
 *  the body. Null for anything else. */
export function teamworkTaskEvent(payload: unknown, eventHeader: string | undefined): { event: string; taskId: string } | null {
  if (!isRecord(payload)) return null;
  const event = (eventHeader ?? str(payload.event) ?? "").trim().toUpperCase();
  if (!TASK_EVENTS.has(event)) return null;
  const taskId = (isRecord(payload.task) ? idOf(payload.task.id) : undefined) ?? idOf(payload.id) ?? idOf(payload.taskId);
  return taskId ? { event, taskId } : null;
}
