import type { Project } from "@tellfix/shared";

import type { Client } from "../client.ts";
import { text, texts, type Command, type Invocation } from "../command.ts";
import { clientFor } from "../context.ts";
import { CliError, usageError } from "../errors.ts";
import { fields, json, table, when } from "../format.ts";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Actionable error when an account has no projects yet. */
export function noProjectsError(url: string): CliError {
  const server = url.replace(/\/+$/, "");
  return new CliError(
    "This account has no projects yet",
    undefined,
    `Create one with \`tellfix project create <name>\`, or in the dashboard at ${server}.`,
  );
}

/** Splits repeated or comma-separated flag values, rejecting empty values. */
function listFlag(invocation: Invocation, flag: string, example: string): string[] | undefined {
  const raw = texts(invocation, flag);
  if (!raw) return undefined;
  const items = raw
    .flatMap((entry) => entry.split(","))
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) throw usageError(`--${flag} needs a value, like ${example}`);
  return items;
}

/** A project named by id, or by its name as the dashboard shows it. */
export function findProject(projects: readonly Project[], wanted: string): Project {
  const byId = projects.find((project) => project.id === wanted);
  if (byId) return byId;
  const named = projects.filter((project) => project.name.toLowerCase() === wanted.toLowerCase());
  if (named.length > 1) {
    throw usageError(
      `${named.length} projects are named ${wanted}`,
      `Use an id: ${named.map((project) => project.id).join(", ")}`,
    );
  }
  const [only] = named;
  if (!only) throw new CliError(`No project ${wanted}`, undefined, "See them with `tellfix project list`.");
  return only;
}

/** The project a command is about: `--project`, then TELLFIX_PROJECT, then
 *  the only one there is. More than one and none named is a usage error: a
 *  guess would read the wrong project's reports. */
export async function projectId(invocation: Invocation, client: Client): Promise<string> {
  const wanted = (text(invocation, "project") ?? invocation.io.env.TELLFIX_PROJECT)?.trim();
  if (wanted && ID.test(wanted)) return wanted;
  const projects = await client.get<Project[]>("/api/projects");
  if (wanted) return findProject(projects, wanted).id;
  const [only, ...others] = projects;
  if (!only) throw noProjectsError(client.url);
  if (others.length > 0) {
    throw usageError(
      "Which project? This account has more than one",
      "Pass --project <id or name>, or set TELLFIX_PROJECT. See them with `tellfix project list`.",
    );
  }
  return only.id;
}

const list: Command = {
  path: ["project", "list"],
  summary: "List the projects you can see",
  help: ["Every project in every team you belong to, with how many reports each has."],
  async run(invocation) {
    const { io } = invocation;
    const client = await clientFor(invocation);
    const projects = await client.get<Project[]>("/api/projects");
    if (invocation.json) {
      io.out(json(projects));
      return;
    }
    if (projects.length === 0) {
      const server = client.url.replace(/\/+$/, "");
      io.err(`No projects yet. Create one with \`tellfix project create <name>\`, or in the dashboard at ${server}.`);
      return;
    }
    for (const line of table(
      ["ID", "NAME", "TEAM", "ROLE", "REPORTS"],
      projects.map((p) => [p.id, p.name, p.team.name, p.team.role, String(p.issueCount ?? "")]),
    )) {
      io.out(line);
    }
  },
};

const view: Command = {
  path: ["project", "view"],
  summary: "Show one project: its key, team and allowed domains",
  usage: "[<id or name>]",
  help: ["Without an argument, the project from --project or TELLFIX_PROJECT, or", "the only one you have."],
  options: { project: { type: "string", short: "p" } },
  async run(invocation) {
    const { io } = invocation;
    const client = await clientFor(invocation);
    const [named, ...extra] = invocation.args;
    if (extra.length > 0) throw usageError("project view takes one project");
    const id =
      named === undefined || ID.test(named)
        ? (named ?? (await projectId(invocation, client)))
        : findProject(await client.get<Project[]>("/api/projects"), named).id;
    const project = await client.get<Project>(`/api/projects/${encodeURIComponent(id)}`);
    if (invocation.json) {
      io.out(json(project));
      return;
    }
    io.out(project.name);
    for (const line of fields([
      ["ID", project.id],
      ["Key", project.key],
      ["Team", `${project.team.name} (you are ${project.team.role})`],
      ["Domains", project.allowedOrigins.length > 0 ? project.allowedOrigins.join(", ") : "any (none are set)"],
      ["Apps", project.allowedApps.length > 0 ? project.allowedApps.join(", ") : "any (none are set)"],
      ["Created", when(project.createdAt)],
    ])) {
      io.out(line);
    }
  },
};

const create: Command = {
  path: ["project", "create"],
  summary: "Create a new project and print its ID and key",
  usage: "<name> [--origin <origin>] [--app <id>] [--team <id>]",
  options: {
    origin: { type: "string", multiple: true },
    app: { type: "string", multiple: true },
    team: { type: "string" },
  },
  help: [
    "Creates a project in your team (or a new team if this is your first)",
    "and prints its ID and widget key.",
    "",
    "  --origin <origin>  Allowed browser origin (repeat or comma-separate;",
    "                     e.g. https://acme.example, http://localhost:3000)",
    "  --app <id>         Allowed mobile app bundle/package ID (repeat or",
    "                     comma-separate; e.g. com.acme.app)",
    "  --team <id>        Team ID to create the project in",
  ],
  examples: [
    'tellfix project create "Acme Web"',
    'tellfix project create "Acme Web" --origin https://acme.example --origin http://localhost:3000 --json',
    'tellfix project create "Acme Mobile" --app com.acme.app',
  ],
  async run(invocation) {
    const { io } = invocation;
    const [rawName, ...extra] = invocation.args;
    if (!rawName?.trim()) {
      throw usageError("project create takes a project name", 'Example: tellfix project create "Acme Web"');
    }
    if (extra.length > 0) {
      throw usageError(
        "project create takes one project name",
        'Wrap names with spaces in quotes: tellfix project create "Acme Web"',
      );
    }
    const name = rawName.trim();
    const allowedOrigins = listFlag(invocation, "origin", "https://acme.example");
    const allowedApps = listFlag(invocation, "app", "com.acme.app");
    const rawTeam = text(invocation, "team");
    if (rawTeam !== undefined && !rawTeam.trim()) {
      throw usageError("--team needs a team id");
    }
    const teamId = rawTeam?.trim();

    const body: {
      name: string;
      teamId?: string;
      allowedOrigins?: string[];
      allowedApps?: string[];
    } = { name };
    if (teamId !== undefined) body.teamId = teamId;
    if (allowedOrigins !== undefined) body.allowedOrigins = allowedOrigins;
    if (allowedApps !== undefined) body.allowedApps = allowedApps;

    const client = await clientFor(invocation);
    const project = await client.send<Project>("POST", "/api/projects", body);
    if (invocation.json) {
      io.out(json(project));
      return;
    }
    io.out(project.name);
    for (const line of fields([
      ["ID", project.id],
      ["Key", project.key],
      ["Team", `${project.team.name} (you are ${project.team.role})`],
      ["Domains", project.allowedOrigins.length > 0 ? project.allowedOrigins.join(", ") : "any (none are set)"],
      ["Apps", project.allowedApps.length > 0 ? project.allowedApps.join(", ") : "any (none are set)"],
    ])) {
      io.out(line);
    }
  },
};

export const projectCommands: readonly Command[] = [list, view, create];
