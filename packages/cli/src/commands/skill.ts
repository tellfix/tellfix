import { text, type Command, type Invocation } from "../command.ts";
import { CliError, usageError } from "../errors.ts";
import { json } from "../format.ts";

// The agent skill: a SKILL.md (the Agent Skills format) that teaches a coding
// agent to use this CLI. It ships in the package, so the skill an agent reads
// always matches the commands this version has.

/**
 * Where agents look for skills, under a home or a project directory. Two
 * folders reach nearly every agent: `.claude/skills` and `.agents/skills`, the
 * shared one. A few read only a folder of their own; those are written when
 * that agent is there (its folder exists), or when `--agent` names it.
 */
interface Where {
  name: string;
  dir: readonly string[];
  /** Written without --agent only when this exists: the agent is installed. */
  when?: readonly string[];
  /** Has no project folder of its own. */
  homeOnly?: boolean;
}

const TARGETS = {
  claude: { name: "Claude Code", dir: [".claude", "skills"] },
  agents: {
    name: "Codex, Grok Build, Gemini CLI, Copilot, OpenCode, OpenClaw and other agents",
    dir: [".agents", "skills"],
  },
  cline: { name: "Cline", dir: [".cline", "skills"], when: [".cline"] },
  kiro: { name: "Kiro", dir: [".kiro", "skills"], when: [".kiro"] },
  // Antigravity reads .agents/skills in a project, so only its home folder is its own.
  // biome-ignore format: the site's agents test matches this entry on one line
  antigravity: { name: "Antigravity", dir: [".gemini", "config", "skills"], when: [".gemini", "config"], homeOnly: true },
} as const satisfies Record<string, Where>;

type Target = keyof typeof TARGETS;

const ALL = Object.keys(TARGETS) as Target[];

/** Agents that read the shared folder, by the name you'd call them. */
const READS_AGENTS = [
  "codex",
  "cursor",
  "grok",
  "gemini",
  "copilot",
  "opencode",
  "amp",
  "goose",
  "factory",
  "droid",
  "devin",
  "windsurf",
  "roo",
  "junie",
  "crush",
  "qwen",
  "warp",
  "zed",
  "openclaw",
] as const;

function targetsFrom(flag: string): Target[] {
  const wanted = flag
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const resolve = (agent: string): Target | undefined =>
    ALL.find((target) => target === agent) ?? (READS_AGENTS.some((name) => name === agent) ? "agents" : undefined);
  const unknown = wanted.filter((agent) => resolve(agent) === undefined);
  if (unknown.length > 0 || wanted.length === 0) {
    throw usageError(`--agent takes ${[...ALL, ...READS_AGENTS].join(", ")}; got ${flag}`);
  }
  return ALL.filter((target) => wanted.some((agent) => resolve(agent) === target));
}

async function skill(invocation: Invocation): Promise<string> {
  const body = await invocation.io.skill.read();
  if (body === null) {
    throw new CliError(
      `The skill file is missing from this install: ${invocation.io.skill.from}`,
      undefined,
      "Reinstall the CLI.",
    );
  }
  return body;
}

const install: Command = {
  path: ["skill", "install"],
  summary: "Teach Claude Code, Codex and other agents to use this CLI",
  usage: "[--agent <list>] [--project]",
  options: {
    agent: { type: "string" },
    project: { type: "boolean" },
  },
  help: [
    "Writes the Tellfix skill (a SKILL.md) where coding agents look for skills:",
    "  claude       ~/.claude/skills/tellfix/          Claude Code",
    "  agents       ~/.agents/skills/tellfix/          Codex, Grok Build, Gemini CLI,",
    "                                                  Copilot, OpenCode, OpenClaw,",
    "                                                  Amp, Goose, Warp, Zed and more",
    "  cline        ~/.cline/skills/tellfix/           Cline, when ~/.cline exists",
    "  kiro         ~/.kiro/skills/tellfix/            Kiro, when ~/.kiro exists",
    "  antigravity  ~/.gemini/config/skills/tellfix/   Antigravity, when",
    "                                                  ~/.gemini/config exists",
    "",
    "  --agent <list>  Only these, comma-separated, whether or not their folder",
    "                  exists. An agent's own name works too: --agent grok",
    "                  writes the shared folder it reads",
    "  --project       Into the current directory instead of your home, to",
    "                  commit with a repository so everyone working in it has it",
    "",
    "Run it again after updating the CLI: it replaces the file. To put the",
    "skill somewhere else, `tellfix skill print > <path>/SKILL.md`.",
  ],
  examples: [
    "tellfix skill install",
    "tellfix skill install --agent claude --project",
    "tellfix skill install --agent cline",
  ],
  async run(invocation) {
    const { io } = invocation;
    if (invocation.args.length > 0)
      throw usageError(`skill install takes no arguments; got ${invocation.args.join(" ")}`);
    const flag = text(invocation, "agent");
    const base = invocation.flags.project ? io.cwd : io.home;
    const targets: Target[] = [];
    for (const target of flag === undefined ? ALL : targetsFrom(flag)) {
      const { when, homeOnly }: Where = TARGETS[target];
      if (homeOnly && invocation.flags.project) {
        if (flag !== undefined)
          throw usageError(`${target} reads .agents/skills in a project; use --agent agents --project`);
        continue;
      }
      // Without --agent, an agent with a folder of its own gets the skill only when it is there.
      if (flag === undefined && when && !(await io.files.exists(io.join(base, ...when)))) continue;
      targets.push(target);
    }
    const body = await skill(invocation);

    const installed: { agent: Target; path: string }[] = [];
    for (const target of targets) {
      const path = io.join(base, ...TARGETS[target].dir, "tellfix", "SKILL.md");
      await io.files.write(path, body);
      installed.push({ agent: target, path });
      io.err(`Installed the Tellfix skill for ${TARGETS[target].name}`);
    }
    if (invocation.json) {
      io.out(json(installed));
      return;
    }
    for (const { path } of installed) io.out(path);
  },
};

const print: Command = {
  path: ["skill", "print"],
  summary: "Print the skill file, to put it wherever your agent reads skills",
  examples: ["tellfix skill print > ~/.config/agent/skills/tellfix/SKILL.md"],
  async run(invocation) {
    if (invocation.args.length > 0)
      throw usageError(`skill print takes no arguments; got ${invocation.args.join(" ")}`);
    invocation.io.out((await skill(invocation)).trimEnd());
  },
};

export const skillCommands: readonly Command[] = [install, print];
