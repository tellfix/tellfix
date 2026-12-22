import type { ImportItem, ImportOutcome, ImportResult } from "@tellfix/shared";

import { text, type Command } from "../command.ts";
import { clientFor } from "../context.ts";
import { CliError, usageError } from "../errors.ts";
import { json, oneLine, table } from "../format.ts";
import {
  FORMATS,
  ImportFileError,
  parseImportFile,
  type ImportFormat,
  type ParsedFile,
  type Problem,
} from "../import-file.ts";
import type { Io } from "../io.ts";
import { projectId } from "./project.ts";

/** The API's limit on one import request. */
const BATCH = 100;

/** A path as typed: relative ones are from where the command runs. */
function pathFrom(io: Io, typed: string): string {
  return /^([/\\]|[A-Za-z]:[/\\])/.test(typed) ? typed : io.join(io.cwd, typed);
}

function formatFrom(flag: string | undefined): ImportFormat | undefined {
  if (flag === undefined) return undefined;
  const typed = flag
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  const found = FORMATS.find((format) => format === typed);
  if (!found) throw usageError(`--from takes ${FORMATS.join(", ")}; got ${flag}`);
  return found;
}

/** What a dry run shows: how many of each, and the first few rows. */
function preview(io: Io, parsed: ParsedFile): void {
  const { items } = parsed;
  const count = (pick: (item: ImportItem) => string) => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(pick(item), (counts.get(pick(item)) ?? 0) + 1);
    return [...counts].map(([word, n]) => `${n} ${word}`).join(", ");
  };
  io.out(`${items.length} report${items.length === 1 ? "" : "s"} to import from ${parsed.format}`);
  if (items.length > 0) {
    io.out(`  kinds:    ${count((item) => item.kind ?? "bug")}`);
    io.out(`  statuses: ${count((item) => item.status ?? "new")}`);
    io.out("");
    for (const line of table(
      ["ID", "KIND", "STATUS", "PRIORITY", "REPORT"],
      items
        .slice(0, 20)
        .map((item) => [
          item.originalId,
          item.kind ?? "bug",
          item.status ?? "new",
          item.priority ?? "none",
          oneLine(item.title ?? item.text ?? "", 70),
        ]),
    )) {
      io.out(line);
    }
    if (items.length > 20) io.out(`  ... and ${items.length - 20} more`);
  }
}

function problemLines(problems: readonly Problem[], what: string): string[] {
  return problems.map((problem) => `  ${what} ${problem.row}: ${problem.error}`);
}

