import { createHash, timingSafeEqual } from "node:crypto";

import type { IntegrationProvider } from "@tellfix/shared";

import type { ConnectionRecord, DestinationRecord, IntegrationStore, NewDestination, Store } from "../store/types.ts";

/** One provider's narrowed destination record. */
export type ProviderDestination<P extends IntegrationProvider> = Extract<DestinationRecord, { provider: P }>;

const HEX_64 = /^[0-9a-f]{64}$/;
const NOOP_REMOVER = async () => {};

/** Formats an unknown thrown value into a concise log message. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** What is kept of a webhook key: its SHA-256, as hex. */
export function webhookKeyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * How a provider validates the incoming webhook key and stored hash:
 * - `"hex64-key"`: the key itself is a 32-byte lowercase hex string (Basecamp).
 * - `"hex64-hash"`: the stored hash is a 32-byte lowercase hex string and the
 *   key is a bounded-length timestamped key (Wrike, Teamwork).
 */
export type WebhookKeyMatchMode = "hex64-key" | "hex64-hash";

/** Whether `key` matches the stored SHA-256 `keyHash` under `mode`. */
export function webhookKeyMatches(key: string, keyHash: string | undefined, mode: WebhookKeyMatchMode): boolean {
  if (!keyHash) return false;
  if (mode === "hex64-key") {
    if (!HEX_64.test(key)) return false;
  } else if (!HEX_64.test(keyHash) || key.length > 200) {
    return false;
  }
  const a = Buffer.from(webhookKeyHash(key), "hex");
  const b = Buffer.from(keyHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ProjectWebhookRemoverOptions<P extends IntegrationProvider, TSettings> {
  store: Store;
  settings: TSettings | null | undefined;
  provider: P;
  projectId: string;
  connectionId?: string;
  remove: (args: {
    settings: TSettings;
    integrations: IntegrationStore;
    connection: ConnectionRecord;
    destination: ProviderDestination<P>;
  }) => (() => Promise<void>) | null | undefined;
}

/**
 * Reads a project's destination for `provider` (and optional `connectionId`)
 * before the destination or project is deleted, and returns a no-throw remover
 * thunk (or a no-op when unconfigured or no webhook is stored).
 */
export async function createProjectWebhookRemover<P extends IntegrationProvider, TSettings>({
  store,
  settings,
  provider,
  projectId,
  connectionId,
  remove,
}: ProjectWebhookRemoverOptions<P, TSettings>): Promise<() => Promise<void>> {
  const integrations = store.integrations;
  if (!settings || !integrations) return NOOP_REMOVER;
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === provider && (connectionId === undefined || t.connection.id === connectionId),
  );
  if (!target || target.destination.provider !== provider) return NOOP_REMOVER;
  return (
    remove({
      settings,
      integrations,
      connection: target.connection,
      destination: target.destination as ProviderDestination<P>,
    }) ?? NOOP_REMOVER
  );
}

export interface ResyncSaveGuard<P extends IntegrationProvider> {
  /** Called before `saveDestination`; returning `false` triggers `rollback` and skips saving. */
  shouldSave: (destination: ProviderDestination<P>, config: ProviderDestination<P>["config"]) => Promise<boolean>;
  /** Called when `shouldSave` returns `false` or `saveDestination` throws. */
  rollback: (destination: ProviderDestination<P>, config: ProviderDestination<P>["config"]) => Promise<void>;
}

export interface ResyncStoredConnectionWebhooksOptions<P extends IntegrationProvider, TContext, TObsolete> {
  provider: P;
  store: Pick<IntegrationStore, "listDestinationsByConnection" | "saveDestination">;
  conn: ConnectionRecord;
  shouldSync: (config: ProviderDestination<P>["config"]) => boolean;
  prepare: () => Promise<TContext>;
  sync: (
    destination: ProviderDestination<P>,
    context: TContext,
  ) => Promise<{ config: ProviderDestination<P>["config"]; obsolete?: TObsolete | null }>;
  hasChanged: (before: ProviderDestination<P>["config"], after: ProviderDestination<P>["config"]) => boolean;
  removeObsolete: (obsolete: TObsolete) => Promise<unknown>;
  saveGuard?: ResyncSaveGuard<P>;
  /** When set, errors inside a single destination are caught and logged without stopping the rest. */
  destinationErrorMessage?: (destination: ProviderDestination<P>) => string;
  connectionErrorMessage: string;
}

/**
 * After a connection is reconnected, checks every syncing destination of that
 * connection, saves updated webhook configs, and removes obsolete webhooks.
 * Never throws.
 */
export async function resyncStoredConnectionWebhooks<P extends IntegrationProvider, TContext, TObsolete>({
  provider,
  store,
  conn,
  shouldSync,
  prepare,
  sync,
  hasChanged,
  removeObsolete,
  saveGuard,
  destinationErrorMessage,
  connectionErrorMessage,
}: ResyncStoredConnectionWebhooksOptions<P, TContext, TObsolete>): Promise<void> {
  try {
    const syncing = (await store.listDestinationsByConnection(conn.id)).filter(
      (d): d is ProviderDestination<P> =>
        d.provider === provider && shouldSync(d.config as ProviderDestination<P>["config"]),
    );
    if (syncing.length === 0) return;
    const context = await prepare();
    for (const destination of syncing) {
      const processDestination = async () => {
        const { config, obsolete } = await sync(destination, context);
        if (!hasChanged(destination.config as ProviderDestination<P>["config"], config)) return;
        if (saveGuard && !(await saveGuard.shouldSave(destination, config))) {
          await saveGuard.rollback(destination, config);
          return;
        }
        try {
          await store.saveDestination({
            projectId: destination.projectId,
            connectionId: conn.id,
            provider,
            config,
            enabled: destination.enabled,
          } as NewDestination);
        } catch (err) {
          if (saveGuard) await saveGuard.rollback(destination, config);
          throw err;
        }
        if (obsolete) await removeObsolete(obsolete);
      };

      if (destinationErrorMessage) {
        try {
          await processDestination();
        } catch (err) {
          console.error(destinationErrorMessage(destination), errorText(err));
        }
      } else {
        await processDestination();
      }
    }
  } catch (err) {
    console.error(connectionErrorMessage, errorText(err));
  }
}

type RemoveStoredBaseOptions<P extends IntegrationProvider, TItem, TContext> = {
  provider: P;
  store: Pick<IntegrationStore, "listDestinationsByConnection"> | undefined;
  connectionId: string;
  extract: (destination: ProviderDestination<P>) => readonly TItem[];
  prepare?: () => Promise<TContext>;
  connectionErrorMessage: string;
};

export type RemoveStoredConnectionWebhooksOptions<
  P extends IntegrationProvider,
  TItem,
  TContext = undefined,
> = RemoveStoredBaseOptions<P, TItem, TContext> &
  (
    | {
        remove: (item: TItem, context: TContext) => Promise<unknown>;
        itemErrorMessage?: (item: TItem) => string;
        removeAll?: undefined;
      }
    | {
        removeAll: (items: TItem[], context: TContext) => Promise<unknown>;
        remove?: undefined;
        itemErrorMessage?: undefined;
      }
  );

/**
 * Removes all stored webhooks for a connection's destinations before the
 * connection is disconnected. Never throws.
 */
export async function removeStoredConnectionWebhooks<P extends IntegrationProvider, TItem, TContext = undefined>(
  options: RemoveStoredConnectionWebhooksOptions<P, TItem, TContext>,
): Promise<void> {
  const { provider, store, connectionId, extract, prepare, connectionErrorMessage } = options;
  try {
    if (!store) return;
    const items = (await store.listDestinationsByConnection(connectionId)).flatMap((d) =>
      d.provider === provider ? extract(d as ProviderDestination<P>) : [],
    );
    if (items.length === 0) return;
    const context = prepare ? await prepare() : (undefined as TContext);
    if (options.removeAll) {
      await options.removeAll(items, context);
      return;
    }
    for (const item of items) {
      if (options.itemErrorMessage) {
        try {
          await options.remove(item, context);
        } catch (err) {
          console.error(options.itemErrorMessage(item), errorText(err));
        }
      } else {
        await options.remove(item, context);
      }
    }
  } catch (err) {
    console.error(connectionErrorMessage, errorText(err));
  }
}
