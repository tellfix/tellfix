package app.tellfix

import com.intellij.credentialStore.CredentialAttributes
import com.intellij.credentialStore.generateServiceName
import com.intellij.ide.BrowserUtil
import com.intellij.ide.passwordSafe.PasswordSafe
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.util.EnvironmentUtil
import java.awt.BorderLayout
import java.awt.datatransfer.StringSelection
import java.io.File
import java.util.concurrent.Future
import javax.swing.*

internal interface AgentTerminal {
    fun launch(executable: String, report: Report): Boolean
}

internal fun claudeCommand(executable: String, report: Report) = listOf(executable, report.prompt())

// Skip empty/relative PATH entries and Windows shell scripts. Never look in
// the current project for a command or ask a shell to parse the prompt.
internal fun findClaude(path: String?): File? {
    val name = if (File.separatorChar == '\\') "claude.exe" else "claude"
    return path.orEmpty().splitToSequence(File.pathSeparatorChar)
        .map(::File).filter { it.isAbsolute }.map { File(it, name) }
        .firstOrNull { it.isFile && it.canExecute() }
}

internal class TellfixWindow : ToolWindowFactory, DumbAware {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val panel = TellfixPanel(project)
        val manager = toolWindow.contentManager
        val content = manager.factory.createContent(panel, "", false)
        content.setDisposer(panel)
        manager.addContent(content)
        panel.refresh()
    }
}

private class TellfixPanel(private val project: Project) : JPanel(BorderLayout(0, 6)), Disposable {
    private val credentials = CredentialAttributes(generateServiceName("Tellfix", SERVER))
    private val http = Transport()
    private val login = Login(http)
    private var selected: Workspace? = null
    private var job: Future<*>? = null
    private var generation = 0
    private val notice = JLabel()

    init {
        border = BorderFactory.createEmptyBorder(6, 6, 6, 6)
    }

    override fun dispose() {
        generation++
        job?.cancel(true)
    }

    private fun display(body: JComponent, top: JComponent? = null, bottom: JComponent? = null) {
        removeAll()
        if (top != null) add(top, BorderLayout.NORTH)
        add(body)
        if (bottom != null) add(bottom, BorderLayout.SOUTH)
        revalidate()
        repaint()
    }

    // Replace the previous screen while a request is running. Only the active
    // request may update this window, including after cancellation or disposal.
    private fun <T> load(message: String, work: () -> T, done: (T) -> Unit) {
        val current = ++generation
        display(JLabel(message, SwingConstants.CENTER))
        val app = ApplicationManager.getApplication()
        job = app.executeOnPooledThread(Runnable {
            val result = runCatching(work)
            app.invokeLater {
                if (current != generation || project.isDisposed) return@invokeLater
                job = null
                result.fold(done) { error ->
                    val reason = (error as? ApiFailure)?.message ?: "Could not load Tellfix. Check your connection and try again."
                    display(plainText(reason), bottom = row(button("Retry", ::refresh), button("Sign out", ::signOut)))
                }
            }
        })
    }

    private fun signedOut(message: String = "Sign in to view your Tellfix reports.") {
        selected = null
        display(plainText("$message\n\nSigning in connects to app.tellfix.app and loads reports, including reporter details and screenshots, in this IDE. Your token is kept in Password Safe."),
            bottom = column(button("Sign in", ::signIn), row(button("Privacy") {
                BrowserUtil.browse("https://tellfix.app/legal/privacy")
            }, button("Set up MCP", ::mcp))))
    }

    private fun signIn() {
        val attempt = generation + 1
        load("Starting sign-in…", {
            val token = login.signIn { code, page ->
                ApplicationManager.getApplication().invokeLater {
                    if (attempt == generation && !project.isDisposed) {
                        display(plainText("Check that the code matches before approving in the browser.\n\n$code"),
                            bottom = row(button("Open browser") { BrowserUtil.browse(page) }, button("Cancel") {
                                generation++
                                job?.cancel(true)
                                signedOut("Sign-in cancelled.")
                            }))
                        BrowserUtil.browse(page)
                    }
                }
            }
            if (Thread.interrupted()) {
                login.revoke(token)
                throw InterruptedException()
            }
            // Another window may have signed in meanwhile. One token is enough.
            val earlier = PasswordSafe.instance.getPassword(credentials)
            PasswordSafe.instance.setPassword(credentials, token)
            if (earlier != null && earlier != token) login.revoke(earlier)
        }) { refresh() }
    }

    private fun signOut() {
        load("Signing out…", {
            val token = PasswordSafe.instance.getPassword(credentials)
            PasswordSafe.instance.setPassword(credentials, null)
            token == null || login.revoke(token)
        }) { revoked ->
            signedOut(if (revoked) "Signed out." else "Signed out locally. Revoke this token in the dashboard.")
        }
    }

