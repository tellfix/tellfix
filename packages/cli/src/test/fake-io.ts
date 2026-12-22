import type { Io, Ran } from "../io.ts";

export interface Call {
  method: string;
  /** The path and query, without the server. */
  path: string;
  url: string;
  headers: Record<string, string>;
  /** JSON bodies parsed. */
  body: unknown;
}

export type Answer = { status: number; body?: unknown; text?: string; bytes?: Uint8Array } | Error;

/** What the server says to one request; an `Error` is the network failing. */
export type Server = (call: Call) => Answer;

export interface FakeIo extends Io {
  /** stdout, a line per entry. */
  stdout: string[];
  stderr: string[];
  calls: Call[];
  opened: string[];
  /** Every wait the CLI made, in milliseconds. */
  slept: number[];
  /** The files it wrote, by path; a binary file as its bytes. */
  disk: Map<string, string | Uint8Array>;
  /** Every program it ran, as `command arg arg`. */
  ran: string[];
  /** What an installed program does when run. Writes files through `io`. */
  programs: Record<string, (args: readonly string[]) => Ran>;
  /** Directories that exist with nothing in them, beyond those the files on disk imply. */
  dirs: Set<string>;
  env: Record<string, string | undefined>;
  stdin: string;
  stdinIsTTY: boolean;
  interactive: boolean;
  /** What the person types at each question, in order; none left is a stdin
   *  that is not a terminal. */
  answers: string[];
  /** Every question the CLI asked. */
  asked: string[];
}

export const CREDENTIALS = "/home/dana/.config/tellfix/credentials.json";
export const SKILL_FILE = "/pkg/skills/tellfix/SKILL.md";

function parsed(body: RequestInit["body"]): unknown {
  if (typeof body !== "string") return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

/** An `Io` with nothing real behind it: a server that is a function, a disk
 *  that is a map, and a clock that only moves when the CLI sleeps. */
export function fakeIo(server: Server = () => ({ status: 404, body: { error: "Not found" } })): FakeIo {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const io: FakeIo = {
    env: {},
    stdout: [],
    stderr: [],
    calls: [],
    opened: [],
    slept: [],
    disk: new Map(),
    dirs: new Set(),
    ran: [],
    programs: {},
    stdin: "",
    stdinIsTTY: false,
    interactive: false,
    answers: [],
    asked: [],
    ask: async (question) => {
      io.asked.push(question);
      return io.answers.shift() ?? null;
    },
    out: (line) => void io.stdout.push(line),
    err: (line) => void io.stderr.push(line),
    readStdin: async () => io.stdin,
    fetch: async (input, init) => {
      const url = new URL(input);
      const call: Call = {
        method: init?.method ?? "GET",
        path: `${url.pathname}${url.search}`,
        url: input,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: parsed(init?.body),
      };
      io.calls.push(call);
      const answer = server(call);
      if (answer instanceof Error) throw answer;
      const payload = answer.bytes ? new Uint8Array(answer.bytes) : undefined;
      return new Response(payload ?? answer.text ?? (answer.body === undefined ? null : JSON.stringify(answer.body)), {
        status: answer.status,
      });
    },
    now: () => clock,
    sleep: async (ms) => {
      io.slept.push(ms);
      clock += ms;
    },
    openBrowser: (url) => void io.opened.push(url),
    deviceName: "dana-laptop",
    version: "9.9.9",
    credentialsFile: CREDENTIALS,
    home: "/home/dana",
    cwd: "/work/shop",
    skill: { from: SKILL_FILE, read: () => io.files.read(SKILL_FILE) },
    exec: async (command, args) => {
      io.ran.push([command, ...args].join(" "));
      return io.programs[command]?.(args) ?? "missing";
    },
    join: (...parts) => parts.join("/"),
    files: {
      read: async (path) => {
        const found = io.disk.get(path);
        return typeof found === "string" ? found : found ? new TextDecoder().decode(found) : null;
      },
      writePrivate: async (path, text) => void io.disk.set(path, text),
      remove: async (path) => void io.disk.delete(path),
      write: async (path, body) => void io.disk.set(path, body),
      list: async (path) =>
        [
          ...new Set(
            [...io.disk.keys()]
              .filter((p) => p.startsWith(`${path}/`))
              .map((p) => p.slice(path.length + 1).split("/")[0] ?? ""),
          ),
        ].sort((a, b) => a.localeCompare(b)),
      exists: async (path) => [...io.disk.keys(), ...io.dirs].some((p) => p === path || p.startsWith(`${path}/`)),
    },
  };
  return io;
}

/** A disk with a login already on it. */
export function loggedIn(io: FakeIo, url = "https://app.tellfix.app", token = "tfx_saved"): FakeIo {
  io.disk.set(
    CREDENTIALS,
    JSON.stringify({ current: url, hosts: { [url]: { token, email: "dana@acme.test", name: "Dana" } } }),
  );
  return io;
}

/** What `/api/me` answers a token with. */
export const ME = {
  session: { user: { id: "u1", email: "dana@acme.test", name: "Dana" }, expires: "2027-03-01T00:00:00.000Z" },
  token: { sub: "u1", email: "dana@acme.test", name: "Dana" },
  modules: ["teams", "triage", "tokens"],
  via: "token",
};
