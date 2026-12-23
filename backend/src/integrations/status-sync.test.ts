import { describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord, DeliveryRecord, DestinationRecord } from "../store/types.ts";
import {
  handleReadFailure,
  openForSetter,
  openSyncCredentials,
  pullStatus,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";

const sealed = "enc:v1:sealed" as SealedCredentials;
const refreshed = "enc:v1:refreshed" as SealedCredentials;

const conn = {
  id: "conn-1",
  teamId: "team-1",
  provider: "asana",
  externalId: "ext-1",
  status: "active",
  credentials: sealed,
} as ConnectionRecord;

function makeDeps(setConnectionStatus = vi.fn().mockResolvedValue(undefined)) {
  return {
    deps: { store: { integrations: { setConnectionStatus } } } as unknown as Deps,
    setConnectionStatus,
  };
}

describe("openSyncCredentials", () => {
  it("returns the opened value on success", async () => {
    const { deps } = makeDeps();
    await expect(openSyncCredentials(deps, conn, async () => ({ token: "ok" }))).resolves.toEqual({ token: "ok" });
  });

  it("logs and returns null on UnreadableCredentialsError without marking needs_reauth", async () => {
    const { deps, setConnectionStatus } = makeDeps();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await openSyncCredentials(deps, conn, async () => {
        throw new UnreadableCredentialsError("wrong key");
      });
      expect(result).toBeNull();
      expect(setConnectionStatus).not.toHaveBeenCalled();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("logs, marks needs_reauth, and returns null when isRejected matches", async () => {
    const { deps, setConnectionStatus } = makeDeps();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await openSyncCredentials(
        deps,
        conn,
        async () => {
          throw new Error("revoked");
        },
        (err) => err instanceof Error && err.message === "revoked",
      );
      expect(result).toBeNull();
      expect(setConnectionStatus).toHaveBeenCalledWith("conn-1", "needs_reauth", { credentials: sealed });
      expect(spy).toHaveBeenCalledWith("[integrations] revoked");
    } finally {
      spy.mockRestore();
    }
  });

  it("rethrows transient errors", async () => {
    const { deps, setConnectionStatus } = makeDeps();
    const transient = new Error("network timeout");
    await expect(
      openSyncCredentials(
        deps,
        conn,
        async () => {
          throw transient;
        },
        () => false,
      ),
    ).rejects.toThrow(transient);
    expect(setConnectionStatus).not.toHaveBeenCalled();
  });
});

describe("openForSetter", () => {
  it("returns the opened value when open succeeds", async () => {
    await expect(
      openForSetter("asana", { externalId: "1", externalUrl: "https://example.test/1" }, async () => "opened"),
    ).resolves.toBe("opened");
  });

  it("logs and returns null when open throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await openForSetter(
        "asana",
        { externalId: "1", externalUrl: "https://example.test/1" },
        async () => {
          throw new Error("boom");
        },
      );
      expect(result).toBeNull();
      expect(spy).toHaveBeenCalledWith(
        "[integrations] could not get an Asana token to sync https://example.test/1:",
        "boom",
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe("handleReadFailure", () => {
  it("marks needs_reauth with explicit credentials and returns null on 401", async () => {
    const { deps, setConnectionStatus } = makeDeps();
    const result = await handleReadFailure(
      deps,
      conn,
      { status: 401, error: "unauthorized" },
      {
        credentials: refreshed,
        permanent: "404",
        toError: () => new Error("should not throw"),
      },
    );
    expect(result).toBeNull();
    expect(setConnectionStatus).toHaveBeenCalledWith("conn-1", "needs_reauth", { credentials: refreshed });
  });

  it("respects permanent 404, 403-404, and non-429 4xx modes", async () => {
    const { deps } = makeDeps();
    const toError = () => new Error("transient");

    await expect(
      handleReadFailure(deps, conn, { status: 404, error: "gone" }, { permanent: "404", toError }),
    ).resolves.toBeNull();
    await expect(
      handleReadFailure(deps, conn, { status: 403, error: "denied" }, { permanent: "404", toError }),
    ).rejects.toThrow("transient");

    await expect(
      handleReadFailure(deps, conn, { status: 403, error: "denied" }, { permanent: "403-404", toError }),
    ).resolves.toBeNull();
    await expect(
      handleReadFailure(deps, conn, { status: 400, error: "bad" }, { permanent: "403-404", toError }),
    ).rejects.toThrow("transient");

    const onPermanent = vi.fn();
    await expect(
      handleReadFailure(deps, conn, { status: 400, error: "bad" }, { permanent: "4xx", onPermanent, toError }),
    ).resolves.toBeNull();
    expect(onPermanent).toHaveBeenCalledTimes(1);

    await expect(
      handleReadFailure(deps, conn, { status: 429, error: "rate limit" }, { permanent: "4xx", toError }),
    ).rejects.toThrow("transient");
    await expect(
      handleReadFailure(deps, conn, { status: 500, error: "server" }, { permanent: "4xx", toError }),
    ).rejects.toThrow("transient");
  });
});

describe("pullStatus with pre-resolved delivery and target", () => {
  const delivery = {
    id: "del-1",
    issueId: "issue-1",
    destinationId: "dest-1",
    provider: "asana",
    status: "sent",
    externalId: "task-1",
    externalUrl: "https://app.asana.com/0/1/task-1",
  } as DeliveryRecord;

  const destination = {
    id: "dest-1",
    projectId: "proj-1",
    connectionId: "conn-1",
    provider: "asana",
    config: { syncStatus: true },
    enabled: true,
  } as unknown as DestinationRecord;

  const target: SyncTarget = { destination, connection: conn };

  function makeSyncDeps(opts: { targets?: SyncTarget[] } = {}) {
    const findSentDelivery = vi.fn();
    const findSentDeliveryByExternalId = vi.fn();
    const deliveryTargets = vi.fn().mockResolvedValue(opts.targets ?? [target]);
    const getIssue = vi.fn().mockResolvedValue({ id: "issue-1", projectId: "proj-1", status: "new" });
    const apply = vi.fn().mockResolvedValue([{ id: "issue-1", projectId: "proj-1", status: "resolved" }]);
    const read = vi.fn().mockResolvedValue({ done: true });
    const deps = {
      store: {
        integrations: { findSentDelivery, findSentDeliveryByExternalId, deliveryTargets },
        issues: { get: getIssue },
        triage: { apply },
      },
    } as unknown as Deps;
    const sync: StatusSync = {
      provider: "asana",
      available: () => true,
      setter: vi.fn().mockResolvedValue(null),
      read,
    };
    return { deps, sync, findSentDelivery, findSentDeliveryByExternalId, deliveryTargets, read, apply };
  }

  it("skips delivery and deliveryTargets queries when delivery and matching target are provided", async () => {
    const { deps, sync, findSentDelivery, findSentDeliveryByExternalId, deliveryTargets, read, apply } = makeSyncDeps();
    const moved = await pullStatus(deps, sync, {
      delivery,
      target,
      from: (c) => c.id === "conn-1",
    });
    expect(moved).toEqual({ from: "new", issue: { id: "issue-1", projectId: "proj-1", status: "resolved" } });
    expect(findSentDelivery).not.toHaveBeenCalled();
    expect(findSentDeliveryByExternalId).not.toHaveBeenCalled();
    expect(deliveryTargets).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(["issue-1"], { status: "resolved" }, null);
  });

  it("still enforces syncStatus opt-out and from() checks when target is pre-fetched", async () => {
    const optOutTarget: SyncTarget = {
      connection: conn,
      destination: { ...destination, config: { syncStatus: false } } as unknown as DestinationRecord,
    };
    const { deps, sync, deliveryTargets, read } = makeSyncDeps();
    expect(await pullStatus(deps, sync, { delivery, target: optOutTarget, from: (c) => c.id === "conn-1" })).toBeNull();
    expect(await pullStatus(deps, sync, { delivery, target, from: () => false })).toBeNull();
    expect(deliveryTargets).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("falls back to deliveryTargets when pre-fetched target is for a different destination", async () => {
    const otherTarget: SyncTarget = {
      connection: conn,
      destination: { ...destination, id: "dest-other" },
    };
    const { deps, sync, deliveryTargets, read } = makeSyncDeps({ targets: [target] });
    const moved = await pullStatus(deps, sync, {
      delivery,
      target: otherTarget,
      from: (c) => c.id === "conn-1",
    });
    expect(moved?.issue.status).toBe("resolved");
    expect(deliveryTargets).toHaveBeenCalledWith("proj-1", { includePaused: true });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
