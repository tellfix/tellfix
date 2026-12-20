import type { ParseArgsConfig } from "node:util";

import type { Io } from "./io.ts";

export type Options = NonNullable<ParseArgsConfig["options"]>;

/** One run of a command: what was typed after its name. */
export interface Invocation {
  io: Io;
  /** Flags by name, the global ones (`--url`) included. */
  flags: Readonly<Record<string, string | boolean | readonly string[] | undefined>>;
  /** What was typed that is not a flag. */
  args: readonly string[];
  /** `--json`: the result goes to stdout as JSON, as the API gave it. */
  json: boolean;
}

export interface Command {
  /** The words that name it: `["issue", "list"]`. */
  path: readonly string[];
  summary: string;
  /** Its arguments and flags as `--help` shows them, after the name. */
  usage?: string;
  options?: Options;
  /** Lines of `--help` under the usage: what each flag does. */
  help?: readonly string[];
  examples?: readonly string[];
  run(invocation: Invocation): Promise<void>;
}

/** A flag that takes a value, when it was given one. */
export function text(invocation: Invocation, name: string): string | undefined {
  const value = invocation.flags[name];
  return typeof value === "string" ? value : undefined;
}

/** A flag that can be repeated, when it was given one or more values. */
export function texts(invocation: Invocation, name: string): readonly string[] | undefined {
  const value = invocation.flags[name];
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value : undefined;
}
