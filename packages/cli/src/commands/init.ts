import { basename } from "node:path";

import type { Project } from "@tellfix/shared";

import type { Client } from "../client.ts";
import { text, type Command, type Invocation } from "../command.ts";
import { clientFor } from "../context.ts";
import { usageError } from "../errors.ts";
import { json } from "../format.ts";
import { detect, installCommand, type Detected, type Setup } from "../init/detect.ts";
import { unifiedDiff } from "../init/diff.ts";
import { editFor, hasTellfix, snippetLines, type Snippet, type Widget } from "../init/edit.ts";
import type { Io } from "../io.ts";
import { findProject, noProjectsError } from "./project.ts";

// `tellfix init`: adds the widget to the app in the current folder. It works
// out the framework and the file, shows the change as a diff, and writes it
// once the person says yes (or `--yes` says it for them). What it can't edit
// safely it prints, with the project's key filled in, for pasting by hand.

/** Default project name: `package.json`'s `name`, else the current folder's name. */
async function suggestedProjectName(io: Io): Promise<string> {
  const pkgText = await io.files.read(io.join(io.cwd, "package.json"));
  if (pkgText !== null) {
    try {
      const parsed: unknown = JSON.parse(pkgText);
      if (typeof parsed === "object" && parsed !== null && "name" in parsed && typeof parsed.name === "string") {
        const trimmed = parsed.name.trim();
        if (trimmed) return trimmed;
      }
    } catch {
      // fall through to folder name
    }
  }
  return basename(io.cwd).trim();
}

/** The project to set up: `--project`, then TELLFIX_PROJECT, then the only
 *  one, then, with a person at the terminal, inline creation or the one they pick. */
async function pickProject(invocation: Invocation, client: Client): Promise<Project> {
  const { io } = invocation;
  const projects = await client.get<Project[]>("/api/projects");
  const wanted = (text(invocation, "project") ?? io.env.TELLFIX_PROJECT)?.trim();
  if (wanted) return findProject(projects, wanted);
  const canPrompt = io.interactive && !invocation.json && !invocation.flags.yes;
  const [only, ...others] = projects;
  if (!only) {
    if (canPrompt && !invocation.flags["dry-run"]) {
      io.err("This account has no projects yet.");
      const answer = await io.ask("Create one now? [Y/n] ");
      if (answer === null || !/^\s*(y(es)?)?\s*$/i.test(answer)) {
        throw noProjectsError(client.url);
      }
      const suggested = await suggestedProjectName(io);
      const entered = await io.ask(suggested ? `Project name [${suggested}]: ` : "Project name: ");
      if (entered === null) throw noProjectsError(client.url);
      const name = entered.trim() || suggested;
      if (!name) {
        throw usageError("Project name cannot be empty", "Run `tellfix project create <name>` first.");
      }
      const created = await client.send<Project>("POST", "/api/projects", { name });
      io.err(`Created project ${created.name} (${created.id}).`);
      return created;
    }
    throw noProjectsError(client.url);
  }
  if (others.length === 0) return only;
  if (canPrompt) {
    io.err("Which project should the widget report to?");
    projects.forEach((project, index) => io.err(`  ${index + 1}. ${project.name} (${project.team.name})`));
    const answer = (await io.ask(`Project [1-${projects.length}]: `))?.trim();
    const picked =
      answer === undefined ? undefined : (projects[Number(answer) - 1] ?? projects.find((p) => p.name === answer));
    if (picked) return picked;
    if (answer !== undefined) throw usageError(`No project ${answer}`, "Pass --project <id or name>.");
  }
  throw usageError(
    "Which project? This account has more than one",
    "Pass --project <id or name>, or set TELLFIX_PROJECT. See them with `tellfix project list`.",
  );
}

const GUIDE: Record<Exclude<Setup["kind"], "manual">, string> = {
  "next-app": "https://tellfix.app/install/nextjs",
  "next-pages": "https://tellfix.app/install/nextjs",
  react: "https://tellfix.app/install/react",
  bundled: "https://tellfix.app/install",
  html: "https://tellfix.app/install/html",
};

interface Result {
  framework: string | null;
  packageManager: Detected["packageManager"];
  project: { id: string; name: string };
  /** The file changed or made, from the current folder; null when there is none to change. */
  file: string | null;
  created: boolean;
  written: boolean;
  alreadySetUp: boolean;
  /** The command that installs the package, when the change imports it. */
  install: string | null;
  diff: string[];
  /** What to paste by hand, when nothing could be written. */
  snippet: string[] | null;
  guide: string | null;
}

function installFor(detected: Detected, snippet: Snippet): string | null {
  return snippet === "tag" || !detected.hasPackageJson ? null : installCommand(detected.packageManager);
}

