import { base64url, fromBase64url, utf8 } from "../encoding.ts";
import type { FetchLike, TokenSource } from "../destination.ts";
import { JiraApiError, idOf, isRecord, jiraCall, jiraUrl, records, str } from "./client.ts";

// Jira's dynamic webhooks, as an OAuth 2.0 app registers them: for the
// account that connected, on one site, at the app's one webhook URL. Each
// lives 30 days unless refreshed.

export interface JiraWebhookCall {
  cloudId: string;
  token: TokenSource;
  apiUrl?: string;
  fetch?: FetchLike;
}

/** The events Tellfix listens for: issue updates (status) and new comments. */
export const JIRA_WEBHOOK_EVENTS = ["jira:issue_updated", "comment_created"] as const;

/** `project IN (10000, 10001)`: the projects whose issues are watched, by id,
 *  which outlives a project's key being changed. */
export function jiraProjectsJql(projectIds: string[]): string {
  const ids = [...new Set(projectIds)].filter((id) => /^\d+$/.test(id)).sort((a, b) => Number(a) - Number(b));
  return `project IN (${ids.join(", ")})`;
}

/**
 * Registers one webhook at `url` for issue updates matching `jql`. Returns
 * its id. Jira answers 200 with an error per webhook it refused, which is
 * thrown as a `JiraApiError` like any other refusal.
 */
export async function registerJiraWebhook(
  call: JiraWebhookCall & { url: string; jql: string },
): Promise<{ id: string }> {
  const body = await jiraCall({
    method: "POST",
    url: jiraUrl(call.apiUrl, call.cloudId, "webhook"),
    token: call.token,
    body: { url: call.url, webhooks: [{ events: [...JIRA_WEBHOOK_EVENTS], jqlFilter: call.jql }] },
    fetch: call.fetch,
  });
  const [result] = records(isRecord(body) ? body.webhookRegistrationResult : undefined);
  const id = result && idOf(result.createdWebhookId);
  if (id) return { id };
  const errors = result && Array.isArray(result.errors) ? result.errors.filter((e) => typeof e === "string") : [];
  throw new JiraApiError(422, body, errors.length > 0 ? errors.join(" ") : "Jira didn't register the webhook");
}

/** Pushes the webhooks' expiry 30 days out. Returns the new expiry
 *  (epoch milliseconds), when Jira says. */
export async function refreshJiraWebhooks(call: JiraWebhookCall & { ids: string[] }): Promise<{ expiresAt?: number }> {
  const body = await jiraCall({
    method: "PUT",
    url: jiraUrl(call.apiUrl, call.cloudId, "webhook/refresh"),
    token: call.token,
    body: { webhookIds: call.ids.map(Number) },
    fetch: call.fetch,
  });
  const when = isRecord(body)
    ? (str(body.expirationDate) ?? (typeof body.expirationDate === "number" ? body.expirationDate : undefined))
    : undefined;
  const ms = when === undefined ? Number.NaN : typeof when === "number" ? when : Date.parse(when);
  return Number.isFinite(ms) ? { expiresAt: ms } : {};
}

/** Removes the webhooks. One that is already gone is no error. */
export async function deleteJiraWebhooks(call: JiraWebhookCall & { ids: string[] }): Promise<void> {
  await jiraCall(
    {
      method: "DELETE",
      url: jiraUrl(call.apiUrl, call.cloudId, "webhook"),
      token: call.token,
      body: { webhookIds: call.ids.map(Number) },
      fetch: call.fetch,
    },
    [200, 202, 204, 404],
  );
}

/** How far past its expiry a token is still taken: clocks drift. */
const LEEWAY_SECONDS = 60;

/**
 * Checks the JWT Jira sends with a webhook delivery (`Authorization: Bearer
 * <jwt>`): HS256, signed with the app's client secret, not expired, and for
 * this app (`aud`, the client id). Never throws.
 */
export async function verifyJiraWebhookJwt(
  authorization: string | null | undefined,
  options: { secret: string; audience: string; now?: () => number },
): Promise<boolean> {
  const jwt = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "")?.[1];
  if (!jwt || !options.secret) return false;
  const parts = jwt.split(".");
  if (parts.length !== 3) return false;
  const [head, payload, signature] = parts as [string, string, string];
  try {
    const header = JSON.parse(new TextDecoder().decode(fromBase64url(head))) as unknown;
    if (!isRecord(header) || header.alg !== "HS256") return false;
    const key = await crypto.subtle.importKey("raw", utf8(options.secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "verify",
    ]);
    if (!(await crypto.subtle.verify("HMAC", key, fromBase64url(signature), utf8(`${head}.${payload}`)))) return false;
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as unknown;
    if (!isRecord(claims)) return false;
    const now = (options.now ?? Date.now)() / 1000;
    if (typeof claims.exp !== "number" || claims.exp + LEEWAY_SECONDS < now) return false;
    if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_SECONDS > now) return false;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return aud.includes(options.audience);
  } catch {
    return false;
  }
}

/** A JWT as Jira signs a webhook delivery: for tests and the local fake. */
export async function signJiraWebhookJwt(claims: Record<string, unknown>, secret: string): Promise<string> {
  const head = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(claims));
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(`${head}.${body}`)));
  return `${head}.${body}.${base64url(sig)}`;
}
