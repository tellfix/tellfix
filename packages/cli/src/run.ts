import { parseArgs } from "node:util";

import type { Command, Options } from "./command.ts";
import { api } from "./commands/api.ts";
import { init } from "./commands/init.ts";
import { issueCommands } from "./commands/issue.ts";
import { login } from "./commands/login.ts";
import { logout } from "./commands/logout.ts";
import { projectCommands } from "./commands/project.ts";
import { skillCommands } from "./commands/skill.ts";
import { whoami } from "./commands/whoami.ts";
import { CliError, EXIT, usageError, type ExitCode } from "./errors.ts";
import type { Io } from "./io.ts";

export const COMMANDS: readonly Command[] = [
  login,
  logout,
  whoami,
  ...projectCommands,
  ...issueCommands,
  api,
  ...skillCommands,
  init,
];

/** Flags every command takes. */
const GLOBAL: Options = {
  json: { type: "boolean" },
  url: { type: "string" },
  help: { type: "boolean", short: "h" },
};

const GLOBAL_HELP = [
  "Flags for every command, before or after it:",
  "  --json        Print the result as JSON, as the API gives it",
  "  --url <url>   Talk to this Tellfix server (default: TELLFIX_URL, then",
  "                the one you logged in to, then https://app.tellfix.app)",
  "  -h, --help    Show help",
];

const ENVIRONMENT = [
  "Environment:",
  "  TELLFIX_TOKEN    A token to use instead of the saved login: for CI and",
  "                   agent sandboxes. Make one in the dashboard, under API tokens",
  "  TELLFIX_URL      The Tellfix server, when it is not app.tellfix.app",
  "  TELLFIX_PROJECT  The project commands are about, by id or name",
];

const EXIT_CODES = [
  "Exit codes:",
  "  0  It worked",
  "  1  It failed: the server refused, or could not be reached",
  "  2  The command line is wrong; nothing was attempted",
  "  4  Not logged in, or the token was refused: run `tellfix login`",
];

function name(command: Command): string {
  return command.path.join(" ");
}

function listing(commands: readonly Command[]): string[] {
  const width = Math.max(...commands.map((command) => name(command).length));
  return commands.map((command) => `  ${name(command).padEnd(width)}  ${command.summary}`);
}

function rootHelp(): string[] {
  return [
    "Tellfix from the command line: your projects and the feedback they receive.",
    "",
    "Usage: tellfix <command> [flags]",
    "",
    "Commands:",
    ...listing(COMMANDS),
    "",
    ...GLOBAL_HELP,
    "",
    ...ENVIRONMENT,
    "",
    ...EXIT_CODES,
    "",
    "Results go to stdout and everything else to stderr, so output pipes cleanly.",
    "Run `tellfix <command> --help` for a command's flags and examples.",
  ];
}

function commandHelp(command: Command): string[] {
  return [
    command.summary,
    "",
    `Usage: tellfix ${name(command)}${command.usage ? ` ${command.usage}` : ""} [--json] [--url <url>]`,
    ...(command.help ? ["", ...command.help] : []),
    ...(command.examples ? ["", "Examples:", ...command.examples.map((example) => `  ${example}`)] : []),
    "",
    ...GLOBAL_HELP,
  ];
}

/** `tellfix issue --help`: the commands under a word that has several. */
function groupHelp(group: string, commands: readonly Command[]): string[] {
  return [`Usage: tellfix ${group} <command> [flags]`, "", "Commands:", ...listing(commands)];
}

const LONGEST_FIRST = COMMANDS.toSorted((a, b) => b.path.length - a.path.length);

type Found =
  | { kind: "command"; command: Command; rest: string[] }
  | { kind: "group"; group: string; hoisted: string[]; rest: string[]; unexpectedFlag?: string }
  | { kind: "none"; hoisted: string[]; rest: string[]; unexpectedFlag?: string };

/** Reads one known global flag starting at `argv[index]`, returning how many
 *  tokens it takes (1 for booleans or `--url=…`, 2 for `--url <value>`), or 0
 *  when `argv[index]` is not a global flag. */
