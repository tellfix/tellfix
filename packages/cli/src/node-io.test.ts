import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { browserCommand, configDir, lines, nodeIo, skillFile, type Output } from "./node-io.ts";

describe("configDir", () => {
  it("is TELLFIX_CONFIG_DIR when set", () => {
    expect(configDir({ TELLFIX_CONFIG_DIR: "/srv/t", XDG_CONFIG_HOME: "/x" }, "linux", "/home/dana")).toBe("/srv/t");
  });

  it("follows XDG, and falls back to ~/.config", () => {
    expect(configDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/dana")).toBe(join("/x", "tellfix"));
    expect(configDir({}, "darwin", "/Users/dana")).toBe(join("/Users/dana", ".config", "tellfix"));
  });

  it("is under AppData on Windows", () => {
    expect(configDir({ APPDATA: "C:\\Users\\dana\\AppData\\Roaming" }, "win32", "C:\\Users\\dana")).toBe(
      join("C:\\Users\\dana\\AppData\\Roaming", "tellfix"),
    );
  });
});

describe("browserCommand", () => {
  const url = "https://app.tellfix.app/cli?code=WDJB-MJHT&x=1";

  it("hands the link to the platform's opener as one argument, never to a shell", () => {
    expect(browserCommand("darwin", url)).toEqual(["open", [url]]);
    expect(browserCommand("linux", url)).toEqual(["xdg-open", [url]]);
    expect(browserCommand("win32", url)).toEqual(["rundll32", ["url.dll,FileProtocolHandler", url]]);
  });
});

describe("files", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("reads null for a file that is not there", async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-cli-"));
    expect(await nodeIo("0", skillFile("")).files.read(join(dir, "none.json"))).toBeNull();
  });

  it("writes a file only its owner can read, in a directory it makes", async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-cli-"));
    const path = join(dir, "tellfix", "credentials.json");
    const { files } = nodeIo("0", skillFile(""));
    await files.writePrivate(path, "one");
    expect(await readFile(path, "utf8")).toBe("one");
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "tellfix"))).mode & 0o777).toBe(0o700);
    }
    await files.remove(path);
    expect(await files.read(path)).toBeNull();
    // removing what is gone is not an error
    await files.remove(path);
  });

  it("reads the skill from its file, and null when the install lacks it", async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-cli-"));
    const path = join(dir, "SKILL.md");
    await writeFile(path, "---\nname: tellfix\n---\n");
    expect(skillFile(path)).toMatchObject({ from: path });
    expect(await skillFile(path).read()).toBe("---\nname: tellfix\n---\n");
    expect(await skillFile(join(dir, "gone.md")).read()).toBeNull();
  });

  it("closes up a file that was readable by others before", async () => {
    dir = await mkdtemp(join(tmpdir(), "tellfix-cli-"));
    const path = join(dir, "credentials.json");
    await writeFile(path, "old", { mode: 0o644 });
    await nodeIo("0", skillFile("")).files.writePrivate(path, "new");
    expect(await readFile(path, "utf8")).toBe("new");
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});

describe("lines", () => {
  /** A stream whose reader goes away after `reads` writes, the way Node
   *  (an error event) or Bun (a throw) says so. */
  function pipe(reads: number, how: "event" | "throw") {
    const written: string[] = [];
    let onError: (error: Error) => void = () => undefined;
    const stream: Output = {
      write(text) {
        if (written.length < reads) {
          written.push(text);
          return true;
        }
        const closed = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
        if (how === "throw") throw closed;
        onError(closed);
        return false;
      },
      on(_event, listener) {
        onError = listener;
      },
    };
    return { stream, written };
  }

  it.each(["event", "throw"] as const)("stops quietly when the reader stops reading (%s)", (how) => {
    const { stream, written } = pipe(1, how);
    const write = lines(stream);
    write("first");
    write("second");
    write("third");
    expect(written).toEqual(["first\n"]);
  });

  it("still throws any other failure", () => {
    const write = lines({
      write() {
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      },
      on: () => undefined,
    });
    expect(() => write("x")).toThrow("disk full");
  });
});

describe("nodeIo", () => {
  // Node opens the terminal behind process.stdin when it is first read, and
  // waits for ever if its window has closed: only a command that reads it may.
  it("leaves process.stdin alone until it is read", () => {
    const real = Object.getOwnPropertyDescriptor(process, "stdin")!;
    let touched = 0;
    Object.defineProperty(process, "stdin", { configurable: true, get: () => touched++ });
    try {
      nodeIo("0.0.0", {} as never);
      expect(touched).toBe(0);
    } finally {
      Object.defineProperty(process, "stdin", real);
    }
  });
});
