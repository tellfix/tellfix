import type {
  Delivery,
  Issue,
  IssueCloseReason,
  IssueKind,
  IssuePriority,
  IssueStatus,
  IssueTriagePatch,
  SimilarIssue,
} from "@tellfix/shared";

import { text, type Command, type Invocation } from "../command.ts";
import { clientFor } from "../context.ts";
import { CliError, usageError } from "../errors.ts";
import { json, oneLine, table, when } from "../format.ts";
import type { Io } from "../io.ts";
import { formatIssueLines, saidIn } from "../issue-format.ts";
import { defaultDir, hasFiles, ignoreInGit, saveFiles, type SavedFiles } from "../report-files.ts";
import { placeName } from "../environment.ts";
import { importIssues } from "./import.ts";
import { projectId } from "./project.ts";

const STATUSES: readonly IssueStatus[] = ["new", "open", "in_progress", "resolved", "closed"];
const KINDS: readonly IssueKind[] = ["bug", "feature"];
const PRIORITIES: readonly IssuePriority[] = ["none", "low", "medium", "high", "urgent"];
const CLOSE_REASONS: readonly IssueCloseReason[] = ["wont_fix", "duplicate", "not_reproducible", "spam"];
const PROVIDERS = [
  "github",
  "azure-devops",
  "slack",
  "linear",
  "jira",
  "webhook",
  "teams",
  "discord",
  "shortcut",
  "gitlab",
  "clickup",
  "trello",
  "asana",
  "notion",
  "zendesk",
  "intercom",
  "monday",
  "basecamp",
  "wrike",
  "teamwork",
] as const;
/** The API's limit on one bulk edit. */
const MAX_BULK = 100;
const DEFAULT_LIMIT = 30;

/** `--status new,open` as the statuses it names. */
function statusesFrom(flag: string): IssueStatus[] {
  const wanted = flag
    .split(",")
    .map((part) => part.trim().toLowerCase().replaceAll("-", "_"))
    .filter(Boolean);
  const unknown = wanted.filter((status) => !STATUSES.some((known) => known === status));
  if (unknown.length > 0 || wanted.length === 0) {
    throw usageError(`--status takes ${STATUSES.join(", ")}; got ${flag}`);
  }
  return STATUSES.filter((status) => wanted.includes(status));
}

function kindFrom(flag: string): IssueKind {
  const kind = KINDS.find((known) => known === flag.trim().toLowerCase());
  if (!kind) throw usageError(`--kind takes ${KINDS.join(" or ")}; got ${flag}`);
  return kind;
}

/** `--limit`: a count, or 0 for all of them. */
function limitFrom(flag: string | undefined): number {
  if (flag === undefined) return DEFAULT_LIMIT;
  const limit = Number(flag);
  if (!Number.isInteger(limit) || limit < 0) throw usageError(`--limit takes a whole number; got ${flag}`);
  return limit === 0 ? Number.POSITIVE_INFINITY : limit;
}

