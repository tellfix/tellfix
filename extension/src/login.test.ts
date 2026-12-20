import { describe, expect, it, vi } from "vitest";
import type { Api, PollResult } from "./api.ts";
import { startLogin, waitForApproval, type PendingLogin } from "./login.ts";

const LOGIN: PendingLogin = {
  deviceCode: "dev-1",
  userCode: "BCDF-GHJK",
  verificationUrl: "https://app.tellfix.test/cli?code=BCDF-GHJK",
  interval: 5,
  expiresAt: 600_000,
};

/** An API whose polls answer in turn from `answers`; an Error is thrown. */
function polls(...answers: (PollResult | Error)[]) {
  const pollLogin = vi.fn(async () => {
    const next = answers.shift();
    if (!next) throw new Error("polled once too often");
    if (next instanceof Error) throw next;
    return next;
  });
  return { api: { pollLogin } as unknown as Api, pollLogin };
}

const pending: PollResult = { ok: false, error: "authorization_pending" };

function deps(over: { now?: () => number; stillWanted?: () => Promise<boolean> } = {}) {
  const slept: number[] = [];
  const polled: PendingLogin[] = [];
  return {
    slept,
    polled,
    deps: {
      sleep: async (ms: number) => void slept.push(ms),
      now: over.now ?? (() => 1000),
      stillWanted: over.stillWanted ?? (async () => true),
      onPolled: async (login: PendingLogin) => void polled.push(login),
    },
  };
}

describe("startLogin", () => {
  it("asks under the browser's name, and keeps when the code runs out", async () => {
    const api = {
      startLogin: vi.fn(async () => ({
        device_code: "dev-1",
        user_code: "BCDF-GHJK",
        verification_uri: "https://app.tellfix.test/cli",
        verification_uri_complete: "https://app.tellfix.test/cli?code=BCDF-GHJK",
        expires_in: 600,
        interval: 5,
      })),
    } as unknown as Api;
    expect(await startLogin(api, "Tellfix for Firefox", 1_000)).toEqual({ ...LOGIN, expiresAt: 601_000 });
    expect(api.startLogin).toHaveBeenCalledWith("Tellfix for Firefox");
  });
});

describe("waitForApproval", () => {
  it("polls at the server's interval until the login is approved", async () => {
    const { api, pollLogin } = polls(pending, pending, { ok: true, token: "tfx_abc" });
    const { deps: d, slept, polled } = deps();
    expect(await waitForApproval(api, LOGIN, d)).toEqual({ kind: "token", token: "tfx_abc" });
    expect(pollLogin).toHaveBeenCalledTimes(3);
    expect(pollLogin).toHaveBeenCalledWith("dev-1");
    expect(slept).toEqual([5000, 5000, 5000]);
    expect(polled).toHaveLength(2);
  });

  it("waits five seconds longer after each slow_down, and keeps the new interval", async () => {
    const { api } = polls(
      { ok: false, error: "slow_down" },
      { ok: false, error: "slow_down" },
      { ok: true, token: "t" },
    );
    const { deps: d, slept, polled } = deps();
    await waitForApproval(api, LOGIN, d);
    expect(slept).toEqual([5000, 10_000, 15_000]);
    expect(polled.map((l) => l.interval)).toEqual([10, 15]);
  });

  it("ends on a denial", async () => {
    const { api } = polls(pending, { ok: false, error: "access_denied" });
    expect(await waitForApproval(api, LOGIN, deps().deps)).toEqual({ kind: "denied" });
  });

  it("ends when the server says the code expired", async () => {
    const { api } = polls({ ok: false, error: "expired_token" });
    expect(await waitForApproval(api, LOGIN, deps().deps)).toEqual({ kind: "expired" });
  });

  it("stops polling once the code is past its time, without asking", async () => {
    const { api, pollLogin } = polls();
    expect(await waitForApproval(api, LOGIN, deps({ now: () => LOGIN.expiresAt }).deps)).toEqual({ kind: "expired" });
    expect(pollLogin).not.toHaveBeenCalled();
  });

  it("tries again after a network failure", async () => {
    const { api, pollLogin } = polls(new TypeError("Failed to fetch"), { ok: true, token: "t" });
    expect(await waitForApproval(api, LOGIN, deps().deps)).toEqual({ kind: "token", token: "t" });
    expect(pollLogin).toHaveBeenCalledTimes(2);
  });

  it("gives up on an error that no poll can fix", async () => {
    const { api } = polls({ ok: false, error: "invalid_grant" });
    expect(await waitForApproval(api, LOGIN, deps().deps)).toEqual({
      kind: "failed",
      message: "Tellfix refused the sign-in (invalid_grant)",
    });
  });

  it("stops when the login is no longer wanted", async () => {
    const { api, pollLogin } = polls(pending);
    let wanted = true;
    const { deps: d } = deps({ stillWanted: async () => wanted });
    d.onPolled = async () => {
      wanted = false;
    };
    expect(await waitForApproval(api, LOGIN, d)).toEqual({ kind: "cancelled" });
    expect(pollLogin).toHaveBeenCalledTimes(1);
  });
});
