import { describe, expect, it } from "vitest";

import {
  CLI_TOKEN_IDLE_MS,
  grantOpen,
  POLL_INTERVAL_MS,
  pollOutcome,
  tokenExpired,
  tokenUse,
} from "./token-rules.ts";
import type { DeviceGrantRecord } from "./types.ts";

const now = new Date("2026-06-01T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const ahead = (ms: number) => new Date(now.getTime() + ms);
const HOUR = 60 * 60_000;

describe("tokenExpired", () => {
  it("is past the expiry, never without one", () => {
    expect(tokenExpired({ expiresAt: null }, now)).toBe(false);
    expect(tokenExpired({ expiresAt: ahead(1) }, now)).toBe(false);
    expect(tokenExpired({ expiresAt: now }, now)).toBe(true);
    expect(tokenExpired({ expiresAt: ago(1) }, now)).toBe(true);
  });
});

describe("tokenUse", () => {
  it("moves a CLI login's expiry forward from this use", () => {
    expect(tokenUse({ kind: "cli", lastUsedAt: null, expiresAt: ahead(HOUR) }, now)).toEqual({
      lastUsedAt: now,
      expiresAt: ahead(CLI_TOKEN_IDLE_MS),
    });
  });

  it("leaves a personal token the expiry its owner chose", () => {
    const expiresAt = ahead(5 * HOUR);
    expect(tokenUse({ kind: "personal", lastUsedAt: null, expiresAt }, now)).toEqual({ lastUsedAt: now, expiresAt });
    expect(tokenUse({ kind: "personal", lastUsedAt: null, expiresAt: null }, now)).toEqual({
      lastUsedAt: now,
      expiresAt: null,
    });
  });

  it("writes nothing within the hour of the last use", () => {
    expect(tokenUse({ kind: "cli", lastUsedAt: ago(HOUR - 1), expiresAt: null }, now)).toBeNull();
    expect(tokenUse({ kind: "cli", lastUsedAt: ago(HOUR), expiresAt: null }, now)).not.toBeNull();
  });
});

function grant(over: Partial<DeviceGrantRecord> = {}): DeviceGrantRecord {
  return {
    id: "g",
    deviceCodeHash: "d",
    userCode: "WDJBMJHT",
    clientName: "laptop",
    ip: null,
    status: "pending",
    userId: null,
    createdAt: ago(60_000),
    expiresAt: ahead(60_000),
    lastPolledAt: null,
    ...over,
  };
}

describe("pollOutcome", () => {
  it("keeps a CLI waiting while nobody has answered", () => {
    expect(pollOutcome(grant(), now)).toBe("authorization_pending");
    expect(pollOutcome(grant({ lastPolledAt: ago(POLL_INTERVAL_MS) }), now)).toBe("authorization_pending");
  });

  it("is approved once someone has", () => {
    expect(pollOutcome(grant({ status: "approved", userId: "u" }), now)).toBe("approved");
  });

  it("slows a CLI polling faster than the interval, approved or not", () => {
    const lastPolledAt = ago(POLL_INTERVAL_MS - 1);
    expect(pollOutcome(grant({ lastPolledAt }), now)).toBe("slow_down");
    expect(pollOutcome(grant({ status: "approved", userId: "u", lastPolledAt }), now)).toBe("slow_down");
  });

  it("ends a denied login, and an expired one whatever its answer", () => {
    expect(pollOutcome(grant({ status: "denied", lastPolledAt: ago(1) }), now)).toBe("access_denied");
    expect(pollOutcome(grant({ expiresAt: now }), now)).toBe("expired_token");
    expect(pollOutcome(grant({ status: "approved", userId: "u", expiresAt: ago(1) }), now)).toBe("expired_token");
  });
});

describe("grantOpen", () => {
  it("is pending and not expired", () => {
    expect(grantOpen(grant(), now)).toBe(true);
    expect(grantOpen(grant({ expiresAt: now }), now)).toBe(false);
    expect(grantOpen(grant({ status: "approved" }), now)).toBe(false);
    expect(grantOpen(grant({ status: "denied" }), now)).toBe(false);
  });
});
