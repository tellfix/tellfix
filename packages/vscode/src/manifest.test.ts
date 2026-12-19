import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// package.json is half the extension: what VS Code shows before any of its
// code runs. These hold it and extension.ts to each other.

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const manifest = JSON.parse(read("../package.json")) as {
  name: string;
  publisher: string;
  private: boolean;
  main: string;
  contributes: {
    commands: { command: string }[];
    menus: Record<string, { command: string }[]>;
    views: Record<string, { id: string }[]>;
    configuration: { properties: Record<string, { scope?: string }> };
  };
};
const source = read("./extension.ts");

describe("package.json", () => {
  it("declares every command extension.ts registers, and nothing it doesn't", () => {
    const registered = [...source.matchAll(/registerCommand\(\s*"([\w.]+)"/g)].map((m) => m[1]);
    expect(registered.toSorted()).toEqual(manifest.contributes.commands.map((c) => c.command).toSorted());
  });

  it("puts only declared commands in its menus", () => {
    const declared = new Set(manifest.contributes.commands.map((c) => c.command));
    for (const [menu, entries] of Object.entries(manifest.contributes.menus)) {
      for (const entry of entries) expect(declared.has(entry.command), `${menu}: ${entry.command}`).toBe(true);
    }
  });

  it("keeps the server address out of a repo's own .vscode/settings.json", () => {
    // A cloned repo that could point sign-in at its own server would relay the
    // device flow and collect the account token: user or remote settings only.
    expect(manifest.contributes.configuration.properties["tellfix.serverUrl"]?.scope).toBe("machine");
  });

  it("names the view extension.ts fills", () => {
    const views = Object.values(manifest.contributes.views)
      .flat()
      .map((v) => v.id);
    expect(views).toEqual(["tellfix.reports"]);
    expect(source).toContain('createTreeView("tellfix.reports"');
  });

  it("ships as a .vsix from the tellfix publisher, never to npm", () => {
    expect(manifest.private).toBe(true);
    expect(`${manifest.publisher}.${manifest.name}`).toBe("tellfix.tellfix-vscode");
    expect(manifest.main).toBe("./dist/extension.js");
  });
});
