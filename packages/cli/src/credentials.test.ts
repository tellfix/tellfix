import { describe, expect, it } from "vitest";

import { DEFAULT_URL, removeLogin, resolveSession, saveLogin, serverUrl } from "./credentials.ts";
import { CliError, EXIT } from "./errors.ts";
import { CREDENTIALS, fakeIo, loggedIn } from "./test/fake-io.ts";

describe("serverUrl", () => {
  it("is the origin, however it was typed", () => {
    expect(serverUrl("https://app.tellfix.app/")).toBe("https://app.tellfix.app");
    expect(serverUrl("app.tellfix.app")).toBe("https://app.tellfix.app");
    expect(serverUrl(" https://Tellfix.Example.com/cli?code=1 ")).toBe("https://tellfix.example.com");
    expect(serverUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(serverUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(serverUrl("http://[::1]:8787")).toBe("http://[::1]:8787");
  });

  it("refuses plain http to anywhere but this machine: the token would travel in the clear", () => {
    for (const bad of ["http://tellfix.internal", "http://192.168.1.20:8787", "http://localhost.evil.example"]) {
      expect(() => serverUrl(bad)).toThrow(/plain http/);
    }
  });

  it("refuses what is not a web address, as a usage error", () => {
    for (const bad of ["ftp://example.com", "https://", "file:///etc/passwd"]) {
      expect(() => serverUrl(bad)).toThrow(CliError);
      try {
        serverUrl(bad);
      } catch (error) {
        expect((error as CliError).exitCode).toBe(EXIT.usage);
      }
    }
  });
});

describe("resolveSession", () => {
  it("is the default server with no token when nothing is set", async () => {
    expect(await resolveSession(fakeIo(), {})).toEqual({ url: DEFAULT_URL, token: null, source: null });
  });

  it("uses the saved login for the server last logged in to", async () => {
    const io = loggedIn(fakeIo(), "https://tellfix.example.com", "tfx_self");
    expect(await resolveSession(io, {})).toEqual({
      url: "https://tellfix.example.com",
      token: "tfx_self",
      source: "file",
      email: "dana@acme.test",
    });
  });

  it("puts --url before TELLFIX_URL before the saved server", async () => {
    const io = loggedIn(fakeIo(), "https://saved.example.com");
    io.env.TELLFIX_URL = "https://env.example.com";
    expect((await resolveSession(io, {})).url).toBe("https://env.example.com");
    expect((await resolveSession(io, { url: "https://flag.example.com" })).url).toBe("https://flag.example.com");
  });

  it("does not lend one server's token to another", async () => {
    const io = loggedIn(fakeIo(), "https://saved.example.com");
    expect(await resolveSession(io, { url: "https://other.example.com" })).toEqual({
      url: "https://other.example.com",
      token: null,
      source: null,
    });
  });

  it("puts TELLFIX_TOKEN before the saved login", async () => {
    const io = loggedIn(fakeIo());
    io.env.TELLFIX_TOKEN = " tfx_env\n";
    expect(await resolveSession(io, {})).toEqual({ url: DEFAULT_URL, token: "tfx_env", source: "env" });
  });

  it("says which file is broken when the saved login is not JSON", async () => {
    const io = fakeIo();
    io.disk.set(CREDENTIALS, "{ not json");
    await expect(resolveSession(io, {})).rejects.toThrow(`${CREDENTIALS} is not valid JSON`);
  });

  it("ignores entries that hold no token", async () => {
    const io = fakeIo();
    io.disk.set(CREDENTIALS, JSON.stringify({ current: DEFAULT_URL, hosts: { [DEFAULT_URL]: { email: "x" } } }));
    expect((await resolveSession(io, {})).token).toBeNull();
  });
});

describe("saveLogin and removeLogin", () => {
  it("keeps a login per server and talks to the newest", async () => {
    const io = fakeIo();
    await saveLogin(io, "https://a.example.com", { token: "tfx_a", email: "a@acme.test" });
    await saveLogin(io, "https://b.example.com", { token: "tfx_b" });
    expect(JSON.parse(String(io.disk.get(CREDENTIALS) ?? ""))).toEqual({
      current: "https://b.example.com",
      hosts: {
        "https://a.example.com": { token: "tfx_a", email: "a@acme.test" },
        "https://b.example.com": { token: "tfx_b" },
      },
    });
    expect((await resolveSession(io, { url: "https://a.example.com" })).token).toBe("tfx_a");
  });

  it("forgets one server and falls back to another", async () => {
    const io = fakeIo();
    await saveLogin(io, "https://a.example.com", { token: "tfx_a" });
    await saveLogin(io, "https://b.example.com", { token: "tfx_b" });
    expect(await removeLogin(io, "https://b.example.com")).toEqual({ token: "tfx_b" });
    expect(await resolveSession(io, {})).toMatchObject({ url: "https://a.example.com", token: "tfx_a" });
  });

  it("deletes the file with the last login, and has nothing to forget after", async () => {
    const io = loggedIn(fakeIo());
    expect(await removeLogin(io, DEFAULT_URL)).toMatchObject({ token: "tfx_saved" });
    expect(io.disk.has(CREDENTIALS)).toBe(false);
    expect(await removeLogin(io, DEFAULT_URL)).toBeNull();
  });
});
