import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canRegisterMcp, MCP_PROVIDER_ID, mcpHeaders, mcpUrl } from "./mcp.ts";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  engines: { vscode: string };
  contributes: { mcpServerDefinitionProviders: { id: string }[] };
};

describe("the MCP server", () => {
  it("is the server's /mcp, with the extension's own token, so one sign-in does both", () => {
    expect(mcpUrl("https://app.tellfix.app")).toBe("https://app.tellfix.app/mcp");
    expect(mcpHeaders("tfx_tok")).toEqual({ Authorization: "Bearer tfx_tok" });
    // signed out: no header, and the editor runs MCP's OAuth itself
    expect(mcpHeaders(undefined)).toEqual({});
  });

  it("is registered under the id package.json contributes", () => {
    expect(manifest.contributes.mcpServerDefinitionProviders.map((p) => p.id)).toEqual([MCP_PROVIDER_ID]);
  });

  it("is registered only where the editor has the API, which arrived in VS Code 1.101", () => {
    expect(canRegisterMcp({ registerMcpServerDefinitionProvider: () => ({}) })).toBe(true);
    expect(canRegisterMcp(undefined)).toBe(false);
    expect(canRegisterMcp({})).toBe(false);
    expect(canRegisterMcp({ registerMcpServerDefinitionProvider: "no" })).toBe(false);
    expect(manifest.engines.vscode).toBe("^1.101.0");
  });
});
