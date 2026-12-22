import { afterEach, describe, expect, it, vi } from "vitest";

import {
  webhookKeyHash as basecampKeyHash,
  webhookKeyMatches as basecampKeyMatches,
} from "../src/integrations/basecamp.ts";
import {
  webhookKeyHash as teamworkKeyHash,
  webhookKeyMatches as teamworkKeyMatches,
} from "../src/integrations/teamwork.ts";
import {
  prepareDestinationWebhookRemover,
  prepareProjectWebhookRemovers,
  removeRegistryConnectionWebhooks,
  WEBHOOK_CLEANUP_REGISTRY,
  type WebhookCleanupDeps,
} from "../src/integrations/webhook-cleanup-registry.ts";
import {
  createProjectWebhookRemover,
  errorText,
  removeStoredConnectionWebhooks,
  resyncStoredConnectionWebhooks,
  webhookKeyHash,
  webhookKeyMatches,
} from "../src/integrations/webhook-lifecycle.ts";
import { webhookKeyHash as wrikeKeyHash, webhookKeyMatches as wrikeKeyMatches } from "../src/integrations/wrike.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../src/store/types.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeConnection(overrides: Partial<ConnectionRecord> = {}): ConnectionRecord {
  return {
    id: "conn-1",
    teamId: "team-1",
    provider: "basecamp",
    externalId: "ext-1",
    label: "Test",
    auth: "oauth",
    status: "active",
    credentials: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function makeBasecampDestination(
  overrides: Partial<Extract<DestinationRecord, { provider: "basecamp" }>> = {},
): Extract<DestinationRecord, { provider: "basecamp" }> {
  return {
    id: "dest-1",
    projectId: "proj-1",
    connectionId: "conn-1",
    provider: "basecamp",
    config: {
      account: { id: "1", name: "Acme" },
      project: { id: "10", name: "App" },
      todolist: { id: "100", name: "Bugs" },
      syncStatus: true,
      webhook: { id: "55", keyHash: webhookKeyHash("a".repeat(64)) },
    },
    enabled: true,
    failureStreak: 0,
    autoPaused: null,
    failureAlertAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("errorText", () => {
  it("extracts Error.message and stringifies non-Error values", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("plain string")).toBe("plain string");
    expect(errorText(42)).toBe("42");
  });
});

describe("webhookKeyHash and webhookKeyMatches", () => {
  it("validates 64-char hex keys in hex64-key mode (Basecamp)", () => {
    const validKey = "0123456789abcdef".repeat(4);
    const hash = webhookKeyHash(validKey);
    expect(basecampKeyHash(validKey)).toBe(hash);
    expect(webhookKeyMatches(validKey, hash, "hex64-key")).toBe(true);
    expect(basecampKeyMatches(validKey, hash)).toBe(true);

    // Rejects non-64-hex key even when its hash matches
    const timestampedKey = "m1a2b3-0123456789abcdef";
    expect(webhookKeyMatches(timestampedKey, webhookKeyHash(timestampedKey), "hex64-key")).toBe(false);
    expect(basecampKeyMatches(timestampedKey, webhookKeyHash(timestampedKey))).toBe(false);

    // Rejects uppercase hex, wrong hash, missing hash
    expect(basecampKeyMatches(validKey.toUpperCase(), webhookKeyHash(validKey.toUpperCase()))).toBe(false);
    expect(basecampKeyMatches(validKey, undefined)).toBe(false);
    expect(basecampKeyMatches(validKey, "0".repeat(64))).toBe(false);
    expect(basecampKeyMatches(validKey, "not-hex")).toBe(false);
  });

  it("validates 64-char hex hashes and key length <= 200 in hex64-hash mode (Wrike / Teamwork)", () => {
    const timestampedKey = "m1a2b3-0123456789abcdef0123456789abcdef";
    const hash = webhookKeyHash(timestampedKey);
    expect(wrikeKeyHash(timestampedKey)).toBe(hash);
    expect(teamworkKeyHash(timestampedKey)).toBe(hash);

    expect(webhookKeyMatches(timestampedKey, hash, "hex64-hash")).toBe(true);
    expect(wrikeKeyMatches(timestampedKey, hash)).toBe(true);
    expect(teamworkKeyMatches(timestampedKey, hash)).toBe(true);

    // Rejects key longer than 200 chars even if hash matches
    const tooLong = "k".repeat(201);
    expect(wrikeKeyMatches(tooLong, webhookKeyHash(tooLong))).toBe(false);
    expect(teamworkKeyMatches(tooLong, webhookKeyHash(tooLong))).toBe(false);

    // Accepts key of exactly 200 chars
    const maxLen = "k".repeat(200);
    expect(wrikeKeyMatches(maxLen, webhookKeyHash(maxLen))).toBe(true);

    // Rejects invalid keyHash format or undefined
    expect(wrikeKeyMatches(timestampedKey, undefined)).toBe(false);
    expect(wrikeKeyMatches(timestampedKey, hash.toUpperCase())).toBe(false);
    expect(wrikeKeyMatches(timestampedKey, "short")).toBe(false);
  });
});

describe("createProjectWebhookRemover", () => {
  it("returns a no-op when settings or store.integrations are missing", async () => {
    const remove = vi.fn();
    const store = {} as Store;
    const thunk = await createProjectWebhookRemover({
      store,
      settings: { ok: true },
      provider: "basecamp",
      projectId: "proj-1",
      remove,
    });
    await thunk();
    expect(remove).not.toHaveBeenCalled();

    const thunkNoSettings = await createProjectWebhookRemover({
      store: { integrations: { deliveryTargets: vi.fn() } } as unknown as Store,
      settings: null,
      provider: "basecamp",
      projectId: "proj-1",
      remove,
    });
    await thunkNoSettings();
    expect(remove).not.toHaveBeenCalled();
  });

  it("queries deliveryTargets with includePaused and filters by provider and optional connectionId", async () => {
    const conn1 = makeConnection({ id: "conn-1" });
    const conn2 = makeConnection({ id: "conn-2" });
    const dest1 = makeBasecampDestination({ id: "d-1", connectionId: "conn-1" });
    const dest2 = makeBasecampDestination({ id: "d-2", connectionId: "conn-2" });
    const deliveryTargets = vi.fn().mockResolvedValue([
      { destination: dest1, connection: conn1 },
      { destination: dest2, connection: conn2 },
    ]);
    const store = { integrations: { deliveryTargets } } as unknown as Store;
    const removed: string[] = [];

    const thunk = await createProjectWebhookRemover({
      store,
      settings: { ok: true },
      provider: "basecamp",
      projectId: "proj-1",
      connectionId: "conn-2",
      remove:
        ({ destination, connection }) =>
        () => {
          removed.push(`${connection.id}:${destination.id}`);
          return Promise.resolve();
        },
    });
    expect(deliveryTargets).toHaveBeenCalledWith("proj-1", { includePaused: true });
    await thunk();
    expect(removed).toEqual(["conn-2:d-2"]);
  });

  it("returns a no-op when remove callback returns null", async () => {
    const conn = makeConnection();
    const dest = makeBasecampDestination();
    const deliveryTargets = vi.fn().mockResolvedValue([{ destination: dest, connection: conn }]);
    const store = { integrations: { deliveryTargets } } as unknown as Store;

    const thunk = await createProjectWebhookRemover({
      store,
      settings: { ok: true },
      provider: "basecamp",
      projectId: "proj-1",
      remove: () => null,
    });
    await expect(thunk()).resolves.toBeUndefined();
  });
});

describe("resyncStoredConnectionWebhooks", () => {
  it("skips prepare when no destinations sync", async () => {
    const dest = makeBasecampDestination({
      config: { ...makeBasecampDestination().config, syncStatus: false },
    });
    const prepare = vi.fn();
    const saveDestination = vi.fn();
    await resyncStoredConnectionWebhooks({
      provider: "basecamp",
      store: {
        listDestinationsByConnection: vi.fn().mockResolvedValue([dest]),
        saveDestination,
      },
      conn: makeConnection(),
      shouldSync: (c) => c.syncStatus !== false,
      prepare,
      sync: vi.fn(),
      hasChanged: () => true,
      removeObsolete: vi.fn(),
      connectionErrorMessage: "conn err:",
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(saveDestination).not.toHaveBeenCalled();
  });

  it("isolates per-destination errors when destinationErrorMessage is provided", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const d1 = makeBasecampDestination({ id: "d-1", projectId: "p-1" });
    const d2 = makeBasecampDestination({ id: "d-2", projectId: "p-2" });
    const saveDestination = vi.fn().mockResolvedValue(undefined);
    const removeObsolete = vi.fn().mockResolvedValue(undefined);

    await resyncStoredConnectionWebhooks({
      provider: "basecamp",
      store: {
        listDestinationsByConnection: vi.fn().mockResolvedValue([d1, d2]),
        saveDestination,
      },
      conn: makeConnection(),
      shouldSync: () => true,
      prepare: async () => ({ token: "tok" }),
      sync: async (dest) => {
        if (dest.id === "d-1") throw new Error("first failed");
        return {
          config: { ...dest.config, webhook: { id: "99", keyHash: "b".repeat(64) } },
          obsolete: { oldId: "55" },
        };
      },
      hasChanged: (before, after) => after.webhook?.id !== before.webhook?.id,
      removeObsolete,
      destinationErrorMessage: (d) => `dest err ${d.id}:`,
      connectionErrorMessage: "conn err:",
    });

    expect(errSpy).toHaveBeenCalledWith("dest err d-1:", "first failed");
    expect(saveDestination).toHaveBeenCalledTimes(1);
    expect(saveDestination).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p-2" }));
    expect(removeObsolete).toHaveBeenCalledWith({ oldId: "55" });
  });

  it("stops on first destination error when destinationErrorMessage is omitted", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const d1 = makeBasecampDestination({ id: "d-1" });
    const d2 = makeBasecampDestination({ id: "d-2" });
    const sync = vi.fn().mockRejectedValueOnce(new Error("boom"));

    await resyncStoredConnectionWebhooks({
      provider: "basecamp",
      store: {
        listDestinationsByConnection: vi.fn().mockResolvedValue([d1, d2]),
        saveDestination: vi.fn(),
      },
      conn: makeConnection(),
      shouldSync: () => true,
      prepare: async () => "ctx",
      sync,
      hasChanged: () => true,
      removeObsolete: vi.fn(),
      connectionErrorMessage: "conn err:",
    });

    expect(sync).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalledWith("conn err:", "boom");
  });

  it("invokes saveGuard rollback on conflict and on saveDestination failure", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const d1 = makeBasecampDestination({ id: "d-1" });
    const d2 = makeBasecampDestination({ id: "d-2" });
    const saveDestination = vi.fn().mockRejectedValue(new Error("db write failed"));
    const rollback = vi.fn().mockResolvedValue(undefined);
    const removeObsolete = vi.fn().mockResolvedValue(undefined);

    await resyncStoredConnectionWebhooks({
      provider: "basecamp",
      store: {
        listDestinationsByConnection: vi.fn().mockResolvedValue([d1, d2]),
        saveDestination,
      },
      conn: makeConnection(),
      shouldSync: () => true,
      prepare: async () => "ctx",
      sync: async (dest) => ({
        config: { ...dest.config, webhook: { id: "77", keyHash: "c".repeat(64) } },
        obsolete: { oldId: "55" },
      }),
      hasChanged: () => true,
      saveGuard: {
        shouldSave: async (dest) => dest.id !== "d-1",
        rollback,
      },
      removeObsolete,
      destinationErrorMessage: (d) => `dest err ${d.id}:`,
      connectionErrorMessage: "conn err:",
    });

    // d-1 hit conflict -> rolled back, never saved
    // d-2 passed guard -> saveDestination threw -> rolled back and logged
    expect(saveDestination).toHaveBeenCalledTimes(1);
    expect(rollback).toHaveBeenCalledTimes(2);
    expect(removeObsolete).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith("dest err d-2:", "db write failed");
  });
});

