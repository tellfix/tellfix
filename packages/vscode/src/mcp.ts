// Tellfix's MCP server (`<server>/mcp`), set up in the editor in one click:
// VS Code asks the extension for it through `vscode.lm.
// registerMcpServerDefinitionProvider`, and the extension answers with the
// server's address and the token from its own sign-in, so the person signs in
// once for both. Nothing here imports VS Code; extension.ts registers it.
//
// Editors without that API (Grok Build, Cursor and most Open VSX editors) get
// the agent guide on tellfix.app instead. Grok Build has an API of its own,
// but it is reported to drop headers, so it would connect without the token.

/** The provider's id: the one in package.json's `mcpServerDefinitionProviders`. */
export const MCP_PROVIDER_ID = "tellfix.mcp";

export const MCP_LABEL = "Tellfix";

/** How to add the MCP server by hand, for an editor that can't be given it. */
export const MCP_GUIDE = "https://tellfix.app/agents/mcp";

/** The server's MCP address. */
export function mcpUrl(server: string): string {
  return `${server}/mcp`;
}

/** The headers each MCP request carries: the extension's own token, or none
 *  when nobody is signed in, and the editor then runs MCP's OAuth itself. */
export function mcpHeaders(token: string | undefined): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Whether the editor has the API this needs: VS Code 1.101 and later. */
export function canRegisterMcp(
  lm: unknown,
): lm is { registerMcpServerDefinitionProvider: (...args: never[]) => unknown } {
  return (
    typeof lm === "object" &&
    lm !== null &&
    "registerMcpServerDefinitionProvider" in lm &&
    typeof lm.registerMcpServerDefinitionProvider === "function"
  );
}
