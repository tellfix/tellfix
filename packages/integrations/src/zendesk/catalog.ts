import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { ZendeskApiError, arrayOf, idOf, str, zendeskGet, zendeskRequest } from "./client.ts";

export interface ZendeskCatalogOptions {
  token: string;
  /** The account's address (`zendeskBaseUrl`). */
  baseUrl: string;
  fetch?: FetchLike;
}

/** Who a token acts as. */
export interface ZendeskUser {
  id: string;
  name: string;
  /** `admin`, `agent` or `end-user`: only an admin can make webhooks and triggers. */
  role: string;
}

export interface ZendeskGroup {
  id: string;
  name: string;
}

/** The tag every ticket Tellfix files carries, which the status trigger
 *  looks for. */
export const ZENDESK_TAG = "tellfix";

/** Lookups for setting a destination up, and the webhook and trigger status
 *  sync needs. These throw `ZendeskApiError`. */
export interface ZendeskCatalog {
  /** Who the token is: proves it works. */
  me(): Promise<ZendeskUser>;
  /** The groups tickets can be assigned to, by name. */
  groups(): Promise<ZendeskGroup[]>;
  /**
   * Makes a webhook that a trigger can call, and returns its id and the
   * secret Zendesk signs each request with.
   */
  addWebhook(hook: { name: string; endpoint: string }): Promise<{ id: string; secret: string }>;
  /** Whether Zendesk still has the webhook and it is active. */
  webhookActive(id: string): Promise<boolean>;
  /** Removes a webhook. Resolves false when Zendesk has no such webhook. */
  deleteWebhook(id: string): Promise<boolean>;
  /**
   * Makes the trigger that calls `webhookId` with the ticket's id whenever
   * the status of a ticket tagged `tellfix` changes.
   */
  addStatusTrigger(trigger: { title: string; webhookId: string }): Promise<{ id: string }>;
  /** Whether Zendesk still has the trigger and it is active. */
  triggerActive(id: string): Promise<boolean>;
  /** Removes a trigger. Resolves false when Zendesk has no such trigger. */
  deleteTrigger(id: string): Promise<boolean>;
}

/** Pages followed at most: 100 groups each. */
const MAX_PAGES = 20;

export function zendesk(options: ZendeskCatalogOptions): ZendeskCatalog {
  const get = (path: string) => zendeskGet(path, options);
  const unexpected = (what: string) => new ZendeskApiError(502, { error: `Zendesk returned an unexpected ${what} body` });
  const remove = async (path: string) => {
    const res = await zendeskRequest({ method: "DELETE", path, ...options });
    if (res.status === 200 || res.status === 204) return true;
    if (res.status === 404) return false;
    throw new ZendeskApiError(res.status, res.body);
  };
  return {
    async me() {
      const body = await get("/api/v2/users/me");
      const user = isRecord(body) && isRecord(body.user) ? body.user : null;
      const id = idOf(user?.id);
      if (!user || !id) throw unexpected("user");
      return { id, name: str(user.name) ?? str(user.email) ?? id, role: str(user.role) ?? "end-user" };
    },
    async groups() {
      const out: ZendeskGroup[] = [];
      let path: string | null = "/api/v2/groups/assignable?page[size]=100";
      for (let page = 0; path && page < MAX_PAGES; page++) {
        const body = await get(path);
        if (!isRecord(body)) throw unexpected("groups");
        for (const g of arrayOf(body.groups)) {
          const id = idOf(g.id);
          if (id && g.deleted !== true) out.push({ id, name: str(g.name) ?? id });
        }
        path = nextPath(body, options.baseUrl);
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    async addWebhook(hook) {
      const res = await zendeskRequest({
        method: "POST",
        path: "/api/v2/webhooks",
        body: {
          webhook: {
            name: hook.name,
            status: "active",
            endpoint: hook.endpoint,
            http_method: "POST",
            request_format: "json",
            subscriptions: ["conditional_ticket_events"],
          },
        },
        ...options,
      });
      if (res.status !== 201 && res.status !== 200) throw new ZendeskApiError(res.status, res.body);
      const id = isRecord(res.body) && isRecord(res.body.webhook) ? str(res.body.webhook.id) : undefined;
      if (!id) throw unexpected("webhook");
      let secret: string | undefined;
      try {
        const signing = await get(`/api/v2/webhooks/${encodeURIComponent(id)}/signing_secret`);
        secret = isRecord(signing) && isRecord(signing.signing_secret) ? str(signing.signing_secret.secret) : undefined;
      } catch (err) {
        await remove(`/api/v2/webhooks/${encodeURIComponent(id)}`).catch(() => false);
        throw err;
      }
      if (!secret) {
        await remove(`/api/v2/webhooks/${encodeURIComponent(id)}`).catch(() => false);
        throw unexpected("signing secret");
      }
      return { id, secret };
    },
    async webhookActive(id) {
      const res = await zendeskRequest({ method: "GET", path: `/api/v2/webhooks/${encodeURIComponent(id)}`, ...options });
      if (res.status === 404) return false;
      if (res.status !== 200) throw new ZendeskApiError(res.status, res.body);
      const hook = isRecord(res.body) && isRecord(res.body.webhook) ? res.body.webhook : null;
      return str(hook?.status) === "active";
    },
    deleteWebhook(id) {
      return remove(`/api/v2/webhooks/${encodeURIComponent(id)}`);
    },
    async addStatusTrigger(trigger) {
      const res = await zendeskRequest({
        method: "POST",
        path: "/api/v2/triggers",
        body: {
          trigger: {
            title: trigger.title,
            active: true,
            conditions: {
              all: [
                { field: "status", operator: "changed" },
                { field: "current_tags", operator: "includes", value: ZENDESK_TAG },
              ],
              any: [],
            },
            actions: [
              {
                field: "notification_webhook",
                // The ticket's id is all Tellfix reads: where the ticket is
                // now comes from Zendesk itself.
                value: [trigger.webhookId, JSON.stringify({ ticket_id: "{{ticket.id}}" })],
              },
            ],
          },
        },
        ...options,
      });
      if (res.status !== 201 && res.status !== 200) throw new ZendeskApiError(res.status, res.body);
      const id = isRecord(res.body) && isRecord(res.body.trigger) ? idOf(res.body.trigger.id) : undefined;
      if (!id) throw unexpected("trigger");
      return { id };
    },
    async triggerActive(id) {
      const res = await zendeskRequest({ method: "GET", path: `/api/v2/triggers/${encodeURIComponent(id)}`, ...options });
      if (res.status === 404) return false;
      if (res.status !== 200) throw new ZendeskApiError(res.status, res.body);
      const trigger = isRecord(res.body) && isRecord(res.body.trigger) ? res.body.trigger : null;
      return trigger?.active === true;
    },
    deleteTrigger(id) {
      return remove(`/api/v2/triggers/${encodeURIComponent(id)}`);
    },
  };
}

/** The next page a cursor-paged list names, as a path on the same account. */
function nextPath(body: Record<string, unknown>, baseUrl: string): string | null {
  const meta = isRecord(body.meta) ? body.meta : {};
  if (meta.has_more !== true) return null;
  const next = isRecord(body.links) ? str(body.links.next) : undefined;
  if (!next?.startsWith(`${baseUrl}/`)) return null;
  return next.slice(baseUrl.length);
}
