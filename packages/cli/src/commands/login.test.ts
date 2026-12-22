import { describe, expect, it } from "vitest";

import { EXIT } from "../errors.ts";
import { run } from "../run.ts";
import { CREDENTIALS, fakeIo, ME, type Answer, type Call, type FakeIo } from "../test/fake-io.ts";

const URL = "https://app.tellfix.app";

const STARTED = {
  device_code: "device-code-1",
  user_code: "WDJB-MJHT",
  verification_uri: `${URL}/cli`,
  verification_uri_complete: `${URL}/cli?code=WDJB-MJHT`,
  expires_in: 600,
  interval: 5,
};

const pending: Answer = { status: 400, body: { error: "authorization_pending" } };
const approved: Answer = { status: 200, body: { access_token: "tfx_new", token_type: "Bearer" } };

/** A server that starts a login and answers each poll with the next of `polls`. */
function server(polls: Answer[], me: Answer = { status: 200, body: ME }) {
  return (call: Call): Answer => {
    if (call.path === "/api/oauth/device") return { status: 200, body: STARTED };
    if (call.path === "/api/oauth/token") return polls.shift() ?? pending;
    if (call.path === "/api/me") return me;
    return { status: 404, body: { error: "Not found" } };
  };
}

function saved(io: FakeIo): unknown {
  const text = io.disk.get(CREDENTIALS);
  return text === undefined ? null : JSON.parse(String(text));
}

