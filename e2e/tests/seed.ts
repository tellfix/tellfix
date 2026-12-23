import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { backendEnv } from "../env.ts";

/** What a backend/scripts/seed-e2e-*.ts script made: a project and its owner. */
export interface Seeded {
  projectId: string;
  projectKey: string;
  email: string;
}

/** Runs one of backend/scripts/seed-e2e-*.ts against the e2e database and
 *  returns the JSON its last line prints. `env` is for a script that seeds
 *  more than one thing and has to be told which. */
export function seed(script: string, env: Record<string, string> = {}): Seeded {
  const out = runBackendScript(script, env);
  return JSON.parse(out.trim().split("\n").at(-1) ?? "") as Seeded;
}

export function runBackendScript(script: string, env: Record<string, string> = {}): string {
  // node with tsx rather than pnpm: no shell needed, so it runs on Windows too.
  return execFileSync(process.execPath, ["--import", "tsx", `scripts/${script}`], {
    cwd: join(import.meta.dirname, "../../backend"),
    env: { ...process.env, ...backendEnv, ...env },
    encoding: "utf8",
  });
}