export const importIssues: Command = {
  path: ["issue", "import"],
  summary: "Import reports from BugHerd, Marker.io or a JSON file",
  usage: "<file> [--project <id or name>] [--from <format>] [--source <name>] [--deliver] [--dry-run]",
  options: {
    project: { type: "string", short: "p" },
    from: { type: "string" },
    source: { type: "string" },
    deliver: { type: "boolean" },
    "dry-run": { type: "boolean" },
  },
  help: [
    "  -p, --project <id or name>  Which project (or set TELLFIX_PROJECT).",
    "                              Not needed when you have only one",
    `  --from <format>             ${FORMATS.join(", ")}. Default: read from the file`,
    "                              (.json is Tellfix's format; a CSV by its columns)",
    "  --source <name>             The tool the reports come from, for a CSV from",
    "                              another tool or JSON that doesn't say",
    "  --deliver                   Also send each new report to the project's",
    "                              trackers. Default: imported reports are not sent",
    "  --dry-run                   Read the file and show what would be imported,",
    "                              without logging in or sending anything",
    "",
    "Each report is added once: one already imported from the same tool with",
    "the same id is skipped, so running an import again is safe. Columns with",
    "no field of their own are kept with each report as details. Screenshots",
    "and attachments come along as links; the files stay where they are.",
    "Exits 1 when any report could not be imported.",
  ],
  examples: [
    "tellfix issue import bugherd-tasks.csv --dry-run",
    'tellfix issue import marker-issues.csv --project "Acme Web"',
    "tellfix issue import export.csv --from csv --source jira",
    "tellfix issue import reports.json --json",
  ],
  async run(invocation) {
    const { io } = invocation;
    const [file, ...extra] = invocation.args;
    if (!file || extra.length > 0) throw usageError("issue import takes one file");
    const from = formatFrom(text(invocation, "from"));
    const source = text(invocation, "source")?.trim();
    const dryRun = invocation.flags["dry-run"] === true;
    const deliver = invocation.flags.deliver === true;

    const path = pathFrom(io, file);
    const body = await io.files.read(path);
    if (body === null) throw usageError(`No file at ${path}`);
    let parsed: ParsedFile;
    try {
      parsed = parseImportFile(file, body, { ...(from && { from }), ...(source && { source }) });
    } catch (error) {
      if (error instanceof ImportFileError) throw usageError(`${file}: ${error.message}`);
      throw error;
    }
    const what = parsed.format === "json" ? "item" : "row";

    if (dryRun) {
      if (invocation.json) {
        io.out(
          json({ format: parsed.format, items: parsed.items, problems: parsed.problems, unmapped: parsed.unmapped }),
        );
      } else {
        preview(io, parsed);
      }
      if (parsed.unmapped.length > 0) io.err(`Kept as details: ${parsed.unmapped.join(", ")}`);
      if (parsed.unrecognized.status > 0) {
        const n = parsed.unrecognized.status;
        io.err(
          `${n} ${n === 1 ? "row has" : "rows have"} an unrecognized status (imported as new, original kept as a detail).`,
        );
      }
      if (parsed.unrecognized.date > 0) {
        const n = parsed.unrecognized.date;
        io.err(
          `${n} ${n === 1 ? "row has" : "rows have"} an unreadable date (use YYYY-MM-DD; original kept as a detail).`,
        );
      }
      if (parsed.problems.length > 0) {
        io.err(`${parsed.problems.length} ${what}${parsed.problems.length === 1 ? "" : "s"} can't be imported:`);
        for (const line of problemLines(parsed.problems, what)) io.err(line);
      }
      io.err("Dry run: nothing was imported.");
      return;
    }
    if (parsed.items.length === 0) {
      for (const line of problemLines(parsed.problems, what)) io.err(line);
      throw new CliError(`${file} has no reports to import`);
    }

    const client = await clientFor(invocation);
    const project = await projectId(invocation, client);
    const path_ = `/api/projects/${encodeURIComponent(project)}/issues/import`;
    const results: ImportOutcome[] = [];
    for (let start = 0; start < parsed.items.length; start += BATCH) {
      const batch = parsed.items.slice(start, start + BATCH);
      if (parsed.items.length > BATCH)
        io.err(`Importing ${start + 1}-${start + batch.length} of ${parsed.items.length}...`);
      let answer: ImportResult;
      try {
        answer = await client.send<ImportResult>("POST", path_, { items: batch, ...(deliver && { deliver: true }) });
      } catch (error) {
        if (error instanceof CliError && start > 0) {
          throw new CliError(
            `${error.message} (after ${start} of ${parsed.items.length} were sent)`,
            error.exitCode,
            "Run the same command again: what was imported already is skipped.",
          );
        }
        throw error;
      }
      // Numbered across the whole file, not the batch.
      results.push(...answer.results.map((outcome) => ({ ...outcome, index: outcome.index + start })));
    }

    const created = results.filter((r) => r.status === "created").length;
    const skipped = results.filter((r) => r.status === "skipped").length;
    const failed = results.filter((r) => r.status === "failed");
    if (invocation.json) {
      const result: ImportResult & { problems: Problem[] } = {
        created,
        skipped,
        failed: failed.length,
        results,
        problems: parsed.problems,
      };
      io.out(json(result));
    } else {
      io.out(
        `Imported ${created}, skipped ${skipped} already there, ${failed.length + parsed.problems.length} failed.`,
      );
    }
    if (!invocation.json && parsed.unmapped.length > 0) io.err(`Kept as details: ${parsed.unmapped.join(", ")}`);
    const lines = [
      ...problemLines(parsed.problems, what),
      ...failed.map((r) => `  ${r.originalId ?? `#${r.index + 1}`}: ${r.status === "failed" ? r.error : ""}`),
    ];
    if (lines.length > 0) {
      io.err("Not imported:");
      for (const line of lines) io.err(line);
      throw new CliError(
        `${lines.length} report${lines.length === 1 ? "" : "s"} could not be imported`,
        undefined,
        "Fix them in the file and run the command again: what was imported is skipped.",
      );
    }
    if (deliver && created > 0)
      io.err(`Sending ${created} new report${created === 1 ? "" : "s"} to the project's trackers.`);
  },
};