const list: Command = {
  path: ["issue", "list"],
  summary: "List a project's reports, newest first",
  usage: "[--project <id or name>] [--status <list>] [--kind bug|feature] [--for-agent] [--limit <n>]",
  options: {
    project: { type: "string", short: "p" },
    status: { type: "string", short: "s" },
    kind: { type: "string", short: "k" },
    "for-agent": { type: "boolean", short: "a" },
    limit: { type: "string", short: "L" },
  },
  help: [
    "  -p, --project <id or name>  Which project (or set TELLFIX_PROJECT).",
    "                              Not needed when you have only one",
    "  -s, --status <list>         Only these, comma-separated:",
    `                              ${STATUSES.join(", ")}`,
    "  -k, --kind <kind>           Only bug reports, or only feature requests",
    "  -a, --for-agent             Only the reports sent to a coding agent,",
    "                              such as comments left on the page",
    `  -L, --limit <n>             How many to show (default ${DEFAULT_LIMIT}; 0 for all)`,
  ],
  examples: [
    "tellfix issue list",
    'tellfix issue list --project "Acme Web" --status new,open --kind bug',
    "tellfix issue list --json --limit 0",
    "tellfix issue list --for-agent --status new",
  ],
  async run(invocation) {
    const { io } = invocation;
    if (invocation.args.length > 0) throw usageError(`issue list takes no arguments; got ${invocation.args.join(" ")}`);
    const status = text(invocation, "status");
    const kind = text(invocation, "kind");
    const statuses = status === undefined ? null : statusesFrom(status);
    const onlyKind = kind === undefined ? null : kindFrom(kind);
    const forAgent = invocation.flags["for-agent"] === true;
    const limit = limitFrom(text(invocation, "limit"));

    const client = await clientFor(invocation);
    const project = await projectId(invocation, client);
    const all = await client.get<Issue[]>(`/api/projects/${encodeURIComponent(project)}/issues`);
    const matching = all.filter(
      (issue) =>
        (!statuses || statuses.includes(issue.status)) &&
        (!onlyKind || issue.kind === onlyKind) &&
        (!forAgent || issue.metadata.forAgent === true),
    );
    const shown = matching.slice(0, limit);

    if (invocation.json) {
      io.out(json(shown));
    } else if (shown.length === 0) {
      io.err(all.length === 0 ? "No reports yet." : "No reports match.");
    } else {
      // How many open reports look like each, only when any do.
      const similar = shown.some((issue) => issue.similarCount);
      for (const line of table(
        ["ID", "KIND", "STATUS", "PRIORITY", "CREATED", ...(similar ? ["SIMILAR"] : []), "REPORT"],
        shown.map((issue) => [
          issue.id,
          issue.metadata.forAgent ? `${issue.kind}*` : issue.kind,
          issue.status,
          issue.priority,
          when(issue.createdAt),
          ...(similar ? [issue.similarCount ? String(issue.similarCount) : ""] : []),
          oneLine(saidIn(issue) || `(no text) ${issue.metadata.url || placeName(issue.metadata)}`, 80),
        ]),
      )) {
        io.out(line);
      }
      if (similar) io.err("SIMILAR counts open reports that look like the same problem: `tellfix issue similar <id>`.");
      if (!forAgent && shown.some((issue) => issue.metadata.forAgent)) {
        io.err("* sent to a coding agent. --for-agent lists only those.");
      }
    }
    if (shown.length < matching.length) {
      io.err(`Showing ${shown.length} of ${matching.length}. Pass --limit 0 for all of them.`);
    }
  },
};

/** One report as text: what was said, where, by whom, what they did, and
 *  every file it came with. Written to be read top to bottom by a person or
 *  an agent. With `saved`, the files are paths on disk; without, links. */
function issueText(issue: Issue, saved?: SavedFiles | null): string[] {
  return formatIssueLines(issue, {
    steps: saved?.steps,
    stepsFrom: saved?.stepsFrom,
    formatCreated: when,
    fieldGap: "  ",
    trimEllipsis: true,
    moreStepsSuffix: "more in steps.txt",
    savedFiles: saved,
    linksHeading: "Attachments (links expire; run the command again for new ones):",
  });
}

/** `--dir` as a path: relative ones are from where the command runs. */
function dirFrom(io: Io, flag: string): string {
  // Without a trailing separator, so a saved file's path is the folder and its name.
  const trimmed = flag.replace(/(?<=[^/\\:])[/\\]+$/, "");
  return /^([/\\]|[A-Za-z]:[/\\])/.test(trimmed) ? trimmed : io.join(io.cwd, trimmed);
}

