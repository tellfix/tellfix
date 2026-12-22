import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { isatty } from "node:tty";

import type { Files, Io, Ran, Skill } from "./io.ts";

const files: Files = {
  async read(path) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  },
  async writePrivate(path, body) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    // A new file, private from its first byte, put in place in one step: a
    // command reading at the same moment sees the old login or the new one,
    // never half of either.
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(temporary, body, { mode: 0o600, flag: "wx" });
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  },
  async remove(path) {
    await rm(path, { force: true });
  },
  async write(path, body) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  },
  async list(path) {
    try {
      return (await readdir(path)).sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  },
  async exists(path) {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  },
};

/** `TELLFIX_CONFIG_DIR` when set; otherwise where the platform keeps a
 *  program's settings. */
export function configDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  if (env.TELLFIX_CONFIG_DIR) return env.TELLFIX_CONFIG_DIR;
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "tellfix");
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "tellfix");
}

/** The command that opens a link in the default browser. No shell is
 *  involved, so nothing in the link can be read as a command. */
export function browserCommand(platform: NodeJS.Platform, url: string): [string, string[]] {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return ["xdg-open", [url]];
}

function openBrowser(url: string): void {
  // The link comes from the server; only ever hand the browser a web page.
  if (!/^https?:\/\//i.test(url)) return;
  const [command, args] = browserCommand(process.platform, url);
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    // No browser, no display: the link was printed, so this is not a failure.
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // as above
  }
}

async function ask(question: string): Promise<string | null> {
  if (!process.stdin.isTTY) return null;
  const reader = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await reader.question(question);
  } finally {
    reader.close();
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function exec(command: string, args: readonly string[], timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, [...args], { stdio: "ignore", timeout: timeoutMs });
      child.on("error", (error) => resolve(missing(error) ? "missing" : "failed"));
      child.on("close", (code) => resolve(code === 0 ? "ok" : "failed"));
    } catch (error) {
      resolve(missing(error) ? "missing" : "failed");
    }
  });
}

/** The skill as a file beside the package: `skills/` ships next to `dist/`. */
export function skillFile(path: string): Skill {
  return { from: path, read: () => files.read(path) };
}

/** The part of a stdout or stderr that `lines` writes to. */
export interface Output {
  write(text: string): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

function closedPipe(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EPIPE";
}

/** Writes lines to `stream` until its reader stops reading, as `head` does in
 *  `tellfix issue list | head -1`. That isn't a failure, so what's left goes
 *  nowhere. Node reports it as an `error` event, Bun as a throw. */
export function lines(stream: Output): (line: string) => void {
  let closed = false;
  stream.on("error", (error) => {
    if (!closedPipe(error)) throw error;
    closed = true;
  });
  return (line) => {
    if (closed) return;
    try {
      stream.write(`${line}\n`);
    } catch (error) {
      if (!closedPipe(error)) throw error;
      closed = true;
    }
  };
}

export function nodeIo(version: string, skill: Skill): Io {
  return {
    env: process.env,
    out: lines(process.stdout),
    err: lines(process.stderr),
    readStdin: () => text(process.stdin),
    // Not `process.stdin.isTTY`: Node opens the terminal to answer that, and
    // waits for ever on one whose window has closed.
    stdinIsTTY: isatty(0),
    interactive: process.stdout.isTTY && !process.env.CI,
    ask,
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    openBrowser,
    deviceName: hostname(),
    version,
    credentialsFile: join(configDir(process.env, process.platform, homedir()), "credentials.json"),
    home: homedir(),
    cwd: process.cwd(),
    skill,
    exec,
    join,
    files,
  };
}
