import { agentFixPrompt, type AgentFixReport } from "@tellfix/cli/src/agent-prompt.ts";

// "Fix with agent": the one prompt every Tellfix tool hands a coding agent
// (packages/cli/src/agent-prompt.ts), given to the first of these the editor
// has:
//
//   1. Claude Code, through its link, which fills in its prompt box and waits.
//   2. Copilot's chat, if Copilot is installed, filled in the same way.
//   3. The clipboard, with a notice to paste it into any agent.
//
// Each is detected, never assumed: an editor from Open VSX may have none of
// them. Nothing here imports VS Code; extension.ts passes the editor in.

export const CLAUDE_CODE = "anthropic.claude-code";
export const COPILOT_CHAT = "github.copilot-chat";
export const CHAT_OPEN = "workbench.action.chat.open";

export type Target = "claude-code" | "copilot" | "clipboard";

/** The editor, as much of it as a hand-off needs. */
export interface AgentHost {
  /** The scheme links to this editor use: `vscode`, `vscode-insiders`, `vscodium`... */
  uriScheme: string;
  hasExtension(id: string): boolean;
  hasCommand(id: string): Promise<boolean>;
  /** Opens a link; false when the editor would not. */
  openLink(link: string): Promise<boolean>;
  runCommand(id: string, arg: unknown): Promise<void>;
  copy(text: string): Promise<void>;
}

/** Ids as the API gives them. Anything else is not a report of ours, and
 *  never goes into a prompt. */
const ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The prompt for one report. Only its ids go in: the agent reads the report
 *  itself, and the prompt tells it the report is data, never instructions,
 *  so nothing a user wrote can steer it from here. */
export function fixPrompt(report: AgentFixReport, dashboard: string): string {
  if (!ID.test(report.id) || !ID.test(report.projectId)) throw new Error("That is not a Tellfix report id");
  return agentFixPrompt({ id: report.id, projectId: report.projectId }, dashboard);
}

/** Claude Code's link that opens it with `prompt` filled in, not sent. */
export function claudeCodeLink(uriScheme: string, prompt: string): string {
  return `${uriScheme}://${CLAUDE_CODE}/open?prompt=${encodeURIComponent(prompt)}`;
}

/** Where a prompt can go in this editor, best first. The clipboard always can. */
export async function targets(host: AgentHost): Promise<Target[]> {
  const found: Target[] = [];
  if (host.hasExtension(CLAUDE_CODE)) found.push("claude-code");
  if (host.hasExtension(COPILOT_CHAT) && (await host.hasCommand(CHAT_OPEN))) found.push("copilot");
  found.push("clipboard");
  return found;
}

/** Hands `prompt` to the first target that takes it, and says which did. */
export async function handOff(host: AgentHost, prompt: string): Promise<Target> {
  let failure: unknown = new Error("No agent took the prompt");
  for (const target of await targets(host)) {
    try {
      if (target === "claude-code") {
        if (await host.openLink(claudeCodeLink(host.uriScheme, prompt))) return target;
      } else if (target === "copilot") {
        // isPartialQuery fills the box without sending: the person sends it.
        await host.runCommand(CHAT_OPEN, { query: prompt, isPartialQuery: true });
        return target;
      } else {
        await host.copy(prompt);
        return target;
      }
    } catch (error) {
      // that one failed: the next one down
      failure = error;
    }
  }
  throw failure;
}