const view: Command = {
  path: ["issue", "view"],
  summary: "Show one report in full, and save its screenshot, recording and replay as files",
  usage: "<id> [--dir <path>] [--links]",
  options: {
    dir: { type: "string" },
    links: { type: "boolean" },
  },
  help: [
    "  --dir <path>  Save the files here, not in .tellfix/issues/<id>/",
    "  --links       Print links to the files and save nothing",
    "",
    "The id is the one `tellfix issue list` prints. Every file the report came",
    "with is saved: the screenshot and close-up, a screen recording with stills",
    "from it (one every 2 s, when ffmpeg is installed), the voice note, and the",
    "session replay, read into the steps the user took. From an app: its steps",
    "and, after a crash, the whole crash. The default folder is",
    "in the one you run this in, and keeps itself out of git.",
  ],
  examples: [
    "tellfix issue view 0b9f3c1e-7d1a-4c0e-9f43-0f3a2b1c4d5e",
    "tellfix issue view <id> --json",
    "tellfix issue view <id> --dir ./report",
  ],
  async run(invocation) {
    const { io } = invocation;
    const [id, ...extra] = invocation.args;
    if (!id || extra.length > 0) throw usageError("issue view takes one id", "Find it with `tellfix issue list`.");
    const dirFlag = text(invocation, "dir");
    const links = invocation.flags.links === true;
    if (links && dirFlag !== undefined) throw usageError("--links saves nothing, so it doesn't take --dir");
    if (dirFlag?.trim() === "") throw usageError("--dir needs a folder");
    const client = await clientFor(invocation);
    const issue = await client.get<Issue>(`/api/issues/${encodeURIComponent(id)}`);

    const dir = dirFlag === undefined ? defaultDir(io, issue) : dirFrom(io, dirFlag);
    let saved: SavedFiles | null;
    let lines: string[];
    try {
      // Out of git before the first file lands, not after the last.
      if (!links && dirFlag === undefined && hasFiles(issue)) await ignoreInGit(io);
      saved = links ? null : await saveFiles(io, client, issue, dir, dirFlag !== undefined);
      lines = issueText(issue, saved);
      if (saved) {
        const report = io.join(dir, "report.txt");
        await io.files.write(report, `${lines.join("\n")}\n`);
        saved.files.report = report;
      }
    } catch (error) {
      // A folder it can't write to still gets the report, with links.
      const why = error instanceof Error ? error.message : String(error);
      io.err(`Could not save the files in ${dir} (${why}), so here are links to them.`);
      saved = null;
      lines = issueText(issue, null);
    }

    if (invocation.json) {
      io.out(json(saved ? { ...issue, files: saved.files, ...(saved.steps && { steps: saved.steps }) } : issue));
      return;
    }
    for (const line of lines) io.out(line);
  },
};

/** A flag's value as one of the words it may be: `in-progress` and
 *  `IN_PROGRESS` are both `in_progress`. */
function oneOf<T extends string>(flag: string, value: string, allowed: readonly T[]): T {
  const typed = value.trim().toLowerCase().replaceAll("-", "_");
  const found = allowed.find((known) => known.replaceAll("-", "_") === typed);
  if (!found) throw usageError(`--${flag} takes ${allowed.join(", ")}; got ${value}`);
  return found;
}

/** The change `issue update`'s flags ask for. A reason is what closes a
 *  report, so `--reason` alone means closed, and closed needs one. */
function triagePatch(flags: { status?: string; priority?: string; reason?: string }): IssueTriagePatch {
  const reason = flags.reason === undefined ? undefined : oneOf("reason", flags.reason, CLOSE_REASONS);
  const status = flags.status === undefined ? reason && "closed" : oneOf("status", flags.status, STATUSES);
  const priority = flags.priority === undefined ? undefined : oneOf("priority", flags.priority, PRIORITIES);
  if (status === undefined && priority === undefined) {
    throw usageError("Nothing to change: pass --status, --priority or --reason");
  }
  if (status === "closed" && !reason) {
    throw usageError(`Closing needs a reason: --reason ${CLOSE_REASONS.join(", ")}`);
  }
  if (reason && status !== "closed") {
    throw usageError(`--reason goes with closing a report, not with --status ${status}`);
  }
  return {
    ...(status !== undefined && { status }),
    ...(priority !== undefined && { priority }),
    ...(reason !== undefined && { closeReason: reason }),
  };
}

function triageLine(issue: Issue): string {
  const status = issue.closeReason ? `${issue.status} (${issue.closeReason})` : issue.status;
  const into = issue.duplicateOf ? ` of ${issue.duplicateOf}` : "";
  return `${issue.id}  ${status}${into}, priority ${issue.priority}`;
}

