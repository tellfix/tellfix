import { describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord, DeliveryRecord, DestinationRecord } from "../store/types.ts";
import {
  createStatusSync,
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

describe("pullStatus with a delivery already looked up", () => {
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

  function makeSyncDeps(target: SyncTarget) {
    const findSentDelivery = vi.fn();
    const findSentDeliveryByExternalId = vi.fn();
    const deliveryTargets = vi.fn().mockResolvedValue([target]);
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

  it("skips the delivery lookup but reads the destination and connection as they are now", async () => {
    const t = makeSyncDeps({ destination, connection: conn });
    const moved = await pullStatus(t.deps, t.sync, { delivery, from: (c) => c.id === "conn-1" });
    expect(moved).toEqual({ from: "new", issue: { id: "issue-1", projectId: "proj-1", status: "resolved" } });
    expect(t.findSentDelivery).not.toHaveBeenCalled();
    expect(t.findSentDeliveryByExternalId).not.toHaveBeenCalled();
    expect(t.deliveryTargets).toHaveBeenCalledWith("proj-1", { includePaused: true });
    expect(t.read).toHaveBeenCalledTimes(1);
    expect(t.apply).toHaveBeenCalledWith(["issue-1"], { status: "resolved" }, null);
  });

  it("still enforces the syncStatus opt-out and from()", async () => {
    const off = makeSyncDeps({
      connection: conn,
      destination: { ...destination, config: { syncStatus: false } } as unknown as DestinationRecord,
    });
    expect(await pullStatus(off.deps, off.sync, { delivery, from: () => true })).toBeNull();
    expect(off.read).not.toHaveBeenCalled();

    const on = makeSyncDeps({ destination, connection: conn });
    expect(await pullStatus(on.deps, on.sync, { delivery, from: () => false })).toBeNull();
    expect(on.read).not.toHaveBeenCalled();
  });
});

describe("createStatusSync", () => {
  const item = { externalId: "task-1", externalUrl: "https://app.asana.com/0/1/task-1" };
  const target = {
    connection: conn,
    destination: { id: "dest-1", projectId: "proj-1", connectionId: "conn-1", provider: "asana", config: {} },
  } as unknown as SyncTarget;

  it("computes available from deps.integrations.configured(provider)", () => {
    const configured = vi.fn().mockReturnValue(true);
    const deps = { integrations: { configured } } as unknown as Deps;
    const sync = createStatusSync({
      provider: "asana",
      open: async () => null,
      fetch: async () => ({ ok: true as const }),
      toSide: () => ({ done: false }),
      write: async () => ({ ok: true }),
      readFailure: { permanent: "4xx", toError: () => new Error("err") },
    });

    expect(sync.provider).toBe("asana");
    expect(sync.available(deps)).toBe(true);
    expect(configured).toHaveBeenCalledWith("asana");
  });

  it("wraps open with openForSetter when wrapSetterOpen is true, and calls open directly otherwise", async () => {
    const { deps } = makeDeps();
    const boom = new Error("token endpoint down");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const wrapped = createStatusSync({
        provider: "asana",
        open: async () => {
          throw boom;
        },
        wrapSetterOpen: true,
        fetch: async () => ({ ok: true as const }),
        toSide: () => ({ done: false }),
        write: async () => ({ ok: true }),
        readFailure: { permanent: "4xx", toError: () => new Error("err") },
      });
      await expect(wrapped.setter(deps, target, item)).resolves.toBeNull();
      expect(spy).toHaveBeenCalledWith(
        "[integrations] could not get an Asana token to sync https://app.asana.com/0/1/task-1:",
        "token endpoint down",
      );

      const direct = createStatusSync({
        provider: "jira",
        open: async () => {
          throw boom;
        },
        fetch: async () => ({ ok: true as const }),
        toSide: () => ({ done: false }),
        write: async () => ({ ok: true }),
        readFailure: { permanent: "403-404", toError: () => new Error("err") },
      });
      await expect(direct.setter(deps, target, item)).rejects.toThrow(boom);
    } finally {
      spy.mockRestore();
    }
  });

  it("marks connection rejected on 401 during fetch and write, forwarding credentialsOf", async () => {
    const { deps, setConnectionStatus } = makeDeps();
    const fetch = vi
      .fn<() => Promise<{ ok: true; completed: boolean } | { ok: false; status?: number; error: string }>>()
      .mockResolvedValueOnce({ ok: false, status: 401, error: "expired" })
      .mockResolvedValueOnce({ ok: true, completed: false })
      .mockResolvedValueOnce({ ok: true, completed: false });
    const writeApi = vi
      .fn<() => Promise<{ ok: true } | { ok: false; status?: number; error: string }>>()
      .mockResolvedValueOnce({ ok: false, status: 401, error: "revoked" })
      .mockResolvedValueOnce({ ok: false, status: 500, error: "server" });

    const sync = createStatusSync({
      provider: "asana",
      open: async () => ({ id: "t1", credentials: refreshed }),
      credentialsOf: (ctx) => ctx.credentials,
      fetch,
      toSide: (_ctx, now) => ({ done: now.completed }),
      write: async ({ check }) => check(await writeApi()),
      readFailure: { permanent: "4xx", toError: () => new Error("err") },
    });

    const set = await sync.setter(deps, target, item);
    expect(set).not.toBeNull();
    if (!set) return;

    // 401 on fetch
    await expect(set("resolved")).resolves.toEqual({ ok: false, error: "expired" });
    expect(setConnectionStatus).toHaveBeenCalledTimes(1);
    expect(setConnectionStatus).toHaveBeenLastCalledWith("conn-1", "needs_reauth", { credentials: refreshed });

    // 401 on write via check()
    await expect(set("resolved")).resolves.toEqual({ ok: false, error: "revoked" });
    expect(setConnectionStatus).toHaveBeenCalledTimes(2);
    expect(setConnectionStatus).toHaveBeenLastCalledWith("conn-1", "needs_reauth", { credentials: refreshed });

    // Non-401 failure on write does not mark rejected
    await expect(set("resolved")).resolves.toEqual({ ok: false, error: "server" });
    expect(setConnectionStatus).toHaveBeenCalledTimes(2);
  });

  it("handles throwing intermediate lookups when isRejectedError is provided and rethrows when omitted", async () => {
    const { deps, setConnectionStatus } = makeDeps();

    class LookupError extends Error {
      status: number;
      constructor(status: number, message: string) {
        super(message);
        this.name = "LookupError";
        this.status = status;
      }
    }

    const withPredicate = createStatusSync({
      provider: "clickup",
      open: async () => ({ id: "t1" }),
      fetch: async () => ({ ok: true as const, done: false }),
      toSide: () => ({ done: false }),
      isRejectedError: (err) => err instanceof LookupError && err.status === 401,
      write: async ({ done }) => {
        if (done) throw new LookupError(401, "unauthorized lookup");
        throw new LookupError(503, "lookup unavailable");
      },
      readFailure: { permanent: "404", toError: () => new Error("err") },
    });

    const set = await withPredicate.setter(deps, target, item);
    expect(set).not.toBeNull();
    if (!set) return;

    await expect(set("resolved")).resolves.toEqual({ ok: false, error: "unauthorized lookup" });
    expect(setConnectionStatus).toHaveBeenCalledTimes(1);
    expect(setConnectionStatus).toHaveBeenLastCalledWith("conn-1", "needs_reauth", { credentials: sealed });

    await expect(set("open")).resolves.toEqual({ ok: false, error: "lookup unavailable" });
    expect(setConnectionStatus).toHaveBeenCalledTimes(1);

    const withoutPredicate = createStatusSync({
      provider: "azure-devops",
      open: async () => ({ id: "w1" }),
      fetch: async () => ({ ok: true as const }),
      toSide: () => ({ done: false }),
      write: async () => {
        throw new Error("unexpected transient");
      },
      readFailure: { permanent: "403-404", toError: () => new Error("err") },
    });

    const setDirect = await withoutPredicate.setter(deps, target, item);
    expect(setDirect).not.toBeNull();
    if (!setDirect) return;
    await expect(setDirect("resolved")).rejects.toThrow("unexpected transient");
  });

  it("supports async toSide and delegates read failures with credentialsOf, permanent, onPermanent, and toError", async () => {
    const { deps, setConnectionStatus } = makeDeps();
    const onPermanent = vi.fn();
    const fetch = vi
      .fn<() => Promise<{ ok: true; done: boolean } | { ok: false; status?: number; error: string }>>()
      .mockResolvedValueOnce({ ok: true, done: true })
      .mockResolvedValueOnce({ ok: false, status: 401, error: "bad token" })
      .mockResolvedValueOnce({ ok: false, status: 400, error: "bad property" })
      .mockResolvedValueOnce({ ok: false, status: 500, error: "upstream error" });

    const sync = createStatusSync({
      provider: "notion",
      open: async () => ({ pageId: "p1", credentials: refreshed }),
      credentialsOf: (ctx) => ctx.credentials,
      fetch,
      toSide: async (_ctx, now) => ({ done: now.done }),
      write: async () => ({ ok: true }),
      readFailure: {
        permanent: "4xx",
        onPermanent,
        toError: (ctx, failure) => new Error(`page ${ctx.pageId}: ${failure.error}`),
      },
    });

    await expect(sync.read(deps, target, item)).resolves.toEqual({ done: true });

    await expect(sync.read(deps, target, item)).resolves.toBeNull();
    expect(setConnectionStatus).toHaveBeenCalledWith("conn-1", "needs_reauth", { credentials: refreshed });

    await expect(sync.read(deps, target, item)).resolves.toBeNull();
    expect(onPermanent).toHaveBeenCalledTimes(1);
    expect(onPermanent).toHaveBeenCalledWith(
      { pageId: "p1", credentials: refreshed },
      { ok: false, status: 400, error: "bad property" },
    );

    await expect(sync.read(deps, target, item)).rejects.toThrow("page p1: upstream error");
  });
});