function globalFlagSpan(argv: readonly string[], index: number): number {
  const arg = argv[index];
  if (arg === undefined || !arg.startsWith("-") || arg === "-" || arg === "--") return 0;
  if (arg.startsWith("--")) {
    const eq = arg.indexOf("=");
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const spec = GLOBAL[key];
    if (!spec) return 0;
    // `--json=true` too: parseArgs says what is wrong with it.
    if (eq !== -1) return 1;
    if (spec.type === "string") {
      const next = argv[index + 1];
      return next !== undefined && !next.startsWith("-") ? 2 : 1;
    }
    return 1;
  }
  if (arg.length === 2) {
    const short = arg[1];
    const spec = Object.values(GLOBAL).find((option) => option.short === short);
    if (!spec) return 0;
    if (spec.type === "string") {
      const next = argv[index + 1];
      return next !== undefined && !next.startsWith("-") ? 2 : 1;
    }
    return 1;
  }
  return 0;
}

const ROOT_HINT = "Run `tellfix --help` for the commands.";

/** Whether one of `commands` takes `arg` as a flag of its own. */
function takesFlag(commands: readonly Command[], arg: string): boolean {
  const [flag = ""] = arg.replace(/^--?/, "").split("=");
  return commands.some(({ options = {} }) =>
    arg.startsWith("--")
      ? Object.hasOwn(options, flag)
      : Object.values(options).some((option) => option.short === flag),
  );
}

function matchesPrefix(words: readonly string[]): boolean {
  return COMMANDS.some(
    (candidate) =>
      candidate.path.length >= words.length && words.every((word, index) => candidate.path[index] === word),
  );
}

function hasLongerCommand(words: readonly string[]): boolean {
  return COMMANDS.some(
    (candidate) => candidate.path.length > words.length && words.every((word, index) => candidate.path[index] === word),
  );
}

function exactCommand(words: readonly string[]): Command | undefined {
  return LONGEST_FIRST.find(
    (candidate) =>
      candidate.path.length === words.length && candidate.path.every((word, index) => words[index] === word),
  );
}

/** Resolves the command or group named in `argv`, hoisting known global flags
 *  that appear before or between command path words and stopping at `--`. */
function find(argv: readonly string[]): Found {
  const words: string[] = [];
  const hoisted: string[] = [];
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    if (arg === undefined || arg === "--") break;

    const span = globalFlagSpan(argv, i);
    if (span > 0) {
      const value = argv[i + 1];
      if (words.length === 0 && span === 2 && value !== undefined && matchesPrefix([value]))
        throw usageError(`${arg} needs a value, but the command "${value}" comes next`, ROOT_HINT);
      hoisted.push(...argv.slice(i, i + span));
      i += span;
      continue;
    }

    if (arg.startsWith("-") && arg !== "-") break;

    const nextWords = [...words, arg];
    if (!matchesPrefix(nextWords)) break;

    words.push(arg);
    i += 1;
    const exact = exactCommand(words);
    if (exact && !hasLongerCommand(words)) {
      return { kind: "command", command: exact, rest: [...hoisted, ...argv.slice(i)] };
    }
  }

  const exact = exactCommand(words);
  if (exact) {
    return { kind: "command", command: exact, rest: [...hoisted, ...argv.slice(i)] };
  }

  const rest = argv.slice(i);
  const next = rest[0];
  const unexpectedFlag = next !== undefined && next.startsWith("-") && next !== "-" && next !== "--" ? next : undefined;

  const [group] = words;
  if (group !== undefined && COMMANDS.some((candidate) => candidate.path[0] === group)) {
    return { kind: "group", group, hoisted, rest, ...(unexpectedFlag !== undefined && { unexpectedFlag }) };
  }

  return { kind: "none", hoisted, rest, ...(unexpectedFlag !== undefined && { unexpectedFlag }) };
}

function validateGlobalFlags(args: readonly string[], hint: string): Record<string, string | boolean | undefined> {
  if (args.length === 0) return {};
  try {
    const parsed = parseArgs({ args: [...args], options: GLOBAL, allowPositionals: false, strict: true });
    const values: Record<string, string | boolean | undefined> = {};
    for (const [flag, value] of Object.entries(parsed.values)) {
      if (typeof value === "string" || typeof value === "boolean") values[flag] = value;
    }
    return values;
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error), hint);
  }
}

