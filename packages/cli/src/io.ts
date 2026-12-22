/** `fetch`, as much of it as the CLI uses. */
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type Ran = "ok" | "missing" | "failed";

export interface Files {
  /** The file's text, or null when there is none. */
  read(path: string): Promise<string | null>;
  /** Written so that only its owner can read it, in a directory only its
   *  owner can open. */
  writePrivate(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** An ordinary file, for anyone to read; its directories are made. */
  write(path: string, body: string | Uint8Array): Promise<void>;
  /** The names in a directory, sorted; none when it isn't there. */
  list(path: string): Promise<string[]>;
  /** Whether there is anything at the path: a file or a directory. */
  exists(path: string): Promise<boolean>;
}

export interface Skill {
  /** Where it comes from, for a message when it can't be read. */
  from: string;
  /** Its text, or null when it is missing from this install. */
  read(): Promise<string | null>;
}

/** Everything the CLI touches outside its own code: the terminal, the
 *  network, the clock, the disk. `node-io.ts` is the real one; tests pass
 *  their own, so no command reads `process` or `fs` itself. */
export interface Io {
  env: Readonly<Record<string, string | undefined>>;
  /** A line of the command's result, to stdout: what a pipe or an agent reads. */
  out(line: string): void;
  /** A line for the person, to stderr: progress, hints, errors. */
  err(line: string): void;
  /** All of stdin, for a token piped in. */
  readStdin(): Promise<string>;
  /** Whether stdin is attached to an interactive terminal rather than a pipe or file. */
  stdinIsTTY: boolean;
  /** A person is at the terminal: stdout is one, and this is not CI. */
  interactive: boolean;
  /** Asks the person a question on stderr and returns the line they type,
   *  or null when stdin is not a terminal. Only `tellfix init` asks, and
   *  only when `interactive`: every other command never prompts. */
  ask(question: string): Promise<string | null>;
  fetch: FetchLike;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Opens the person's browser. Best effort: the link is always printed too. */
  openBrowser(url: string): void;
  /** What a login from here is called in the dashboard: the machine's name. */
  deviceName: string;
  version: string;
  /** The file the saved login lives in. */
  credentialsFile: string;
  /** The person's home directory, and the one the command was run in. */
  home: string;
  cwd: string;
  /** The agent skill this CLI ships (`skills/tellfix/SKILL.md`): a file
   *  beside the package, or built into a standalone binary. */
  skill: Skill;
  /** Runs a program with these arguments, no shell, its output thrown
   *  away: `ok` when it exited 0, `missing` when it isn't installed, and
   *  `failed` when it exited otherwise or ran past `timeoutMs`. */
  exec(command: string, args: readonly string[], timeoutMs: number): Promise<Ran>;
  /** Joins path segments the platform's way. */
  join(...parts: string[]): string;
  files: Files;
}
