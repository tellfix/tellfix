import type { Issue, IssueCloseReason, IssueStatus, IssueTriagePatch, Project } from "@tellfix/shared";

import type { Api } from "./api.ts";

// The sidebar, as data: projects, each with its reports grouped New and Open,
// newest first. extension.ts turns each node into a VS Code tree item; the
// tests read the nodes as they are. A report's words are shown as plain text
// in a label, never as Markdown or HTML.

export type Group = "new" | "open";

export type Node =
  | { kind: "project"; project: Project; expanded: boolean }
  | { kind: "group"; project: Project; group: Group; issues: Issue[] }
  | { kind: "report"; issue: Issue }
  /** Something to say in place of children: none yet, or why they failed to load. */
  | { kind: "message"; text: string; error: boolean };

/** Which group a report is in, or null for one that is done with. */
export function groupOf(issue: Pick<Issue, "status">): Group | null {
  if (issue.status === "new") return "new";
  if (issue.status === "open" || issue.status === "in_progress") return "open";
  return null;
}

export const GROUP_NAMES: Record<Group, string> = { new: "New", open: "Open" };

export const STATUS_NAMES: Record<IssueStatus, string> = {
  new: "New",
  open: "Open",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
};

/** What the user said: typed, or spoken in a voice note or recording. */
export function saidIn(issue: Issue): string {
  return issue.text?.trim() || issue.audio?.transcript?.trim() || issue.video?.transcript?.trim() || "";
}

/** One line, cut to `max` characters. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The page a report came from, without the scheme: what fits beside its label. */
export function pageOf(issue: Issue): string {
  try {
    const page = new URL(issue.metadata.url);
    return `${page.host}${page.pathname === "/" ? "" : page.pathname}`;
  } catch {
    return issue.metadata.url;
  }
}

/** How a report reads in the sidebar. */
export function reportLabel(issue: Issue): { label: string; description: string; tooltip: string } {
  const said = saidIn(issue);
  const kind = issue.kind === "feature" ? "Feature request" : "Bug report";
  const status = issue.status === "in_progress" ? "In progress · " : "";
  return {
    label: oneLine(said || `(no text) ${pageOf(issue)}`, 80),
    description: `${status}${pageOf(issue)}`,
    tooltip: [`${kind} · ${STATUS_NAMES[issue.status]} · ${issue.createdAt.slice(0, 10)}`, oneLine(said, 500)]
      .filter(Boolean)
      .join("\n"),
  };
}

/** The choices "Change status" offers, each with the change it makes. */
export const STATUS_CHOICES: readonly { label: string; patch: IssueTriagePatch }[] = [
  { label: "Open", patch: { status: "open" } },
  { label: "In progress", patch: { status: "in_progress" } },
  { label: "Resolved", patch: { status: "resolved" } },
  ...(
    [
      ["wont_fix", "Won't fix"],
      ["duplicate", "Duplicate"],
      ["not_reproducible", "Can't reproduce"],
      ["spam", "Spam"],
    ] as const satisfies readonly (readonly [IssueCloseReason, string])[]
  ).map(([reason, name]) => ({ label: `Closed: ${name}`, patch: { status: "closed" as const, closeReason: reason } })),
];

/** The choices for a report, without the status it has now. */
export function statusChoices(issue: Pick<Issue, "status" | "closeReason">) {
  return STATUS_CHOICES.filter(
    (choice) =>
      choice.patch.status !== issue.status ||
      (issue.status === "closed" && choice.patch.closeReason !== issue.closeReason),
  );
}

/** The sidebar's contents, loaded as it is opened and kept until refreshed. */
export class ReportsTree {
  private projects: Promise<Project[]> | null = null;
  private readonly issues = new Map<string, Promise<Issue[]>>();

  private readonly api: () => Api | null;
  /** Told of each failed load, besides its showing in the tree. */
  private readonly onError: (error: unknown) => void;

  constructor(api: () => Api | null, onError: (error: unknown) => void = () => {}) {
    this.api = api;
    this.onError = onError;
  }

  /** Forget everything, so the next look loads it again. */
  refresh(): void {
    this.projects = null;
    this.issues.clear();
  }

  /** Forget one project's reports, after one of them changed. */
  refreshProject(projectId: string): void {
    this.issues.delete(projectId);
  }

  async children(node?: Node): Promise<Node[]> {
    const api = this.api();
    if (!api) return [];
    try {
      if (!node) return await this.roots(api);
      if (node.kind === "project") return await this.groups(api, node.project);
      if (node.kind === "group") return node.issues.map((issue) => ({ kind: "report", issue }));
      return [];
    } catch (error) {
      // a failed load is tried again on the next look, not kept
      if (!node) this.projects = null;
      else if (node.kind === "project") this.issues.delete(node.project.id);
      this.onError(error);
      return [{ kind: "message", text: error instanceof Error ? error.message : String(error), error: true }];
    }
  }

  private async roots(api: Api): Promise<Node[]> {
    this.projects ??= api.projects();
    const projects = await this.projects;
    if (projects.length === 0)
      return [{ kind: "message", text: "No projects yet. Make one in the dashboard.", error: false }];
    return projects.map((project) => ({ kind: "project", project, expanded: projects.length === 1 }));
  }

  private async groups(api: Api, project: Project): Promise<Node[]> {
    let loading = this.issues.get(project.id);
    if (!loading) {
      loading = api.issues(project.id);
      this.issues.set(project.id, loading);
    }
    const issues = await loading;
    const groups: Node[] = (["new", "open"] as const)
      .map((group) => ({
        kind: "group" as const,
        project,
        group,
        issues: issues.filter((issue) => groupOf(issue) === group),
      }))
      .filter((node) => node.issues.length > 0);
    return groups.length > 0 ? groups : [{ kind: "message", text: "No new or open reports.", error: false }];
  }
}
