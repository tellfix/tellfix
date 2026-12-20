import type { Project } from "@tellfix/shared";

import type { Client } from "../client.ts";
import { text, type Command, type Invocation } from "../command.ts";
import { clientFor } from "../context.ts";
import { CliError, usageError } from "../errors.ts";
import { fields, json, table, when } from "../format.ts";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  if (!only) throw new CliError("This account has no projects yet", undefined, "Create one in the dashboard.");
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
    const projects = await (await clientFor(invocation)).get<Project[]>("/api/projects");
    if (invocation.json) {
      io.out(json(projects));
      return;
    }
    if (projects.length === 0) {
      io.err("No projects yet. Create one in the dashboard.");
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

export const projectCommands: readonly Command[] = [list, view];
