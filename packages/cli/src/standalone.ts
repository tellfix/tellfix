import pkg from "../package.json" with { type: "json" };
import skillText from "../skills/tellfix/SKILL.md" with { type: "text" };

import { nodeIo } from "./node-io.ts";
import { run } from "./run.ts";

// The entry of the standalone `tellfix` (scripts/binaries.ts): one file with
// Bun's runtime inside, that tellfix.app/install.sh puts on a machine with no
// Node. It has nothing beside it, so the version and the skill are built into
// it here; `bin.ts` reads both from the package instead.

const skill = { from: "this tellfix binary", read: () => Promise.resolve(skillText) };

process.exitCode = await run(process.argv.slice(2), nodeIo(pkg.version, skill));
