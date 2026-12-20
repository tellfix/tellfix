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
  "Flags for every command:",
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

/** The command the leading words name, and what is left after them. */
function find(argv: readonly string[]): { command: Command; rest: string[] } | { group: string } | null {
  const firstFlag = argv.findIndex((arg) => arg.startsWith("-"));
  const words = firstFlag === -1 ? argv : argv.slice(0, firstFlag);
  const longestFirst = COMMANDS.toSorted((a, b) => b.path.length - a.path.length);
  const command = longestFirst.find((candidate) => candidate.path.every((word, index) => words[index] === word));
  if (command) return { command, rest: argv.slice(command.path.length) };
  const [group] = words;
  if (group !== undefined && COMMANDS.some((candidate) => candidate.path[0] === group)) return { group };
  return null;
}

async function dispatch(argv: readonly string[], io: Io): Promise<void> {
  const [first] = argv;
  if (first === undefined || first === "--help" || first === "-h" || (first === "help" && argv.length === 1)) {
    for (const line of rootHelp()) io.out(line);
    return;
  }
  if (first === "--version" || first === "-v" || first === "version") {
    io.out(io.version);
    return;
  }
  // `tellfix help issue list` is `tellfix issue list --help`.
  const asked = first === "help" ? [...argv.slice(1), "--help"] : argv;
  const found = find(asked);
  if (!found) {
    throw usageError(
      `Unknown command: ${asked.filter((arg) => !arg.startsWith("-")).join(" ") || first}`,
      "Run `tellfix --help` for the commands.",
    );
  }
  if ("group" in found) {
    const commands = COMMANDS.filter((candidate) => candidate.path[0] === found.group);
    if (asked.includes("--help") || asked.includes("-h")) {
      for (const line of groupHelp(found.group, commands)) io.out(line);
      return;
    }
    const typed = asked.slice(0, 2).join(" ");
    throw usageError(
      asked.length > 1 && !asked[1]?.startsWith("-") ? `Unknown command: ${typed}` : `${found.group} needs a command`,
      `One of: ${commands.map(name).join(", ")}`,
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
