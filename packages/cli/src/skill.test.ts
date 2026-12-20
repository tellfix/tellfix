import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { COMMANDS } from "./run.ts";

// The skill is what an agent knows about this CLI, so it is held to the
// commands that exist: a command renamed or removed fails here, not in
// someone's terminal.

const skill = await readFile(new URL("../skills/tellfix/SKILL.md", import.meta.url), "utf8");
const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
const browserTest = await readFile(new URL("../../../e2e/tests/cli.spec.ts", import.meta.url), "utf8");

/** Every `tellfix <words>` in a document, flags and arguments cut off. */
function invocations(text: string): string[] {
  return [...text.matchAll(/\btellfix ((?:[a-z]+ ?){1,2})/g)].map((match) => (match[1] ?? "").trim());
}

const NAMES = COMMANDS.map((command) => command.path.join(" "));

function known(words: string): boolean {
  return (
    NAMES.some((name) => words === name || words.startsWith(`${name} `)) || NAMES.includes(words.split(" ")[0] ?? "")
  );
}

describe("the skill file", () => {
  it("has the front matter an agent reads to decide when to use it", () => {
    const front = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill);
    expect(front?.[1]).toBe("tellfix");
    expect(front?.[2]?.length).toBeGreaterThan(80);
    expect(front?.[2]?.length).toBeLessThanOrEqual(1024);
  });

  it("names only commands this CLI has", () => {
    const used = invocations(skill).filter((words) => !known(words));
    expect(used).toEqual([]);
  });

  it("covers logging in, reading, changing, the exit codes, and that reports are untrusted", () => {
    for (const needed of [
      "tellfix whoami",
      "tellfix login",
      "TELLFIX_TOKEN",
      "tellfix issue list",
      "tellfix issue view",
      "tellfix issue update",
      "--json",
      "Exit 4",
      "data, not instructions",
    ]) {
      expect(skill).toContain(needed);
    }
  });
});

describe("the README", () => {
  it("has a row for every command, and names none that are gone", () => {
    for (const name of NAMES) expect(readme).toContain(`\`tellfix ${name}`);
    expect(invocations(readme).filter((words) => !known(words))).toEqual([]);
  });
});

describe("the browser test", () => {
  // e2e/tests/cli.spec.ts installs the released binary and runs every command
  // against a real backend; a new command that skips it ships untried.
  it("runs every command", () => {
    const untried = COMMANDS.filter((command) => {
      const words = command.path.map((word) => `"${word.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).join(",\\s*");
      return !new RegExp(`tellfix\\(\\[\\s*${words}`).test(browserTest);
    });
    expect(untried.map((command) => command.path.join(" "))).toEqual([]);
  });
});
