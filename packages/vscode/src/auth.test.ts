import { DeviceFlowError } from "@tellfix/cli/src/device-flow.ts";
import { describe, expect, it } from "vitest";

import { Auth, secretKey, serverOrigin, signInFailure, type Secrets } from "./auth.ts";
import { fakeFetch, URL, type Answer, type Call } from "./test/fake.ts";

const STARTED = {
  device_code: "device-code-1",
  user_code: "WDJB-MJHT",
  verification_uri: `${URL}/cli`,
  verification_uri_complete: `${URL}/cli?code=WDJB-MJHT`,
  expires_in: 600,
  interval: 5,
};

function secrets(): Secrets & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  return {
    kept,
    get: async (key) => kept.get(key),
    store: async (key, value) => void kept.set(key, value),
    delete: async (key) => void kept.delete(key),
  };
}

function setup(answer: (call: Call) => Answer, server = URL) {
  const fetch = fakeFetch(answer);
  const store = secrets();
  let clock = 0;
  const auth = new Auth(
    store,
    { fetch, now: () => clock, sleep: async (ms) => void (clock += ms), userAgent: "tellfix-vscode/1.0.0" },
    () => server,
  );
  return { fetch, store, auth };
}

function server(me: Answer = { status: 200, body: { email: "dana@acme.test", name: "Dana" } }) {
  return (call: Call): Answer => {
    if (call.url.endsWith("/api/oauth/device")) return { status: 200, body: STARTED };
    if (call.url.endsWith("/api/oauth/token"))
      return { status: 200, body: { access_token: "tfx_new", token_type: "Bearer" } };
    if (call.url.endsWith("/api/oauth/revoke")) return { status: 200, body: { ok: true } };
    if (call.url.endsWith("/api/me")) return me;
    return { status: 404 };
  };
}

describe("signing in", () => {
  it("runs the device flow, shows the code, and keeps the token in SecretStorage once the server knows it", async () => {
    const { fetch, store, auth } = setup(server());
    const shown: string[] = [];
    let changes = 0;
    auth.onDidChange(() => void changes++);

    const me = await auth.signIn(
      "VS Code on dana-laptop",
      (login) => void shown.push(login.user_code),
      () => false,
    );
    expect(me).toEqual({ email: "dana@acme.test", name: "Dana" });
    expect(shown).toEqual(["WDJB-MJHT"]);
    expect(fetch.calls[0]?.body).toEqual({ client_name: "VS Code on dana-laptop" });
    expect(fetch.calls.at(-1)).toMatchObject({ url: `${URL}/api/me`, headers: { authorization: "Bearer tfx_new" } });
    expect(store.kept).toEqual(new Map([[secretKey(URL), "tfx_new"]]));
    expect(await auth.token()).toBe("tfx_new");
    expect(await auth.api()).not.toBeNull();
    expect(changes).toBe(1);
  });

  it("ends the token a new sign-in replaces", async () => {
    const { fetch, store, auth } = setup(server());
    store.kept.set(secretKey(URL), "tfx_old");
    await auth.signIn(
      "x",
      () => {},
      () => false,
    );
    expect(store.kept.get(secretKey(URL))).toBe("tfx_new");
    expect(fetch.calls.at(-1)).toMatchObject({ url: `${URL}/api/oauth/revoke`, body: { token: "tfx_old" } });
  });

  it("keeps nothing when the server refuses the new token", async () => {
    const { store, auth } = setup(server({ status: 401, body: { error: "Unauthorized" } }));
    await expect(
      auth.signIn(
        "x",
        () => {},
        () => false,
      ),
    ).rejects.toThrow("no longer accepts");
    expect(store.kept.size).toBe(0);
  });

  it("keeps a token per server, as the settings name it", async () => {
    const { store, auth } = setup(server(), "tellfix.example.com/");
    expect(auth.url).toBe("https://tellfix.example.com");
    await auth.signIn(
      "x",
      () => {},
      () => false,
    );
    expect([...store.kept.keys()]).toEqual(["tellfix.token:https://tellfix.example.com"]);
  });

  it("is signed out with nothing kept", async () => {
    const { auth } = setup(server());
    expect(await auth.token()).toBeUndefined();
    expect(await auth.api()).toBeNull();
  });
});

describe("signing out", () => {
  it("forgets the token and revokes it on the server", async () => {
    const { fetch, store, auth } = setup(server());
    store.kept.set(secretKey(URL), "tfx_old");
    expect(await auth.signOut()).toEqual({ revoked: true });
    expect(store.kept.size).toBe(0);
    expect(fetch.calls).toEqual([
      expect.objectContaining({ url: `${URL}/api/oauth/revoke`, body: { token: "tfx_old" } }),
    ]);
  });

  it("forgets it even when the server can't be told, and says so", async () => {
    const { store, auth } = setup(() => new TypeError("fetch failed"));
    store.kept.set(secretKey(URL), "tfx_old");
    expect(await auth.signOut()).toEqual({ revoked: false });
    expect(store.kept.size).toBe(0);
  });

  it("does nothing when nobody is signed in", async () => {
    const { fetch, auth } = setup(server());
    expect(await auth.signOut()).toBeNull();
    expect(fetch.calls).toEqual([]);
  });
});

describe("the words", () => {
  it("say why a sign-in stopped", () => {
    expect(signInFailure(URL, new DeviceFlowError("unsupported", "x"))).toContain(`${URL} is not a Tellfix server`);
    expect(signInFailure(URL, new DeviceFlowError("expired", "x"))).toBe(
      "The code ran out before it was approved. Sign in again.",
    );
    expect(signInFailure(URL, new DeviceFlowError("unreachable", `Could not reach ${URL}: offline`))).toBe(
      `Could not reach ${URL}: offline`,
    );
    expect(signInFailure(URL, new Error("boom"))).toBe("boom");
  });

  it("take a server as typed, down to its origin", () => {
    expect(serverOrigin(" https://app.tellfix.app/ ")).toBe(URL);
    expect(serverOrigin("localhost:3000")).toBe("https://localhost:3000");
    expect(serverOrigin("http://localhost:3000/x")).toBe("http://localhost:3000");
    expect(() => serverOrigin("ftp://example.com")).toThrow("not a web address");
  });
});
