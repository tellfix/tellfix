import type { IntegrationProvider } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";
import * as asana from "./asana.ts";
import * as basecamp from "./basecamp.ts";
import * as clickup from "./clickup.ts";
import * as monday from "./monday.ts";
import * as teamwork from "./teamwork.ts";
import * as wrike from "./wrike.ts";
import * as zendesk from "./zendesk.ts";

export type WebhookCleanupDeps = Pick<Deps, "store" | "integrations" | "options">;

export interface WebhookCleanupEntry {
  readonly provider: IntegrationProvider;
  readonly prepareProjectRemover: (
    deps: WebhookCleanupDeps,
    projectId: string,
    connectionId?: string,
  ) => Promise<() => Promise<void>>;
  readonly removeConnectionWebhooks: (
    deps: WebhookCleanupDeps,
    integrations: IntegrationStore,
    conn: ConnectionRecord,
  ) => Promise<void>;
}

const NOOP_REMOVER = async () => {};

/**
 * Webhook-backed providers that clean up remote webhooks on project deletion,
 * destination deletion, and active connection disconnect, in execution order.
 */
export const WEBHOOK_CLEANUP_REGISTRY: readonly WebhookCleanupEntry[] = [
  {
    provider: "clickup",
    prepareProjectRemover: (d, pid, cid) => clickup.projectWebhookRemover(d.store, d.integrations.clickup, pid, cid),
    removeConnectionWebhooks: async (d, _i, c) => {
      if (d.integrations.clickup)
        await clickup.removeConnectionWebhooks(d.integrations.clickup, d.options.publicUrl, c);
    },
  },
  {
    provider: "asana",
    prepareProjectRemover: (d, pid, cid) =>
      asana.projectWebhookRemover(d.store, d.integrations.asana, d.options.publicUrl, pid, cid),
    removeConnectionWebhooks: async (d, i, c) => {
      if (d.integrations.asana) await asana.removeConnectionWebhooks(d.integrations.asana, i, d.options.publicUrl, c);
    },
  },
  {
    provider: "zendesk",
    prepareProjectRemover: (d, pid, cid) => zendesk.zendeskWebhookRemover(d.store, d.integrations.zendesk, pid, cid),
    removeConnectionWebhooks: async (d, _i, c) => {
      if (d.integrations.zendesk) await zendesk.removeConnectionZendeskWebhooks(d.store, d.integrations.zendesk, c);
    },
  },
  {
    provider: "monday",
    prepareProjectRemover: (d, pid, cid) =>
      monday.projectWebhookRemover(d.store, d.integrations.monday, d.options.publicUrl, pid, cid),
    removeConnectionWebhooks: async (d, i, c) => {
      if (d.integrations.monday)
        await monday.removeConnectionWebhooks(d.integrations.monday, i, d.options.publicUrl, c);
    },
  },
  {
    provider: "basecamp",
    prepareProjectRemover: (d, pid, cid) =>
      basecamp.projectWebhookRemover(d.store, d.integrations.basecamp, d.options.publicUrl, pid, cid),
    removeConnectionWebhooks: async (d, i, c) => {
      if (d.integrations.basecamp)
        await basecamp.removeConnectionWebhooks(d.integrations.basecamp, i, d.options.publicUrl, c);
    },
  },
  {
    provider: "wrike",
    prepareProjectRemover: (d, pid, cid) =>
      wrike.projectWebhookRemover(d.store, d.integrations.wrike, d.options.publicUrl, pid, cid),
    removeConnectionWebhooks: async (d, i, c) => {
      if (d.integrations.wrike) await wrike.removeConnectionWebhooks(d.integrations.wrike, i, d.options.publicUrl, c);
    },
  },
  {
    provider: "teamwork",
    prepareProjectRemover: (d, pid, cid) => teamwork.projectWebhookRemover(d.store, d.integrations.teamwork, pid, cid),
    removeConnectionWebhooks: async (d, i, c) => {
      if (d.integrations.teamwork) await teamwork.removeConnectionWebhooks(d.integrations.teamwork, i, c);
    },
  },
];

const REGISTRY_BY_PROVIDER = new Map(WEBHOOK_CLEANUP_REGISTRY.map((entry) => [entry.provider, entry]));

/** Prepares webhook removers for every registry provider on a project, invoking them in registry order. */
export async function prepareProjectWebhookRemovers(
  deps: WebhookCleanupDeps,
  projectId: string,
): Promise<() => Promise<void>> {
  const removers: Array<() => Promise<void>> = [];
  for (const entry of WEBHOOK_CLEANUP_REGISTRY) {
    removers.push(await entry.prepareProjectRemover(deps, projectId));
  }
  return async () => {
    for (const remove of removers) await remove();
  };
}

/** Prepares a webhook remover for one provider's destination, or a no-op outside the registry. */
export async function prepareDestinationWebhookRemover(
  deps: WebhookCleanupDeps,
  provider: IntegrationProvider,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  const entry = REGISTRY_BY_PROVIDER.get(provider);
  return entry ? entry.prepareProjectRemover(deps, projectId, connectionId) : NOOP_REMOVER;
}

/** Removes remote webhooks for a connection whose provider is in the cleanup registry. */
export async function removeRegistryConnectionWebhooks(
  deps: WebhookCleanupDeps,
  integrations: IntegrationStore,
  conn: ConnectionRecord,
): Promise<void> {
  const entry = REGISTRY_BY_PROVIDER.get(conn.provider);
  if (entry) await entry.removeConnectionWebhooks(deps, integrations, conn);
}