/** Sends one triage patch to one report, or to several through the bulk edit. */
async function applyPatch(invocation: Invocation, ids: readonly string[], patch: IssueTriagePatch) {
  const client = await clientFor(invocation);
  const [only] = ids;
  return ids.length === 1 && only !== undefined
    ? [await client.send<Issue>("PATCH", `/api/issues/${encodeURIComponent(only)}`, patch)]
    : client.send<Issue[]>("PATCH", "/api/issues", { ids, patch });
}

const update: Command = {
  path: ["issue", "update"],
  summary: "Change a report's status or priority, or close it",
  usage: "<id>... [--status <status>] [--priority <priority>] [--reason <reason>]",
  options: {
    status: { type: "string", short: "s" },
    priority: { type: "string" },
    reason: { type: "string" },
  },
  help: [
    `  -s, --status <status>  ${STATUSES.join(", ")}`,
    `  --priority <priority>  ${PRIORITIES.join(", ")}`,
    "  --reason <reason>      Close the report, and say why:",
    `                         ${CLOSE_REASONS.join(", ")}`,
    "",
    `Several ids change together or not at all (up to ${MAX_BULK}). Each change is`,
    "recorded in the report's activity under your name.",
  ],
  examples: [
    "tellfix issue update <id> --status in_progress",
    "tellfix issue update <id> --status resolved",
    "tellfix issue update <id> <id> --reason duplicate",
    "tellfix issue update <id> --priority high",
  ],
  async run(invocation) {
    const { io } = invocation;
    const ids = [...new Set(invocation.args)];
    if (ids.length === 0) throw usageError("issue update takes at least one id", "Find it with `tellfix issue list`.");
    if (ids.length > MAX_BULK) throw usageError(`issue update takes up to ${MAX_BULK} ids at once; got ${ids.length}`);
    const status = text(invocation, "status");
    const priority = text(invocation, "priority");
    const reason = text(invocation, "reason");
    const patch = triagePatch({
      ...(status !== undefined && { status }),
      ...(priority !== undefined && { priority }),
      ...(reason !== undefined && { reason }),
    });

    const updated = await applyPatch(invocation, ids, patch);
    if (invocation.json) {
      io.out(json(updated));
      return;
    }
    for (const issue of updated) io.out(triageLine(issue));
  },
};

const similar: Command = {
  path: ["issue", "similar"],
  summary: "List the open reports that look like the same problem as one",
  usage: "<id>",
  options: {},
  help: [
    "Compares the page, the element, the console errors and the words of each",
    "open report of the project, and what they mean when the project has an AI",
    "key of its own. Most alike first. A suggestion only: nothing is merged",
    "until you run `tellfix issue merge`.",
  ],
  examples: ["tellfix issue similar <id>", "tellfix issue similar <id> --json"],
  async run(invocation) {
    const { io } = invocation;
    const [id, ...extra] = invocation.args;
    if (!id || extra.length > 0) throw usageError("issue similar takes one id", "Find it with `tellfix issue list`.");
    const found = await (await clientFor(invocation)).get<SimilarIssue[]>(
      `/api/issues/${encodeURIComponent(id)}/similar`,
    );
    if (invocation.json) {
      io.out(json(found));
      return;
    }
    if (found.length === 0) {
      io.err("No open report looks like this one.");
      return;
    }
    for (const line of table(
      ["ID", "SCORE", "WHY", "REPORT"],
      found.map(({ issue, score, reasons }) => [
        issue.id,
        `${Math.round(score * 100)}%`,
        reasons.map((reason) => reason.replaceAll("_", " ")).join(", "),
        oneLine(saidIn(issue) || `(no text) ${issue.metadata.url}`, 60),
      ]),
    )) {
      io.out(line);
    }
    io.err(`Merge the ones that are the same: tellfix issue merge <id>... --into ${id}`);
  },
};

