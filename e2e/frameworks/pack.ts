import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Playwright's global setup for the frameworks test: builds `@tellfix/web`
// (and what it bundles) and packs it into the tarball npm would download, so
// every app installs what a host would, not this checkout's source. Built
// here, on every run, so a stale dist/ is never what gets tested.

const repo = fileURLToPath(new URL("../..", import.meta.url));

export default function pack(): void {
  // The pnpm that is running this script, by its path: not whichever `pnpm`
  // is first on PATH, and no shell to find it.
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw new Error("run this through pnpm: pnpm -F @tellfix/e2e e2e:frameworks");
  const [command, first] = /\.[cm]?js$/.test(pnpm) ? [process.execPath, [pnpm]] : [pnpm, []];
  const run = (args: string[], cwd: string) => execFileSync(command, [...first, ...args], { cwd, stdio: "inherit" });
  run(["--filter", "@tellfix/web...", "build"], repo);
  const out = mkdtempSync(join(tmpdir(), "tellfix-web-"));
  run(["pack", "--pack-destination", out], join(repo, "packages/web"));
  const tarball = readdirSync(out).find((file) => file.endsWith(".tgz"));
  if (!tarball) throw new Error(`pnpm pack left no tarball in ${out}`);
  // The workers start after this, with this process's environment.
  process.env.TELLFIX_WEB_TARBALL = join(out, tarball);
}