describe("tellfix login", () => {
  it("shows the link and code, polls until approved, and saves the login", async () => {
    const io = fakeIo(server([pending, pending, approved]));
    expect(await run(["login"], io)).toBe(EXIT.ok);

    const [start, ...rest] = io.calls;
    expect(start).toMatchObject({ method: "POST", path: "/api/oauth/device", body: { client_name: "dana-laptop" } });
    expect(start?.headers["user-agent"]).toBe("tellfix-cli/9.9.9");
    expect(start?.headers.authorization).toBeUndefined();
    const polls = rest.filter((call) => call.path === "/api/oauth/token");
    expect(polls).toHaveLength(3);
    expect(polls[0]?.body).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: "device-code-1",
    });
    // waits the server's interval before every poll, the first included
    expect(io.slept).toEqual([5000, 5000, 5000]);
    // then asks who the token is, with the token
    expect(io.calls.at(-1)).toMatchObject({ path: "/api/me", headers: { authorization: "Bearer tfx_new" } });

    const shown = io.stderr.join("\n");
    expect(shown).toContain(`${URL}/cli?code=WDJB-MJHT`);
    expect(shown).toContain("Code: WDJB-MJHT");
    expect(io.stderr.at(-1)).toBe(`Logged in to ${URL} as dana@acme.test (Dana)`);
    // nothing on stdout, and never the token anywhere
    expect(io.stdout).toEqual([]);
    expect(shown).not.toContain("tfx_new");

    expect(saved(io)).toEqual({
      current: URL,
      hosts: { [URL]: { token: "tfx_new", email: "dana@acme.test", name: "Dana" } },
    });
  });

  it("opens the browser only for a person at a terminal who has not said --no-browser", async () => {
    const agent = fakeIo(server([approved]));
    await run(["login"], agent);
    expect(agent.opened).toEqual([]);

    const person = fakeIo(server([approved]));
    person.interactive = true;
    await run(["login"], person);
    expect(person.opened).toEqual([`${URL}/cli?code=WDJB-MJHT`]);

    const declined = fakeIo(server([approved]));
    declined.interactive = true;
    await run(["login", "--no-browser"], declined);
    expect(declined.opened).toEqual([]);
  });

  it("waits five seconds longer after each slow_down", async () => {
    const slow: Answer = { status: 400, body: { error: "slow_down" } };
    const io = fakeIo(server([slow, pending, slow, approved]));
    expect(await run(["login"], io)).toBe(EXIT.ok);
    expect(io.slept).toEqual([5000, 10_000, 10_000, 15_000]);
  });

  it("names the machine as --name says, and logs in to --url", async () => {
    const io = fakeIo(server([approved]));
    expect(await run(["login", "--name", "ci box", "--url", "tellfix.example.com/"], io)).toBe(EXIT.ok);
    expect(io.calls[0]).toMatchObject({
      url: "https://tellfix.example.com/api/oauth/device",
      body: { client_name: "ci box" },
    });
    expect(saved(io)).toMatchObject({ current: "https://tellfix.example.com" });
  });

  it("prints who logged in as JSON with --json", async () => {
    const io = fakeIo(server([approved]));
    await run(["login", "--json"], io);
    expect(JSON.parse(io.stdout.join("\n"))).toEqual({ url: URL, email: "dana@acme.test", name: "Dana" });
  });

  it("fails without saving anything when the login is denied", async () => {
    const io = fakeIo(server([pending, { status: 400, body: { error: "access_denied" } }]));
    expect(await run(["login"], io)).toBe(EXIT.failure);
    expect(io.stderr.at(-1)).toBe("error: The login was denied in the browser");
    expect(saved(io)).toBeNull();
  });

  it("fails when the server says the code ran out", async () => {
    const io = fakeIo(server([{ status: 400, body: { error: "expired_token" } }]));
    expect(await run(["login"], io)).toBe(EXIT.failure);
    expect(io.stderr.join("\n")).toContain("The code ran out before it was approved");
    expect(io.stderr.at(-1)).toBe("Run `tellfix login` again.");
  });

  it("stops polling once the code's own lifetime has passed", async () => {
    const io = fakeIo(server([]));
    expect(await run(["login"], io)).toBe(EXIT.failure);
    expect(io.stderr.join("\n")).toContain("The code ran out before it was approved");
    // 600 seconds at one poll every 5: the last wait ends on the deadline and is not polled
    expect(io.calls.filter((call) => call.path === "/api/oauth/token")).toHaveLength(119);
  });

  it("rides out a network that drops for a poll or two", async () => {
    const down = new TypeError("fetch failed");
    const io = fakeIo(server([down, down, pending, down, approved]));
    expect(await run(["login"], io)).toBe(EXIT.ok);
    expect(saved(io)).toMatchObject({ current: URL });
  });

  it("rides out a server error or two while it restarts", async () => {
    const io = fakeIo(server([{ status: 502, text: "<html>Bad gateway</html>" }, { status: 503 }, approved]));
    expect(await run(["login"], io)).toBe(EXIT.ok);
    expect(saved(io)).toMatchObject({ current: URL });

    const down = fakeIo(server([{ status: 502 }, { status: 502 }, { status: 502 }, approved]));
    expect(await run(["login"], down)).toBe(EXIT.failure);
    expect(down.stderr.join("\n")).toContain("answered HTTP 502");
  });

  it("gives up after three polls in a row cannot reach the server", async () => {
    const down = new TypeError("fetch failed");
    const io = fakeIo(server([down, down, down, approved]));
    expect(await run(["login"], io)).toBe(EXIT.failure);
    expect(io.stderr.join("\n")).toContain(`Could not reach ${URL}`);
    expect(saved(io)).toBeNull();
  });

  it("says so when the server has no CLI login", async () => {
    for (const status of [401, 404]) {
      const io = fakeIo(() => ({ status, body: { error: "Unauthorized" } }));
      expect(await run(["login"], io)).toBe(EXIT.failure);
      expect(io.stderr[0]).toBe(`error: ${URL} has no CLI login`);
      expect(io.slept).toEqual([]);
    }
  });

  it("says to wait when too many logins were started", async () => {
    const io = fakeIo(() => ({ status: 429, body: { error: "Too many requests" } }));
    expect(await run(["login"], io)).toBe(EXIT.failure);
    expect(io.stderr.join("\n")).toContain("Wait a minute and try again.");
  });

  it("says the server cannot be reached when it cannot", async () => {
    const io = fakeIo(
      () => new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND app.tellfix.app") }),
    );
    expect(await run(["login"], io)).toBe(EXIT.failure);
    expect(io.stderr[0]).toBe(`error: Could not reach ${URL}: getaddrinfo ENOTFOUND app.tellfix.app`);
  });

  it("warns that TELLFIX_TOKEN will be used instead of the new login", async () => {
    const io = fakeIo(server([approved]));
    io.env.TELLFIX_TOKEN = "tfx_env";
    expect(await run(["login"], io)).toBe(EXIT.ok);
    expect(io.stderr.at(-1)).toContain("TELLFIX_TOKEN is set");
    // the login itself was checked with its own token, not the environment's
    expect(io.calls.at(-1)?.headers.authorization).toBe("Bearer tfx_new");
  });

  describe("--with-token", () => {
    it("saves a token from stdin once the server has accepted it, with no browser", async () => {
      const io = fakeIo(server([]));
      io.stdin = "tfx_pasted\n";
      io.interactive = true;
      expect(await run(["login", "--with-token"], io)).toBe(EXIT.ok);
      expect(io.calls.map((call) => call.path)).toEqual(["/api/me"]);
      expect(io.calls[0]?.headers.authorization).toBe("Bearer tfx_pasted");
      expect(io.opened).toEqual([]);
      expect(saved(io)).toMatchObject({ hosts: { [URL]: { token: "tfx_pasted", email: "dana@acme.test" } } });
    });

    it("does not save a token the server refuses, and exits 4", async () => {
      const io = fakeIo(server([], { status: 401, body: { error: "Unauthorized", code: "invalid_token" } }));
      io.stdin = "tfx_wrong";
      expect(await run(["login", "--with-token"], io)).toBe(EXIT.auth);
      expect(saved(io)).toBeNull();
    });

    it("is a usage error with nothing on stdin", async () => {
      const io = fakeIo(server([]));
      expect(await run(["login", "--with-token"], io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
    });

    it("exits 2 with a piping hint instead of hanging when stdin is a TTY", async () => {
      const io = fakeIo(server([]));
      io.stdinIsTTY = true;
      io.readStdin = async () => {
        throw new Error("readStdin should not be called when stdin is a TTY");
      };
      expect(await run(["login", "--with-token"], io)).toBe(EXIT.usage);
      expect(io.calls).toEqual([]);
      expect(io.stdout).toEqual([]);
      const stderr = io.stderr.join("\n");
      expect(stderr).toContain("stdin is a terminal");
      expect(stderr).toContain("tellfix login --with-token < token.txt");
      expect(stderr).toContain("tellfix login");
    });
  });
});