const merge: Command = {
  path: ["issue", "merge"],
  summary: "Merge reports into another one as duplicates",
  usage: "<id>... --into <id>",
  options: { into: { type: "string" } },
  help: [
    "  --into <id>  The report to keep, of the same project",
    "",
    "Closes each report as a duplicate pointing at the one kept, and records it",
    "in their activity under your name. Reopening a report undoes its merge.",
    `Up to ${MAX_BULK} at once, together or not at all.`,
  ],
  examples: ["tellfix issue merge <id> --into <id>", "tellfix issue merge <id> <id> --into <id>"],
  async run(invocation) {
    const { io } = invocation;
    const ids = [...new Set(invocation.args)];
    const into = text(invocation, "into")?.trim();
    if (ids.length === 0)
      throw usageError("issue merge takes at least one id", "Find them with `tellfix issue similar <id>`.");
    if (!into) throw usageError("issue merge needs --into <id>: the report to keep");
    if (ids.includes(into)) throw usageError("A report can't be merged into itself");
    if (ids.length > MAX_BULK) throw usageError(`issue merge takes up to ${MAX_BULK} ids at once; got ${ids.length}`);
    const updated = await applyPatch(invocation, ids, { duplicateOf: into });
    if (invocation.json) {
      io.out(json(updated));
      return;
    }
    for (const issue of updated) io.out(triageLine(issue));
  },
};

const send: Command = {
  path: ["issue", "send"],
  summary:
    "Send a report to the project's tracker (GitHub, GitLab, Azure DevOps, Linear, Shortcut, Jira) or chat (Slack, Teams, Discord) now",
  usage: "<id> [--to <tracker>]",
  options: { to: { type: "string" } },
  help: [
    `  --to <tracker>  Only this one: ${PROVIDERS.join(", ")}`,
    "",
    "Files the report in each tracker the project is set up to send to, or",
    "tries again one that failed. Prints where it landed. Exits 1 when a",
    "tracker refused it.",
  ],
  examples: ["tellfix issue send <id>", "tellfix issue send <id> --to github"],
  async run(invocation) {
    const { io } = invocation;
    const [id, ...extra] = invocation.args;
    if (!id || extra.length > 0) throw usageError("issue send takes one id", "Find it with `tellfix issue list`.");
    const to = text(invocation, "to");
    const provider = to === undefined ? undefined : oneOf("to", to, PROVIDERS);

    const all = await (await clientFor(invocation)).send<Delivery[]>(
      "POST",
      `/api/issues/${encodeURIComponent(id)}/deliveries`,
      provider ? { provider } : undefined,
    );
    const asked = all.filter((delivery) => !provider || delivery.provider === provider);
    if (invocation.json) io.out(json(asked));
    // The answer lists every delivery the report has had, including one to a
    // destination since removed. A project sends to one tracker of each kind,
    // and the newest delivery of each is the one this send made; webhooks can
    // be several, each judged on its own.
    const current = currentDeliveries(asked);
    if (!invocation.json) {
      for (const delivery of current) {
        io.out(`${delivery.provider}: ${[delivery.status, delivery.url, delivery.error].filter(Boolean).join(" ")}`);
      }
    }
    const failed = current.filter((delivery) => delivery.status === "failed");
    if (failed.length > 0) {
      throw new CliError(
        `${failed.map((delivery) => delivery.provider).join(" and ")} did not take the report`,
        undefined,
        "Check the destination in the project's settings, then run this again.",
      );
    }
  },
};

/** The newest delivery to each destination the project has now. A delivery
 *  names its destination (a backend older than that names none, and so does
 *  one whose destination was removed); those that don't are grouped by
 *  provider, and left out where a provider's deliveries do name one. */
function currentDeliveries(deliveries: readonly Delivery[]): Delivery[] {
  const latest = new Map<string, Delivery>();
  for (const delivery of deliveries) {
    const key = delivery.destinationId ?? `provider:${delivery.provider}`;
    const seen = latest.get(key);
    if (!seen || Date.parse(delivery.updatedAt) > Date.parse(seen.updatedAt)) latest.set(key, delivery);
  }
  const named = new Set(deliveries.filter((d) => d.destinationId).map((d) => d.provider));
  return [...latest.values()].filter((d) => d.destinationId || !named.has(d.provider));
}

export const issueCommands: readonly Command[] = [list, view, update, similar, merge, send, importIssues];
