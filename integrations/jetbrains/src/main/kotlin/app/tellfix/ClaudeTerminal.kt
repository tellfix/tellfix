package app.tellfix

import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.project.Project
import com.intellij.terminal.frontend.toolwindow.TerminalToolWindowTabsManager

// Loaded only through the optional Terminal descriptor. Launch with an argv
// list in a new tab. Never type report content into an existing shell.
internal class ClaudeTerminal(private val project: Project) : AgentTerminal {
    override fun launch(executable: String, report: Report): Boolean {
        if (!TrustedProjects.isProjectTrusted(project)) return false
        val directory = project.basePath ?: return false
        TerminalToolWindowTabsManager.getInstance(project).createTabBuilder()
            .workingDirectory(directory)
            .tabName("Tellfix · Claude Code")
            .shellCommand(claudeCommand(executable, report))
            .createTab()
        return true
    }
}