describe("removeStoredConnectionWebhooks", () => {
  it("isolates per-item errors and continues deleting remaining webhooks", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const d1 = makeBasecampDestination({ id: "d-1" });
    const d2 = makeBasecampDestination({
      id: "d-2",
      config: { ...makeBasecampDestination().config, webhook: { id: "66", keyHash: "d".repeat(64) } },
    });
    const deleted: string[] = [];

    await removeStoredConnectionWebhooks({
      provider: "basecamp",
      store: { listDestinationsByConnection: vi.fn().mockResolvedValue([d1, d2]) },
      connectionId: "conn-1",
      extract: (d) => (d.config.webhook ? [d.config.webhook.id] : []),
      prepare: async () => "tok",
      remove: async (id) => {
        if (id === "55") throw new Error("remote 500");
        deleted.push(id);
      },
      itemErrorMessage: (id) => `item err ${id}:`,
      connectionErrorMessage: "conn err:",
    });

    expect(errSpy).toHaveBeenCalledWith("item err 55:", "remote 500");
    expect(deleted).toEqual(["66"]);
  });

  it("supports removeAll batch mode and skips prepare when no items exist", async () => {
    const prepare = vi.fn();
    const removeAll = vi.fn();
    await removeStoredConnectionWebhooks({
      provider: "basecamp",
      store: { listDestinationsByConnection: vi.fn().mockResolvedValue([]) },
      connectionId: "conn-1",
      extract: () => [],
      prepare,
      removeAll,
      connectionErrorMessage: "conn err:",
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(removeAll).not.toHaveBeenCalled();
  });
});

describe("webhook-cleanup-registry", () => {
  it("lists the 7 webhook-backed providers in the exact required order", () => {
    expect(WEBHOOK_CLEANUP_REGISTRY.map((e) => e.provider)).toEqual([
      "clickup",
      "asana",
      "zendesk",
      "monday",
      "basecamp",
      "wrike",
      "teamwork",
    ]);
  });

  it("returns no-ops for non-registry providers and unconfigured deployments", async () => {
    const deliveryTargets = vi.fn().mockResolvedValue([]);
    const deps = {
      store: { integrations: { deliveryTargets } },
      integrations: {
        clickup: null,
        asana: null,
        zendesk: null,
        monday: null,
        basecamp: null,
        wrike: null,
        teamwork: null,
      },
      options: { publicUrl: "https://api.example.com" },
    } as unknown as WebhookCleanupDeps;

    const removeJira = await prepareDestinationWebhookRemover(deps, "jira", "proj-1");
    await expect(removeJira()).resolves.toBeUndefined();
    expect(deliveryTargets).not.toHaveBeenCalled();

    const removeAll = await prepareProjectWebhookRemovers(deps, "proj-1");
    await expect(removeAll()).resolves.toBeUndefined();

    await expect(
      removeRegistryConnectionWebhooks(
        deps,
        {} as IntegrationStore,
        makeConnection({ provider: "intercom", status: "active" }),
      ),
    ).resolves.toBeUndefined();
  });
});
