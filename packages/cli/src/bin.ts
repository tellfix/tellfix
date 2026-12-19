#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { nodeIo, skillFile } from "./node-io.ts";
import { run } from "./run.ts";

// The version is the package's own, read where it is installed: one place to
// bump, and the same from `src/` as from `dist/`.
function version(): string {
  try {
    const pkg: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
      return pkg.version;
    }
  } catch {
    // an odd install: the commands still work
  }
  return "0.0.0";
}

// The skill ships beside `dist/` (and `src/`), not inside it.
const skill = skillFile(fileURLToPath(new URL("../skills/tellfix/SKILL.md", import.meta.url)));

// Set rather than exit(): output still in a pipe's buffer is flushed first.
process.exitCode = await run(process.argv.slice(2), nodeIo(version(), skill));
