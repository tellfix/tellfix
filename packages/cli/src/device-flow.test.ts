import { describe, expect, it } from "vitest";

import {
  DeviceFlowError,
  revokeToken,
  startDeviceLogin,
  waitForDeviceToken,
  type DeviceFlowDeps,
} from "./device-flow.ts";

// The flow end to end, as `tellfix login` runs it, is in commands/login.test.ts.
// These are what a client other than the CLI relies on: the reasons it words
// for itself, cancelling, and revoking.

const URL = "https://app.tellfix.app";
const LOGIN = {
  device_code: "device-code-1",
  user_code: "WDJB-MJHT",
  verification_uri: `${URL}/cli`,
  verification_uri_complete: `${URL}/cli?code=WDJB-MJHT`,
  expires_in: 600,
  interval: 5,
};

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function deps(answer: (sent: Sent) => Response | Error): DeviceFlowDeps & { sent: Sent[] } {
  let clock = 0;
  const sent: Sent[] = [];
  return {
    sent,
    userAgent: "tellfix-vscode/1.2.3",
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    fetch: async (input, init) => {
      const call = {
        url: input,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: JSON.parse(String(init?.body)) as unknown,
      };
      sent.push(call);
      const got = answer(call);
      if (got instanceof Error) throw got;
      return got;
    },
  };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DeviceFlowError) return error.reason;
    throw error;
  }
  return "none";
}

describe("startDeviceLogin", () => {
  it("names the client and itself, and fills in what the server left out", async () => {
    const d = deps(() => json(200, { device_code: "d", user_code: "U", verification_uri: `${URL}/cli` }));
    const started = await startDeviceLogin(d, URL, "VS Code on dana-laptop");
    expect(d.sent[0]).toMatchObject({
      url: `${URL}/api/oauth/device`,
      body: { client_name: "VS Code on dana-laptop" },
    });
    expect(d.sent[0]?.headers["user-agent"]).toBe("tellfix-vscode/1.2.3");
    expect(d.sent[0]?.headers.authorization).toBeUndefined();
    expect(started).toEqual({
      device_code: "d",
      user_code: "U",
      verification_uri: `${URL}/cli`,
      verification_uri_complete: `${URL}/cli`,
      expires_in: 600,
      interval: 5,
    });
  });

  it("keeps the name to the 100 characters the server takes", async () => {
    const d = deps(() => json(200, LOGIN));
    await startDeviceLogin(d, URL, "x".repeat(300));
    expect(d.sent[0]?.body).toEqual({ client_name: "x".repeat(100) });
  });

  it("gives a reason a client can word for itself", async () => {
    expect(
      await reason(
        startDeviceLogin(
          deps(() => json(404, {})),
          URL,
          "x",
        ),
      ),
    ).toBe("unsupported");
    expect(
      await reason(
        startDeviceLogin(
          deps(() => json(429, {})),
          URL,
          "x",
        ),
      ),
    ).toBe("rate_limited");
    expect(
      await reason(
        startDeviceLogin(
          deps(() => json(400, { error: "invalid_request" })),
          URL,
          "x",
        ),
      ),
    ).toBe("refused");
    expect(
      await reason(
        startDeviceLogin(
          deps(() => new TypeError("fetch failed")),
          URL,
          "x",
        ),
      ),
    ).toBe("unreachable");
  });
});

describe("waitForDeviceToken", () => {
  it("returns the token once approved", async () => {
    let polls = 0;
    const d = deps(() =>
      ++polls < 3 ? json(400, { error: "authorization_pending" }) : json(200, { access_token: "tfx_new" }),
    );
    expect(await waitForDeviceToken(d, URL, LOGIN)).toBe("tfx_new");
    expect(d.sent).toHaveLength(3);
  });

  it("stops before the next poll once its person has given up", async () => {
    let gaveUp = false;
    const d = deps(() => {
      gaveUp = true;
      return json(400, { error: "authorization_pending" });
    });
    expect(await reason(waitForDeviceToken(d, URL, LOGIN, () => gaveUp))).toBe("cancelled");
    expect(d.sent).toHaveLength(1);
  });

  it("says denied and expired apart", async () => {
    expect(
      await reason(
        waitForDeviceToken(
          deps(() => json(400, { error: "access_denied" })),
          URL,
          LOGIN,
        ),
      ),
    ).toBe("denied");
    expect(
      await reason(
        waitForDeviceToken(
          deps(() => json(400, { error: "expired_token" })),
          URL,
          LOGIN,
        ),
      ),
    ).toBe("expired");
  });
});

describe("revokeToken", () => {
  it("sends the token to be ended, and says whether the server heard", async () => {
    const d = deps(() => json(200, { ok: true }));
    expect(await revokeToken(d, URL, "tfx_old")).toBe(true);
    expect(d.sent[0]).toMatchObject({ url: `${URL}/api/oauth/revoke`, body: { token: "tfx_old" } });

    expect(
      await revokeToken(
        deps(() => json(500, {})),
        URL,
        "tfx_old",
      ),
    ).toBe(false);
    expect(
      await revokeToken(
        deps(() => new TypeError("fetch failed")),
        URL,
        "tfx_old",
      ),
    ).toBe(false);
  });
});
