// Copies the Google Tag Manager template (integrations/gtm/) to its public
// repository, the one the Community Template Gallery reads, and records the
// new version in metadata.yaml, here and there.
//
//   node scripts/sync-gtm-template.mjs "What changed, for the gallery"
//   node scripts/sync-gtm-template.mjs "..." --dry-run   (commits, doesn't push)
//   node scripts/sync-gtm-template.mjs "..." --repo tellfix/gtm-template
//
// The gallery publishes a version by its commit: metadata.yaml lists each
// version's sha, newest first, and that commit must hold the template. So the
// template goes up in one commit, and metadata.yaml, naming it, in the next.
// Commit the updated integrations/gtm/metadata.yaml here afterwards.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SOURCE = fileURLToPath(new URL("../integrations/gtm/", import.meta.url));
/** What the public repository holds besides metadata.yaml, all at its root. */
export const FILES = ["template.tpl", "LICENSE", "README.md"];
export const DEFAULT_REPO = "tellfix/gtm-template";
/** The sha the first, unsynced metadata.yaml carries in place of a real one. */
export const PLACEHOLDER_SHA = "0".repeat(40);

/** metadata.yaml with a new version on top, for commit `sha`. The placeholder
 *  entry, and the comment above it, give way to the first real one.
 *  @param {string} metadata
 *  @param {string} sha
 *  @param {string} notes
 *  @returns {string} */
export function addVersion(metadata, sha, notes) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a commit sha: ${sha}`);
  if (!notes.trim()) throw new Error("say what changed: the gallery shows it as the version's notes");
  const lines = metadata.replace(/\n*$/, "\n").split("\n");
  const start = lines.indexOf("versions:");
  if (start === -1) throw new Error("metadata.yaml has no versions: list");
  let rest = lines.slice(start + 1);
  const placeholder = rest.findIndex((line) => line.trim() === `- sha: ${PLACEHOLDER_SHA}`);
  if (placeholder !== -1) {
    // the entry is its line and the indented ones under it; its comment is above
    let end = placeholder + 1;
    while (end < rest.length && /^ {4}\S/.test(rest[end] ?? "")) end++;
    rest = rest.slice(end);
  }
  const entry = [`  - sha: ${sha}`, `    changeNotes: ${JSON.stringify(notes.trim())}`];
  return [...lines.slice(0, start + 1), ...entry, ...rest].join("\n");
}

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** @param {string[]} argv */
function main(argv) {
  const dryRun = argv.includes("--dry-run");
  const repoAt = argv.indexOf("--repo");
  const repo = repoAt === -1 ? DEFAULT_REPO : argv[repoAt + 1];
  const notes = argv.find((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--repo");
  if (!repo || !notes) {
    console.error('usage: node scripts/sync-gtm-template.mjs "what changed" [--repo owner/name] [--dry-run]');
    process.exit(1);
  }

  const work = mkdtempSync(join(tmpdir(), "tellfix-gtm-"));
  try {
    execFileSync("gh", ["repo", "clone", repo, work, "--", "--branch", "main"], { stdio: "inherit" });
    for (const file of FILES) copyFileSync(join(SOURCE, file), join(work, file));
    git(work, "add", ...FILES);
    if (!git(work, "status", "--porcelain")) {
      console.log(`${repo} already has this template. Nothing to sync.`);
      return;
    }
    git(work, "commit", "-m", notes);
    const sha = git(work, "rev-parse", "HEAD");

    const metadata = addVersion(readFileSync(join(SOURCE, "metadata.yaml"), "utf8"), sha, notes);
    writeFileSync(join(SOURCE, "metadata.yaml"), metadata);
    writeFileSync(join(work, "metadata.yaml"), metadata);
    git(work, "add", "metadata.yaml");
    git(work, "commit", "-m", `metadata.yaml: version ${sha.slice(0, 7)}`);

    if (dryRun) {
      console.log(`Dry run: committed ${sha} in ${work}, not pushed.`);
      console.log(git(work, "log", "--stat", "-2"));
      return;
    }
    git(work, "push", "origin", "main");
    console.log(`Pushed ${sha} to ${repo}. Commit integrations/gtm/metadata.yaml here too.`);
  } finally {
    if (!dryRun) rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
