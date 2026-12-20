import { randomBytes } from "node:crypto";
import { hostname } from "node:os";

import type { Issue } from "@tellfix/shared";
import { reportUrl } from "@tellfix/cli/src/agent-prompt.ts";
import * as vscode from "vscode";

import { handOff, fixPrompt, type AgentHost, type Target } from "./agent.ts";
import { ApiError } from "./api.ts";
import { Auth, secretKey, signInFailure } from "./auth.ts";
import { actionOf, detailHtml, extrasOf } from "./detail.ts";
import { canRegisterMcp, MCP_GUIDE, MCP_LABEL, MCP_PROVIDER_ID, mcpHeaders, mcpUrl } from "./mcp.ts";
import { GROUP_NAMES, ReportsTree, reportLabel, statusChoices, STATUS_NAMES, type Node } from "./tree.ts";

// Where the extension meets VS Code: the commands, the sidebar, the report
// page and the MCP server. The parts that decide anything are in the other
// files, which import no VS Code and have their own tests.

/** What a sign-in from this editor is called under API tokens in the dashboard. */
function clientName(): string {
  const editor = vscode.env.appName === "Visual Studio Code" ? "VS Code" : vscode.env.appName;
  return `${editor} on ${hostname()}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class SidebarProvider implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;

  readonly tree: ReportsTree;

  constructor(tree: ReportsTree) {
    this.tree = tree;
  }

  refresh(): void {
    this.tree.refresh();
    this.changed.fire(undefined);
  }

  getChildren(node?: Node): Promise<Node[]> {
    return this.tree.children(node);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case "project": {
        const item = new vscode.TreeItem(node.project.name, node.expanded ? Expanded : Collapsed);
        item.id = `project:${node.project.id}`;
        item.iconPath = new vscode.ThemeIcon("project");
        item.contextValue = "project";
        return item;
      }
      case "group": {
        const item = new vscode.TreeItem(GROUP_NAMES[node.group], Expanded);
        item.id = `group:${node.project.id}:${node.group}`;
        item.description = String(node.issues.length);
        item.contextValue = "group";
        return item;
      }
      case "report": {
        const { label, description, tooltip } = reportLabel(node.issue);
        const item = new vscode.TreeItem(label, None);
        item.id = `report:${node.issue.id}`;
        item.description = description;
        // a plain string, never MarkdownString: the words are a stranger's
        item.tooltip = tooltip;
        item.iconPath = new vscode.ThemeIcon(node.issue.kind === "feature" ? "lightbulb" : "bug");
        item.contextValue = "report";
        item.command = { command: "tellfix.openReport", title: "Open Report", arguments: [node] };
        return item;
      }
      case "message": {
        const item = new vscode.TreeItem(node.text, None);
        item.iconPath = new vscode.ThemeIcon(node.error ? "warning" : "info");
        item.contextValue = "message";
        return item;
      }
    }
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const version = String((context.extension.packageJSON as { version?: unknown }).version ?? "0.0.0");
  const auth = new Auth(
    context.secrets,
    {
      fetch: (input, init) => fetch(input, init),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      userAgent: `tellfix-vscode/${version}`,
    },
    () => vscode.workspace.getConfiguration("tellfix").get<string>("serverUrl") || "https://app.tellfix.app",
  );

  // The tree asks for the API synchronously; the token is read on each
  // change and kept here.
  let api: Awaited<ReturnType<Auth["api"]>> = null;
  const sidebar = new SidebarProvider(
    new ReportsTree(
      () => api,
      // a token the server no longer takes is forgotten; other failures show in the tree
      (error) => {
        if (error instanceof ApiError && error.signedOut) void failed(error);
      },
    ),
  );
  const view = vscode.window.createTreeView("tellfix.reports", { treeDataProvider: sidebar, showCollapseAll: true });
  const mcpChanged = new vscode.EventEmitter<void>();
  const panels = new Map<string, vscode.WebviewPanel>();

  async function reload(): Promise<void> {
    try {
      api = await auth.api();
    } catch (error) {
      api = null;
      void vscode.window.showErrorMessage(`Tellfix: ${message(error)}`);
    }
    await vscode.commands.executeCommand("setContext", "tellfix.signedIn", api !== null);
    sidebar.refresh();
    mcpChanged.fire();
  }

  /** A failure, said once; a token the server no longer takes is forgotten. */
  async function failed(error: unknown): Promise<void> {
    if (error instanceof ApiError && error.signedOut) {
      await context.secrets.delete(secretKey(auth.url));
      await reload();
    }
    void vscode.window.showErrorMessage(`Tellfix: ${message(error)}`);
  }

  async function signIn(): Promise<boolean> {
    const server = auth.url;
    try {
      const me = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Tellfix", cancellable: true },
        (progress, cancel) =>
          auth.signIn(
            clientName(),
            (login) => {
              progress.report({ message: `Approve code ${login.user_code} in your browser...` });
              void vscode.window
                .showInformationMessage(
                  `To sign in to Tellfix, open the link and check that the page shows the code ${login.user_code}.`,
                  "Open Browser",
                  "Copy Code",
                )
                .then(async (choice) => {
                  if (choice === "Open Browser")
                    await vscode.env.openExternal(vscode.Uri.parse(login.verification_uri_complete));
                  if (choice === "Copy Code") await vscode.env.clipboard.writeText(login.user_code);
                });
            },
            () => cancel.isCancellationRequested,
          ),
      );
      void vscode.window.showInformationMessage(`Signed in to Tellfix as ${me.email ?? me.name ?? "you"}.`);
      return true;
    } catch (error) {
      void vscode.window.showErrorMessage(`Tellfix: ${signInFailure(server, error)}`);
      return false;
    }
  }

  async function issueOf(arg: unknown): Promise<Issue | null> {
    if (typeof arg === "object" && arg !== null && "kind" in arg && arg.kind === "report" && "issue" in arg) {
      return (arg as { issue: Issue }).issue;
    }
    return (
      view.selection.find((node): node is Extract<Node, { kind: "report" }> => node.kind === "report")?.issue ?? null
    );
  }

  const host: AgentHost = {
    uriScheme: vscode.env.uriScheme,
    hasExtension: (id) => vscode.extensions.getExtension(id) !== undefined,
    hasCommand: async (id) => (await vscode.commands.getCommands(true)).includes(id),
    openLink: (link) => Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(link))),
    runCommand: async (id, arg) => void (await vscode.commands.executeCommand(id, arg)),
    copy: (text) => Promise.resolve(vscode.env.clipboard.writeText(text)),
  };

  const HANDED: Record<Target, string> = {
    "claude-code": "Claude Code has the prompt. Check it and send it.",
    copilot: "Copilot's chat has the prompt. Check it and send it.",
    clipboard: "The prompt is on the clipboard. Paste it into your coding agent.",
  };

  async function fixWithAgent(issue: Issue): Promise<void> {
    try {
      const target = await handOff(host, fixPrompt(issue, auth.url));
      void vscode.window.showInformationMessage(`Tellfix: ${HANDED[target]}`);
    } catch (error) {
      void vscode.window.showErrorMessage(`Tellfix: ${message(error)}`);
    }
  }

  /** Asks for the new status and sets it; the report as it is now, or null
   *  when nothing changed. */
  async function setStatus(issue: Issue): Promise<Issue | null> {
    if (!api) return null;
    const choice = await vscode.window.showQuickPick([...statusChoices(issue)], {
      title: `Change status (now ${STATUS_NAMES[issue.status]})`,
      placeHolder: "New status",
    });
    if (!choice) return null;
    try {
      const updated = await api.triage(issue.id, choice.patch);
      sidebar.tree.refreshProject(issue.projectId);
      sidebar.refresh();
      const panel = panels.get(issue.id);
      if (panel) await render(panel, updated);
      return updated;
    } catch (error) {
      await failed(error);
      return null;
    }
  }

  async function render(panel: vscode.WebviewPanel, issue: Issue): Promise<void> {
    if (!api) return;
    panel.title = reportLabel(issue).label.slice(0, 40) || "Report";
    panel.webview.html = detailHtml(issue, await extrasOf(api, issue), randomBytes(16).toString("base64"));
  }

  async function openReport(summary: Issue): Promise<void> {
    if (!api) return;
    const open = panels.get(summary.id);
    if (open) {
      open.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel("tellfix.report", "Report", vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [],
    });
    panels.set(summary.id, panel);
    let current = summary;
    panel.onDidDispose(() => panels.delete(summary.id));
    panel.webview.onDidReceiveMessage((posted: unknown) => {
      const action = actionOf(posted);
      if (action === "fix") void fixWithAgent(current);
      if (action === "status") {
        void setStatus(current).then((updated) => {
          if (updated) current = updated;
        });
      }
      if (action === "dashboard") void vscode.env.openExternal(vscode.Uri.parse(reportUrl(current, auth.url)));
    });
    try {
      current = await api.issue(summary.id);
      await render(panel, current);
    } catch (error) {
      panel.dispose();
      await failed(error);
    }
  }

  const withIssue = (run: (issue: Issue) => Promise<unknown>) => async (arg: unknown) => {
    const issue = await issueOf(arg);
    if (issue) await run(issue);
  };

  context.subscriptions.push(
    view,
    mcpChanged,
    auth.onDidChange(() => void reload()),
    vscode.workspace.onDidChangeConfiguration((change) => {
      if (change.affectsConfiguration("tellfix.serverUrl")) void reload();
    }),
    vscode.commands.registerCommand("tellfix.signIn", () => signIn()),
    vscode.commands.registerCommand("tellfix.signOut", async () => {
      const out = await auth.signOut();
      if (!out) return;
      void vscode.window.showInformationMessage(
        out.revoked
          ? "Signed out of Tellfix."
          : "Signed out here, but the server could not be told, so the token still works there: revoke it in the dashboard, under API tokens.",
      );
    }),
    vscode.commands.registerCommand("tellfix.refresh", () => sidebar.refresh()),
    vscode.commands.registerCommand("tellfix.openReport", withIssue(openReport)),
    vscode.commands.registerCommand("tellfix.fixWithAgent", withIssue(fixWithAgent)),
    vscode.commands.registerCommand("tellfix.setStatus", withIssue(setStatus)),
    vscode.commands.registerCommand(
      "tellfix.openInDashboard",
      withIssue(async (issue) => void (await vscode.env.openExternal(vscode.Uri.parse(reportUrl(issue, auth.url))))),
    ),
    vscode.commands.registerCommand("tellfix.setUpMcp", async () => {
      if (canRegisterMcp(vscode.lm)) {
        void vscode.window.showInformationMessage(
          "Tellfix's MCP server is set up: it is listed as Tellfix under MCP servers, with your sign-in. Start it there, or from your agent's tools.",
        );
      } else {
        await vscode.env.openExternal(vscode.Uri.parse(MCP_GUIDE));
      }
    }),
  );

  // One-click MCP: VS Code 1.101 and later. Elsewhere `setUpMcp` opens the guide.
  if (canRegisterMcp(vscode.lm)) {
    context.subscriptions.push(
      vscode.lm.registerMcpServerDefinitionProvider(MCP_PROVIDER_ID, {
        onDidChangeMcpServerDefinitions: mcpChanged.event,
        // Listed eagerly, so no sign-in here: only the address.
        provideMcpServerDefinitions: () => [
          new vscode.McpHttpServerDefinition(MCP_LABEL, vscode.Uri.parse(mcpUrl(auth.url))),
        ],
        // Started: now a sign-in may be asked for. Without one the editor
        // runs MCP's own OAuth against the server.
        resolveMcpServerDefinition: async (server) => {
          if (!(server instanceof vscode.McpHttpServerDefinition)) return server;
          let token = await auth.token();
          if (!token) {
            const choice = await vscode.window.showInformationMessage(
              "Sign in to Tellfix to give your agent its MCP server?",
              "Sign In",
            );
            if (choice === "Sign In" && (await signIn())) token = await auth.token();
          }
          server.uri = vscode.Uri.parse(mcpUrl(auth.url));
          server.headers = mcpHeaders(token);
          return server;
        },
      }),
    );
  }

  void reload();
}

export function deactivate(): void {}