async function dispatch(argv: readonly string[], io: Io): Promise<void> {
  if (argv.length === 0) {
    for (const line of rootHelp()) io.out(line);
    return;
  }

  let found = find(argv);
  if (found.kind === "none" && found.hoisted.some((arg) => arg === "--help" || arg === "-h")) {
    for (const line of rootHelp()) io.out(line);
    return;
  }

  // `tellfix help` shows root help; `tellfix help issue list` is `tellfix issue list --help`.
  if (found.kind === "none" && found.rest[0] === "help") {
    const afterHelp = found.rest.slice(1);
    if (afterHelp.length === 0) {
      validateGlobalFlags(found.hoisted, ROOT_HINT);
      for (const line of rootHelp()) io.out(line);
      return;
    }
    // First, so that a `--` after the command can't turn it into plain text
    // and run the command.
    found = find(["--help", ...found.hoisted, ...afterHelp]);
  }

  if (found.kind === "none") {
    const [next] = found.rest;
    if (next === "--version" || next === "-v" || next === "version") {
      validateGlobalFlags(found.hoisted, ROOT_HINT);
      io.out(io.version);
      return;
    }
    if (found.rest.length === 0) {
      validateGlobalFlags(found.hoisted, ROOT_HINT);
      throw usageError("Missing command", ROOT_HINT);
    }
    if (found.unexpectedFlag) {
      if (takesFlag(COMMANDS, found.unexpectedFlag))
        throw usageError(`Place command flags like ${found.unexpectedFlag} after the command`, ROOT_HINT);
      throw usageError(`Unknown option '${found.unexpectedFlag}'`, ROOT_HINT);
    }
    const typed = next === "--" ? "--" : found.rest.filter((arg) => !arg.startsWith("-")).join(" ") || next;
    throw usageError(`Unknown command: ${typed}`, ROOT_HINT);
  }

  if (found.kind === "group") {
    const commands = COMMANDS.filter((candidate) => candidate.path[0] === found.group);
    const hint = `One of: ${commands.map(name).join(", ")}`;
    const parsed = validateGlobalFlags(found.hoisted, hint);
    if (parsed.help || found.rest.includes("--help") || found.rest.includes("-h")) {
      for (const line of groupHelp(found.group, commands)) io.out(line);
      return;
    }
    if (found.unexpectedFlag) {
      if (!takesFlag(commands, found.unexpectedFlag))
        throw usageError(`Unknown option '${found.unexpectedFlag}'`, hint);
      throw usageError(`Place command flags like ${found.unexpectedFlag} after the ${found.group} subcommand`, hint);
    }
    const [next] = found.rest;
    throw usageError(
      next !== undefined && !next.startsWith("-")
        ? `Unknown command: ${found.group} ${next}`
        : `${found.group} needs a command`,
      hint,
    );
  }

  const { command, rest } = found;
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: { ...command.options, ...GLOBAL },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw usageError(
      error instanceof Error ? error.message : String(error),
      `Run \`tellfix ${name(command)} --help\` for its flags.`,
    );
  }
  const flags: Record<string, string | boolean | readonly string[] | undefined> = {};
  for (const [flag, value] of Object.entries(parsed.values)) {
    if (typeof value === "string" || typeof value === "boolean") flags[flag] = value;
    else if (Array.isArray(value)) flags[flag] = value.filter((item): item is string => typeof item === "string");
  }
  if (flags.help) {
    for (const line of commandHelp(command)) io.out(line);
    return;
  }
  await command.run({ io, flags, args: parsed.positionals, json: flags.json === true });
}

/** Runs one command line and returns what the process should exit with.
 *  Never throws: every failure becomes a line on stderr and a code. */
export async function run(argv: readonly string[], io: Io): Promise<ExitCode> {
  try {
    await dispatch(argv, io);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CliError) {
      io.err(`error: ${error.message}`);
      if (error.hint) io.err(error.hint);
      return error.exitCode;
    }
    // Not one of ours: a bug. Say so, with enough to report it.
    io.err(`error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    io.err("This is a bug in the Tellfix CLI. Please email this output to hello@tellfix.app.");
    return EXIT.failure;
  }
}