async function confirm(invocation: Invocation): Promise<boolean> {
  const { io, flags } = invocation;
  if (flags.yes) return true;
  if (!io.interactive || invocation.json) {
    throw usageError(
      "Nothing written: confirm the change with --yes",
      "Or see it without writing anything: --dry-run.",
    );
  }
  const answer = await io.ask("Write this change? [y/N] ");
  if (answer === null) throw usageError("Nothing written: confirm the change with --yes");
  return /^\s*y(es)?\s*$/i.test(answer);
}

export const init: Command = {
  path: ["init"],
  summary: "Add the widget to the app in this folder",
  usage: "[--project <id or name>] [--yes] [--dry-run]",
  options: {
    project: { type: "string", short: "p" },
    yes: { type: "boolean", short: "y" },
    "dry-run": { type: "boolean" },
  },
  help: [
    "Finds what the app is built with and puts the widget in it, with your",
    "project's key:",
    "  Next.js App Router   <Tellfix /> in app/layout.tsx",
    "  Next.js Pages Router <Tellfix /> in pages/_app.tsx, made if needed",
    "  React (Vite, CRA)    <Tellfix /> beside <App /> in src/main.tsx",
    "  Vue, Svelte, Vite    init() in src/main.ts",
    "  HTML                 the script tag before </body> in index.html",
    "Anything else (Nuxt, SvelteKit, Astro, Angular, a server's templates) gets",
    "the snippet to paste and the guide for it.",
    "",
    "It shows the change as a diff and asks before writing. Then install the",
    "package with the command it prints, for the package manager your",
    "lockfile names.",
    "",
    "  -p, --project <id or name>  The project reports go to. Without it:",
    "                              TELLFIX_PROJECT, the only one, or a pick",
    "  -y, --yes                   Write without asking: for scripts and agents",
    "      --dry-run               Show the change and write nothing",
  ],
  examples: ["tellfix init", 'tellfix init --project "Acme Web" --yes', "tellfix init --dry-run --json"],
  async run(invocation) {
    const { io } = invocation;
    if (invocation.args.length > 0) throw usageError(`init takes no arguments; got ${invocation.args.join(" ")}`);
    if (invocation.flags.yes && invocation.flags["dry-run"])
      throw usageError("--yes and --dry-run do opposite things; pass one");

    const detected = await detect(io, io.cwd);
    const { setup } = detected;
    const client = await clientFor(invocation);
    const picked = await pickProject(invocation, client);
    // The list may leave the key out; the project itself has it.
    const project = picked.key ? picked : await client.get<Project>(`/api/projects/${encodeURIComponent(picked.id)}`);
    const widget: Widget = { key: project.key, server: client.url.replace(/\/+$/, "") };

    const result: Result = {
      framework: setup.name,
      packageManager: detected.packageManager,
      project: { id: project.id, name: project.name },
      file: null,
      created: false,
      written: false,
      alreadySetUp: false,
      install: null,
      diff: [],
      snippet: null,
      guide: null,
    };
    const finish = () => {
      if (invocation.json) io.out(json(result));
    };

    const manual = (snippet: Snippet, guide: string, why: string) => {
      result.snippet = snippetLines(snippet, widget);
      result.guide = guide;
      result.install = installFor(detected, snippet);
      if (invocation.json) return finish();
      io.err(why);
      io.err("Paste this where the app starts:");
      for (const line of result.snippet) io.out(line);
      if (result.install) io.err(`Then install the package: ${result.install}`);
      io.err(`The guide: ${guide}`);
    };

    if (setup.kind === "manual") {
      const what = setup.name
        ? `${setup.name} is not one tellfix init edits by itself.`
        : "No app to edit here: no package.json with a framework, and no index.html.";
      return manual(setup.snippet, setup.guide, what);
    }

    const path = io.join(io.cwd, setup.file);
    const before = await io.files.read(path);
    result.file = setup.file;
    if (before !== null && hasTellfix(before)) {
      result.alreadySetUp = true;
      if (invocation.json) return finish();
      io.err(`${setup.file} already loads Tellfix: nothing to do.`);
      return;
    }
    const change = editFor(setup, before, widget);
    if (!change.ok) {
      result.file = null;
      return manual(change.snippet, GUIDE[setup.kind], `Could not edit it safely: ${change.why}.`);
    }

    result.created = before === null;
    result.install = installFor(detected, change.snippet);
    result.diff = unifiedDiff(setup.file, before, change.after);
    if (!invocation.json) {
      io.err(`${setup.name}: ${result.created ? "making" : "changing"} ${setup.file} for ${project.name}`);
      for (const line of result.diff) io.out(line);
    }
    if (invocation.flags["dry-run"]) {
      if (!invocation.json) io.err("Nothing written (--dry-run).");
      return finish();
    }
    if (!(await confirm(invocation))) {
      if (!invocation.json) io.err("Nothing written.");
      return finish();
    }
    await io.files.write(path, change.after);
    result.written = true;
    if (invocation.json) return finish();
    io.err(`Wrote ${setup.file}.`);
    if (result.install) io.err(`Now install the package: ${result.install}`);
    io.err("Then run the app: the widget's button is in the corner of every page.");
  },
};
