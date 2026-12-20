// The script that copies the GTM template to its public repository: how it
// records a version in metadata.yaml, against the file this repo keeps.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addVersion, FILES, PLACEHOLDER_SHA } from "./sync-gtm-template.mjs";

const DIR = new URL("../integrations/gtm/", import.meta.url);
const METADATA = readFileSync(new URL("metadata.yaml", DIR), "utf8");
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

/** The versions metadata.yaml lists, in order, read the way addVersion writes them. */
const versions = (yaml: string) =>
  [...yaml.matchAll(/^ {2}- sha: (\w+)\n {4}changeNotes: (.+)$/gm)].map(([, sha, notes = ""]) => ({
    sha,
    changeNotes: JSON.parse(notes) as string,
  }));

describe("the GTM template's folder", () => {
  it("holds what the gallery reads from the repository's root", () => {
    for (const file of [...FILES, "metadata.yaml"]) expect(existsSync(new URL(file, DIR)), file).toBe(true);
    expect(readFileSync(new URL("LICENSE", DIR), "utf8")).toContain(
      "Apache License\n                           Version 2.0",
    );
  });

  it("starts with a placeholder version, marked as one", () => {
    expect(METADATA).toContain(`- sha: ${PLACEHOLDER_SHA}`);
    expect(METADATA).toContain("PLACEHOLDER");
    expect(METADATA).toMatch(/^homepage: "https:\/\/tellfix\.app"$/m);
    expect(METADATA).toMatch(/^documentation: "https:\/\/tellfix\.app\/install\/google-tag-manager"$/m);
  });
});

describe("addVersion", () => {
  it("replaces the placeholder, and its comment, with the first real version", () => {
    const first = addVersion(METADATA, SHA_A, "First version");
    expect(first).not.toContain(PLACEHOLDER_SHA);
    expect(first).not.toContain("PLACEHOLDER");
    expect(versions(first)).toEqual([{ sha: SHA_A, changeNotes: "First version" }]);
    expect(first.startsWith('homepage: "https://tellfix.app"\n')).toBe(true);
  });

  it("puts a later version on top, newest first", () => {
    const second = addVersion(addVersion(METADATA, SHA_A, "First"), SHA_B, 'Adds "theme"');
    expect(versions(second)).toEqual([
      { sha: SHA_B, changeNotes: 'Adds "theme"' },
      { sha: SHA_A, changeNotes: "First" },
    ]);
  });

  it("refuses a sha that isn't one, and empty notes", () => {
    expect(() => addVersion(METADATA, "abc123", "x")).toThrow("not a commit sha");
    expect(() => addVersion(METADATA, SHA_A, "  ")).toThrow("say what changed");
  });
});