    fun refresh() {
        val previous = selected
        load("Loading reports…", {
            val token = PasswordSafe.instance.getPassword(credentials) ?: return@load null
            val api = Api(token, http)
            try {
                val projects = api.projects()
                val active = projects.find { it.id == previous?.id } ?: projects.firstOrNull()
                Triple(projects, active, active?.let(api::inbox).orEmpty())
            } catch (e: ApiFailure) {
                if (e.status != 401) throw e
                PasswordSafe.instance.setPassword(credentials, null)
                return@load null
            }
        }) { result ->
            if (result == null) return@load signedOut()
            val (projects, active, reports) = result
            selected = active
            val body = if (active == null) {
                column(JLabel("No projects yet."), button("Refresh", ::refresh))
            } else Inbox(projects, active, reports, { selected = it; refresh() }, ::open, ::refresh)
            display(body, bottom = row(button("Set up MCP", ::mcp), button("Sign out", ::signOut)))
        }
    }

    private fun api(): Api = Api(PasswordSafe.instance.getPassword(credentials)
        ?: throw ApiFailure("Sign in again.", 401), http)

    private fun open(row: Report) {
        load("Loading report…", {
            val api = api()
            val report = api.detail(row)
            val native = report.file("session").isBlank()
            val log = api.file(report.file(if (native) "events" else "session"))
            val steps = timeline(report.metadata, log, native, report.crash)
            val image = api.file(report.file("screenshot"))?.let(::screenshot)
            Triple(report, report.description(steps), image)
        }) { (report, text, image) ->
            // Keep the text wrapped to the tool window even for a wide screenshot.
            val details = JTextPane().apply {
                isEditable = false
                isOpaque = false
                this.text = text
                if (image != null) {
                    val width = minOf(image.width, (this@TellfixPanel.width - 48).coerceAtLeast(180))
                    caretPosition = 0
                    insertIcon(ImageIcon(image.getScaledInstance(width, -1, java.awt.Image.SCALE_SMOOTH)))
                    document.insertString(1, "\n\n", null)
                } else if (report.file("screenshot").isNotBlank()) {
                    document.insertString(0, "See the screenshot in the dashboard.\n\n", null)
                }
                caretPosition = 0
            }
            notice.text = " "
            display(JScrollPane(details),
                row(button("Back", ::refresh), button("Dashboard") { BrowserUtil.browse(report.dashboard) }),
                column(row(button("Fix with agent") { fix(report) }, button("Copy prompt") { copy(report.prompt()) }),
                    button("Change status") { change(report) }, notice))
        }
    }

    private fun change(report: Report) {
        val choices = Change.entries.filter { it.patch["status"] != report.status }.toTypedArray()
        val picked = JOptionPane.showInputDialog(this, "Set this report’s status. Resolving may email the reporter, if the project does that.", "Tellfix",
            JOptionPane.QUESTION_MESSAGE, null, choices, choices.first()) as? Change ?: return
        load("Updating report…", { api().change(report, picked) }) { refresh() }
    }

    private fun copy(text: String) {
        CopyPasteManager.getInstance().setContents(StringSelection(text))
        notice.text = "Copied to clipboard."
    }

    private fun fix(report: Report) {
        val choice = Messages.showDialog(project,
            "Start Claude Code in this project with the Tellfix prompt? It asks the agent to read the report, edit code, run tests and open a pull request. For Junie or AI Assistant, copy and review the prompt first.",
            "Fix With Agent", arrayOf("Start Claude Code", "Copy Prompt", "Cancel"), 1, Messages.getQuestionIcon())
        if (choice == 1) return copy(report.prompt())
        if (choice != 0) return
        val current = ++generation
        notice.text = "Looking for Claude Code…"
        val app = ApplicationManager.getApplication()
        job = app.executeOnPooledThread(Runnable {
            val executable = findClaude(EnvironmentUtil.getValue("PATH"))
            app.invokeLater {
                if (generation != current || project.isDisposed) return@invokeLater
                val launched = try {
                    executable != null && project.getService(AgentTerminal::class.java)
                        ?.launch(executable.path, report) == true
                } catch (_: LinkageError) {
                    false
                } catch (_: IllegalStateException) {
                    false
                }
                if (launched) {
                    notice.text = "Opened Claude Code."
                } else {
                    copy(report.prompt())
                    notice.text = "Claude unavailable. Prompt copied."
                }
            }
        })
    }

    private fun mcp() {
        notice.text = " "
        display(plainText("Settings → Tools → AI Assistant → Model Context Protocol (MCP)\n\nAdd an HTTP server with this JSON. Authorize the connection separately.\n\n$MCP_JSON"),
            top = button("Back", ::refresh),
            bottom = column(row(button("Copy") { copy(MCP_JSON) }, button("MCP guide") { BrowserUtil.browse(MCP_GUIDE) }), notice))
    }
}
